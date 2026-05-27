import { logger } from "../../lib/logger";
import { sweepExpiredUndoEntries } from "./default-view";
import {
  sweepExpiredSavedViewUndoEntries,
  sweepExpiredUnhideUndoEntries,
} from "./saved-views";

/**
 * Task #675 — single shared janitor that periodically deletes expired
 * rows from BOTH undo-staging tables on the WebhookSubscriptions page:
 *
 *   - `webhook_default_view_undo_staging`         (default-view.ts)
 *   - `webhook_shared_view_unhide_undo_staging`   (saved-views.ts)
 *   - `webhook_saved_view_undo_staging`           (saved-views.ts, Task #683)
 *
 * Both tables are opportunistically swept inside their respective write
 * paths, but a dormant org that stops issuing those writes would leave
 * its expired rows in place indefinitely. Centralising the periodic
 * sweep here means every undo-token table on this page shares one
 * cadence + one structured log line per tick, instead of a fan-out of
 * independent timers each with their own logging shape.
 *
 * Cadence defaults to 60s — fast enough that the largest staging row
 * lives at most one tick past its `expires_at` (the windows themselves
 * are 12-15s, so the tail is bounded), and matches the original
 * default-view sweeper's cadence so the existing
 * `getDefaultViewUndoSweepStats` admin UI ("ran X ago" + stall warning,
 * Task #593) keeps reporting the right interval. Override via
 * `WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS` for tests or local
 * tweaking.
 */
export const DEFAULT_UNDO_STAGING_JANITOR_INTERVAL_MS = 60 * 1000;

export interface UndoStagingJanitorTickResult {
  defaultViewCleared: number;
  defaultViewSuccess: boolean;
  defaultViewError: string | null;
  unhideCleared: number;
  unhideSuccess: boolean;
  unhideError: string | null;
  savedViewCleared: number;
  savedViewSuccess: boolean;
  savedViewError: string | null;
  durationMs: number;
}

/**
 * Run one janitor tick: sweep both staging tables, capturing each
 * outcome independently so a failure on one table doesn't suppress the
 * other and the per-tick log carries the full picture. Returns the
 * combined result for the caller (the periodic scheduler) to log
 * and/or surface.
 *
 * Each underlying sweep helper is awaited via `Promise.allSettled` so
 * a thrown DELETE on one table never short-circuits the other — the
 * janitor's contract is "make best-effort progress on every table on
 * every tick", not "abort on the first failure".
 */
export async function runUndoStagingJanitorTick(): Promise<UndoStagingJanitorTickResult> {
  const startedAt = Date.now();
  const [defaultViewRes, unhideRes, savedViewRes] = await Promise.allSettled([
    sweepExpiredUndoEntries(),
    sweepExpiredUnhideUndoEntries(),
    sweepExpiredSavedViewUndoEntries(),
  ]);
  const durationMs = Date.now() - startedAt;

  const defaultViewSuccess = defaultViewRes.status === "fulfilled";
  const defaultViewCleared = defaultViewSuccess ? defaultViewRes.value : 0;
  const defaultViewError = defaultViewSuccess
    ? null
    : truncateError(defaultViewRes.reason);

  const unhideSuccess = unhideRes.status === "fulfilled";
  const unhideCleared = unhideSuccess ? unhideRes.value : 0;
  const unhideError = unhideSuccess ? null : truncateError(unhideRes.reason);

  const savedViewSuccess = savedViewRes.status === "fulfilled";
  const savedViewCleared = savedViewSuccess ? savedViewRes.value : 0;
  const savedViewError = savedViewSuccess
    ? null
    : truncateError(savedViewRes.reason);

  return {
    defaultViewCleared,
    defaultViewSuccess,
    defaultViewError,
    unhideCleared,
    unhideSuccess,
    unhideError,
    savedViewCleared,
    savedViewSuccess,
    savedViewError,
    durationMs,
  };
}

function truncateError(reason: unknown): string {
  const msg = reason instanceof Error ? reason.message : String(reason);
  return msg.length > 500 ? msg.slice(0, 500) + "…" : msg;
}

let janitorTimer: NodeJS.Timeout | null = null;

/**
 * Arm the periodic janitor. Idempotent — a second call while already
 * running is a no-op so a double-call from boot doesn't double-schedule.
 * The timer is `unref`'d so a graceful shutdown isn't blocked waiting
 * for the next tick. Errors thrown by the sweep helpers are captured
 * inside `runUndoStagingJanitorTick` (via `Promise.allSettled`) and
 * surfaced on the structured per-tick log instead of being re-thrown,
 * so a transient DB hiccup on either table never kills the timer or
 * surfaces as an unhandled rejection.
 */
export function startUndoStagingJanitor(intervalMs?: number): void {
  if (janitorTimer) return;
  const envIv = Number(process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"]);
  const iv = intervalMs ?? (Number.isFinite(envIv) && envIv > 0
    ? Math.floor(envIv)
    : DEFAULT_UNDO_STAGING_JANITOR_INTERVAL_MS);
  janitorTimer = setInterval(() => {
    void runUndoStagingJanitorTick()
      .then((result) => {
        // Log every tick — including zero-delete successful runs — so
        // an operator can confirm the janitor is alive on a quiet org
        // (and so a stall is visible as "no log line in N intervals").
        // Structured fields rather than a formatted string so log
        // pipelines can aggregate per-table counts and durations
        // without regex-parsing the message. Failed ticks (one or
        // both tables threw) are logged at WARN so log-based alerting
        // can route them differently from the steady noise of healthy
        // ticks while keeping the same field shape for dashboards.
        const fields = {
          intervalMs: iv,
          durationMs: result.durationMs,
          defaultViewCleared: result.defaultViewCleared,
          defaultViewSuccess: result.defaultViewSuccess,
          defaultViewError: result.defaultViewError,
          unhideCleared: result.unhideCleared,
          unhideSuccess: result.unhideSuccess,
          unhideError: result.unhideError,
          savedViewCleared: result.savedViewCleared,
          savedViewSuccess: result.savedViewSuccess,
          savedViewError: result.savedViewError,
        };
        const anyFailure =
          !result.defaultViewSuccess ||
          !result.unhideSuccess ||
          !result.savedViewSuccess;
        if (anyFailure) {
          logger.warn(fields, "[PublicAPI] undo staging janitor tick");
        } else {
          logger.info(fields, "[PublicAPI] undo staging janitor tick");
        }
      })
      .catch((e) => {
        // Defence-in-depth: runUndoStagingJanitorTick swallows per-table
        // failures via Promise.allSettled so this catch only fires for a
        // truly unexpected error in the janitor itself (e.g. logger
        // misconfiguration). Log it so the timer keeps ticking.
        logger.error({ err: e }, "[PublicAPI] undo staging janitor error");
      });
  }, iv);
  if (typeof janitorTimer.unref === "function") janitorTimer.unref();
  logger.info(
    { intervalMs: iv },
    "[PublicAPI] undo staging janitor armed",
  );
}

export function stopUndoStagingJanitor(): void {
  if (janitorTimer) {
    clearInterval(janitorTimer);
    janitorTimer = null;
  }
}
