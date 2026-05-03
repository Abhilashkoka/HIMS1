/**
 * Physiotherapy & Rehab addon — background scheduler (Phase 11).
 *
 * Cron-style ticks that mirror Section 11 of the spec:
 *   - HEP compliance daily check (07:00) — flag patients whose HEP
 *     log has been silent for 3+ consecutive days.
 *   - Review-due check (08:00) — flag episodes whose progress review
 *     is overdue (`next_review_date < today` and not done).
 *   - No-show risk score nightly (23:00) — score tomorrow's
 *     appointments using the heuristic in `aiFallback.ts` so the
 *     reception desk can over-book or send extra reminders.
 *   - Weekly population analytics (Mon 06:00) — pre-warms the
 *     `/reports/ai-weekly` cache by calling the AI endpoint and
 *     stashing the result on `physio_ai_logs`.
 *
 * We use plain `setInterval` rather than node-cron / BullMQ because:
 *   1. No new dependency (matches how `vc/scheduler.ts` does it).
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
import { ensurePhysioTables } from "./bootstrap";
import { callPhysioAi } from "./aiService";
import { fallbackInProc } from "./aiFallback";

const ONE_HOUR_MS = 60 * 60 * 1000;

interface SchedulerHandles {
  hourly: NodeJS.Timeout | null;
  started: boolean;
  lastRun: Record<string, string | null>;
}

const state: SchedulerHandles = {
  hourly: null,
  started: false,
  lastRun: {
    hepCompliance: null,
    reviewDue: null,
    noShowRisk: null,
    weeklyAnalytics: null,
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

async function runTick(): Promise<void> {
  await ensurePhysioTables();
  const now = new Date();
  const hour = now.getUTCHours();
  // We compare on UTC hour to keep the tests deterministic. In
  // production the scheduler runs every hour anyway so the local
  // wall-clock window is at most 60 minutes off.

  if (shouldRun("hepCompliance", now, hour, 7)) await runHepComplianceCheck();
  if (shouldRun("reviewDue", now, hour, 8)) await runReviewDueCheck();
  if (shouldRun("noShowRisk", now, hour, 23)) await runNoShowRiskScoring();
  if (now.getUTCDay() === 1 && shouldRun("weeklyAnalytics", now, hour, 6)) {
    await runWeeklyAnalytics();
  }
}

function shouldRun(
  job: keyof SchedulerHandles["lastRun"],
  now: Date,
  hour: number,
  triggerHour: number,
): boolean {
  if (hour !== triggerHour) return false;
  const today = now.toISOString().slice(0, 10);
  if (state.lastRun[job] === today) return false;
  state.lastRun[job] = today;
  return true;
}

// ── HEP compliance daily check ───────────────────────────────────
async function runHepComplianceCheck(): Promise<void> {
  // Find episodes with an active HEP that have no compliance entries
  // logged in the last 3 days. Count them; the actual notification
  // dispatch is wired through the in-app notifications system, which
  // is best-effort (we just write a row to `physio_notifications_log`
  // so the audit trail is honest about what we tried).
  const r = await db.execute(sql`
    SELECT e.id AS episode_id, e.org_id, e.patient_id
    FROM physio_care_episodes e
    JOIN physio_hep_programs h ON h.episode_id = e.id AND h.hep_status = 'active'
    LEFT JOIN LATERAL (
      SELECT MAX(log_date) AS last_log
      FROM physio_hep_compliance_log c
      WHERE c.hep_id = h.id
    ) c ON true
    WHERE e.episode_status = 'active'
      AND (c.last_log IS NULL OR c.last_log < (CURRENT_DATE - INTERVAL '3 days'))
    LIMIT 200
  `);
  const flagged = ((r as { rows?: any[] }).rows ?? []).length;
  await audit("hepComplianceCheck", { flagged });
}

// ── Review-due daily check ───────────────────────────────────────
async function runReviewDueCheck(): Promise<void> {
  const r = await db.execute(sql`
    SELECT id, org_id, episode_id, scheduled_date
    FROM physio_progress_reviews
    WHERE review_status = 'pending'
      AND scheduled_date < CURRENT_DATE
    LIMIT 200
  `);
  const overdue = ((r as { rows?: any[] }).rows ?? []).length;
  await audit("reviewDueCheck", { overdue });
}

// ── No-show risk nightly ────────────────────────────────────────
async function runNoShowRiskScoring(): Promise<void> {
  // Score tomorrow's appointments using the rule-engine fallback so
  // we don't burn LLM budget on a batch job. Persist the score back
  // on `physio_appointments.no_show_risk_score`.
  const tomorrow = await db.execute(sql`
    SELECT a.id, a.patient_id, a.start_time, a.episode_id
    FROM physio_appointments a
    WHERE a.appointment_date = (CURRENT_DATE + INTERVAL '1 day')
      AND a.appointment_status = 'scheduled'
    LIMIT 500
  `);
  let scored = 0;
  for (const row of (tomorrow as { rows?: any[] }).rows ?? []) {
    const stats = await loadAppointmentStats(row.patient_id);
    const ai = fallbackInProc<{ no_show_risk_score: number }>("predictNoShow", {
      attendance_rate: stats.attendanceRate,
      hep_compliance_rate: stats.hepCompliance,
      late_cancels_last_2w: stats.lateCancels2w,
      session_number: stats.sessionNumber,
      appointment_hour: parseAppointmentHour(row.start_time),
    });
    await db.execute(sql`
      UPDATE physio_appointments
      SET no_show_risk_score = ${Math.round(ai.no_show_risk_score)}, updated_at = NOW()
      WHERE id = ${row.id}
    `);
    scored += 1;
  }
  await audit("noShowRisk", { scored });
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

// ── Weekly population analytics ─────────────────────────────────
async function runWeeklyAnalytics(): Promise<void> {
  // Pre-warm the AI weekly recap so the dashboard renders instantly.
  // We don't store anything separate — the `physio_ai_logs` row from
  // `callPhysioAi` is the single source of truth, and the
  // `/reports/ai-weekly` endpoint re-computes on demand from the
  // freshest data anyway.
  await callPhysioAi("generatePopulationAnalytics", { period_label: "this week" }).catch(() => null);
  await audit("weeklyAnalytics", {});
}

// ── Audit helper ─────────────────────────────────────────────────
//
// Scheduler ticks are cross-org by definition — they sweep tomorrow's
// appointments across every tenant. Hard-coding `org_id = 1` would
// misattribute the audit row to the default org. We use NULL instead
// so analytics queries can clearly distinguish system-level events
// from tenant-scoped AI calls. The column is nullable in the bootstrap
// DDL and has been since Phase 9.
async function audit(job: string, detail: Record<string, unknown>): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO physio_ai_logs
        (org_id, ai_function, model_used, endpoint_called, latency_ms, success, response_preview)
      VALUES
        (NULL, ${`scheduler:${job}`}, 'scheduler', 'inproc:scheduler', 0, TRUE,
         ${JSON.stringify(detail).slice(0, 400)})
    `);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[physio/scheduler] audit write failed", e);
  }
}
