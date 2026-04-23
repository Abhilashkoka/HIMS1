import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * Idempotent bootstrap + backfill for `patient_bills.cancelled_at`.
 *
 * The /v1/bills date filter and the partner cancellation index both depend
 * on `patient_bills.cancelled_at`, but until recently the cancellation code
 * paths only flipped `is_cancelled = true` and stamped `cancelled_by`
 * without populating `cancelled_at`. Historical cancelled rows therefore
 * have NULL `cancelled_at`, which makes partner date-window queries bucket
 * them by their original `bill_date` instead of the actual cancellation
 * moment.
 *
 * Strategy:
 *   1. Add the `cancelled_at` column if it doesn't exist (older databases
 *      may pre-date the schema change).
 *   2. Best-effort backfill: for every cancelled row whose `cancelled_at`
 *      is NULL, copy it from `last_updated_at` (preferred — that's what
 *      the cancellation path stamps) or fall back to `updated_at` /
 *      `bill_date` so the column is never left NULL on a cancelled row.
 *
 * Safe to run repeatedly — already-stamped rows are skipped via the
 * `WHERE cancelled_at IS NULL` guard, and the column add uses
 * `IF NOT EXISTS`.
 */
export async function backfillBillCancelledAt(): Promise<void> {
  await db.execute(sql`
    ALTER TABLE patient_bills
      ADD COLUMN IF NOT EXISTS cancelled_at timestamptz
  `);

  const result = await db.execute(sql`
    UPDATE patient_bills
    SET cancelled_at = COALESCE(last_updated_at, bill_date, NOW())
    WHERE is_cancelled = true
      AND cancelled_at IS NULL
  `);

  const updated = (result as unknown as { rowCount?: number }).rowCount ?? 0;
  if (updated > 0) {
    console.log(
      `[Bill cancelled_at Backfill] Stamped ${updated} historical cancelled patient_bills row(s).`,
    );
  }
}
