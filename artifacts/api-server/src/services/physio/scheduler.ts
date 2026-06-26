/**
 * Physiotherapy & Rehab addon — background scheduler (Phase 11 + 13).
 *
 * Cron-style ticks that mirror Section 9 of the spec — six jobs, each
 * gated per-org on `physio_module_enabled` so we never poke the data
 * of a tenant that has switched the addon off:
 *
 *   J1 — Daily 08:00 UTC : Appointment reminders
 *        Queue 24-hour and 1-hour reminders for every scheduled
 *        appointment in the next 25h. Logs one row per recipient on
 *        `physio_notifications_log` and one summary on
 *        `physio_ai_logs` so the audit trail survives provider
 *        outages.
 *
 *   J2 — Daily 00:00 UTC : No-show risk scoring
 *        Re-score tomorrow's appointments using the in-proc rule
 *        engine in `aiFallback.ts`. High-risk patients (score ≥ 70)
 *        get a `physio_noshow_risk_high` row written for the
 *        coordinator inbox.
 *
 *   J3 — Daily 07:00 UTC : HEP compliance check
 *        Find episodes with an active HEP whose log is silent for
 *        3+ days; write `physio_hep_noncompliance` (patient) +
 *        `physio_hep_alert` (physio) audit rows.
 *
 *   J4 — Daily 00:00 UTC : Progress reviews due
 *        Find pending progress reviews whose `scheduled_date` is in
 *        the past; write `physio_review_due` rows for the assigned
 *        physio.
 *
 *   J5 — Sunday 00:00 UTC : Weekly population analytics
 *        Pre-warm the AI weekly recap so the dashboard renders
 *        instantly when an admin opens it Monday morning.
 *
 *   J6 — Monthly day-1 00:00 UTC : Stale episode sweep
 *        Flag episodes still `active` after 90 days with no recent
 *        session — these are usually clinically stale and should be
 *        triaged for discharge or transfer.
 *
 *   J7 — Hourly : Appointment confirm reminders (Task #1103)
 *        Find scheduled appointments ~24h out that the patient hasn't
 *        confirmed yet and queue a one-tap "confirm you'll be there"
 *        nudge. The in-app row is always written; the SMS channel is
 *        only enqueued when the patient holds `sms_consent` and has a
 *        phone on file (consent-less patients get the in-app row only).
 *        The SMS carries a short signed confirm deep-link plus the
 *        patient portal appointments URL. Idempotent per appointment
 *        via a `physio_appointment_reminder` row in the notifications
 *        log, so a restart mid-hour can't double-send.
 *
 * We use `setInterval` rather than node-cron / BullMQ because:
 *   1. No new dependency (matches `vc/scheduler.ts`).
 *   2. The api-server is single-process in this monorepo. If a
 *      cluster is introduced later, `pg_advisory_lock` can gate the
 *      tick.
 *
 * `startPhysioScheduler()` is idempotent — calling it twice in the
 * same process re-uses the same intervals. The intervals are
 * unref'd so they don't keep the process alive during graceful
 * shutdown.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { callPhysioAi } from "./aiService";
import { fallbackInProc } from "./aiFallback";
import { getPhysioSettings } from "./settings";
import { recordPhysioEvent, recordPhysioNotification } from "./notificationTypes";
import {
  getReviewSilenceReason,
  isNotificationMuted,
  purgeStaleReviewSnoozes,
  REVIEW_SNOOZE_PRESETS,
} from "./snoozes";
import {
  buildApptConfirmUrl,
  buildPortalAppointmentsUrl,
} from "../../routes/physio-public";

const ONE_HOUR_MS = 60 * 60 * 1000;

type JobKey =
  | "appointmentReminders24h"
  | "appointmentReminders1h"
  | "noShowRisk"
  | "hepCompliance"
  | "reviewDue"
  | "reviewDigest"
  | "weeklyAnalytics"
  | "staleEpisodes"
  | "appointmentConfirmReminders";

interface SchedulerHandles {
  hourly: NodeJS.Timeout | null;
  started: boolean;
  lastRun: Record<JobKey, string | null>;
}

const state: SchedulerHandles = {
  hourly: null,
  started: false,
  lastRun: {
    appointmentReminders24h: null,
    appointmentReminders1h: null,
    noShowRisk: null,
    hepCompliance: null,
    reviewDue: null,
    reviewDigest: null,
    weeklyAnalytics: null,
    staleEpisodes: null,
    appointmentConfirmReminders: null,
  },
};

export function getPhysioSchedulerStatus() {
  return {
    started: state.started,
    lastRun: { ...state.lastRun },
  };
}

/**
 * Start the scheduler. Safe to call multiple times.
 *
 * In dev / test (`NODE_ENV !== 'production'` and not explicitly
 * forced) we still register the tick so the code path is exercised,
 * but a shorter sub-interval is used by env override
 * `PHYSIO_SCHEDULER_INTERVAL_MS`.
 */
export function startPhysioScheduler(): void {
  if (state.started) return;
  state.started = true;
  const intervalMs = Number(process.env.PHYSIO_SCHEDULER_INTERVAL_MS ?? ONE_HOUR_MS);

  const tick = () => {
    runTick().catch((e) => {
      // eslint-disable-next-line no-console
      console.warn("[physio/scheduler] tick failed", e);
    });
  };

  state.hourly = setInterval(tick, intervalMs);
  state.hourly.unref?.();

  // Fire one tick on startup so a fresh server doesn't have to wait
  // an hour to compute its first metrics.
  setTimeout(tick, 5_000).unref?.();
}

export function stopPhysioScheduler(): void {
  if (state.hourly) clearInterval(state.hourly);
  state.hourly = null;
  state.started = false;
}

/**
 * One pass of every job. Each job decides whether it's the right
 * UTC hour and whether it's already run today, then iterates the
 * orgs that have the addon enabled and dispatches.
 */
async function runTick(): Promise<void> {
  const now = new Date();
  const hour = now.getUTCHours();
  const dow = now.getUTCDay(); // 0 = Sunday
  const dom = now.getUTCDate();

  // J1a — Appointment reminders T-24h (08:00 UTC, once per day).
  if (shouldRun("appointmentReminders24h", now, hour, 8)) {
    await forEachEnabledOrg((orgId) => runAppointmentReminders24h(orgId));
  }
  // J1b — Appointment reminders T-1h. Runs every hourly tick (no
  // hour gate). Idempotent dedupe is enforced inside the job by
  // checking `physio_notifications_log` for an existing
  // `physio_reminder_1h` row per appointment, so a single
  // appointment can't get pinged twice if the server restarts mid-
  // hour or `lastRun` is reset by tests.
  if (shouldRunHourly("appointmentReminders1h", now)) {
    await forEachEnabledOrg((orgId) => runAppointmentReminders1h(orgId));
  }
  // J2 — No-show risk (00:00 UTC).
  if (shouldRun("noShowRisk", now, hour, 0)) {
    await forEachEnabledOrg((orgId) => runNoShowRiskScoring(orgId));
  }
  // J3 — HEP compliance (07:00 UTC).
  if (shouldRun("hepCompliance", now, hour, 7)) {
    await forEachEnabledOrg((orgId) => runHepComplianceCheck(orgId));
  }
  // J4 — Progress reviews due (00:00 UTC).
  if (shouldRun("reviewDue", now, hour, 0)) {
    await forEachEnabledOrg((orgId) => runReviewDueCheck(orgId));
  }
  // J4b — Review digest (Task #1155, 08:00 UTC, once per day). Bundles
  // every clinician's overdue + due-today pending reviews into a single
  // per-clinician message, and (when the org opts in) emails admins a
  // roll-up across all clinicians. Runs at a different hour from J4 so
  // the per-episode 00:00 nags and the 08:00 digest don't collide.
  if (shouldRun("reviewDigest", now, hour, 8)) {
    await forEachEnabledOrg((orgId) => runReviewDigest(orgId));
  }
  // J5 — Weekly analytics (Sunday 00:00 UTC).
  if (dow === 0 && shouldRun("weeklyAnalytics", now, hour, 0)) {
    await forEachEnabledOrg((orgId) => runWeeklyAnalytics(orgId));
  }
  // J6 — Stale episodes (1st of month 00:00 UTC). Also a fine
  // home for the snooze table GC (Task #1176): purge any
  // physio_review_snoozes row whose `snoozed_until` is more than
  // 90 days in the past so the table doesn't grow without a ceiling.
  if (dom === 1 && shouldRun("staleEpisodes", now, hour, 0)) {
    await forEachEnabledOrg((orgId) => runStaleEpisodeSweep(orgId));
  }
  // J7 — Appointment confirm reminders (Task #1103). Runs every hourly
  // tick (no hour gate) so an appointment crosses the ~24h window in
  // exactly one tick and gets one confirm nudge. Per-appointment
  // dedupe lives inside the job via the `physio_appointment_reminder`
  // notifications-log row, mirroring J1b's idempotency.
  if (shouldRunHourly("appointmentConfirmReminders", now)) {
    await forEachEnabledOrg((orgId) => runAppointmentConfirmReminders(orgId));
  }
}

