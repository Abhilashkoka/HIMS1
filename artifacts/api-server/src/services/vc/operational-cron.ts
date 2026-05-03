/**
 * VC operational AI cron jobs.
 *
 * One ticker drives three jobs:
 *   1. Nightly no-show prediction (heuristic + AI). Re-runs every
 *      tick; idempotent because we only update rows whose
 *      `no_show_probability` is null or older than 23h. High-risk
 *      bookings (>= 0.70) trigger one extra WhatsApp reminder via
 *      `enqueueIfNotSent` so re-running never sends duplicates.
 *   2. Weekly slot optimiser (Sunday 00:00–01:00 UTC). One row per
 *      doctor per ISO week, persisting the top 3 AI suggestions. The
 *      unique (doctor_id, week_starts_on) index makes repeats no-ops.
 *   3. Pre-brief cache purge (every tick).
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { vcAiService } from "./ai-service";
import { enqueueIfNotSent } from "./notifications";

const TICK_MINUTES = Number(process.env["VC_OPS_CRON_MINUTES"] ?? "60");
const TICK_MS = Math.max(1, TICK_MINUTES) * 60 * 1000;
const HIGH_RISK_THRESHOLD = 0.70;

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

interface ApptRow {
  id: number;
  org_id: number;
  branch_id: number | null;
  patient_id: number;
  doctor_id: number;
  scheduled_at: string;
  created_at: string;
  status: string;
  subscription_covered: boolean;
}

/**
 * Heuristic no-show probability per spec:
 *   base=30, +past_no_show*15, +(lead>168h?10:0),
 *   +(first_consult?10:-10), +(subscription_covered?-15:0); clamp 0..100.
 * Stored as 0..1 in `vc_appointments.no_show_probability`.
 */
export function computeNoShowHeuristic(args: {
  pastNoShowCount: number;
  bookingLeadHours: number;
  isFirstConsult: boolean;
  subscriptionCovered: boolean;
}): number {
  let p = 30;
  p += args.pastNoShowCount * 15;
  if (args.bookingLeadHours > 168) p += 10;
  p += args.isFirstConsult ? 10 : -10;
  if (args.subscriptionCovered) p -= 15;
  if (p < 0) p = 0;
  if (p > 100) p = 100;
  return Math.round(p) / 100;
}

/**
 * Sweep upcoming appointments in the next 36h. Updates rows whose
 * `no_show_probability` is stale (null or >23h old) and enqueues an
 * extra WhatsApp reminder for high-risk bookings (>= 0.70) — one
 * reminder ever per (appointment, type, channel) thanks to
 * `enqueueIfNotSent`'s ON CONFLICT DO NOTHING.
 */
