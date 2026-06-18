import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { bootstrapWebhooks } from "./public-api/webhooks";

/**
 * Idempotent one-off backfill for `webhook_deliveries.signed_at_ts`.
 *
 * Webhook deliveries created before the `signed_at_ts` column existed
 * cannot be replayed byte-for-byte — `replayDelivery` returns 409
 * (`not_replayable`) for them because there's no recorded `t=` to
 * recompute the original x-hims-signature with. For high-volume orgs
 * that's a meaningful blind spot when a partner asks "what exactly
 * did you send last week?".
 *
 * Strategy:
 *   1. Bootstrap the webhooks tables so the column / new
 *      `signed_at_backfilled` flag exist before we try to write to
 *      them. (Bootstrap is itself idempotent.)
 *   2. Best-effort backfill: for every legacy row whose
 *      `signed_at_ts` is NULL but a stored `request_body` is still
 *      on disk and the row was NOT skipped at write time for being
 *      too large, derive a timestamp from `delivered_at` (preferred:
 *      that's roughly when the flusher signed the bytes) or fall
 *      back to `created_at`. Mark `signed_at_backfilled = true` so
 *      the admin drawer can flag the signature as "reconstructed,
 *      not original".
 *
 * Rows with no stored body (purged by retention, or never persisted
 * because the body was too large) stay non-replayable — the body
 * itself is what we need byte-for-byte for the signature to be
 * meaningful.
 *
 * Safe to run repeatedly — the WHERE clause's `signed_at_ts IS NULL`
 * guard means already-stamped rows (whether natively signed or
 * previously backfilled) are skipped on subsequent runs.
 */
export async function backfillWebhookSignedAtTs(): Promise<{
  rows: number;
  durationMs: number;
}> {
  await bootstrapWebhooks();

  const startedAt = Date.now();
  const result = await db.execute(sql`
    UPDATE webhook_deliveries
    SET signed_at_ts = EXTRACT(
          EPOCH FROM COALESCE(delivered_at, created_at, NOW())
        )::bigint,
        signed_at_backfilled = true
    WHERE signed_at_ts IS NULL
      AND request_body IS NOT NULL
      AND request_body_too_large = false
  `);
  const durationMs = Date.now() - startedAt;

  const updated = (result as unknown as { rowCount?: number }).rowCount ?? 0;
  if (updated > 0) {
    console.log(
      `[Webhook signed_at_ts Backfill] Reconstructed signing timestamps for ${updated} legacy webhook_deliveries row(s) in ${durationMs}ms.`,
    );
  }

  // Record the run in the singleton state row so the admin Webhooks
  // page can surface a "Replay backfill" status card without anyone
  // having to grep the server logs. We persist every run (even a
  // no-op one that touched 0 rows) so the "last run" timestamp stays
  // accurate after a deploy that found nothing left to reconstruct.
  // cumulative_rows / run_count accumulate across runs so admins can
  // see the lifetime effect of the migration, not just the latest
  // boot.
  await db.execute(sql`
    INSERT INTO webhook_signed_at_backfill_state
      (id, last_run_at, last_run_rows, last_run_duration_ms, cumulative_rows, run_count)
    VALUES (1, NOW(), ${updated}, ${durationMs}, ${updated}, 1)
    ON CONFLICT (id) DO UPDATE SET
      last_run_at          = EXCLUDED.last_run_at,
      last_run_rows        = EXCLUDED.last_run_rows,
      last_run_duration_ms = EXCLUDED.last_run_duration_ms,
      cumulative_rows      = webhook_signed_at_backfill_state.cumulative_rows + EXCLUDED.last_run_rows,
      run_count            = webhook_signed_at_backfill_state.run_count + 1
  `);

  return { rows: updated, durationMs };
}
