import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * Task #868: idempotent bootstrap + backfill for `patients.registered_at`.
 *
 * `patients.registered_at` is the patient's *registration moment* — the
 * date the front-desk (or a legacy migration) records as when this
 * person became a patient — and is intentionally distinct from
 * `patients.created_at` (the row's system insert time). The two
 * coincide for patients newly registered through HIMS, but diverge
 * for backfilled patients migrated from a previous EMR with their
 * original registration date preserved.
 *
 * Until this column existed, the partner `GET /api/v1/patients`
 * `dateField=registered_at` toggle silently fell back to filtering by
 * `created_at`, which made the toggle useless for partners running
 * "patients newly registered this week" reconciliation jobs against an
 * org that had imported historical patients.
 *
 * Strategy:
 *   1. ADD COLUMN IF NOT EXISTS — older databases may pre-date the
 *      schema change.
 *   2. Backfill any NULL `registered_at` from `created_at`. This is the
 *      semantically-safe default: existing integrations that never
 *      opted into the toggle (or used the old `dateField=registered_at`
 *      back when it aliased to `created_at`) see no behaviour change.
 *   3. Promote the column to NOT NULL with DEFAULT NOW() once every
 *      row is populated, so future inserts can never slip in NULL and
 *      the partner contract that "every patient has a registration
 *      timestamp" holds at the database level.
 *
 * Safe to re-run: every step is guarded.
 */
export async function bootstrapPatientsRegisteredAt(): Promise<void> {
  await db.execute(sql`
    ALTER TABLE patients
      ADD COLUMN IF NOT EXISTS registered_at timestamptz
  `);

  const result = await db.execute(sql`
    UPDATE patients
    SET registered_at = created_at
    WHERE registered_at IS NULL
  `);
  const updated = (result as unknown as { rowCount?: number }).rowCount ?? 0;
  if (updated > 0) {
    console.log(
      `[Patients registered_at Backfill] Stamped ${updated} historical patient row(s) from created_at.`,
    );
  }

  // Once every row has a value, promote to NOT NULL + DEFAULT NOW(). The
  // NULL guard runs unconditionally because the backfill above may have
  // raced with concurrent inserts; if anything is still NULL we leave
  // the column nullable and warn so the next restart can finish the job.
  const nulls = await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM patients WHERE registered_at IS NULL
  `);
  const remaining = Number((nulls.rows[0] as { n: number } | undefined)?.n ?? 0);
  if (remaining > 0) {
    console.warn(
      `[Patients registered_at Backfill] ${remaining} row(s) still have NULL registered_at; ` +
        `leaving column nullable. Restart to retry.`,
    );
    return;
  }

  await db.execute(sql`ALTER TABLE patients ALTER COLUMN registered_at SET DEFAULT NOW()`);
  await db.execute(sql`ALTER TABLE patients ALTER COLUMN registered_at SET NOT NULL`);
}
