import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * Idempotent migration + backfill for wards.branch_id. Safe to run on any DB
 * state (column missing, column nullable, column already NOT NULL):
 *   1. Add `branch_id` (nullable + FK) to `wards` if missing.
 *   2. Backfill any null `branch_id` with the first active auth_branches row.
 *   3. Promote `branch_id` to NOT NULL once every row is populated.
 *
 * Throws on unexpected errors so the caller can decide how to react.
 */
export async function backfillWardBranches(): Promise<void> {
  // 1. Ensure the column exists.
  await db.execute(sql`ALTER TABLE wards ADD COLUMN IF NOT EXISTS branch_id integer`);
  // Ensure FK to auth_branches exists. pg has no IF NOT EXISTS for FKs, so
  // gate via pg_constraint.
  await db.execute(sql`
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'wards_branch_id_auth_branches_id_fk'
      ) THEN
        ALTER TABLE wards
          ADD CONSTRAINT wards_branch_id_auth_branches_id_fk
          FOREIGN KEY (branch_id) REFERENCES auth_branches(id);
      END IF;
    END $$
  `);

  // 2. Backfill any null branch_id from the first active branch.
  const result = await db.execute(sql`
    UPDATE wards
    SET branch_id = (
      SELECT id FROM auth_branches
      WHERE is_active = true
      ORDER BY id ASC
      LIMIT 1
    )
    WHERE branch_id IS NULL
      AND EXISTS (SELECT 1 FROM auth_branches WHERE is_active = true)
  `);
  if (result.rowCount && result.rowCount > 0) {
    console.log(`[IPD Branch Backfill] Assigned default branch to ${result.rowCount} ward(s).`);
  }

  // 3. Promote the column to NOT NULL once all rows are populated.
  const nulls = await db.execute(sql`SELECT COUNT(*)::int AS c FROM wards WHERE branch_id IS NULL`);
  const remaining = (nulls.rows[0] as { c: number }).c;
  if (remaining > 0) {
    console.warn(
      `[IPD Branch Backfill] ${remaining} ward(s) still have null branch_id; ` +
      `cannot enforce NOT NULL yet. Seed at least one active row in auth_branches.`,
    );
    return;
  }
  await db.execute(sql`ALTER TABLE wards ALTER COLUMN branch_id SET NOT NULL`);
}
