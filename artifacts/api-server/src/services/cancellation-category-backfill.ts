import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { categoriseCancellationReason } from "./public-api/domain-events";

/**
 * Idempotent migration + backfill for `patient_bills.cancellation_category`.
 *
 * Going forward every `billing.cancelled` event carries a
 * `cancellationCategory` (see `emitBillingCancelled`), but historical
 * `patient_bills` rows that were cancelled before that change have no
 * derived category — partner reports that bucket cancellations by reason
 * end up half-empty. This one-off backfill runs the same
 * `categoriseCancellationReason` helper over existing
 * `cancellation_reason` text and stores the result on the row so partner
 * read endpoints expose the same vocabulary for past cancellations.
 *
 * Strategy:
 *   1. Add the `cancellation_category` column if it doesn't exist (length
 *      30 to comfortably hold the longest controlled value
 *      `appointment_cancelled`).
 *   2. Page through cancelled rows that don't yet have a category and
 *      derive it via the helper. We deliberately use the JS helper rather
 *      than ad-hoc SQL so the categorisation rules stay in one place.
 *
 * Safe to run repeatedly — already-categorised rows are skipped, and the
 * column add uses `IF NOT EXISTS`.
 */
export async function backfillBillCancellationCategories(): Promise<void> {
  await db.execute(sql`
    ALTER TABLE patient_bills
      ADD COLUMN IF NOT EXISTS cancellation_category varchar(30)
  `);

  const BATCH = 500;
  let lastId = 0;
  let total = 0;

  for (;;) {
    const res = await db.execute(sql`
      SELECT id, cancellation_reason
      FROM patient_bills
      WHERE is_cancelled = true
        AND cancellation_category IS NULL
        AND id > ${lastId}
      ORDER BY id ASC
      LIMIT ${BATCH}
    `);
    const rows = (res as unknown as {
      rows: Array<{ id: number; cancellation_reason: string | null }>;
    }).rows;
    if (rows.length === 0) break;

    for (const row of rows) {
      const category = categoriseCancellationReason(row.cancellation_reason);
      await db.execute(sql`
        UPDATE patient_bills
        SET cancellation_category = ${category}
        WHERE id = ${row.id}
      `);
      lastId = row.id;
      total += 1;
    }

    if (rows.length < BATCH) break;
  }

  if (total > 0) {
    console.log(
      `[Bill Cancellation Category Backfill] Categorised ${total} historical patient_bills row(s).`,
    );
  }
}