function shouldRun(job: JobKey, now: Date, hour: number, triggerHour: number): boolean {
  if (hour !== triggerHour) return false;
  const today = now.toISOString().slice(0, 10);
  if (state.lastRun[job] === today) return false;
  state.lastRun[job] = today;
  return true;
}

/**
 * Soft per-hour gate for jobs that should run every hour (e.g. T-1h
 * appointment reminders). Tracks the YYYY-MM-DD-HH bucket in
 * `lastRun` so a tick that fires twice in the same wall-clock hour
 * (e.g. clock skew, manual `runTick()` from a test) is suppressed.
 * Idempotency at the per-appointment level is enforced inside the
 * job itself via `physio_notifications_log` lookup.
 */
function shouldRunHourly(job: JobKey, now: Date): boolean {
  const bucket = `${now.toISOString().slice(0, 13)}`; // YYYY-MM-DDTHH
  if (state.lastRun[job] === bucket) return false;
  state.lastRun[job] = bucket;
  return true;
}

/**
 * Iterate every org that has the addon enabled. We list orgs that
 * own physio rows and check each org's `physio_module_enabled` via
 * the same helper the route guard uses, so flipping the toggle off
 * during the day stops jobs at the next tick boundary.
 */
async function forEachEnabledOrg(
  fn: (orgId: number) => Promise<void>,
): Promise<void> {
  const r = await db.execute<{ org_id: number }>(sql`
    SELECT DISTINCT org_id FROM (
      SELECT org_id FROM physio_care_episodes
      UNION SELECT org_id FROM physio_appointments
      UNION SELECT org_id FROM physio_referrals
    ) t WHERE org_id IS NOT NULL
  `);
  const rows = (r as { rows?: Array<{ org_id: number }> }).rows ?? [];
  for (const row of rows) {
    const orgId = Number(row.org_id);
    if (!Number.isFinite(orgId)) continue;
    try {
      const settings = await getPhysioSettings(orgId);
      if (!settings.physioModuleEnabled) continue;
      await fn(orgId);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn(`[physio/scheduler] org ${orgId} job failed`, e);
    }
  }
}

// ── J1a — Appointment reminders T-24h (daily 08:00 UTC) ──────────
async function runAppointmentReminders24h(orgId: number): Promise<void> {
  const tomorrow = await db.execute<{
    id: number;
    patient_id: number;
    episode_id: number | null;
  }>(sql`
    SELECT id, patient_id, episode_id
    FROM physio_appointments
    WHERE org_id = ${orgId}
      AND appointment_status = 'scheduled'
      AND appointment_date = (CURRENT_DATE + INTERVAL '1 day')
    LIMIT 500
  `);
  let queued24 = 0;
  for (const row of (tomorrow as { rows?: any[] }).rows ?? []) {
    if (await alreadyNotified(row.id, "physio_reminder_24h")) continue;
    await recordPhysioEvent("physio_reminder_24h", {
      orgId,
      episodeId: row.episode_id ?? null,
      appointmentId: row.id,
      recipientId: row.patient_id,
    });
    queued24 += 1;
  }
  await audit(orgId, "appointmentReminders24h", { queued24 });
}

// ── J1b — Appointment reminders T-1h (every hour) ────────────────
//
// Selects appointments whose start_time falls in the [now+45min,
// now+75min] window today, skipping any appointment that already has
// a `physio_reminder_1h` row in the notifications log. Running every
// hour means each appointment lands in this window for one tick and
// receives exactly one T-1h ping.
async function runAppointmentReminders1h(orgId: number): Promise<void> {
  const soon = await db.execute<{
    id: number;
    patient_id: number;
    episode_id: number | null;
  }>(sql`
    SELECT id, patient_id, episode_id
    FROM physio_appointments
    WHERE org_id = ${orgId}
      AND appointment_status = 'scheduled'
      AND appointment_date = CURRENT_DATE
      AND start_time BETWEEN ((NOW() + INTERVAL '45 minutes')::time)
                         AND ((NOW() + INTERVAL '75 minutes')::time)
    LIMIT 500
  `);
  let queued1 = 0;
  for (const row of (soon as { rows?: any[] }).rows ?? []) {
    if (await alreadyNotified(row.id, "physio_reminder_1h")) continue;
    await recordPhysioEvent("physio_reminder_1h", {
      orgId,
      episodeId: row.episode_id ?? null,
      appointmentId: row.id,
      recipientId: row.patient_id,
    });
    queued1 += 1;
  }
  await audit(orgId, "appointmentReminders1h", { queued1 });
}

/**
 * Idempotency guard: have we already written a notification row of
 * this type for this appointment? Used by the T-1h job to avoid
 * double-pinging on retries / restarts within the same hour.
 */
async function alreadyNotified(
  appointmentId: number,
  notificationType: string,
): Promise<boolean> {
  const r = await db.execute<{ n: number }>(sql`
    SELECT 1 AS n
    FROM physio_notifications_log
    WHERE appointment_id = ${appointmentId}
      AND notification_type = ${notificationType}
    LIMIT 1
  `);
  const rows = (r as { rows?: Array<{ n: number }> }).rows ?? [];
  return rows.length > 0;
}

// ── J2 — No-show risk scoring ────────────────────────────────────
async function runNoShowRiskScoring(orgId: number): Promise<void> {
  const tomorrow = await db.execute(sql`
    SELECT a.id, a.patient_id, a.start_time, a.episode_id, a.patient_confirmed_at
    FROM physio_appointments a
    WHERE a.org_id = ${orgId}
      AND a.appointment_date = (CURRENT_DATE + INTERVAL '1 day')
      AND a.appointment_status = 'scheduled'
    LIMIT 500
  `);
  let scored = 0;
  let highRisk = 0;
  for (const row of (tomorrow as { rows?: any[] }).rows ?? []) {
    const stats = await loadAppointmentStats(row.patient_id);
    const ai = fallbackInProc<{ no_show_risk_score: number }>("predictNoShow", {
      attendance_rate: stats.attendanceRate,
      hep_compliance_rate: stats.hepCompliance,
      late_cancels_last_2w: stats.lateCancels2w,
      session_number: stats.sessionNumber,
      appointment_hour: parseAppointmentHour(row.start_time),
      patient_confirmed: row.patient_confirmed_at != null,
    });
    const score = Math.round(ai.no_show_risk_score);
    await db.execute(sql`
      UPDATE physio_appointments
      SET no_show_risk_score = ${score}, updated_at = NOW()
      WHERE id = ${row.id}
    `);
    scored += 1;
    if (score >= 70) {
      highRisk += 1;
      await recordPhysioEvent("physio_noshow_risk_high", {
        orgId,
        episodeId: row.episode_id ?? null,
        appointmentId: row.id,
        message: `Predicted no-show risk ${score}%`,
      });
    }
  }
  await audit(orgId, "noShowRisk", { scored, highRisk });
}

