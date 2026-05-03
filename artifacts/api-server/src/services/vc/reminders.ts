/**
 * VC reminder scheduler.
 *
 * Spec §3 (Task #957) requires three pre-consult notifications:
 *   - 24h before scheduled_at  → vc_reminder_24h
 *   - 1h  before scheduled_at  → vc_reminder_1h
 *   - 15m before scheduled_at  → vc_ready_15min
 *
 * Implementation: a single ticker fires every `TICK_MINUTES` minutes
 * (default 5). On each tick we pick all `scheduled` appointments whose
 * `scheduled_at` falls inside the window
 *   [now + leadMinutes - TICK_MINUTES, now + leadMinutes + TICK_MINUTES]
 * for each rule, and call `enqueueIfNotSent` so re-running the same
 * tick (or even a tick that overlaps the prior one due to drift) is a
 * no-op — the notifications log unique-per-(appointment, type, channel)
 * check is what gives us idempotency.
 *
 * No `node-cron` dependency; we mirror `crmSchedulers.ts`'s plain
 * `setInterval` pattern so this stays consistent with the rest of the
 * server's job orchestration.
 */
import { db, patientsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  findScheduledAppointmentsInWindow,
} from "./appointments";
import { enqueueIfNotSent, VC_REMINDER_RULES } from "./notifications";
// Task #979 — drain booking-lifecycle rows after each tick. We use
// the booking-specific dispatcher (rather than the unified
// `dispatchPendingReminderNotifications` in `notifications-dispatcher.ts`)
// because it renders the patient join URL into the SMS/email/WhatsApp
// body, which is the core deliverable of Task #979. The upstream
// dispatcher remains available (and its own tests still cover it),
// but the cron call must be the join-URL-aware variant.
import { dispatchPendingBookingNotifications } from "./booking-notifications-dispatcher";

const TICK_MINUTES = Number(process.env["VC_REMINDER_TICK_MINUTES"] ?? "5");
const TICK_MS = TICK_MINUTES * 60 * 1000;

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

export interface ReminderTickResult {
  scanned: number;
  enqueued: number;
  skipped: number;
  /** Booking-notification dispatch counts (Task #979). Provider-dispatch
   *  outcomes for rows drained in this same tick. */
  dispatched?: { scanned: number; sent: number; failed: number };
}

/**
 * Run a single reminder pass. Exposed for tests + the cron timer.
 */
export async function runReminderTick(now: Date = new Date()): Promise<ReminderTickResult> {
  let scanned = 0;
  let enqueued = 0;
  let skipped = 0;

  // Maintain a tiny in-pass cache so we don't re-fetch the same patient
  // contact info for the same appointment within a single tick (a
  // single appointment may match more than one rule when the tick
  // window straddles two reminder offsets).
  const patientCache = new Map<number, { email: string | null; phone: string | null }>();

  for (const rule of VC_REMINDER_RULES) {
    const center = new Date(now.getTime() + rule.leadMinutes * 60 * 1000);
    const fromAt = new Date(center.getTime() - TICK_MS);
    const toAt = new Date(center.getTime() + TICK_MS);
    const appts = await findScheduledAppointmentsInWindow(fromAt, toAt);
    scanned += appts.length;

    for (const a of appts) {
      let pat = patientCache.get(a.patientId);
      if (!pat) {
        const [row] = await db
          .select({ email: patientsTable.email, phone: patientsTable.phone })
          .from(patientsTable)
          .where(eq(patientsTable.id, a.patientId))
          .limit(1);
        pat = { email: row?.email ?? null, phone: row?.phone ?? null };
        patientCache.set(a.patientId, pat);
      }
      const payload = {
        appointmentId: a.id,
        scheduledAt: a.scheduledAt.toISOString(),
        leadMinutes: rule.leadMinutes,
      };
      // The per-rule channel list is the spec source of truth (Task
      // #957 §3): 24h fans out to SMS + WhatsApp, 1h and 15m only to
      // WhatsApp. SMS / WhatsApp use the patient's phone; email uses
      // their email. If the contact for a channel is missing we skip
      // that single (rule, channel) combination — the others still
      // fire.
      for (const channel of rule.channels) {
        const recipient = channel === "email" ? pat.email : pat.phone;
        if (!recipient) {
          skipped += 1;
          continue;
        }
        const inserted = await enqueueIfNotSent({
          orgId: a.orgId,
          branchId: a.branchId ?? null,
          appointmentId: a.id,
          patientId: a.patientId,
          notificationType: rule.type,
          channel,
          recipient,
          payload,
        });
        if (inserted == null) skipped += 1;
        else enqueued += 1;
      }
    }
  }

  // Drain any rows we just enqueued (plus anything from the booking +
  // cancel flows that hasn't been picked up yet) so the patient
  // actually receives the message in the same tick. Failures are
  // caught so a flaky provider doesn't break the cron loop.
  let dispatched: { scanned: number; sent: number; failed: number } | undefined;
  try {
    dispatched = await dispatchPendingBookingNotifications();
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Scheduler] Booking notification dispatch failed:", e);
  }

  return { scanned, enqueued, skipped, dispatched };
}

/**
 * Start the recurring reminder timer. No-op when already started or
 * when explicitly disabled by env (used in tests).
 */
export function startVcReminderScheduler(): void {
  if (timer != null || isRunning) return;
  if (process.env["VC_REMINDER_DISABLED"] === "1") return;
  isRunning = true;
  // First tick after the interval rather than immediately at boot so
  // the API server fully drains its bootstrap queue before any cron
  // ticks fire.
  timer = setInterval(() => {
    runReminderTick().catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[VC Scheduler] Reminder tick failed:", e);
    });
  }, TICK_MS);
  // eslint-disable-next-line no-console
  console.log(`[VC Scheduler] Reminder ticker started (every ${TICK_MINUTES}m).`);
}

export function stopVcReminderScheduler(): void {
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
  isRunning = false;
}
