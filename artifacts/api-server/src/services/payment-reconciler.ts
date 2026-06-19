/**
 * Periodic payment reconciler.
 *
 * The patient-facing checkout flow already self-heals when the browser
 * is open: `pollPaymentIntent` polls for 90s and then calls
 * `POST /api/payments/intents/:id/reconcile` if it never saw a terminal
 * status. That covers the common case. This worker handles the
 * uncovered cases:
 *
 *   - The user closed the browser tab before the poll finished.
 *   - The browser-redirect handoff was lost entirely (PayU/PhonePe
 *     occasionally drop the surl/redirectUrl callback on flaky networks).
 *   - The webhook never arrived AND the user never saw a status page.
 *
 * Strategy: every minute, scan `payment_intents` for rows that have been
 * sitting in a non-terminal state for longer than 10 minutes, and
 * reconcile each one. The 10-minute floor is well clear of the 90s
 * client-side window, so we never race the patient's own browser; and
 * it's well inside the typical bank-side timeout (~30 min for PayU UPI,
 * ~20 min for PhonePe), so we still catch the gateway while it
 * remembers the order.
 *
 * Concurrency: a single Node setInterval (matching backup-scheduler.ts).
 * For multi-replica deployments this should become a BullMQ repeatable
 * job, but the current deployment shape is single-node.
 *
 * Disable with `PAYMENT_RECONCILER_DISABLED=true`.
 */

import { and, inArray, lt } from "drizzle-orm";
import { db, paymentIntentsTable } from "@workspace/db";
import { logger } from "../lib/logger";
import { expireStaleIntents, reconcileIntent } from "./payments/service";

/**
 * Statuses we'll attempt to reconcile. Mirrors NON_RECONCILABLE_STATUSES
 * in `payments/service.ts` (inverted): anything not in that "terminal"
 * set is fair game.
 *
 *   - `created`         — adapter accepted the order but the user never
 *                         opened the checkout, OR the adapter responded
 *                         and we never moved to requires_action.
 *   - `requires_action` — most common: hosted checkout opened, user
 *                         either completed or abandoned, no webhook.
 *   - `processing`      — gateway accepted the auth but capture is
 *                         pending.
 */
const RECONCILABLE_STATUSES = ["created", "requires_action", "processing"] as const;

const STUCK_AFTER_MS = 10 * 60 * 1000;       // 10 min
const TICK_INTERVAL_MS = 60 * 1000;          // 1 min
const MAX_PER_TICK = 25;                     // cap to bound gateway load
const PER_INTENT_BACKOFF_MS = 2 * 60 * 1000; // wait 2 min before retrying same id after a failure

let timer: NodeJS.Timeout | null = null;
let inFlight = false;
// intentId -> earliest-next-attempt-at timestamp. In-memory only (the
// process is short-lived and this is just a politeness throttle so we
// don't hammer a misbehaving gateway with the same id every minute).
const backoff = new Map<number, number>();

/**
 * Last reconcile attempt info per intent id, in-memory only. Used by the
 * admin "Payments → Pending" view to surface what the worker has been
 * doing for each stuck intent without persisting an extra audit table.
 *
 *   - `at`        — wall clock of the most recent attempt
 *   - `outcome`   — terminal-or-not result returned by `reconcileIntent`,
 *                   or `"error"` if the call threw before returning
 *   - `message`   — human-readable detail (gateway message or thrown
 *                   error string), helpful for "why is it still stuck?"
 *   - `nextAttemptAt` — mirrors the backoff map; `null` when the row is
 *                   eligible to be picked up on the next tick.
 */
export interface ReconcilerAttempt {
  at: number;
  outcome: "succeeded" | "failed" | "pending" | "unsupported" | "already_terminal" | "unknown" | "error";
  message: string | null;
  nextAttemptAt: number | null;
}
const lastAttempts = new Map<number, ReconcilerAttempt>();

/**
 * Read-only snapshot of the in-memory reconciler state for a given set of
 * intent ids. Returned shape is plain JSON so it can be embedded directly
 * in an HTTP response. Intent ids with no recorded attempt are omitted —
 * the caller renders those as "no attempts yet".
 */
export function getReconcilerState(intentIds: number[]): Record<number, ReconcilerAttempt> {
  const out: Record<number, ReconcilerAttempt> = {};
  for (const id of intentIds) {
    const a = lastAttempts.get(id);
    if (a) {
      // Refresh nextAttemptAt from the live backoff map so it doesn't
      // drift from the throttle that actually controls scheduling.
      out[id] = { ...a, nextAttemptAt: backoff.get(id) ?? null };
    } else {
      const next = backoff.get(id);
      if (next != null) {
        out[id] = { at: 0, outcome: "unknown", message: null, nextAttemptAt: next };
      }
    }
  }
  return out;
}