async function loadAppointmentStats(patientId: number) {
  const r = await db.execute(sql`
    SELECT
      COUNT(*)                                                  AS total,
      COUNT(*) FILTER (WHERE attendance_status='present')       AS attended,
      COUNT(*) FILTER (WHERE attendance_status='late_cancel'
                        AND session_date >= (CURRENT_DATE - INTERVAL '14 days')) AS late2w,
      COUNT(*) FILTER (WHERE hep_compliance IN ('done','partial')) AS hep_ok,
      MAX(session_number) AS session_number
    FROM physio_session_notes
    WHERE patient_id = ${patientId}
  `);
  const row = ((r as { rows?: any[] }).rows ?? [])[0] ?? {};
  const total = Number(row.total ?? 0);
  const attended = Number(row.attended ?? 0);
  const hepOk = Number(row.hep_ok ?? 0);
  return {
    attendanceRate: total > 0 ? attended / total : 1,
    hepCompliance: total > 0 ? hepOk / total : 1,
    lateCancels2w: Number(row.late2w ?? 0),
    sessionNumber: Number(row.session_number ?? 0) + 1,
  };
}

function parseAppointmentHour(t: unknown): number | null {
  if (typeof t !== "string") return null;
  const m = t.match(/^(\d{1,2}):/);
  return m ? Number(m[1]) : null;
}

// ── J3 — HEP compliance daily check ──────────────────────────────
//
// For each non-compliant patient we generate a personalised
// motivational message via `monitorHepCompliance` (out-of-process
// physio-ai when available, in-process rule engine fallback
// otherwise) and persist it on the patient-facing notification row.
// This satisfies spec §9 J3: "generate motivational message".
async function runHepComplianceCheck(orgId: number): Promise<void> {
  const r = await db.execute(sql`
    SELECT
      e.id           AS episode_id,
      e.org_id,
      e.patient_id,
      e.primary_physio_id,
      e.diagnosis    AS condition,
      h.id           AS hep_id,
      COALESCE(p.first_name, '') AS patient_name,
      (
        SELECT COUNT(*)::int FROM physio_hep_compliance_logs c2
        WHERE c2.hep_id = h.id
          AND c2.log_date >= (CURRENT_DATE - INTERVAL '14 days')
          AND c2.overall_compliance IN ('done','partial')
      ) AS done_recent,
      (
        SELECT COUNT(*)::int FROM physio_hep_compliance_logs c3
        WHERE c3.hep_id = h.id
          AND c3.log_date >= (CURRENT_DATE - INTERVAL '14 days')
      ) AS total_recent,
      EXTRACT(DAY FROM (CURRENT_DATE - COALESCE(c.last_log, CURRENT_DATE - INTERVAL '14 days')))::int AS missed_days
    FROM physio_care_episodes e
    JOIN physio_hep_programs h ON h.episode_id = e.id AND h.hep_status = 'active'
    LEFT JOIN LATERAL (
      SELECT MAX(log_date) AS last_log
      FROM physio_hep_compliance_logs c
      WHERE c.hep_id = h.id
    ) c ON true
    LEFT JOIN patients p ON p.id = e.patient_id
    WHERE e.org_id = ${orgId}
      AND e.episode_status = 'active'
      AND (c.last_log IS NULL OR c.last_log < (CURRENT_DATE - INTERVAL '3 days'))
    LIMIT 200
  `);
  const rows = (r as { rows?: any[] }).rows ?? [];
  let messagesGenerated = 0;
  for (const row of rows) {
    // Generate motivational message for the patient. We use the AI
    // wrapper so org-level enable/disable + audit logging on
    // `physio_ai_logs` happen automatically; on failure we fall
    // through to a minimal default so the nudge still ships.
    const total = Number(row.total_recent ?? 0);
    const done = Number(row.done_recent ?? 0);
    const rate = total > 0 ? done / total : 0;
    const aiInput = {
      patient_name: row.patient_name || undefined,
      condition: row.condition || undefined,
      compliance_rate: rate,
      consecutive_missed_days: Number(row.missed_days ?? 0),
    };
    let motivationalMessage = "";
    try {
      const ai = await callPhysioAi<{ motivational_message?: string }>(
        "monitorHepCompliance",
        aiInput,
        { orgId, episodeId: row.episode_id ?? null },
      );
      if (ai.ok && ai.data?.motivational_message) {
        motivationalMessage = ai.data.motivational_message;
      }
    } catch {
      motivationalMessage = "";
    }
    if (!motivationalMessage) {
      const fb = fallbackInProc<{ motivational_message: string }>(
        "monitorHepCompliance",
        aiInput,
      );
      motivationalMessage = fb.motivational_message;
    }
    if (motivationalMessage) messagesGenerated += 1;
    // Patient-facing nudge — carries the generated message.
    await recordPhysioEvent("physio_hep_noncompliance", {
      orgId,
      episodeId: row.episode_id ?? null,
      recipientId: row.patient_id,
      message: motivationalMessage || null,
    });
    // Physio inbox alert so the clinician can call.
    // Task #1210 — honour the per-physio mute on `physio_hep_alert`
    // from their personal Notification preferences. The patient-
    // facing nudge above always ships (it's not addressed to the
    // physio); only the inbox alert is silenced for an opted-out
    // therapist. Skipping before `recordPhysioEvent` means no audit
    // row is written, matching the late-arrival mute semantics.
    const hepAlertPhysioId = row.primary_physio_id ?? null;
    const hepAlertMuted =
      hepAlertPhysioId != null &&
      (await isNotificationMuted({
        orgId,
        physioId: hepAlertPhysioId,
        notificationType: "physio_hep_alert",
      }));
    if (!hepAlertMuted) {
      await recordPhysioEvent("physio_hep_alert", {
        orgId,
        episodeId: row.episode_id ?? null,
        recipientId: hepAlertPhysioId,
      });
    }
  }
  await audit(orgId, "hepCompliance", {
    flagged: rows.length,
    messagesGenerated,
  });
}

/**
 * Shared SELECT for "every overdue physio review in this org".
 *
 * Used by:
 *   - J4 (`runReviewDueCheck`) below to decide who to notify, and
 *   - `GET /api/physio/reviews/overdue` (Task #1158) so the physio
 *     dashboard can show clinicians the same set the cron is acting
 *     on, minus already-completed reviews.
 *
 * The "minus already-completed" guarantee comes for free: the SELECT
 * filters on `review_status = 'pending'` and the POST handler
 * (`routes/physio/reviews.ts`) DELETEs the pending placeholder the
 * moment the actual review row is inserted. So as soon as a clinician
 * completes a review from the widget, the next refresh drops it from
 * the list.
 *
 * Optional filters layer on top of the J4 baseline so the HTTP route
 * can scope to a single physio and/or branch without duplicating the
 * core query:
 *   • `physioId`  — only reviews where the episode's primary physio
 *     matches; the route maps `physioId=me` to the JWT userId.
 *   • `branchIds` — restrict to episodes in the caller's branch
 *     scope. `null` means no branch restriction (org admin / all-
 *     branches users); an empty array means "deny all" so a user
 *     with no branch grants gets an empty list rather than every
 *     org's worth of reviews.
 *   • `limit`     — defaults to the J4 cap of 200 so the widget never
 *     accidentally pulls a runaway result set.
 *
 * Returns one row per overdue pending review (each episode currently
 * has at most one pending placeholder — see the POST handler — so
 * this naturally gives one row per episode).
 */