export async function runNoShowSweep(now: Date = new Date()): Promise<{ scanned: number; scored: number; flagged: number; remindersQueued: number }> {
  const horizonStart = now.toISOString();
  const horizonEnd = new Date(now.getTime() + 36 * 60 * 60 * 1000).toISOString();
  const r = await db.execute(sql`
    SELECT id, org_id, branch_id, patient_id, doctor_id,
           scheduled_at, created_at, status,
           subscription_covered
      FROM vc_appointments
     WHERE status IN ('scheduled','checked_in')
       AND scheduled_at >= ${horizonStart}::timestamptz
       AND scheduled_at <  ${horizonEnd}::timestamptz
       AND (no_show_probability IS NULL
            OR updated_at < NOW() - INTERVAL '23 hours')
     LIMIT 500
  `);
  const rows = (r as unknown as { rows: ApptRow[] }).rows;
  let scored = 0;
  let flagged = 0;
  let remindersQueued = 0;
  for (const row of rows) {
    try {
      const stats = await db.execute<{ total: number; no_shows: number }>(sql`
        SELECT COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE status='no_show')::int AS no_shows
          FROM vc_appointments
         WHERE patient_id = ${row.patient_id}
           AND id <> ${row.id}
           AND scheduled_at < NOW()
      `);
      const stat = stats.rows[0] ?? { total: 0, no_shows: 0 };
      const sched = new Date(row.scheduled_at);
      const created = new Date(row.created_at);
      const leadHours = Math.max(0, (sched.getTime() - created.getTime()) / 3600000);
      let probability = computeNoShowHeuristic({
        pastNoShowCount: Number(stat.no_shows ?? 0),
        bookingLeadHours: leadHours,
        isFirstConsult: Number(stat.total ?? 0) === 0,
        subscriptionCovered: Boolean(row.subscription_covered),
      });

      // Optional AI refinement; tolerate failure.
      try {
        const ai = await vcAiService.predictNoShow(
          {
            patientStats: {
              totalAppointments: Number(stat.total ?? 0),
              noShows: Number(stat.no_shows ?? 0),
              lateCancels: 0,
            },
            appointmentMeta: {
              dayOfWeek: sched.getUTCDay(),
              hour: sched.getUTCHours(),
              daysAhead: Math.max(0, Math.round((sched.getTime() - now.getTime()) / 86400000)),
            },
          },
          {
            orgId: row.org_id,
            branchId: row.branch_id ?? null,
            appointmentId: row.id,
            patientId: row.patient_id,
            doctorId: row.doctor_id,
          },
        );
        if (ai.success && ai.data?.no_show_probability != null) {
          probability = Math.min(1, Math.max(0,
            probability * 0.6 + Number(ai.data.no_show_probability) * 0.4));
        }
      } catch {
        // AI refinement failed — heuristic-only persist.
      }

      await db.execute(sql`
        UPDATE vc_appointments
           SET no_show_probability = ${probability.toFixed(3)},
               updated_at = NOW()
         WHERE id = ${row.id}
      `);
      scored += 1;

      if (probability >= HIGH_RISK_THRESHOLD) {
        flagged += 1;
        // Fire one extra WhatsApp confirmation reminder under a
        // distinct notification type so the unique
        // (appointment, type, channel) index never lets the standard
        // 24h reminder swallow it. Re-running the sweep is still a
        // no-op on retry thanks to that same index.
        try {
          const pat = await db.execute<{ phone: string | null }>(sql`
            SELECT phone FROM patients WHERE id = ${row.patient_id} LIMIT 1
          `);
          const phone = pat.rows[0]?.phone ?? null;
          if (phone) {
            const queued = await enqueueIfNotSent({
              orgId: row.org_id,
              branchId: row.branch_id ?? null,
              appointmentId: row.id,
              patientId: row.patient_id,
              notificationType: "vc_high_risk_confirm",
              channel: "whatsapp",
              recipient: phone,
              templateKey: "vc_high_risk_confirm",
              payload: {
                appointmentId: row.id,
                scheduledAt: row.scheduled_at,
                noShowProbability: probability,
              },
            });
            if (queued != null) remindersQueued += 1;
          }
        } catch {
          // reminder enqueue failed — continue sweep.
        }
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Ops Cron] no-show sweep failed for appt:", row.id, e);
    }
  }
  return { scanned: rows.length, scored, flagged, remindersQueued };
}

/**
 * Returns the Sunday 00:00 UTC at or before `now`.
 */
function isoWeekStart(now: Date): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dow = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - dow);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * Slot optimiser sweep — once per doctor per week. Aggregates the
 * last 4 weeks of session stats and writes the top 3 AI
 * recommendations.
 */
