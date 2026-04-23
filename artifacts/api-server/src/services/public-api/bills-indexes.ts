/**
 * Indexes for the partner-facing `/api/v1/bills` endpoint.
 *
 * The handler in `routes/public-api.ts` filters by org (always), branch
 * (when the API key is branch-scoped), and an optional date window on
 * the row's *effective* date — `COALESCE(cancelled_at, bill_date)`. The
 * COALESCE means a plain single-column index on either `cancelled_at`
 * or `bill_date` won't help the planner; once partners start passing
 * `from=` / `to=` bounds, a month-sized window over `patient_bills`
 * would otherwise fall back to a sequential scan.
 *
 * We add a functional/expression index on
 *
 *   patient_bills (org_id, COALESCE(cancelled_at, bill_date))
 *
 * which lets the planner do an index range scan keyed by the same
 * expression the query filters on. The leading `org_id` keeps the
 * index multi-tenant-friendly and aligned with the always-present
 * `b.org_id = $1` predicate.
 *
 * Bootstrap is idempotent — `CREATE INDEX IF NOT EXISTS` makes this
 * safe to call on every boot. The `bootstrapped` latch keeps the call
 * cheap on hot paths.
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export async function bootstrapPatientBillsIndexes(): Promise<void> {
  if (bootstrapped) return;
  // Make sure the `cancelled_at` column referenced by the index exists.
  // Older databases predate the cancellation-timestamp column on
  // `patient_bills` (the original table only tracked `cancelled_by` and
  // `is_cancelled`); without this guard the CREATE INDEX below fails on
  // those installs. The column add is idempotent.
  await db.execute(sql`
    ALTER TABLE patient_bills
      ADD COLUMN IF NOT EXISTS cancelled_at timestamp with time zone
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS patient_bills_org_effective_date_idx
      ON patient_bills (org_id, (COALESCE(cancelled_at, bill_date)))
  `);
  bootstrapped = true;
}

// Test helper: reset the latch so integration tests that drop / recreate
// the table can re-bootstrap on the next call. Not part of the public
// surface.
export function _resetBootstrapForTests(): void {
  bootstrapped = false;
}