export interface OverdueReviewRow {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  scheduledDate: string;
  daysOverdue: number;
  primaryPhysioId: number | null;
  primaryPhysioName: string | null;
  episodeNumber: string | null;
  branchId: number | null;
  patientFirstName: string | null;
  patientLastName: string | null;
}

export async function selectOverdueReviewsForOrg(
  orgId: number,
  opts: {
    physioId?: number | null;
    branchIds?: number[] | null;
    limit?: number;
  } = {},
): Promise<OverdueReviewRow[]> {
  const limit = Math.max(1, Math.min(500, opts.limit ?? 200));
  const physioFilter =
    opts.physioId != null
      ? sql`AND e.primary_physio_id = ${opts.physioId}`
      : sql``;
  let branchFilter = sql``;
  if (Array.isArray(opts.branchIds)) {
    if (opts.branchIds.length === 0) {
      branchFilter = sql`AND FALSE`;
    } else {
      branchFilter = sql`AND e.branch_id = ANY(ARRAY[${sql.join(
        opts.branchIds.map((b) => sql`${b}`),
        sql`, `,
      )}]::int[])`;
    }
  }
  const r = await db.execute(sql`
    SELECT r.id,
           r.org_id,
           r.episode_id,
           r.patient_id,
           r.scheduled_date::text AS scheduled_date,
           e.primary_physio_id,
           NULLIF(TRIM(COALESCE(u.full_name, u.username, '')), '') AS primary_physio_name,
           e.episode_number,
           e.branch_id,
           p.first_name AS patient_first_name,
           p.last_name  AS patient_last_name,
           (CURRENT_DATE - r.scheduled_date)::int AS days_overdue
    FROM physio_progress_reviews r
    JOIN physio_care_episodes e ON e.id = r.episode_id
    LEFT JOIN patients p ON p.id = r.patient_id
    LEFT JOIN auth_users u ON u.id = e.primary_physio_id
    WHERE r.org_id = ${orgId}
      AND r.review_status = 'pending'
      AND r.scheduled_date <= CURRENT_DATE
      ${physioFilter}
      ${branchFilter}
    ORDER BY r.scheduled_date ASC, r.id ASC
    LIMIT ${limit}
  `);
  const rows = (r as { rows?: any[] }).rows ?? [];
  return rows.map((row) => ({
    id: Number(row.id),
    orgId: Number(row.org_id),
    episodeId: Number(row.episode_id),
    patientId: Number(row.patient_id),
    scheduledDate: String(row.scheduled_date),
    daysOverdue: Math.max(0, Number(row.days_overdue ?? 0)),
    primaryPhysioId:
      row.primary_physio_id == null ? null : Number(row.primary_physio_id),
    primaryPhysioName:
      typeof row.primary_physio_name === "string" && row.primary_physio_name.length > 0
        ? row.primary_physio_name
        : null,
    episodeNumber:
      typeof row.episode_number === "string" && row.episode_number.length > 0
        ? row.episode_number
        : null,
    branchId: row.branch_id == null ? null : Number(row.branch_id),
    patientFirstName:
      typeof row.patient_first_name === "string" ? row.patient_first_name : null,
    patientLastName:
      typeof row.patient_last_name === "string" ? row.patient_last_name : null,
  }));
}

// ── J4b — Review digest (Task #1155) ─────────────────────────────
//
// The digest reuses the SAME scoping rule as
// `/api/physio/reviews/upcoming`: a clinician owns a review when
// `physio_progress_reviews.physio_id = <that clinician>`. This is a
// deliberately DIFFERENT axis from J4's `selectOverdueReviewsForOrg`,
// which scopes by the episode's `primary_physio_id`. A review can be
// reassigned to a covering clinician without moving the whole episode,
// so the digest must group on the review's own `physio_id` to match
// what each clinician sees in the Upcoming Reviews list.
//
// One row per overdue / due-today pending review for the org. The
// digest job groups these by `reviewerPhysioId` for the per-clinician
// arm and consumes the full set for the admin roll-up arm.
export interface DueReviewByReviewerRow {
  id: number;
  orgId: number;
  episodeId: number;
  patientId: number;
  scheduledDate: string;
  daysOverdue: number;
  reviewerPhysioId: number | null;
  episodeNumber: string | null;
  branchId: number | null;
  patientFirstName: string | null;
  patientLastName: string | null;
}

export async function selectDueReviewsByReviewerForOrg(
  orgId: number,
  opts: { limit?: number } = {},
): Promise<DueReviewByReviewerRow[]> {
  const limit = Math.max(1, Math.min(2000, opts.limit ?? 1000));
  const r = await db.execute(sql`
    SELECT r.id,
           r.org_id,
           r.episode_id,
           r.patient_id,
           r.physio_id,
           r.scheduled_date::text AS scheduled_date,
           e.episode_number,
           e.branch_id,
           p.first_name AS patient_first_name,
           p.last_name  AS patient_last_name,
           (CURRENT_DATE - r.scheduled_date)::int AS days_overdue
    FROM physio_progress_reviews r
    JOIN physio_care_episodes e ON e.id = r.episode_id AND e.org_id = r.org_id
    LEFT JOIN patients p ON p.id = r.patient_id
    WHERE r.org_id = ${orgId}
      AND r.review_status = 'pending'
      AND r.scheduled_date <= CURRENT_DATE
    ORDER BY r.physio_id ASC NULLS LAST, r.scheduled_date ASC, r.id ASC
    LIMIT ${limit}
  `);
  const rows = (r as { rows?: any[] }).rows ?? [];
  return rows.map((row) => ({
    id: Number(row.id),
    orgId: Number(row.org_id),
    episodeId: Number(row.episode_id),
    patientId: Number(row.patient_id),
    scheduledDate: String(row.scheduled_date),
    daysOverdue: Math.max(0, Number(row.days_overdue ?? 0)),
    reviewerPhysioId: row.physio_id == null ? null : Number(row.physio_id),
    episodeNumber:
      typeof row.episode_number === "string" && row.episode_number.length > 0
        ? row.episode_number
        : null,
    branchId: row.branch_id == null ? null : Number(row.branch_id),
    patientFirstName:
      typeof row.patient_first_name === "string" ? row.patient_first_name : null,
    patientLastName:
      typeof row.patient_last_name === "string" ? row.patient_last_name : null,
  }));
}

