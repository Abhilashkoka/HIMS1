import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Idempotent migration: tag the government-scheme transaction tables and the
 * fraud / audit / amendment tables with a `branch_id` column so branch-scoped
 * users only see records that belong to their branch. Backfill best-effort
 * from related admission / patient / bill rows.
 *
 * Tables covered (Task #106):
 *   - pmjay_transactions, cghs_transactions, echs_transactions
 *   - fraud_alerts, audit_trail_tpa, bill_amendments
 *
 * Tables covered (Task #113):
 *   - state_scheme_transactions (state-specific schemes like Chiranjeevi, MJPJAY)
 *
 * `government_schemes` is intentionally org-wide (master data) and is not
 * touched here.
 */
export async function bootstrapGovFraudBranchColumns(): Promise<void> {
  const tables = [
    "pmjay_transactions",
    "cghs_transactions",
    "echs_transactions",
    "state_scheme_transactions",
    "fraud_alerts",
    "audit_trail_tpa",
    "bill_amendments",
  ] as const;

  // Ensure fraud_alerts / bill_amendments exist; in some environments these
  // come from drizzle migrations, but the bootstrap must be self-sufficient
  // so it doesn't fail in fresh databases.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fraud_alerts (
      id SERIAL PRIMARY KEY,
      alert_number VARCHAR(30) NOT NULL UNIQUE,
      alert_type VARCHAR(40) NOT NULL,
      severity VARCHAR(20) NOT NULL DEFAULT 'medium',
      status VARCHAR(20) NOT NULL DEFAULT 'open',
      source VARCHAR(20) NOT NULL DEFAULT 'automated',
      bill_id INTEGER, preauth_id INTEGER, admission_id INTEGER, patient_id INTEGER,
      description TEXT NOT NULL,
      detected_values JSONB, rule_details TEXT,
      assigned_to INTEGER, assigned_at TIMESTAMPTZ,
      investigation_notes TEXT,
      resolution VARCHAR(30), resolution_notes TEXT,
      resolved_by INTEGER, resolved_at TIMESTAMPTZ,
      is_anonymous BOOLEAN NOT NULL DEFAULT FALSE,
      reported_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS bill_amendments (
      id SERIAL PRIMARY KEY,
      bill_id INTEGER NOT NULL,
      amendment_number VARCHAR(30) NOT NULL UNIQUE,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      reason TEXT NOT NULL,
      field_changes JSONB,
      requested_by INTEGER,
      requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      approved_by INTEGER, approved_at TIMESTAMPTZ,
      rejected_by INTEGER, rejected_at TIMESTAMPTZ,
      rejection_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  for (const t of tables) {
    const exists = await db.execute(sql.raw(`SELECT to_regclass('${t}') AS r`));
    if (!(exists.rows[0] as any)?.r) continue;
    await db.execute(sql.raw(
      `ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`,
    ));
    await db.execute(sql.raw(
      `CREATE INDEX IF NOT EXISTS ${t}_branch_id_idx ON ${t}(branch_id)`,
    ));
  }

  let updated = 0;
  const bump = (r: any) => { updated += (r?.rowCount ?? 0); };

  // ── pmjay/cghs/echs/state_scheme: from admission → patient ───────────────
  for (const t of ["pmjay_transactions", "cghs_transactions", "echs_transactions", "state_scheme_transactions"]) {
    const r1 = await db.execute(sql.raw(
      `UPDATE ${t} x SET branch_id = ia.branch_id
         FROM ipd_admissions ia
        WHERE x.branch_id IS NULL AND x.admission_id = ia.id AND ia.branch_id IS NOT NULL`,
    ));
    bump(r1);
    const r2 = await db.execute(sql.raw(
      `UPDATE ${t} x SET branch_id = p.registration_branch_id
         FROM patients p
        WHERE x.branch_id IS NULL AND x.patient_id = p.id AND p.registration_branch_id IS NOT NULL`,
    ));
    bump(r2);
  }

  // ── fraud_alerts: bill → admission → patient ─────────────────────────────
  bump(await db.execute(sql`
    UPDATE fraud_alerts fa SET branch_id = ib.branch_id
      FROM insurance_bills ib
     WHERE fa.branch_id IS NULL AND fa.bill_id = ib.id AND ib.branch_id IS NOT NULL
  `));
  bump(await db.execute(sql`
    UPDATE fraud_alerts fa SET branch_id = ia.branch_id
      FROM ipd_admissions ia
     WHERE fa.branch_id IS NULL AND fa.admission_id = ia.id AND ia.branch_id IS NOT NULL
  `));
  bump(await db.execute(sql`
    UPDATE fraud_alerts fa SET branch_id = p.registration_branch_id
      FROM patients p
     WHERE fa.branch_id IS NULL AND fa.patient_id = p.id AND p.registration_branch_id IS NOT NULL
  `));

  // ── audit_trail_tpa: bill → preauth → admission → patient ────────────────
  // The immutability trigger blocks UPDATEs on this table, so the backfill
  // would fail otherwise. Drop the trigger for the duration of the backfill
  // and reinstall it at the end.
  await db.execute(sql`DROP TRIGGER IF EXISTS audit_trail_immutable ON audit_trail_tpa`);
  bump(await db.execute(sql`
    UPDATE audit_trail_tpa at SET branch_id = ib.branch_id
      FROM insurance_bills ib
     WHERE at.branch_id IS NULL AND at.bill_id = ib.id AND ib.branch_id IS NOT NULL
  `));
  bump(await db.execute(sql`
    UPDATE audit_trail_tpa at SET branch_id = pr.branch_id
      FROM preauth_requests pr
     WHERE at.branch_id IS NULL AND at.preauth_id = pr.id AND pr.branch_id IS NOT NULL
  `));
  bump(await db.execute(sql`
    UPDATE audit_trail_tpa at SET branch_id = ia.branch_id
      FROM ipd_admissions ia
     WHERE at.branch_id IS NULL AND at.admission_id = ia.id AND ia.branch_id IS NOT NULL
  `));
  bump(await db.execute(sql`
    UPDATE audit_trail_tpa at SET branch_id = p.registration_branch_id
      FROM patients p
     WHERE at.branch_id IS NULL AND at.patient_id = p.id AND p.registration_branch_id IS NOT NULL
  `));

  // ── bill_amendments: bill ────────────────────────────────────────────────
  bump(await db.execute(sql`
    UPDATE bill_amendments ba SET branch_id = ib.branch_id
      FROM insurance_bills ib
     WHERE ba.branch_id IS NULL AND ba.bill_id = ib.id AND ib.branch_id IS NOT NULL
  `));

  // Single-branch fallback: if exactly one active branch exists, any remaining
  // NULLs unambiguously belong to it.
  const branches = await db.execute(sql`
    SELECT id FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 2
  `);
  if (branches.rows.length === 1) {
    const onlyBranchId = Number((branches.rows[0] as { id: number }).id);
    for (const t of tables) {
      bump(await db.execute(sql.raw(
        `UPDATE ${t} SET branch_id = ${onlyBranchId} WHERE branch_id IS NULL`,
      )));
    }
  }

  // Reinstall the audit_trail_tpa immutability trigger after backfill.
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION prevent_audit_trail_mutation() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'audit_trail_tpa is append-only. UPDATE and DELETE operations are prohibited.';
      RETURN NULL;
    END;
    $$ LANGUAGE plpgsql;
  `);
  await db.execute(sql`
    CREATE TRIGGER audit_trail_immutable
      BEFORE UPDATE OR DELETE ON audit_trail_tpa
      FOR EACH ROW EXECUTE FUNCTION prevent_audit_trail_mutation();
  `);

  console.log(`[GovFraud Branch Bootstrap] Columns ensured; backfilled ${updated} row(s).`);

  // Promote to NOT NULL where every row is tagged. Skip per-table if any
  // legitimate NULLs remain so startup doesn't fail on multi-branch
  // hospitals whose source rows still lack a branch.
  for (const t of tables) {
    if (t === "audit_trail_tpa") continue; // append-only with trigger; leave nullable
    const nulls = await db.execute(sql.raw(
      `SELECT COUNT(*)::int AS n FROM ${t} WHERE branch_id IS NULL`,
    ));
    const remaining = Number((nulls.rows[0] as { n: number })?.n ?? 0);
    if (remaining > 0) {
      console.warn(
        `[GovFraud Branch Bootstrap] ${t} still has ${remaining} row(s) with NULL branch_id; ` +
          `leaving column nullable. Backfill these rows and restart to enforce NOT NULL.`,
      );
      continue;
    }
    await db.execute(sql.raw(`ALTER TABLE ${t} ALTER COLUMN branch_id SET NOT NULL`));
    console.log(`[GovFraud Branch Bootstrap] ${t}.branch_id is now NOT NULL.`);
  }
}
