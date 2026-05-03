import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "../email";
import { logger } from "../../lib/logger";
import { bootstrapSavedViews } from "./saved-views";

/**
 * Periodic per-author rollup digest of `hidden_by` shared-view events.
 *
 * Coexists with the immediate `saved-views-hide-digest` (which emails
 * a per-(author, view) message every 5 minutes for live authors).
 * This service is opt-in per author at the user-preferences level
 * and rolls up every `hidden_by` event since the author's last
 * digest into one summary email — daily or weekly cadence — so an
 * author who's been offline for days isn't dependent on the
 * per-event burst that may already have rotated past the
 * `WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS` window.
 *
 * Per-chip `notify_on_hide=false` continues to suppress: the route
 * layer never inserts a `webhook_shared_view_events` row for those
 * chips, so neither digest sees them.
 *
 * Idempotency under concurrency: a separate
 * `webhook_shared_view_author_digest_log` table with PK
 * `(user_id, period_id)` is claimed via INSERT ... ON CONFLICT DO
 * NOTHING BEFORE the email is sent. Two ticks (whether overlapping
 * in the same process or running on different replicas) cannot both
 * win the claim, so the same author/period is never emailed twice.
 * On send failure the un-stamped claim row is rolled back so the
 * next tick retries; on success `sent_at` and `max_event_id` are
 * stamped and the per-user `last_event_id` watermark advances in
 * the same UPDATE.
 */

export type AuthorDigestFrequency = "daily" | "weekly";

export const DEFAULT_AUTHOR_DIGEST_INTERVAL_MS = 60 * 60 * 1000; // hourly tick

export interface AuthorDigestPreference {
  userId: number;
  enabled: boolean;
  frequency: AuthorDigestFrequency;
  lastSentAt: string | null;
  lastPeriodId: string | null;
  lastEventId: number;
  updatedAt: string | null;
}

export interface AuthorDigestRunResult {
  considered: number;
  due: number;
  sent: number;
  skipped: number;
  authors: number[];
}

let prefsTableReady: Promise<void> | null = null;

function ensurePrefsTable(): Promise<void> {
  if (!prefsTableReady) {
    prefsTableReady = (async () => {
      // Per-user preference (PK = user_id). Watermark advances only on
      // a successful send; `last_period_id` doubles as a "is this
      // period already covered?" guard for cheap re-tick no-ops.
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_shared_view_author_digest_prefs (
          user_id        INTEGER PRIMARY KEY,
          enabled        BOOLEAN NOT NULL DEFAULT FALSE,
          frequency      TEXT NOT NULL DEFAULT 'daily',
          last_event_id  BIGINT NOT NULL DEFAULT 0,
          last_sent_at   TIMESTAMPTZ,
          last_period_id TEXT,
          updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS webhook_shared_view_author_digest_prefs_enabled_idx
          ON webhook_shared_view_author_digest_prefs (user_id)
          WHERE enabled = TRUE
      `);
      // Cross-replica claim table. PK (user_id, period_id) — the
      // INSERT ... ON CONFLICT DO NOTHING is the atomic "I am
      // delivering this period" gate. `sent_at` flips from NULL to
      // the send time on success; on send failure the row is
      // DELETEd so the next tick retries. `max_event_id` records
      // the watermark that was emailed so a future audit can
      // reconstruct what each digest covered without consulting
      // the prefs row alone.
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_shared_view_author_digest_log (
          user_id       INTEGER NOT NULL,
          period_id     TEXT NOT NULL,
          claimed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          sent_at       TIMESTAMPTZ,
          max_event_id  BIGINT,
          PRIMARY KEY (user_id, period_id)
        )
      `);
    })().catch((err) => {
      prefsTableReady = null;
      throw err;
    });
  }
  return prefsTableReady;
}

interface PrefRow {
  user_id: number;
  enabled: boolean;
  frequency: string;
  last_event_id: string | number | null;
  last_sent_at: string | Date | null;
  last_period_id: string | null;
  updated_at: string | Date | null;
}

function rowToPref(row: PrefRow): AuthorDigestPreference {
  const freq: AuthorDigestFrequency =
    row.frequency === "weekly" ? "weekly" : "daily";
  return {
    userId: Number(row.user_id),
    enabled: !!row.enabled,
    frequency: freq,
    lastSentAt: row.last_sent_at
      ? new Date(row.last_sent_at as string).toISOString()
      : null,
    lastPeriodId: row.last_period_id ?? null,
    lastEventId: Number(row.last_event_id ?? 0) || 0,
    updatedAt: row.updated_at
      ? new Date(row.updated_at as string).toISOString()
      : null,
  };
}