// ── J4 — Review-due daily check (Task #1119) ─────────────────────
//
// Spec §9 J4 + Task #1119 closure: scan `physio_progress_reviews`
// for `review_status = 'pending' AND scheduled_date <= today` and
// notify the assigned physio (in-app + email) at most once per day.
//
// Per-row dedup is enforced against `physio_notifications_log` —
// we look for any `physio_review_due` row written for the same
// (org_id, episode_id) since `today 00:00 UTC` and skip those that
// already shipped today. This survives both:
//   • the in-memory `state.lastRun` gate being reset by a server
//     restart (which would otherwise let the job double-fire on the
//     same day), and
//   • the same review staying overdue across consecutive days, where
//     we DO want one nag per calendar day.
//
// We also pass a payload to `recordPhysioEvent` carrying the deep-
// link to the episode's Progress tab and a human "X days overdue"
// detail so both the in-app bell and the email dispatcher can render
// a clinician-friendly nudge instead of a generic "review due".
async function runReviewDueCheck(orgId: number): Promise<void> {
  const rows = await selectOverdueReviewsForOrg(orgId);
  let notified = 0;
  let skippedAlreadySent = 0;
  let skippedNoPhysio = 0;
  let skippedSnoozed = 0;
  let skippedMuted = 0;
  for (const row of rows) {
    const physioId = row.primaryPhysioId;
    if (physioId == null) {
      // No assigned physio — nothing to notify. Track separately so
      // the audit row makes the gap visible for ops.
      skippedNoPhysio += 1;
      continue;
    }
    // Task #1157 — silence (snooze / mute) check happens BEFORE the
    // alreadyReviewDueToday gate. Putting it ahead of dedup means a
    // physio who snoozes mid-day immediately stops accruing log rows
    // on subsequent ticks (rather than waiting for tomorrow's reset).
    const silenced = await getReviewSilenceReason({
      orgId,
      physioId,
      episodeId: row.episodeId,
      notificationType: "physio_review_due",
    });
    if (silenced === "snoozed") {
      skippedSnoozed += 1;
      continue;
    }
    if (silenced === "muted") {
      skippedMuted += 1;
      continue;
    }
    if (await alreadyReviewDueToday(orgId, row.episodeId)) {
      skippedAlreadySent += 1;
      continue;
    }
    const daysOverdue = row.daysOverdue;
    const episodeLabel = row.episodeNumber ?? `Episode #${row.episodeId}`;
    const detail =
      daysOverdue === 0
        ? `Progress review for ${episodeLabel} is due today.`
        : `Progress review for ${episodeLabel} is ${daysOverdue} day${
            daysOverdue === 1 ? "" : "s"
          } overdue.`;
    // Task #1157 — embed snooze CTAs in the payload so the dispatcher
    // can render "Snooze 3 days" / "Snooze 1 week" buttons in email
    // and the in-app bell. Each link deep-links into the episode's
    // Reviews tab with a `snooze=N` query param the React page picks
    // up to one-click apply the snooze for the logged-in physio.
    const snoozeLinks = REVIEW_SNOOZE_PRESETS.map((p) => ({
      days: p.days,
      label: p.label,
      url: buildPhysioEpisodeReviewsUrl(row.episodeId, {
        snoozeDays: p.days,
      }),
    }));
    await recordPhysioEvent("physio_review_due", {
      orgId,
      episodeId: row.episodeId,
      recipientId: physioId,
      message: detail,
      payload: {
        detail,
        daysOverdue,
        episodeNumber: episodeLabel,
        // Task #1223 — surface the pending review's id so the inbox
        // can deep-link straight to that row inside the Progress tab
        // (mirrors the appointmentId hop used by `physio_late_arrival`).
        reviewId: row.id,
        link: buildPhysioEpisodeReviewsUrl(row.episodeId, { reviewId: row.id }),
        snoozeLinks,
      },
    });
    notified += 1;
  }
  await audit(orgId, "reviewDue", {
    overdue: rows.length,
    notified,
    skippedAlreadySent,
    skippedNoPhysio,
    skippedSnoozed,
    skippedMuted,
  });
}

/**
 * Per-(org, episode, day) idempotency guard for J4. Returns true when
 * we've already written a `physio_review_due` audit row for this
 * episode today (UTC) — works whether the original ship was via
 * in_app, email, or both, because every channel writes its own row
 * and we only need to know "did anything go out today".
 */
async function alreadyReviewDueToday(
  orgId: number,
  episodeId: number,
): Promise<boolean> {
  const r = await db.execute<{ n: number }>(sql`
    SELECT 1 AS n
    FROM physio_notifications_log
    WHERE org_id = ${orgId}
      AND episode_id = ${episodeId}
      AND notification_type = 'physio_review_due'
      AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')
    LIMIT 1
  `);
  const rows = (r as { rows?: Array<{ n: number }> }).rows ?? [];
  return rows.length > 0;
}

/**
 * Per-(org, recipient, type, day) idempotency guard for the digest
 * job (Task #1155). Unlike J4's per-episode guard, the digest spans
 * many episodes, so we key on the recipient id (the clinician for the
 * per-clinician arm, the admin user for the roll-up arm) plus the
 * notification type. `episode_id` is NULL on every digest row.
 *
 * Survives a `state.lastRun` reset (server restart) so a clinician /
 * admin never gets two digests in the same UTC day, while still
 * shipping one per day for as long as reviews stay overdue.
 */
async function alreadyDigestSentToday(
  orgId: number,
  recipientId: number,
  notificationType: "physio_review_digest" | "physio_review_digest_admin",
): Promise<boolean> {
  const r = await db.execute<{ n: number }>(sql`
    SELECT 1 AS n
    FROM physio_notifications_log
    WHERE org_id = ${orgId}
      AND recipient_id = ${recipientId}
      AND notification_type = ${notificationType}
      AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC')
    LIMIT 1
  `);
  const rows = (r as { rows?: Array<{ n: number }> }).rows ?? [];
  return rows.length > 0;
}

/**
 * Resolve the active org-admin recipients for the digest roll-up arm.
 * Admins live in `auth_users` (not `doctors`), so the dispatcher's
 * `resolveRecipientAddress` cannot find their email — we look it up
 * here and pass it through as an explicit `recipient` on the event.
 * Only `org_admin` / `super_admin` with a usable email are returned.
 */
async function selectOrgAdminRecipients(
  orgId: number,
): Promise<Array<{ id: number; email: string; fullName: string | null }>> {
  const r = await db.execute(sql`
    SELECT id, email, full_name
    FROM auth_users
    WHERE org_id = ${orgId}
      AND is_active = TRUE
      AND role IN ('org_admin', 'super_admin')
      AND email IS NOT NULL
      AND btrim(email) <> ''
    ORDER BY id
  `);
  const rows = (r as { rows?: any[] }).rows ?? [];
  return rows.map((row) => ({
    id: Number(row.id),
    email: String(row.email).trim(),
    fullName:
      typeof row.full_name === "string" && row.full_name.length > 0
        ? row.full_name
        : null,
  }));
}

/**
 * Render one digest line for a due review. `label` is the human
 * summary, `url` deep-links to the episode's Progress tab. The
 * dispatcher renders these as a bulleted list (Task #1155).
 */
function digestLineFor(row: DueReviewByReviewerRow): { label: string; url: string } {
  const episodeLabel = row.episodeNumber ?? `Episode #${row.episodeId}`;
  const patientName =
    [row.patientFirstName, row.patientLastName]
      .filter((p): p is string => !!p && p.length > 0)
      .join(" ") || `Patient #${row.patientId}`;
  const when =
    row.daysOverdue === 0
      ? "due today"
      : `${row.daysOverdue} day${row.daysOverdue === 1 ? "" : "s"} overdue`;
  return {
    label: `${episodeLabel} — ${patientName} — ${when}`,
    url: buildPhysioEpisodeReviewsUrl(row.episodeId, { reviewId: row.id }),
  };
}

/**
 * Summarise a set of due reviews into "N reviews need attention
 * (X overdue, Y due today)". Shared by both digest arms.
 */
function digestSummary(rows: DueReviewByReviewerRow[]): string {
  const total = rows.length;
  const overdue = rows.filter((r) => r.daysOverdue > 0).length;
  const dueToday = total - overdue;
  return `${total} progress review${total === 1 ? "" : "s"} need attention (${overdue} overdue, ${dueToday} due today).`;
}