export async function runSlotOptimiser(now: Date = new Date()): Promise<{ doctors: number; written: number }> {
  const force = process.env["VC_SLOT_OPTIMISER_FORCE"] === "1";
  if (!force && now.getUTCDay() !== 0) return { doctors: 0, written: 0 };

  const week = isoWeekStart(now);
  const weekIso = week.toISOString().slice(0, 10);
  const since = new Date(week.getTime() - 28 * 86400000).toISOString();

  // NOTE: vc_sessions has no doctor_id column — the doctor lives on
  // vc_appointments. vc_slots stores the slot start as `start_at`
  // (singular). Both bugs were called out in code review.
  const r = await db.execute(sql`
    SELECT a.doctor_id,
           a.org_id,
           a.branch_id,
           COUNT(*)::int AS total_sessions,
           COALESCE(AVG(s.duration_secs)/60.0, 0)::float AS avg_duration_min,
           COALESCE(AVG(CASE WHEN a.status='no_show' THEN 1.0 ELSE 0.0 END), 0)::float AS no_show_rate,
           COALESCE(AVG(f.doctor_rating), 0)::float AS avg_feedback
      FROM vc_sessions s
      JOIN vc_appointments a ON a.id = s.appointment_id
      LEFT JOIN vc_feedback f ON f.appointment_id = a.id
     WHERE s.created_at >= ${since}::timestamptz
       AND s.status = 'completed'
     GROUP BY a.doctor_id, a.org_id, a.branch_id
     HAVING COUNT(*) >= 5
  `);
  const rows = (r as unknown as { rows: Array<{
    doctor_id: number; org_id: number; branch_id: number | null;
    total_sessions: number; avg_duration_min: number;
    no_show_rate: number; avg_feedback: number;
  }> }).rows;

  let written = 0;
  for (const row of rows) {
    try {
      const sched = await db.execute(sql`
        SELECT TO_CHAR(start_at, 'dy') AS day, COUNT(*)::int AS slots
          FROM vc_slots
         WHERE doctor_id = ${row.doctor_id}
           AND start_at >= ${since}::timestamptz
         GROUP BY TO_CHAR(start_at, 'dy')
      `);
      const currentSchedule = (sched as unknown as { rows: Array<{ day: string; slots: number }> }).rows;
      const ai = await vcAiService.optimiseSlotSchedule(
        {
          doctorId: row.doctor_id,
          last30dStats: {
            totalSessions: row.total_sessions,
            avgDurationMin: Number(row.avg_duration_min ?? 0),
            noShowRate: Number(row.no_show_rate ?? 0),
            avgFeedback: Number(row.avg_feedback ?? 0),
          },
          currentSchedule: currentSchedule.map((s) => ({ day: String(s.day).trim(), slots: Number(s.slots) })),
        },
        {
          orgId: row.org_id,
          branchId: row.branch_id ?? null,
          doctorId: row.doctor_id,
        },
      );
      if (!ai.success || !ai.data) continue;
      const all = Array.isArray(ai.data.suggestions) ? ai.data.suggestions : [];
      // Spec: keep at most 3 recommendations per doctor per week.
      const top3 = all.slice(0, 3);
      if (top3.length === 0) continue;
      const expectedPct = ai.data.expected_load_change_pct ?? 0;
      const summary = ai.data.summary ?? "";
      await db.execute(sql`
        INSERT INTO vc_slot_recommendations
          (org_id, branch_id, doctor_id, week_starts_on,
           suggestions, expected_load_change_pct, summary, status)
        VALUES
          (${row.org_id}, ${row.branch_id ?? null}, ${row.doctor_id},
           ${weekIso}::date,
           ${JSON.stringify(top3)}::jsonb,
           ${expectedPct}, ${summary}, 'pending')
        ON CONFLICT (doctor_id, week_starts_on) DO NOTHING
      `);
      written += 1;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Ops Cron] slot optimiser failed for doctor:", row.doctor_id, e);
    }
  }
  return { doctors: rows.length, written };
}

export async function runPrebriefCachePurge(): Promise<{ deleted: number }> {
  const r = await db.execute(sql`
    DELETE FROM vc_ai_prebrief_cache WHERE expires_at < NOW() RETURNING id
  `);
  return { deleted: (r as unknown as { rows: unknown[] }).rows.length };
}

export async function runVcOperationalTick(now: Date = new Date()) {
  const out: Record<string, unknown> = {};
  try { out.noShow = await runNoShowSweep(now); } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Ops Cron] no-show tick failed:", e);
  }
  try { out.slot = await runSlotOptimiser(now); } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Ops Cron] slot tick failed:", e);
  }
  try { out.prebriefPurge = await runPrebriefCachePurge(); } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Ops Cron] prebrief-purge failed:", e);
  }
  return out;
}

export function startVcOperationalScheduler(): void {
  if (timer != null || isRunning) return;
  if (process.env["VC_OPS_CRON_DISABLED"] === "1") return;
  isRunning = true;
  timer = setInterval(() => {
    runVcOperationalTick().catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[VC Ops Cron] tick failed:", e);
    });
  }, TICK_MS);
  // eslint-disable-next-line no-console
  console.log(`[VC Ops Cron] Operational cron started (every ${TICK_MINUTES}m).`);
}

export function stopVcOperationalScheduler(): void {
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
  isRunning = false;
}
