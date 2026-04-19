import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * Idempotent migration + backfill for opd_queue.branch_id (task #59).
 *
 * Safe to run on any DB state (column missing, column nullable, column already
 * NOT NULL). Steps:
 *   1. Add `branch_id` (nullable + FK) to `opd_queue` if missing.
 *   2. Backfill any null `branch_id` deterministically:
 *        a. From the linked opd_visits row's branch_id, when that column
 *           exists and the row resolves via case_id.
 *        b. From the patient's registration_branch_id.
 *        c. From the smallest active auth_branches.id (default branch / HQ).
 *   3. Promote `branch_id` to NOT NULL once every row is populated.
 *
 * Throws on unexpected errors so the caller can decide how to react.
 */
export async function backfillOpdQueueBranches(): Promise<void> {
  // 1. Ensure the column exists.
  await db.execute(sql`ALTER TABLE opd_queue ADD COLUMN IF NOT EXISTS branch_id integer`);

  // Ensure FK to auth_branches exists. pg has no IF NOT EXISTS for FKs, so
  // gate via pg_constraint.
  await db.execute(sql`
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'opd_queue_branch_id_auth_branches_id_fk'
      ) THEN
        ALTER TABLE opd_queue
          ADD CONSTRAINT opd_queue_branch_id_auth_branches_id_fk
          FOREIGN KEY (branch_id) REFERENCES auth_branches(id);
      END IF;
    END $$
  `);

  // 2a. Backfill from the linked opd_visits row, when that table has a
  //     branch_id column populated.
  const visitsHasBranch = await db.execute(sql`
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'opd_visits' AND column_name = 'branch_id'
    LIMIT 1
  `);
  if (visitsHasBranch.rowCount && visitsHasBranch.rowCount > 0) {
    const r = await db.execute(sql`
      UPDATE opd_queue q
      SET branch_id = v.branch_id
      FROM opd_visits v
      WHERE q.branch_id IS NULL
        AND q.case_id IS NOT NULL
        AND v.case_id = q.case_id
        AND v.branch_id IS NOT NULL
    `);
    if (r.rowCount && r.rowCount > 0) {
      console.log(`[OPD Queue Branch Backfill] Filled ${r.rowCount} row(s) from opd_visits.`);
    }
  }

  // 2b. Backfill from the patient's registration branch.
  const r2 = await db.execute(sql`
    UPDATE opd_queue q
    SET branch_id = p.registration_branch_id
    FROM patients p
    WHERE q.branch_id IS NULL
      AND p.id = q.patient_id
      AND p.registration_branch_id IS NOT NULL
  `);
  if (r2.rowCount && r2.rowCount > 0) {
    console.log(`[OPD Queue Branch Backfill] Filled ${r2.rowCount} row(s) from patients.registration_branch_id.`);
  }

  // 2c. Final fallback: the smallest active branch.
  const r3 = await db.execute(sql`
    UPDATE opd_queue
    SET branch_id = (
      SELECT id FROM auth_branches
      WHERE is_active = true
      ORDER BY id ASC
      LIMIT 1
    )
    WHERE branch_id IS NULL
      AND EXISTS (SELECT 1 FROM auth_branches WHERE is_active = true)
  `);
  if (r3.rowCount && r3.rowCount > 0) {
    console.log(`[OPD Queue Branch Backfill] Assigned default branch to ${r3.rowCount} row(s).`);
  }

  // 3. Promote the column to NOT NULL once all rows are populated.
  const nulls = await db.execute(sql`SELECT COUNT(*)::int AS c FROM opd_queue WHERE branch_id IS NULL`);
  const remaining = (nulls.rows[0] as { c: number }).c;
  if (remaining > 0) {
    console.warn(
      `[OPD Queue Branch Backfill] ${remaining} opd_queue row(s) still have null branch_id; ` +
      `cannot enforce NOT NULL yet. Seed at least one active row in auth_branches.`,
    );
    return;
  }
  await db.execute(sql`ALTER TABLE opd_queue ALTER COLUMN branch_id SET NOT NULL`);
}