// ── J4b — Review digest (Task #1155) ─────────────────────────────
//
// Once-daily roll-up of pending reviews that are overdue or due today.
// Two arms:
//   • Per-clinician — one digest per clinician listing the reviews
//     assigned to them (scoped by `physio_progress_reviews.physio_id`,
//     matching `/api/physio/reviews/upcoming`). Rides in_app + email.
//   • Admin roll-up — opt-in (org setting
//     `physioReviewDigestAdminRollup`): one email per active org admin
//     summarising every clinician's due reviews, grouped by clinician.
//
// Both arms dedup per (org, recipient, type, day) against
// `physio_notifications_log` so a restart can't double-send.
async function runReviewDigest(orgId: number): Promise<void> {
  const rows = await selectDueReviewsByReviewerForOrg(orgId);

  // ── Per-clinician arm ──
  const byPhysio = new Map<number, DueReviewByReviewerRow[]>();
  let skippedNoPhysio = 0;
  for (const row of rows) {
    if (row.reviewerPhysioId == null) {
      // No assigned reviewer — nobody to digest. Counted so the audit
      // row shows the gap (these still surface in the admin roll-up).
      skippedNoPhysio += 1;
      continue;
    }
    const list = byPhysio.get(row.reviewerPhysioId) ?? [];
    list.push(row);
    byPhysio.set(row.reviewerPhysioId, list);
  }

  let clinicianDigests = 0;
  let clinicianSkippedAlreadySent = 0;
  let clinicianSkippedMuted = 0;
  for (const [physioId, reviews] of byPhysio) {
    if (await alreadyDigestSentToday(orgId, physioId, "physio_review_digest")) {
      clinicianSkippedAlreadySent += 1;
      continue;
    }
    // Task #1280 — honour the per-physio mute on `physio_review_digest`
    // from their personal Notification preferences. Skipping before
    // `recordPhysioEvent` means no audit row is written, matching the
    // late-arrival / HEP-alert mute semantics. The admin roll-up arm
    // below is unaffected (it targets org admins, not the physio).
    if (
      await isNotificationMuted({
        orgId,
        physioId,
        notificationType: "physio_review_digest",
      })
    ) {
      clinicianSkippedMuted += 1;
      continue;
    }
    const detail = digestSummary(reviews);
    const digestItems = reviews.map(digestLineFor);
    await recordPhysioEvent("physio_review_digest", {
      orgId,
      episodeId: null,
      recipientId: physioId,
      message: detail,
      payload: {
        detail,
        digestItems,
        reviewCount: reviews.length,
        link: buildPhysioEpisodeReviewsUrl(reviews[0]!.episodeId),
      },
    });
    clinicianDigests += 1;
  }

  // ── Admin roll-up arm (opt-in) ──
  let adminDigests = 0;
  let adminSkippedAlreadySent = 0;
  let adminRecipients = 0;
  let rollupEnabled = false;
  try {
    const settings = await getPhysioSettings(orgId);
    rollupEnabled = settings.physioReviewDigestAdminRollup === true;
  } catch {
    rollupEnabled = false;
  }
  if (rollupEnabled && rows.length > 0) {
    const admins = await selectOrgAdminRecipients(orgId);
    adminRecipients = admins.length;
    // Group the full set by clinician so the admin email reads
    // "Dr X (3): …; Unassigned (1): …". Unassigned reviews (null
    // physio_id) are surfaced here even though no clinician digest
    // could be sent for them.
    const adminItems: Array<{ label: string; url: string }> = [];
    for (const row of rows) {
      const who =
        row.reviewerPhysioId == null
          ? "Unassigned"
          : `Clinician #${row.reviewerPhysioId}`;
      const line = digestLineFor(row);
      adminItems.push({ label: `${who}: ${line.label}`, url: line.url });
    }
    const detail = digestSummary(rows);
    for (const admin of admins) {
      if (
        await alreadyDigestSentToday(orgId, admin.id, "physio_review_digest_admin")
      ) {
        adminSkippedAlreadySent += 1;
        continue;
      }
      await recordPhysioEvent("physio_review_digest_admin", {
        orgId,
        episodeId: null,
        recipientType: "department",
        recipientId: admin.id,
        // Admins live in auth_users, so we resolve + pass the email
        // explicitly (the dispatcher can't look it up from doctors).
        recipient: admin.email,
        message: detail,
        payload: { detail, digestItems: adminItems, reviewCount: rows.length },
      });
      adminDigests += 1;
    }
  }

  await audit(orgId, "reviewDigest", {
    dueReviews: rows.length,
    clinicians: byPhysio.size,
    clinicianDigests,
    clinicianSkippedAlreadySent,
    clinicianSkippedMuted,
    skippedNoPhysio,
    rollupEnabled,
    adminRecipients,
    adminDigests,
    adminSkippedAlreadySent,
  });
}

/**
 * Build the deep-link target the overdue-review email points at.
 * Mirrors the convention used by `buildAdminPurgerDigestUrl` /
 * `buildWebhooksPageUrl`: explicit `PUBLIC_BASE_URL` first, then the
 * Replit dev domain, then a bare path as last resort. The
 * `?tab=reviews` query param drives `PhysioEpisodeDetail`'s Progress
 * tab via the controlled-Tabs hook so one click lands the clinician
 * on the right section.
 */
export function buildPhysioEpisodeReviewsUrl(
  episodeId: number,
  opts?: { snoozeDays?: number; reviewId?: number | null },
): string {
  const base =
    process.env["PUBLIC_BASE_URL"] ||
    (process.env["REPLIT_DEV_DOMAIN"]
      ? `https://${process.env["REPLIT_DEV_DOMAIN"]}`
      : null);
  // The optional `snooze=N` query is what the Reviews tab consumes
  // when the link is opened from an email CTA — see ReviewsTab in
  // PhysioEpisodeDetail. We keep the param simple (a positive int) so
  // it survives email-client URL rewriting cleanly.
  const snoozePart =
    opts?.snoozeDays && Number.isFinite(opts.snoozeDays) && opts.snoozeDays > 0
      ? `&snooze=${Math.trunc(opts.snoozeDays)}`
      : "";
  // Task #1223 — when we know the pending review's id, append it so
  // PhysioEpisodeDetail can scroll/ring the matching banner instead
  // of just dropping the user on the tab.
  const reviewPart =
    opts?.reviewId != null && Number.isFinite(opts.reviewId) && opts.reviewId > 0
      ? `&reviewId=${Math.trunc(opts.reviewId)}`
      : "";
  const path = `/physio/episodes/${episodeId}?tab=reviews${snoozePart}${reviewPart}`;
  if (base) {
    const trimmed = base.replace(/\/+$/, "");
    return `${trimmed}${path}`;
  }
  return path;
}

/**
 * Build the deep-link target the AI-SOAP-ready inbox row points at.
 * Mirrors `buildPhysioEpisodeReviewsUrl` but lands on the Sessions
 * tab with the originating session id wired into `soapDraftId` so
 * `PhysioEpisodeDetail` scrolls + rings the matching session card.
 */
export function buildPhysioEpisodeSoapDraftUrl(
  episodeId: number,
  sessionId: number,
): string {
  const base =
    process.env["PUBLIC_BASE_URL"] ||
    (process.env["REPLIT_DEV_DOMAIN"]
      ? `https://${process.env["REPLIT_DEV_DOMAIN"]}`
      : null);
  const path = `/physio/episodes/${episodeId}?tab=sessions&soapDraftId=${sessionId}`;
  if (base) {
    const trimmed = base.replace(/\/+$/, "");
    return `${trimmed}${path}`;
  }
  return path;
}

// ── J5 — Weekly population analytics ─────────────────────────────
async function runWeeklyAnalytics(orgId: number): Promise<void> {
  // Pre-warm the AI weekly recap so the dashboard renders instantly.
  // We don't store anything separate — the `physio_ai_logs` row from
  // `callPhysioAi` is the single source of truth, and the
  // `/reports/ai-weekly` endpoint re-computes on demand from the
  // freshest data anyway.
  await callPhysioAi(
    "generatePopulationAnalytics",
    { period_label: "this week" },
    { orgId },
  ).catch(() => null);
  await audit(orgId, "weeklyAnalytics", {});
}

