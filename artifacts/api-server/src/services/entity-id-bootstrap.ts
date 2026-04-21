import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Phase 2c-part-2: ensure financial tables carry an `entity_id` column so that
 * bills, receipts, concessions, and refunds can be scoped to the billing
 * entity (hospital / pharmacy / diagnostic-centre) that booked them — in
 * addition to the existing branch scoping.
 *
 * This bootstrap is additive only:
 *   - Column is nullable; old rows remain NULL and are unaffected.
 *   - FK to `auth_entities(id)` is attached on every run when that table
 *     exists and the constraint is not already present (end-state enforcement
 *     — survives the case where the column was created before `auth_entities`
 *     existed, since `ADD COLUMN IF NOT EXISTS` would no-op thereafter).
 *   - No backfill: the canonical entity for a historical bill cannot be
 *     reconstructed safely (would require replaying the branch→entity link
 *     at time of booking). New writes will populate the column; read-path
 *     scoping is a separate (Phase 3) change.
 */
export async function bootstrapFinancialEntityIdColumns(): Promise<void> {
  const tables = [
    "patient_bills",
    "payment_receipts",
    "concession_requests",
    "refund_requests",
  ] as const;

  // 1) Ensure column exists (idempotent).
  for (const table of tables) {
    await db.execute(sql.raw(
      `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS entity_id INTEGER`,
    ));
    await db.execute(sql.raw(
      `CREATE INDEX IF NOT EXISTS ${table}_entity_id_idx ON ${table}(entity_id)`,
    ));
  }

  // 2) Attach FK if auth_entities exists and FK is not already present.
  //    This runs on every boot so a column created before auth_entities
  //    gets its FK retroactively the next time around.
  const hasAuthEntities = await db.execute(sql`
    SELECT 1 FROM information_schema.tables
    WHERE table_name = 'auth_entities'
  `);
  let fksAdded = 0;
  if (hasAuthEntities.rows.length > 0) {
    for (const table of tables) {
      const constraintName = `${table}_entity_id_fkey`;
      const existing = await db.execute(sql.raw(
        `SELECT 1 FROM pg_constraint
         WHERE conname = '${constraintName}' AND contype = 'f'`,
      ));
      if (existing.rows.length === 0) {
        try {
          await db.execute(sql.raw(
            `ALTER TABLE ${table}
               ADD CONSTRAINT ${constraintName}
               FOREIGN KEY (entity_id) REFERENCES auth_entities(id)`,
          ));
          fksAdded += 1;
        } catch (e) {
          // Non-fatal: if a stale/NULL row violates the FK at attach time,
          // surface but continue — the column is still usable for new writes.
          console.warn(
            `[Financial Entity-Id Bootstrap] Could not attach FK on ${table}:`,
            (e as Error).message,
          );
        }
      }
    }
  }

  console.log(
    `[Financial Entity-Id Bootstrap] entity_id ensured on ${tables.length} table(s); ` +
      `FKs attached this run: ${fksAdded}.`,
  );
}
