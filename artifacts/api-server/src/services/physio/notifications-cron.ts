/**
 * Physio notifications scheduler (Task #1105).
 *
 * Physio notification rows are queued by `recordPhysioNotification` and
 * drained by `dispatchPendingPhysioNotifications`, but until now that
 * drain only ran when something actively triggered it (the manual
 * "Run dispatch" admin action, a job-worker pickup, or another
 * notification being recorded). That left queued SMS / WhatsApp / email
 * rows sitting until the next incidental trigger.
 *
 * This scheduler mirrors the VC dispatcher cadence (`reminders.ts` /
 * `subscription-cron.ts`): a single-process `setInterval` ticker that
 * calls `dispatchPendingPhysioNotifications` every ~30–60s so a queued
 * message goes out within a minute even when nothing else is happening.
 *
 * `dispatchPendingPhysioNotifications` already reclaims rows stuck in
 * `sending` older than the reclaim window at the start of each batch,
 * so stuck rows are picked back up automatically on the next tick.
 *
 * No `node-cron` dependency; we use the same plain `setInterval` pattern
 * the rest of the server's job orchestration uses.
 */
import { dispatchPendingPhysioNotifications } from "./notifications-dispatcher";

const TICK_SECONDS = Number(process.env["PHYSIO_NOTIF_CRON_SECONDS"] ?? "30");
const TICK_MS = Math.max(1, TICK_SECONDS) * 1000;

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

/**
 * Run a single drain pass across all orgs. Exposed for tests + the
 * cron timer. Stuck `sending` rows older than the reclaim window are
 * flipped back to `queued` inside `dispatchPendingPhysioNotifications`
 * before the queued rows are claimed.
 */
export async function runPhysioNotificationTick() {
  return dispatchPendingPhysioNotifications();
}

/**
 * Start the recurring physio-notification drain timer. No-op when
 * already started or when explicitly disabled by env (used in tests).
 */
export function startPhysioNotificationScheduler(): void {
  if (timer != null || isRunning) return;
  if (process.env["PHYSIO_NOTIF_CRON_DISABLED"] === "1") return;
  isRunning = true;
  // First tick after the interval rather than immediately at boot so
  // the API server fully drains its bootstrap queue before any cron
  // ticks fire.
  timer = setInterval(() => {
    runPhysioNotificationTick().catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[Physio Notif Cron] tick failed:", e);
    });
  }, TICK_MS);
  // eslint-disable-next-line no-console
  console.log(
    `[Physio Notif Cron] Notification dispatcher started (every ${TICK_SECONDS}s).`,
  );
}

export function stopPhysioNotificationScheduler(): void {
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
  isRunning = false;
}
