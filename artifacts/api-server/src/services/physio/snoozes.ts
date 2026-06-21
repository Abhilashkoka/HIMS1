/**
 * Physio review-due snooze + notification mute service (Task #1157).
 *
 * Two related but independent silencing mechanisms backing the J4
 * `physio_review_due` scheduler:
 *
 *   1. **Per-(physio, episode) snooze** — `physio_review_snoozes`.
 *      A clinician can snooze a single overdue review for "3 days" or
 *      "1 week" so the daily nag pauses for that episode without
 *      affecting any of their other caseload. Stored as a single row
 *      per (org, physio, episode); a fresh snooze upserts on top.
 *
 *   2. **Per-physio mute** — `physio_notification_mutes`.
 *      A blanket "stop sending me physio_review_due reminders" toggle
 *      surfaced from the physio's notification preferences page. One
 *      row per (org, physio, notification_type); presence == muted.
 *
 * Both are consulted by `runReviewDueCheck` BEFORE we write to
 * `physio_notifications_log`, so a silenced review is invisible to
 * the in-app bell, the email dispatcher, AND the dispatcher viewer
 * (the latter intentionally — silenced reviews should be reflected in
 * the J4 audit summary, not in the per-channel queue).
 *
 * `physio_id` here is `doctors.id` to match the rest of the physio
 * module (which keys recipients off `e.primary_physio_id` ⇒
 * `doctors.id`). Auth users acting as physios already use their
 * `req.user.userId` as a doctor id elsewhere in the app, so the
 * routes pass `userId` straight through.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import type { PhysioNotificationType } from "./notificationTypes";

/** Maximum snooze window — guard against fat-fingered "30000 days". */
const MAX_SNOOZE_DAYS = 90;

export interface ReviewSnoozeRow {
  orgId: number;
  physioId: number;
  episodeId: number;
  snoozedUntil: string; // ISO timestamp
  reason: string | null;
  createdAt: string;
}

function toIso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "string") return v;
  return new Date().toISOString();
}

/**
 * Upsert a (physio, episode) snooze for `days` calendar days from
 * now. A fresh call replaces the prior `snoozed_until` so a clinician
 * who snoozed 3 days yesterday can extend to 7 days today without
 * having to clear first. Throws on invalid input so callers can map
 * to a 400 — silent clamping would hide bugs in the UI.
 */
export async function snoozeReviewForPhysio(opts: {
  orgId: number;
  physioId: number;
  episodeId: number;
  days: number;
  reason?: string | null;
  actingUserId?: number | null;
}): Promise<ReviewSnoozeRow> {
  const { orgId, physioId, episodeId } = opts;
  const days = Math.trunc(Number(opts.days));
  if (!Number.isFinite(days) || days < 1 || days > MAX_SNOOZE_DAYS) {
    throw Object.assign(
      new Error(`days must be between 1 and ${MAX_SNOOZE_DAYS}`),
      { status: 400, code: "INVALID_SNOOZE_DAYS" },
    );
  }
  const reason = opts.reason ? String(opts.reason).slice(0, 40) : null;
  const actingUserId =
    typeof opts.actingUserId === "number" && Number.isFinite(opts.actingUserId)
      ? opts.actingUserId
      : null;

  const r = await db.execute<{
    org_id: number;
    physio_id: number;
    episode_id: number;
    snoozed_until: Date | string;
    reason: string | null;
    created_at: Date | string;
  }>(sql`
    INSERT INTO physio_review_snoozes
      (org_id, physio_id, episode_id, snoozed_until, reason, created_by)
    VALUES (
      ${orgId}, ${physioId}, ${episodeId},
      NOW() + (${days}::int * INTERVAL '1 day'),
      ${reason}, ${actingUserId}
    )
    ON CONFLICT (org_id, physio_id, episode_id) DO UPDATE
      SET snoozed_until = EXCLUDED.snoozed_until,
          reason        = EXCLUDED.reason,
          created_by    = EXCLUDED.created_by,
          updated_at    = NOW()
    RETURNING org_id, physio_id, episode_id, snoozed_until, reason, created_at
  `);
  const row = (r as unknown as { rows: Array<Record<string, unknown>> }).rows[0]!;
  return {
    orgId: Number(row["org_id"]),
    physioId: Number(row["physio_id"]),
    episodeId: Number(row["episode_id"]),
    snoozedUntil: toIso(row["snoozed_until"]),
    reason: (row["reason"] as string | null) ?? null,
    createdAt: toIso(row["created_at"]),
  };
}