// ── J6 — Stale episode sweep (monthly) ───────────────────────────
//
// Spec §9 J6: monthly sweep that flags any active episode whose last
// session note is older than 30 days (or which has no session notes
// at all). We deliberately do NOT add a `start_date` floor — a brand
// new episode that has been opened but never delivered a session for
// 30 days is exactly the kind of clinical stall this job is meant to
// surface.
async function runStaleEpisodeSweep(orgId: number): Promise<void> {
  const r = await db.execute(sql`
    SELECT e.id, e.primary_physio_id
    FROM physio_care_episodes e
    LEFT JOIN LATERAL (
      SELECT MAX(session_date) AS last_session
      FROM physio_session_notes s
      WHERE s.episode_id = e.id
    ) s ON true
    WHERE e.org_id = ${orgId}
      AND e.episode_status = 'active'
      AND (s.last_session IS NULL OR s.last_session < (CURRENT_DATE - INTERVAL '30 days'))
    LIMIT 500
  `);
  const rows = (r as { rows?: any[] }).rows ?? [];
  let notified = 0;
  let skippedSilenced = 0;
  let skippedNoPhysio = 0;
  for (const row of rows) {
    const physioId = row.primary_physio_id ?? null;
    if (physioId == null) {
      skippedNoPhysio += 1;
      continue;
    }
    // J6 reuses the `physio_review_due` notification type, so the
    // same per-(physio, episode) snooze and per-physio mute also
    // silence stale-episode nags. A clinician who's intentionally
    // pausing an episode shouldn't have it shouting back through the
    // monthly sweep.
    const silenced = await getReviewSilenceReason({
      orgId,
      physioId: Number(physioId),
      episodeId: Number(row.id),
      notificationType: "physio_review_due",
    });
    if (silenced) {
      skippedSilenced += 1;
      continue;
    }
    await recordPhysioEvent("physio_review_due", {
      orgId,
      episodeId: row.id ?? null,
      recipientId: physioId,
      message: "Episode appears stale (no session in 30+ days)",
    });
    notified += 1;
  }
  // Task #1176 — same monthly tick GCs snooze rows whose
  // `snoozed_until` is >90 days in the past so the table is bounded.
  let purgedSnoozes = 0;
  try {
    purgedSnoozes = await purgeStaleReviewSnoozes({ orgId });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[physio/scheduler] purgeStaleReviewSnoozes failed", e);
  }
  await audit(orgId, "staleEpisodes", {
    stale: rows.length,
    notified,
    skippedSilenced,
    skippedNoPhysio,
    purgedSnoozes,
  });
}

// ── J7 — Appointment confirm reminders (hourly, Task #1103) ──────
//
// Selects scheduled appointments whose start instant falls in the
// [now+23h, now+25h] window and which the patient has NOT yet
// confirmed (`patient_confirmed_at IS NULL`). Running hourly means an
// appointment crosses this window in exactly one tick, so it receives
// a single confirm nudge. Per-appointment idempotency is enforced via
// `alreadyNotified(id, "physio_appointment_reminder")` so a restart or
// a double tick inside the same hour can't re-send.
//
// Channel fan-out is consent-aware and done manually with
// `recordPhysioNotification` (rather than `recordPhysioEvent`, which
// would fan ALL registered channels unconditionally):
//   • in_app  — always written; it's the always-on record + bell.
//   • sms     — only when the patient holds `sms_consent` AND has a
//               phone on file. A consent-less patient still gets the
//               in-app row, satisfying the "fall back to in-app only"
//               requirement.
//
// The SMS payload carries a short signed one-tap confirm deep-link
// (`buildApptConfirmUrl`) and, when an active HEP exists for the
// episode, the patient-portal appointments URL
// (`buildPortalAppointmentsUrl`). The dispatcher renders both into the
// SMS body (see notifications-dispatcher.ts renderAppointmentReminder).
async function runAppointmentConfirmReminders(orgId: number): Promise<void> {
  const upcoming = await db.execute<{
    id: number;
    patient_id: number;
    episode_id: number | null;
    appointment_date: string;
    start_time: string;
    phone: string | null;
    sms_consent: boolean | null;
  }>(sql`
    SELECT a.id,
           a.patient_id,
           a.episode_id,
           a.appointment_date::text AS appointment_date,
           a.start_time::text       AS start_time,
           p.phone                  AS phone,
           p.sms_consent            AS sms_consent
    FROM physio_appointments a
    LEFT JOIN patients p ON p.id = a.patient_id
    WHERE a.org_id = ${orgId}
      AND a.appointment_status = 'scheduled'
      AND a.patient_confirmed_at IS NULL
      AND (a.appointment_date + a.start_time)
            BETWEEN (NOW() + INTERVAL '23 hours')
            AND (NOW() + INTERVAL '25 hours')
    LIMIT 500
  `);

  let queuedInApp = 0;
  let queuedSms = 0;
  let skippedNoConsent = 0;

  for (const row of (upcoming as { rows?: any[] }).rows ?? []) {
    if (await alreadyNotified(row.id, "physio_appointment_reminder")) continue;

    const phone =
      typeof row.phone === "string" && row.phone.trim() ? row.phone.trim() : null;
    // sms_consent defaults to TRUE in the schema; treat an explicit
    // false (or a missing patient row) as "no consent".
    const smsConsent = row.sms_consent === true;

    const confirmUrl = buildApptConfirmUrl(row.id);
    const portalUrl = await buildPortalAppointmentsUrl(
      row.episode_id ?? null,
      row.patient_id,
    );
    const when = `${row.appointment_date} ${String(row.start_time).slice(0, 5)}`;
    const payload = {
      confirmUrl,
      portalUrl,
      when,
    };
    const message = `Confirm your physiotherapy appointment on ${when}`;

    // in_app — always the record of truth.
    await recordPhysioNotification({
      orgId,
      episodeId: row.episode_id ?? null,
      appointmentId: row.id,
      recipientType: "patient",
      recipientId: row.patient_id,
      notificationType: "physio_appointment_reminder",
      channel: "in_app",
      message,
      payload,
    });
    queuedInApp += 1;

    // sms — consent + phone gated. When either is missing the patient
    // simply keeps the in-app row above (graceful fallback).
    if (smsConsent && phone) {
      await recordPhysioNotification({
        orgId,
        episodeId: row.episode_id ?? null,
        appointmentId: row.id,
        recipientType: "patient",
        recipientId: row.patient_id,
        notificationType: "physio_appointment_reminder",
        channel: "sms",
        recipient: phone,
        message,
        payload,
      });
      queuedSms += 1;
    } else {
      skippedNoConsent += 1;
    }
  }

  await audit(orgId, "appointmentConfirmReminders", {
    queuedInApp,
    queuedSms,
    skippedNoConsent,
  });
}

