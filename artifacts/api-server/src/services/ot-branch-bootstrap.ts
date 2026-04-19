import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Idempotent migration: ensure ot_rooms carries a branch_id column so
 * branch-scoped users only see (and can only book against) operating
 * theaters that belong to their branch. branch_id remains NULLABLE for
 * legacy rows; rooms with NULL branch are treated as org-wide.
 */
export async function bootstrapOtRoomBranchColumn(): Promise<void> {
  await db.execute(sql`ALTER TABLE ot_rooms ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS ot_rooms_branch_id_idx ON ot_rooms(branch_id)`);
}