/** Drop any existing snooze. Idempotent — no-op if no row. */
export async function clearReviewSnoozeForPhysio(opts: {
  orgId: number;
  physioId: number;
  episodeId: number;
}): Promise<void> {
  await db.execute(sql`
    DELETE FROM physio_review_snoozes
     WHERE org_id = ${opts.orgId}
       AND physio_id = ${opts.physioId}
       AND episode_id = ${opts.episodeId}
  `);
}

/**
 * Drop every snooze row for a given (org, episode) regardless of
 * which physio set it. Used by the discharge/close pathway (Task
 * #1176): once an episode is no longer active, no future review
 * notification will fire for it, so the snooze rows are pure clutter.
 * Idempotent — returns the number of rows removed for audit/logging.
 */
export async function clearReviewSnoozesForEpisode(opts: {
  orgId: number;
  episodeId: number;
}): Promise<number> {
  const r = await db.execute(sql`
    DELETE FROM physio_review_snoozes
     WHERE org_id = ${opts.orgId}
       AND episode_id = ${opts.episodeId}
  `);
  return Number((r as unknown as { rowCount?: number }).rowCount ?? 0);
}

/**
 * Periodic GC for snoozes whose `snoozed_until` is more than 90 days
 * in the past (Task #1176). Lives on the J6 monthly tick. We never
 * GC future-dated rows — those are still doing work — and we never
 * GC rows that just expired, so a clinician inspecting "why isn't
 * this episode silenced any more" within the same week can still
 * see the prior snooze. Returns the number of rows removed for the
 * scheduler audit summary.
 */
export async function purgeStaleReviewSnoozes(opts: {
  orgId: number;
  olderThanDays?: number;
}): Promise<number> {
  const days = Math.max(1, Math.trunc(opts.olderThanDays ?? 90));
  const r = await db.execute(sql`
    DELETE FROM physio_review_snoozes
     WHERE org_id = ${opts.orgId}
       AND snoozed_until < NOW() - (${days}::int * INTERVAL '1 day')
  `);
  return Number((r as unknown as { rowCount?: number }).rowCount ?? 0);
}

/**
 * Read the active snooze for a (physio, episode) — returns null if
 * no row, or if the row exists but `snoozed_until` is already in the
 * past. We never garbage-collect expired rows; the next snooze on
 * the same key just upserts on top.
 */