// ── Audit helper ─────────────────────────────────────────────────
//
// One row per (org, job) tick on `physio_ai_logs` so the operations
// dashboard can answer "did J3 run for org 7 this morning?" without
// trawling logs. We record the org_id explicitly now (vs. NULL pre-
// Task #1011) since each tick is per-org.
async function audit(
  orgId: number | null,
  job: string,
  detail: Record<string, unknown>,
): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO physio_ai_logs
        (org_id, ai_function, model_used, endpoint_called, latency_ms, success, response_preview)
      VALUES
        (${orgId}, ${`scheduler:${job}`}, 'scheduler', 'inproc:scheduler', 0, TRUE,
         ${JSON.stringify(detail).slice(0, 400)})
    `);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[physio/scheduler] audit write failed", e);
  }
}

// ── Open-slot generation (Task #1102) ───────────────────────────
//
// The physio module has no dedicated slot/availability table — booked
// sessions are plain rows in `physio_appointments`. To let a patient
// self-rebook from the portal we synthesise a candidate grid of
// working-hours slots for the target physio over the next few weeks
// and subtract the ones already taken by a scheduled appointment for
// that physio. This is intentionally simple (fixed daily window, no
// per-physio rota) — it surfaces the next handful of plausible times
// without inventing a whole scheduling subsystem.
export interface OpenSlot {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM:SS */
  startTime: string;
  /** HH:MM:SS */
  endTime: string;
}

export interface GenerateOpenSlotsOptions {
  /** How many open slots to return (default 10). */
  count?: number;
  /** Length of each slot in minutes (default 30). */
  slotMinutes?: number;
  /** How many calendar days ahead to scan (default 21). */
  windowDays?: number;
  /** First hour of the working day, 24h (default 9). */
  dayStartHour?: number;
  /** Last hour a slot may *start* before, 24h exclusive (default 17). */
  dayEndHour?: number;
  /** Search anchor — defaults to now. Slots strictly after this. */
  now?: Date;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function hmKey(h: number, m: number): string {
  return `${pad2(h)}:${pad2(m)}`;
}

/**
 * Generate the next `count` open appointment slots for one physio.
 *
 * A slot is "open" when no `scheduled` appointment for that physio
 * already occupies the same date + start time. Past slots and Sundays
 * (a common clinic-closed day) are skipped. The grid runs from the
 * day after `now` so a patient never lands on a same-day slot that may
 * already have passed by the time they tap.
 */
// Default clinic working window for synthesised slots. Shared by the
// open-slot generator and the single-slot admissibility check below so
// the two can never drift out of lockstep.
export const PHYSIO_DAY_START_HOUR = 9;
export const PHYSIO_DAY_END_HOUR = 17;

export interface SlotOfferabilityOptions {
  slotMinutes?: number;
  windowDays?: number;
  dayStartHour?: number;
  dayEndHour?: number;
  now?: Date;
}

/**
 * Deterministic check that a single `(date, startTime)` pair is a slot
 * the generator below would synthesise: a working day (Sundays skipped),
 * inside the working window, aligned to the slot grid, and within the
 * booking horizon. It does NOT check whether the slot is already booked
 * — callers must run their own clash query for that (the generator
 * subtracts booked slots via a DB read which this pure predicate avoids).
 *
 * Kept in lockstep with `generateOpenSlotsForPhysio` so anything the
 * server actually offers validates here, regardless of how many earlier
 * slots exist (the generator's `count` cap must never be relied on for
 * validating far-window slots — this predicate has no such limit).
 */
export function isOfferableSlot(
  date: string,
  startTime: string,
  options: SlotOfferabilityOptions = {},
): boolean {
  const slotMinutes = Math.max(5, Math.min(options.slotMinutes ?? 30, 240));
  const windowDays = Math.max(1, Math.min(options.windowDays ?? 21, 90));
  const dayStartHour = options.dayStartHour ?? PHYSIO_DAY_START_HOUR;
  const dayEndHour = options.dayEndHour ?? PHYSIO_DAY_END_HOUR;
  const now = options.now ?? new Date();

  const dt = new Date(`${date}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return false;
  if (dt.getDay() === 0) return false; // Sundays — clinic closed.

  // The grid scans from tomorrow (day 0) for `windowDays` days, so valid
  // dates fall in [tomorrow, tomorrow + windowDays - 1] inclusive.
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() + 1);
  const end = new Date(start);
  end.setDate(start.getDate() + windowDays - 1);
  const day = new Date(dt);
  day.setHours(0, 0, 0, 0);
  if (day.getTime() < start.getTime() || day.getTime() > end.getTime()) {
    return false;
  }

  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(startTime);
  if (!m) return false;
  const ss = m[3] ? Number(m[3]) : 0;
  if (ss !== 0) return false; // grid only emits HH:MM:00 boundaries.
  const mins = Number(m[1]) * 60 + Number(m[2]);
  const windowStart = dayStartHour * 60;
  const windowEnd = dayEndHour * 60;
  if (mins < windowStart) return false;
  if (mins + slotMinutes > windowEnd) return false;
  if ((mins - windowStart) % slotMinutes !== 0) return false;
  return true;
}

export async function generateOpenSlotsForPhysio(
  orgId: number,
  physioId: number,
  options: GenerateOpenSlotsOptions = {},
): Promise<OpenSlot[]> {
  const count = Math.max(1, Math.min(options.count ?? 10, 50));
  const slotMinutes = Math.max(5, Math.min(options.slotMinutes ?? 30, 240));
  const windowDays = Math.max(1, Math.min(options.windowDays ?? 21, 90));
  const dayStartHour = options.dayStartHour ?? PHYSIO_DAY_START_HOUR;
  const dayEndHour = options.dayEndHour ?? PHYSIO_DAY_END_HOUR;
  const now = options.now ?? new Date();

  // Pull the physio's already-booked scheduled slots across the
  // window so we can subtract them from the synthesised grid.
  const booked = await db.execute<{
    appointment_date: string;
    start_time: string;
  }>(sql`
    SELECT appointment_date::text AS appointment_date,
           start_time::text       AS start_time
    FROM physio_appointments
    WHERE org_id = ${orgId}
      AND physio_id = ${physioId}
      AND appointment_status = 'scheduled'
      AND appointment_date >= CURRENT_DATE
      AND appointment_date <= (CURRENT_DATE + (${windowDays} || ' days')::interval)
  `);
  const taken = new Set<string>();
  for (const row of (booked as { rows?: any[] }).rows ?? []) {
    const t = String(row.start_time ?? "");
    const hm = t.slice(0, 5); // HH:MM
    taken.add(`${row.appointment_date}|${hm}`);
  }

  const slots: OpenSlot[] = [];
  // Start scanning from tomorrow (local) so we never offer a slot in
  // the past or one that's only minutes away.
  const cursor = new Date(now);
  cursor.setHours(0, 0, 0, 0);
  cursor.setDate(cursor.getDate() + 1);

  for (let day = 0; day < windowDays && slots.length < count; day += 1) {
    const dt = new Date(cursor);
    dt.setDate(cursor.getDate() + day);
    // Skip Sundays (getDay() === 0) — clinics commonly closed.
    if (dt.getDay() === 0) continue;
    const dateStr = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;

    for (
      let mins = dayStartHour * 60;
      mins + slotMinutes <= dayEndHour * 60 && slots.length < count;
      mins += slotMinutes
    ) {
      const sh = Math.floor(mins / 60);
      const sm = mins % 60;
      const endMins = mins + slotMinutes;
      const eh = Math.floor(endMins / 60);
      const em = endMins % 60;
      const key = `${dateStr}|${hmKey(sh, sm)}`;
      if (taken.has(key)) continue;
      slots.push({
        date: dateStr,
        startTime: `${hmKey(sh, sm)}:00`,
        endTime: `${hmKey(eh, em)}:00`,
      });
    }
  }

  return slots;
}

// Test/diagnostic export so internal tooling can poke individual jobs
// (e.g. an admin "run J3 now" button) without restarting the server.
export const __scheduler = {
  runAppointmentReminders24h,
  runAppointmentReminders1h,
  runNoShowRiskScoring,
  runHepComplianceCheck,
  runReviewDueCheck,
  runReviewDigest,
  selectDueReviewsByReviewerForOrg,
  runWeeklyAnalytics,
  runStaleEpisodeSweep,
  runAppointmentConfirmReminders,
  forEachEnabledOrg,
};
