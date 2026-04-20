/**
 * Daily database backup scheduler (Phase 2 batch 2c).
 *
 * Strategy: a single Node `setInterval` fires every minute and triggers
 * `runDatabaseBackup()` once a day at the configured UTC hour (default 02:00).
 * A "lastTriggeredOn" date string ensures we run at most once per UTC day even
 * if the process bounces during the trigger window.
 *
 * For deployments that need true cron-style scheduling across multiple
 * replicas (e.g. when REDIS_URL is set and BullMQ is in use), this file should
 * be replaced with a BullMQ repeatable job — but a single-node setInterval is
 * sufficient for the current deployment shape.
 *
 * Disable entirely with `BACKUP_SCHEDULE_DISABLED=true`.
 */

import { runDatabaseBackup } from "./backup";

const DEFAULT_HOUR_UTC = 2;
let timer: NodeJS.Timeout | null = null;
// Last UTC date on which a backup *succeeded*. Set only after a successful run
// so a transient failure within the hour leaves the door open for a retry.
let lastSucceededOn: string | null = null;
let inFlight = false;
let lastAttemptAt = 0;
const RETRY_BACKOFF_MS = 5 * 60 * 1000; // wait 5 min between retry attempts

function todayKey(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
}

export function startBackupScheduler(): void {
  if (timer) return;
  if (process.env.BACKUP_SCHEDULE_DISABLED === "true") {
    console.log("[Backup] Scheduler disabled via BACKUP_SCHEDULE_DISABLED");
    return;
  }
  const hour = Number(process.env.BACKUP_SCHEDULE_HOUR_UTC ?? DEFAULT_HOUR_UTC);
  const safeHour = Number.isFinite(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_HOUR_UTC;

  console.log(
    `[Backup] Scheduler armed: nightly database backup at ${safeHour
      .toString()
      .padStart(2, "0")}:00 UTC (override with BACKUP_SCHEDULE_HOUR_UTC, disable with BACKUP_SCHEDULE_DISABLED=true)`
  );

  const tick = async () => {
    if (inFlight) return;
    const now = new Date();
    const key = todayKey();
    if (lastSucceededOn === key) return;

    // Eligible to run if (a) we're inside the scheduled hour, OR
    // (b) it's the day after our last success and we're past the hour
    // (catch-up after a long downtime / process restart).
    const inWindow = now.getUTCHours() === safeHour;
    const isCatchup =
      lastSucceededOn !== null &&
      lastSucceededOn !== key &&
      now.getUTCHours() > safeHour;
    if (!inWindow && !isCatchup) return;

    // Backoff between retry attempts so we don't hammer pg_dump if it keeps
    // failing within the same window.
    if (Date.now() - lastAttemptAt < RETRY_BACKOFF_MS) return;
    lastAttemptAt = Date.now();
    inFlight = true;
    try {
      const r = await runDatabaseBackup();
      if (r.success) {
        lastSucceededOn = key;
      } else {
        console.error(
          `[Backup] Scheduled run failed (will retry within window): ${r.error}`
        );
      }
    } catch (err) {
      console.error(`[Backup] Scheduled run threw:`, err);
    } finally {
      inFlight = false;
    }
  };

  // Fire every minute — cheap and gives us at-most-once-per-day inside a
  // 60-minute window without doing complex date math.
  timer = setInterval(() => { void tick(); }, 60_000);
}

export function stopBackupScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
