/**
 * Indexes for the partner-facing `/api/v1/visits` and `/api/v1/patients`
 * endpoints (Task #253).
 *
 * Both routes accept `from=` / `to=` ISO bounds:
 *   - `/v1/patients?from=&to=` filters `patients.created_at`, always
 *     scoped to `org_id` (and additionally `registration_branch_id` when
 *     the API key is branch-scoped).
 *   - `/v1/visits?from=&to=` filters `opd_visits.visit_date`, joined to
 *     `patients` for tenant scoping.
 *
 * Without dedicated indexes, a month-sized window over a large tenant's
 * `patients` / `opd_visits` table falls back to a sequential scan — the
 * exact same problem the bills route had before
 * `bootstrapPatientBillsIndexes` (Task #217). This module mirrors that
 * approach:
 *
 *   patients   (org_id, created_at)
 *   opd_visits (visit_date)
 *
 * The patients index is composite — leading `org_id` keeps it
 * multi-tenant-friendly and aligned with the always-present
 * `p.org_id = $1` predicate, with `created_at` as the range key.
 *
 * The visits index is a plain btree on `visit_date`. `opd_visits` has no
 * `org_id` column (tenant scoping happens via the join to `patients`),
 * so a single-column range index on the bounded column is the most
 * generally applicable shape and works for both org- and branch-scoped
 * partner keys.
 *
 * Bootstrap is idempotent — `CREATE INDEX IF NOT EXISTS` makes this
 * safe to call on every boot. The `bootstrapped` latch keeps the call
 * cheap on hot paths.
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export async function bootstrapVisitsPatientsIndexes(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS patients_org_created_at_idx
      ON patients (org_id, created_at)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS opd_visits_visit_date_idx
      ON opd_visits (visit_date)
  `);
  bootstrapped = true;
}

// Test helper: reset the latch so integration tests that drop / recreate
// the table can re-bootstrap on the next call. Not part of the public
// surface.
export function _resetBootstrapForTests(): void {
  bootstrapped = false;
}