export async function getAuthorDigestPreference(
  userId: number,
): Promise<AuthorDigestPreference> {
  await ensurePrefsTable();
  const r = await db.execute(sql`
    SELECT user_id, enabled, frequency, last_event_id,
           last_sent_at, last_period_id, updated_at
      FROM webhook_shared_view_author_digest_prefs
     WHERE user_id = ${userId}
  `);
  const row = (r as unknown as { rows: PrefRow[] }).rows[0];
  if (!row) {
    return {
      userId,
      enabled: false,
      frequency: "daily",
      lastSentAt: null,
      lastPeriodId: null,
      lastEventId: 0,
      updatedAt: null,
    };
  }
  return rowToPref(row);
}

export interface AuthorDigestPreferenceUpdate {
  enabled?: boolean;
  frequency?: AuthorDigestFrequency;
}

export async function setAuthorDigestPreference(
  userId: number,
  patch: AuthorDigestPreferenceUpdate,
): Promise<AuthorDigestPreference> {
  await ensurePrefsTable();
  if (
    patch.frequency !== undefined &&
    patch.frequency !== "daily" &&
    patch.frequency !== "weekly"
  ) {
    throw new Error("frequency must be 'daily' or 'weekly'");
  }
  const current = await getAuthorDigestPreference(userId);
  const next = {
    enabled: patch.enabled ?? current.enabled,
    frequency: patch.frequency ?? current.frequency,
  };
  // First-time opt-in anchors the watermark to the current MAX
  // event id so the first digest doesn't dump months of history.
  // Re-enabling after a previous opt-out keeps the existing
  // watermark — the next digest covers the gap, which is the point.
  if (
    patch.enabled === true &&
    current.enabled === false &&
    current.lastEventId === 0 &&
    current.lastSentAt === null
  ) {
    const maxRow = await db.execute(sql`
      SELECT COALESCE(MAX(id), 0) AS max_id
        FROM webhook_shared_view_events
       WHERE action = 'hidden_by'
         AND target_user_id = ${userId}
    `);
    const maxId = Number(
      (maxRow as unknown as { rows: Array<{ max_id: number | string }> })
        .rows[0]?.max_id ?? 0,
    ) || 0;
    await db.execute(sql`
      INSERT INTO webhook_shared_view_author_digest_prefs
        (user_id, enabled, frequency, last_event_id, updated_at)
      VALUES (${userId}, ${next.enabled}, ${next.frequency}, ${maxId}, NOW())
      ON CONFLICT (user_id) DO UPDATE
        SET enabled = EXCLUDED.enabled,
            frequency = EXCLUDED.frequency,
            last_event_id = EXCLUDED.last_event_id,
            updated_at = NOW()
    `);
  } else {
    await db.execute(sql`
      INSERT INTO webhook_shared_view_author_digest_prefs
        (user_id, enabled, frequency, updated_at)
      VALUES (${userId}, ${next.enabled}, ${next.frequency}, NOW())
      ON CONFLICT (user_id) DO UPDATE
        SET enabled = EXCLUDED.enabled,
            frequency = EXCLUDED.frequency,
            updated_at = NOW()
    `);
  }
  return await getAuthorDigestPreference(userId);
}

// ── period helpers ────────────────────────────────────────────────

