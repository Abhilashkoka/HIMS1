/**
 * Indexes for the partner-facing `/api/v1/visits` and `/api/v1/patients`
 * endpoints (Task #253, extended in Task #266).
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
 *   opd_visits (branch_id, visit_date)        ← Task #266
 *
 * The patients index is composite — leading `org_id` keeps it
 * multi-tenant-friendly and aligned with the always-present
 * `p.org_id = $1` predicate, with `created_at` as the range key.
 *
 * The first visits index is a plain btree on `visit_date`. `opd_visits`
 * has no `org_id` column (tenant scoping happens via the join to
 * `patients`), so a single-column range index on the bounded column is
 * the most generally applicable shape and works for org-scoped partner
 * keys (where the join is the only tenant filter).
 *
 * The composite `(branch_id, visit_date)` index added by Task #266
 * targets the multi-tenant load case the single-column `visit_date`
 * index does not cover well: branch-scoped partner keys hitting a large
 * shared `opd_visits` table. With only the `visit_date` index, the
 * planner would walk every visit in the date window across all tenants
 * before the join to `patients` filtered them down to the caller's
 * branch. Pairing this index with a redundant `v.branch_id = $1`
 * predicate on the route — added alongside the existing
 * `p.registration_branch_id = $1` filter — lets the planner do a tight
 * index range scan keyed on (this branch, this date window) before any
 * join work, which is the shape that scales as more tenants share the
 * same table.
 *
 * Because that redundant predicate would silently hide visits whose
 * `branch_id` was never populated (the column is nullable and predates
 * the branch-scoping work), we also run a one-time NULL-only backfill
 * here that copies `patients.registration_branch_id` into the visit's
 * `branch_id`. We never touch rows that already have a non-NULL value —
 * if some other writer disagrees with the patient's registration branch
 * that's a data-quality question, not something a partner-API index
 * bootstrap should silently rewrite. Mirrors the pattern in
 * `opd-queue-branch-backfill.ts`.
 *
 * Bootstrap is idempotent — `CREATE INDEX IF NOT EXISTS` and the
 * NULL-only backfill make this safe to call on every boot. The
 * `bootstrapped` latch keeps the call cheap on hot paths.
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
  // Backfill BEFORE creating the composite index so the index gets built
  // over a populated column. NULL-only — if a row already has a value,
  // we trust whatever set it (some other writer may have a more accurate
  // notion of branch than the patient's registration branch).
  await db.execute(sql`
    UPDATE opd_visits v
       SET branch_id = p.registration_branch_id
      FROM patients p
     WHERE v.branch_id IS NULL
       AND v.patient_id = p.id
       AND p.registration_branch_id IS NOT NULL
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS opd_visits_branch_visit_date_idx
      ON opd_visits (branch_id, visit_date)
  `);
  bootstrapped = true;
}

// Test helper: reset the latch so integration tests that drop / recreate
// the table can re-bootstrap on the next call. Not part of the public
// surface.
export function _resetBootstrapForTests(): void {
  bootstrapped = false;
}