export async function getActiveReviewSnooze(opts: {
  orgId: number;
  physioId: number;
  episodeId: number;
}): Promise<ReviewSnoozeRow | null> {
  const r = await db.execute<{
    org_id: number;
    physio_id: number;
    episode_id: number;
    snoozed_until: Date | string;
    reason: string | null;
    created_at: Date | string;
  }>(sql`
    SELECT org_id, physio_id, episode_id, snoozed_until, reason, created_at
      FROM physio_review_snoozes
     WHERE org_id = ${opts.orgId}
       AND physio_id = ${opts.physioId}
       AND episode_id = ${opts.episodeId}
       AND snoozed_until > NOW()
     LIMIT 1
  `);
  const row = (r as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
  if (!row) return null;
  return {
    orgId: Number(row["org_id"]),
    physioId: Number(row["physio_id"]),
    episodeId: Number(row["episode_id"]),
    snoozedUntil: toIso(row["snoozed_until"]),
    reason: (row["reason"] as string | null) ?? null,
    createdAt: toIso(row["created_at"]),
  };
}

/**
 * Admin row shape for the "active snoozes across the team" list
 * (Task #1249). Enriched with patient / episode / physio / actor
 * context so the admin page can render an actionable row without a
 * follow-up fetch per snooze.
 */
export interface ActiveSnoozeAdminRow {
  physioId: number;
  episodeId: number;
  patientId: number | null;
  branchId: number | null;
  snoozedUntil: string;
  reason: string | null;
  createdAt: string;
  createdBy: number | null;
  physioName: string | null;
  episodeNumber: string | null;
  diagnosis: string | null;
  patientFirstName: string | null;
  patientLastName: string | null;
  patientMrn: string | null;
  setByName: string | null;
}

/**
 * List every currently-active snooze (snoozed_until > NOW()) for an
 * org, optionally constrained to a set of branch ids (the caller's
 * branch scope). Joins through the episode for branch / patient /
 * diagnosis, the doctor for the physio's display name, and
 * auth_users for who set the snooze.
 *
 * `physio_id` is a `doctors.id` and `created_by` is an
 * `auth_users.id` (see the module header) — the two joins are
 * intentionally against different tables.
 *
 * Rows are ordered by `snoozed_until` ascending so the snoozes about
 * to lapse (and resume nagging) surface first.
 */
export async function listActiveReviewSnoozes(opts: {
  orgId: number;
  branchIds?: number[] | null;
}): Promise<ActiveSnoozeAdminRow[]> {
  const { orgId } = opts;
  const scope = opts.branchIds ?? null;
  // Empty scope = caller has no allowed branches → no rows. Avoid
  // firing a `branch_id IN ()` query.
  if (scope !== null && scope.length === 0) return [];
  const branchClause =
    scope === null
      ? sql`TRUE`
      : scope.length === 1
        ? sql`e.branch_id = ${scope[0]}`
        : sql`e.branch_id = ANY(ARRAY[${sql.join(
            scope.map((id) => sql`${id}`),
            sql`, `,
          )}]::int[])`;

  const r = await db.execute(sql`
    SELECT
      s.physio_id,
      s.episode_id,
      s.snoozed_until,
      s.reason,
      s.created_at,
      s.created_by,
      e.patient_id,
      e.branch_id,
      e.episode_number,
      e.diagnosis,
      d.first_name AS physio_first_name,
      d.last_name  AS physio_last_name,
      p.first_name AS patient_first_name,
      p.last_name  AS patient_last_name,
      p.mrn        AS patient_mrn,
      u.full_name  AS set_by_name
    FROM physio_review_snoozes s
    JOIN physio_care_episodes e
      ON e.id = s.episode_id AND e.org_id = s.org_id
    LEFT JOIN doctors d ON d.id = s.physio_id
    LEFT JOIN patients p ON p.id = e.patient_id
    LEFT JOIN auth_users u ON u.id = s.created_by
    WHERE s.org_id = ${orgId}
      AND s.snoozed_until > NOW()
      AND ${branchClause}
    ORDER BY s.snoozed_until ASC, s.episode_id ASC
  `);
  const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows ?? [];
  return rows.map((row) => {
    const first = (row["physio_first_name"] as string | null) ?? null;
    const last = (row["physio_last_name"] as string | null) ?? null;
    const physioName =
      first || last ? `${first ?? ""} ${last ?? ""}`.trim() : null;
    return {
      physioId: Number(row["physio_id"]),
      episodeId: Number(row["episode_id"]),
      patientId: row["patient_id"] == null ? null : Number(row["patient_id"]),
      branchId: row["branch_id"] == null ? null : Number(row["branch_id"]),
      snoozedUntil: toIso(row["snoozed_until"]),
      reason: (row["reason"] as string | null) ?? null,
      createdAt: toIso(row["created_at"]),
      createdBy: row["created_by"] == null ? null : Number(row["created_by"]),
      physioName,
      episodeNumber: (row["episode_number"] as string | null) ?? null,
      diagnosis: (row["diagnosis"] as string | null) ?? null,
      patientFirstName: (row["patient_first_name"] as string | null) ?? null,
      patientLastName: (row["patient_last_name"] as string | null) ?? null,
      patientMrn: (row["patient_mrn"] as string | null) ?? null,
      setByName: (row["set_by_name"] as string | null) ?? null,
    };
  });
}

/**
 * Set or unset a per-physio mute for a notification type. Presence
 * of a row == muted. Only `physio_review_due` is currently consulted
 * by the scheduler; passing other types is allowed (so the prefs UI
 * can grow) but they have no scheduler-side effect yet.
 */
export async function setNotificationMute(opts: {
  orgId: number;
  physioId: number;
  notificationType: PhysioNotificationType;
  muted: boolean;
}): Promise<void> {
  if (opts.muted) {
    await db.execute(sql`
      INSERT INTO physio_notification_mutes
        (org_id, physio_id, notification_type)
      VALUES (${opts.orgId}, ${opts.physioId}, ${opts.notificationType})
      ON CONFLICT (org_id, physio_id, notification_type) DO NOTHING
    `);
  } else {
    await db.execute(sql`
      DELETE FROM physio_notification_mutes
       WHERE org_id = ${opts.orgId}
         AND physio_id = ${opts.physioId}
         AND notification_type = ${opts.notificationType}
    `);
  }
}

/** Boolean check — is this notification type currently muted? */
export async function isNotificationMuted(opts: {
  orgId: number;
  physioId: number;
  notificationType: PhysioNotificationType;
}): Promise<boolean> {
  const r = await db.execute<{ n: number }>(sql`
    SELECT 1 AS n
      FROM physio_notification_mutes
     WHERE org_id = ${opts.orgId}
       AND physio_id = ${opts.physioId}
       AND notification_type = ${opts.notificationType}
     LIMIT 1
  `);
  const rows = (r as unknown as { rows: Array<{ n: number }> }).rows;
  return rows.length > 0;
}

/**
 * List every notification type the physio currently has muted in
 * this org. Used by the Settings preferences endpoint and by the
 * scheduler's batch path (so we can read N mutes in one round-trip
 * instead of one query per row).
 */
export async function getMutedNotificationTypes(opts: {
  orgId: number;
  physioId: number;
}): Promise<PhysioNotificationType[]> {
  const r = await db.execute<{ notification_type: string }>(sql`
    SELECT notification_type
      FROM physio_notification_mutes
     WHERE org_id = ${opts.orgId}
       AND physio_id = ${opts.physioId}
     ORDER BY notification_type
  `);
  const rows = (r as unknown as { rows: Array<{ notification_type: string }> }).rows;
  return rows.map((x) => x.notification_type as PhysioNotificationType);
}

/**
 * Combined "should we silence this review?" check used by J4. A
 * review is silenced when EITHER the (physio, episode) snooze is
 * still active OR the physio has muted this notification type
 * org-wide. Returns the reason so the audit summary can split
 * `skippedSnoozed` from `skippedMuted`.
 */
export async function getReviewSilenceReason(opts: {
  orgId: number;
  physioId: number;
  episodeId: number;
  notificationType: PhysioNotificationType;
}): Promise<"snoozed" | "muted" | null> {
  // Mute is cheaper (no date compare), so check it first.
  if (
    await isNotificationMuted({
      orgId: opts.orgId,
      physioId: opts.physioId,
      notificationType: opts.notificationType,
    })
  ) {
    return "muted";
  }
  const snooze = await getActiveReviewSnooze({
    orgId: opts.orgId,
    physioId: opts.physioId,
    episodeId: opts.episodeId,
  });
  return snooze ? "snoozed" : null;
}

/**
 * Admin drill-down (Task #1251) — list every *currently active*
 * silence in an org so an admin investigating "why didn't Dr. X get
 * the nag?" can see exactly which physios / episodes are suppressing
 * the J4 `physio_review_due` reminder:
 *
 *   - `snoozes`: per-(physio, episode) review snoozes whose
 *     `snoozed_until` is still in the future. Joined to `doctors`
 *     (physio name) and `physio_care_episodes` + `patients` (episode
 *     context) so the row is human-readable. Expired rows are
 *     excluded — they're no longer silencing anything.
 *   - `mutes`: per-(physio, notification_type) mutes. These never
 *     expire (presence == muted), so we return them all with the
 *     muted notification type and when it was set.
 *
 * Everything is org-scoped — the caller MUST pass the verified
 * `orgId` from the JWT so the list can never leak across tenants.
 */
export interface AdminActiveSnoozeRow {
  physioId: number;
  physioName: string | null;
  episodeId: number;
  episodeNumber: string | null;
  bodyRegion: string | null;
  patientId: number | null;
  patientName: string | null;
  reason: string | null;
  snoozedUntil: string;
  createdAt: string;
}

export interface AdminActiveMuteRow {
  physioId: number;
  physioName: string | null;
  notificationType: string;
  createdAt: string;
}

function joinName(first: unknown, last: unknown): string | null {
  const f = typeof first === "string" ? first.trim() : "";
  const l = typeof last === "string" ? last.trim() : "";
  const full = `${f} ${l}`.trim();
  return full.length > 0 ? full : null;
}

export async function listActiveSilencesForAdmin(opts: {
  orgId: number;
}): Promise<{
  snoozes: AdminActiveSnoozeRow[];
  mutes: AdminActiveMuteRow[];
}> {
  const { orgId } = opts;

  const snoozeRes = await db.execute(sql`
    SELECT s.physio_id, s.episode_id, s.snoozed_until, s.reason, s.created_at,
           d.first_name AS physio_first, d.last_name AS physio_last,
           e.episode_number, e.body_region, e.patient_id,
           p.first_name AS patient_first, p.last_name AS patient_last
      FROM physio_review_snoozes s
      LEFT JOIN doctors d ON d.id = s.physio_id
      LEFT JOIN physio_care_episodes e
             ON e.id = s.episode_id AND e.org_id = s.org_id
      LEFT JOIN patients p ON p.id = e.patient_id
     WHERE s.org_id = ${orgId}
       AND s.snoozed_until > NOW()
     ORDER BY s.snoozed_until ASC
  `);
  const snoozeRows = (snoozeRes as unknown as {
    rows: Array<Record<string, unknown>>;
  }).rows;

  const muteRes = await db.execute(sql`
    SELECT m.physio_id, m.notification_type, m.created_at,
           d.first_name AS physio_first, d.last_name AS physio_last
      FROM physio_notification_mutes m
      LEFT JOIN doctors d ON d.id = m.physio_id
     WHERE m.org_id = ${orgId}
     ORDER BY m.created_at DESC
  `);
  const muteRows = (muteRes as unknown as {
    rows: Array<Record<string, unknown>>;
  }).rows;

  return {
    snoozes: snoozeRows.map((row) => ({
      physioId: Number(row["physio_id"]),
      physioName: joinName(row["physio_first"], row["physio_last"]),
      episodeId: Number(row["episode_id"]),
      episodeNumber: (row["episode_number"] as string | null) ?? null,
      bodyRegion: (row["body_region"] as string | null) ?? null,
      patientId: row["patient_id"] == null ? null : Number(row["patient_id"]),
      patientName: joinName(row["patient_first"], row["patient_last"]),
      reason: (row["reason"] as string | null) ?? null,
      snoozedUntil: toIso(row["snoozed_until"]),
      createdAt: toIso(row["created_at"]),
    })),
    mutes: muteRows.map((row) => ({
      physioId: Number(row["physio_id"]),
      physioName: joinName(row["physio_first"], row["physio_last"]),
      notificationType: row["notification_type"] as string,
      createdAt: toIso(row["created_at"]),
    })),
  };
}

/**
 * Snooze CTA descriptors for the email body. Two presets per the
 * task spec ("3 days" / "1 week"); the clinician can build a custom
 * snooze from the UI but the email keeps it simple.
 */
export const REVIEW_SNOOZE_PRESETS: { days: number; label: string }[] = [
  { days: 3, label: "3 days" },
  { days: 7, label: "1 week" },
];