export function periodIdFor(
  freq: AuthorDigestFrequency,
  now: Date,
): string {
  if (freq === "daily") return now.toISOString().slice(0, 10);
  // ISO-8601 week year (YYYY-Www) in UTC.
  const d = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const year = d.getUTCFullYear();
  const yearStart = Date.UTC(year, 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export function isDueNow(
  freq: AuthorDigestFrequency,
  lastPeriodId: string | null,
  now: Date,
): boolean {
  return lastPeriodId !== periodIdFor(freq, now);
}

// ── digest body ───────────────────────────────────────────────────

interface RawAuthorEvent {
  id: number;
  view_name: string;
  actor_name: string | null;
  hide_reason: string | null;
  created_at: string | Date;
}

export interface AuthorDigestChipGroup {
  viewName: string;
  hiders: Array<{ name: string | null; reason: string | null; at: string }>;
}

export interface AuthorDigestPayload {
  authorEmail: string;
  authorUserId: number;
  frequency: AuthorDigestFrequency;
  periodId: string;
  chips: AuthorDigestChipGroup[];
  totalEvents: number;
  maxEventId: number;
}

export function renderAuthorDigestSubject(payload: AuthorDigestPayload): string {
  const word = payload.frequency === "weekly" ? "Weekly" : "Daily";
  const n = payload.chips.length;
  return n === 1
    ? `[HIMS] ${word} digest: 1 of your shared chips was hidden`
    : `[HIMS] ${word} digest: ${n} of your shared chips were hidden`;
}

export function renderAuthorDigestBody(payload: AuthorDigestPayload): string {
  const head =
    payload.frequency === "weekly"
      ? `Here is your weekly summary of admins who hid your shared chips during ${payload.periodId} (UTC):`
      : `Here is your daily summary of admins who hid your shared chips on ${payload.periodId} (UTC):`;
  const sections = payload.chips.map((chip) => {
    const lines = chip.hiders.map((h) => {
      const ts = h.at.replace("T", " ").slice(0, 19);
      return `  - ${h.name ?? "Someone"} (${ts} UTC)${
        h.reason ? `: ${h.reason}` : ": no reason given"
      }`;
    });
    return `• "${chip.viewName}" — ${chip.hiders.length} hide${chip.hiders.length === 1 ? "" : "s"}\n${lines.join("\n")}`;
  });
  const footer =
    `\nYou are receiving this because you opted into ${payload.frequency} hide-notification digests in your user preferences. ` +
    `To stop, set your preference to off, or set notify_on_hide=false on individual chips.`;
  return `${head}\n\n${sections.join("\n\n")}\n${footer}\n`;
}

// ── runner ────────────────────────────────────────────────────────

interface DueAuthorRow {
  user_id: number;
  email: string | null;
  frequency: string;
  last_event_id: string | number;
  last_period_id: string | null;
}

interface ClaimResult {
  inserted: boolean;
}

/**
 * Atomically claim (user_id, period_id) in the digest log. Returns
 * `inserted=true` on a fresh claim, `inserted=false` if some other
 * tick or replica already owns this period for this user (in which
 * case the caller MUST skip this author for this period).
 */
async function claimDigestPeriod(
  userId: number,
  periodId: string,
): Promise<ClaimResult> {
  const r = await db.execute(sql`
    INSERT INTO webhook_shared_view_author_digest_log
      (user_id, period_id, claimed_at)
    VALUES (${userId}, ${periodId}, NOW())
    ON CONFLICT (user_id, period_id) DO NOTHING
    RETURNING user_id
  `);
  const rows = (r as unknown as { rows: Array<unknown> }).rows;
  return { inserted: rows.length > 0 };
}

async function releaseUnstampedClaim(
  userId: number,
  periodId: string,
): Promise<void> {
  await db.execute(sql`
    DELETE FROM webhook_shared_view_author_digest_log
     WHERE user_id = ${userId}
       AND period_id = ${periodId}
       AND sent_at IS NULL
  `);
}

async function stampClaimAndAdvanceWatermark(
  userId: number,
  periodId: string,
  maxEventId: number,
  now: Date,
): Promise<void> {
  // Stamp the log row and the prefs row in one statement-batch.
  // Using two UPDATEs (not a tx) is sufficient: the claim row's
  // unique key already prevents a duplicate send for this period;
  // a crash between these two writes can at worst leave the prefs
  // watermark behind the log's `max_event_id`, which the next tick
  // self-heals on the next period rollover.
  await db.execute(sql`
    UPDATE webhook_shared_view_author_digest_log
       SET sent_at = ${now.toISOString()}::timestamptz,
           max_event_id = ${maxEventId}
     WHERE user_id = ${userId} AND period_id = ${periodId}
  `);
  await db.execute(sql`
    UPDATE webhook_shared_view_author_digest_prefs
       SET last_event_id = ${maxEventId},
           last_period_id = ${periodId},
           last_sent_at = ${now.toISOString()}::timestamptz,
           updated_at = NOW()
     WHERE user_id = ${userId}
  `);
}

async function stampNoopPeriod(
  userId: number,
  periodId: string,
): Promise<void> {
  // A "due but no new events" tick — we still want to remember that
  // we've evaluated this period so subsequent ticks inside the same
  // period are cheap. We mark the claim row as sent (with the
  // existing watermark) so the unique key still gates re-runs.
  await db.execute(sql`
    UPDATE webhook_shared_view_author_digest_log
       SET sent_at = NOW(),
           max_event_id = (
             SELECT last_event_id FROM webhook_shared_view_author_digest_prefs
              WHERE user_id = ${userId}
           )
     WHERE user_id = ${userId} AND period_id = ${periodId}
  `);
  await db.execute(sql`
    UPDATE webhook_shared_view_author_digest_prefs
       SET last_period_id = ${periodId},
           updated_at = NOW()
     WHERE user_id = ${userId}
  `);
}

// In-process guard. `setInterval` ticks that fire while a previous
// run is still in flight (slow DB, long send) become no-ops, so two
// timers in the same process can never race.
let runInFlight = false;

export async function runAuthorHideDigest(
  opts: { now?: Date } = {},
): Promise<AuthorDigestRunResult> {
  await bootstrapSavedViews();
  await ensurePrefsTable();
  const result: AuthorDigestRunResult = {
    considered: 0,
    due: 0,
    sent: 0,
    skipped: 0,
    authors: [],
  };
  if (!isEmailConfigured()) return result;
  if (runInFlight) return result;
  runInFlight = true;
  try {
    const now = opts.now ?? new Date();
    const candidates = await db.execute(sql`
      SELECT p.user_id, u.email, p.frequency, p.last_event_id, p.last_period_id
        FROM webhook_shared_view_author_digest_prefs p
        JOIN auth_users u ON u.id = p.user_id
       WHERE p.enabled = TRUE
         AND u.is_active = TRUE
         AND u.email IS NOT NULL AND u.email <> ''
    `);
    const rows = (candidates as unknown as { rows: DueAuthorRow[] }).rows;
    result.considered = rows.length;

    for (const row of rows) {
      const freq: AuthorDigestFrequency =
        row.frequency === "weekly" ? "weekly" : "daily";
      if (!isDueNow(freq, row.last_period_id, now)) continue;
      result.due += 1;
      const userId = Number(row.user_id);
      const authorEmail = String(row.email);
      const lastEventId = Number(row.last_event_id ?? 0) || 0;
      const periodId = periodIdFor(freq, now);

      // Claim this (user, period) before doing any work that has
      // observable side-effects. If the claim is rejected another
      // tick/replica is already on it.
      const claim = await claimDigestPeriod(userId, periodId);
      if (!claim.inserted) {
        result.skipped += 1;
        continue;
      }

      try {
        const evRes = await db.execute(sql`
          SELECT e.id, e.view_name, e.actor_name, e.hide_reason, e.created_at
            FROM webhook_shared_view_events e
           WHERE e.action = 'hidden_by'
             AND e.target_user_id = ${userId}
             AND e.id > ${lastEventId}
           ORDER BY e.view_name ASC, e.id ASC
        `);
        const events = (evRes as unknown as { rows: RawAuthorEvent[] }).rows;

        if (events.length === 0) {
          await stampNoopPeriod(userId, periodId);
          result.skipped += 1;
          continue;
        }

        const chipMap = new Map<string, AuthorDigestChipGroup>();
        let maxId = lastEventId;
        for (const e of events) {
          if (Number(e.id) > maxId) maxId = Number(e.id);
          let g = chipMap.get(e.view_name);
          if (!g) {
            g = { viewName: e.view_name, hiders: [] };
            chipMap.set(e.view_name, g);
          }
          const at =
            e.created_at instanceof Date
              ? e.created_at.toISOString()
              : new Date(String(e.created_at)).toISOString();
          g.hiders.push({ name: e.actor_name, reason: e.hide_reason, at });
        }
        const payload: AuthorDigestPayload = {
          authorEmail,
          authorUserId: userId,
          frequency: freq,
          periodId,
          chips: [...chipMap.values()],
          totalEvents: events.length,
          maxEventId: maxId,
        };
        const ok = await sendMail({
          to: authorEmail,
          subject: renderAuthorDigestSubject(payload),
          text: renderAuthorDigestBody(payload),
        });
        if (!ok) {
          // Release the claim so the next tick retries this period.
          await releaseUnstampedClaim(userId, periodId);
          result.skipped += 1;
          continue;
        }
        await stampClaimAndAdvanceWatermark(userId, periodId, maxId, now);
        result.sent += 1;
        result.authors.push(userId);
      } catch (err) {
        // Any unexpected failure between claim and stamp leaks the
        // claim if we don't release it — release so the next tick
        // can retry, then propagate so the scheduler logs it.
        try { await releaseUnstampedClaim(userId, periodId); } catch { /* best-effort */ }
        throw err;
      }
    }
    return result;
  } finally {
    runInFlight = false;
  }
}

// ── scheduler ─────────────────────────────────────────────────────

let digestTimer: NodeJS.Timeout | null = null;

export function startAuthorHideDigestScheduler(opts: {
  intervalMs?: number;
} = {}): void {
  if (digestTimer) return;
  const env = Number(
    process.env["SHARED_VIEW_AUTHOR_DIGEST_INTERVAL_MS"],
  );
  const iv =
    opts.intervalMs ??
    (Number.isFinite(env) && env > 0 ? env : DEFAULT_AUTHOR_DIGEST_INTERVAL_MS);
  digestTimer = setInterval(() => {
    runAuthorHideDigest().catch((err) => {
      logger.error(
        { err },
        "[PublicAPI] shared-view author hide digest run failed",
      );
    });
  }, iv);
  if (digestTimer.unref) digestTimer.unref();
  logger.info(
    `[PublicAPI] shared-view author hide digest armed (every ${iv}ms)`,
  );
}

export function stopAuthorHideDigestScheduler(): void {
  if (digestTimer) {
    clearInterval(digestTimer);
    digestTimer = null;
  }
}