async function tick(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    // First, retire intents whose gateway order has lapsed (past their
    // stamped expiresAt). This runs before the reconcile scan so expired
    // rows drop out of the stuck set below — no point pinging the gateway
    // about an order it has already forgotten — and the idempotent-reuse
    // query stops handing dead orders back to the client.
    try {
      const { expired } = await expireStaleIntents();
      if (expired > 0) {
        logger.info({ expired }, "[PaymentReconciler] expired stale intents");
      }
    } catch (err) {
      logger.warn({ err }, "[PaymentReconciler] expireStaleIntents threw");
    }

    const cutoff = new Date(Date.now() - STUCK_AFTER_MS);
    // Filter on `updatedAt` so a recent webhook that moved
    // processing → requires_action (or vice versa) restarts the
    // 10-minute clock and we don't pile reconciles on top of in-progress
    // state changes. The schema marks `updatedAt` as
    // `.notNull().defaultNow().$onUpdate(...)` (see lib/db/src/schema/payments.ts),
    // so every row — including freshly inserted ones — has a value, no
    // createdAt fallback is needed.
    const stuck = await db
      .select({
        id: paymentIntentsTable.id,
        status: paymentIntentsTable.status,
        gateway: paymentIntentsTable.gateway,
      })
      .from(paymentIntentsTable)
      .where(
        and(
          inArray(paymentIntentsTable.status, RECONCILABLE_STATUSES as unknown as string[]),
          lt(paymentIntentsTable.updatedAt, cutoff),
        ),
      )
      .limit(MAX_PER_TICK);

    if (stuck.length === 0) return;

    const now = Date.now();
    let attempted = 0;
    let succeededCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    let unsupportedCount = 0;
    let skippedBackoffCount = 0;
    let errorCount = 0;

    for (const row of stuck) {
      const next = backoff.get(row.id);
      if (next != null && now < next) {
        skippedBackoffCount++;
        continue;
      }
      attempted++;
      try {
        const r = await reconcileIntent({ intentId: row.id });
        switch (r.outcome) {
          case "succeeded": succeededCount++; break;
          case "failed":    failedCount++; break;
          case "pending":   pendingCount++; break;
          case "unsupported": unsupportedCount++; break;
          // already_terminal/unknown fold into "no progress" — apply
          // backoff so we don't burn a slot on the same row each tick.
          default: break;
        }
        const nextAt = (r.outcome === "pending" || r.outcome === "unknown")
          ? now + PER_INTENT_BACKOFF_MS
          : null;
        if (nextAt != null) backoff.set(row.id, nextAt);
        else backoff.delete(row.id);
        lastAttempts.set(row.id, {
          at: now,
          outcome: r.outcome,
          message: r.message ?? null,
          nextAttemptAt: nextAt,
        });
      } catch (err: unknown) {
        errorCount++;
        const nextAt = now + PER_INTENT_BACKOFF_MS;
        backoff.set(row.id, nextAt);
        lastAttempts.set(row.id, {
          at: now,
          outcome: "error",
          message: err instanceof Error ? err.message : String(err),
          nextAttemptAt: nextAt,
        });
        logger.warn(
          { err, intentId: row.id, gateway: row.gateway, status: row.status },
          "[PaymentReconciler] intent reconcile threw",
        );
      }
    }

    logger.info(
      {
        candidates: stuck.length,
        attempted,
        succeeded: succeededCount,
        failed: failedCount,
        stillPending: pendingCount,
        unsupported: unsupportedCount,
        skippedBackoff: skippedBackoffCount,
        errors: errorCount,
      },
      "[PaymentReconciler] tick complete",
    );

    // Trim stale backoff entries occasionally so the map can't grow
    // forever on a long-lived process. Anything whose next-attempt time
    // is more than an hour in the past is irrelevant.
    if (backoff.size > 1000) {
      const stale = now - 60 * 60 * 1000;
      for (const [id, ts] of backoff) {
        if (ts < stale) backoff.delete(id);
      }
    }
    if (lastAttempts.size > 1000) {
      const stale = now - 60 * 60 * 1000;
      for (const [id, a] of lastAttempts) {
        if (a.at < stale) lastAttempts.delete(id);
      }
    }
  } catch (err) {
    logger.error({ err }, "[PaymentReconciler] tick threw");
  } finally {
    inFlight = false;
  }
}

export function startPaymentReconciler(): void {
  if (timer) return;
  if (process.env.PAYMENT_RECONCILER_DISABLED === "true") {
    logger.info("[PaymentReconciler] Disabled via PAYMENT_RECONCILER_DISABLED");
    return;
  }
  logger.info(
    {
      intervalMs: TICK_INTERVAL_MS,
      stuckAfterMs: STUCK_AFTER_MS,
      maxPerTick: MAX_PER_TICK,
    },
    "[PaymentReconciler] Armed",
  );
  // Fire on a short delay so we don't pile onto cold-start traffic;
  // then every minute thereafter.
  timer = setInterval(() => { void tick(); }, TICK_INTERVAL_MS);
  // Delay first tick by 30s so request-warmup work finishes first.
  setTimeout(() => { void tick(); }, 30_000).unref?.();
}

export function stopPaymentReconciler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/**
 * Test/internal hook — runs one tick synchronously and returns. Not used
 * by the scheduler itself, but handy for unit tests and the admin
 * "Reconcile now" button if one is ever added.
 */
export async function runReconcilerOnce(): Promise<void> {
  await tick();
}
