/**
 * Indexes for the partner-facing `/api/v1/patients` endpoint when filtered
 * by `dateField=registered_at` (the default, Task #868) and the alternate
 * `dateField=created_at` toggle (Task #914).
 *
 * The route in `routes/public-api.ts` runs:
 *
 *   WHERE p.id > $cursor
 *     AND p.org_id = $orgId
 *     [AND p.registration_branch_id = $branchId]   -- branch-scoped keys
 *     [AND p.<dateColumn> >= $from]
 *     [AND p.<dateColumn> <= $to]
 *   ORDER BY p.id ASC
 *   LIMIT $limit
 *
 * where `<dateColumn>` is `p.registered_at` (default) or `p.created_at`.
 *
 * `bootstrapVisitsPatientsIndexes` already creates the org-scoped
 * `patients (org_id, created_at)` composite (Task #253). The remaining
 * three combinations — and especially the new default
 * `dateField=registered_at` shape introduced by Task #868 — were missing.
 * Without dedicated indexes, large multi-tenant hospitals would Seq Scan
 * the entire `patients` table on every partner "patients registered this
 * week" pull, the same failure mode the visits route hit before
 * Task #266.
 *
 * We add three composite indexes to mirror the route's predicate shapes:
 *
 *   patients (org_id, registered_at)
 *     → default org-scoped `dateField=registered_at`
 *
 *   patients (org_id, registration_branch_id, registered_at)
 *     → branch-scoped `dateField=registered_at`
 *
 *   patients (org_id, registration_branch_id, created_at)
 *     → branch-scoped `dateField=created_at`
 *       (the existing `patients_org_created_at_idx` already covers the
 *        org-scoped variant.)
 *
 * Leading `org_id` keeps every index multi-tenant-friendly and aligned
 * with the always-present `p.org_id = $1` predicate. The branch-scoped
 * composites add `registration_branch_id` as the second key so the
 * planner can do a tight equality probe on (this org, this branch)
 * before the date range scan. The date column comes last so the same
 * index serves both bounded (`from=&to=`) and unbounded date queries.
 *
 * The bootstrap runs `ADD COLUMN IF NOT EXISTS registered_at` first so
 * it is self-contained on installs that haven't yet run
 * `bootstrapPatientsRegisteredAt` — mirroring the `cancelled_at` guard
 * in `bootstrapPatientBillsIndexes`. The full column-creation +
 * NOT NULL + DEFAULT promotion still lives in
 * `services/patients-registered-at-bootstrap.ts`; this guard exists
 * only so `CREATE INDEX` cannot fail for boot ordering reasons.
 *
 * Bootstrap is idempotent — `CREATE INDEX IF NOT EXISTS` and the
 * `bootstrapped` latch keep this safe and cheap on every boot.
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export async function bootstrapPatientsRegisteredAtIndexes(): Promise<void> {
  if (bootstrapped) return;
  // Self-contained guard so we can be wired into the public-api bootstrap
  // alongside the other index helpers without depending on
  // `bootstrapPatientsRegisteredAt` having already run. See
  // `bills-indexes.ts` for the same pattern with `cancelled_at`.
  await db.execute(sql`
    ALTER TABLE patients
      ADD COLUMN IF NOT EXISTS registered_at timestamptz
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS patients_org_registered_at_idx
      ON patients (org_id, registered_at)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS patients_org_branch_registered_at_idx
      ON patients (org_id, registration_branch_id, registered_at)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS patients_org_branch_created_at_idx
      ON patients (org_id, registration_branch_id, created_at)
  `);
  bootstrapped = true;
}

// Test helper: reset the latch so integration tests that drop / recreate
// the table can re-bootstrap on the next call. Not part of the public
// surface.
export function _resetBootstrapForTests(): void {
  bootstrapped = false;
}
