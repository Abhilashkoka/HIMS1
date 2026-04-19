import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Idempotent migration: ensure TPA-related tables carry a branch_id column so
 * branch-scoped users only see their branch's pre-auth, insurance bills, and
 * non-payable records. Backfill is best-effort — pulls branch from related
 * IPD admissions, claim submissions, and OPD touchpoints when available.
 */
export async function bootstrapTpaBranchColumns(): Promise<void> {
  await db.execute(sql`ALTER TABLE preauth_requests   ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
  await db.execute(sql`ALTER TABLE insurance_bills    ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
  await db.execute(sql`ALTER TABLE bill_non_payables  ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);

  // The deduction-analysis and denial-rate report endpoints group/filter by
  // bill_non_payables.reason_category. The column is part of the Drizzle
  // schema (`lib/db/src/schema/cashless-billing.ts`), but databases that
  // were created before it was added would otherwise return HTTP 500 on
  // the first hit. Add it idempotently so the bootstrap matches what the
  // routes assume.
  await db.execute(sql`ALTER TABLE bill_non_payables  ADD COLUMN IF NOT EXISTS reason_category VARCHAR(30) NOT NULL DEFAULT 'exclusion'`);

  // Master/account tables: branch_id is OPTIONAL — NULL means "applies to all
  // branches in the org" (the typical case for empanelments and corporate
  // contracts). Hospitals that want branch-specific masters can populate it.
  await db.execute(sql`ALTER TABLE tpa_master         ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
  await db.execute(sql`ALTER TABLE credit_accounts    ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
  await db.execute(sql`ALTER TABLE corporate_accounts ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);

  await db.execute(sql`CREATE INDEX IF NOT EXISTS preauth_requests_branch_id_idx   ON preauth_requests(branch_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS insurance_bills_branch_id_idx    ON insurance_bills(branch_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS bill_non_payables_branch_id_idx  ON bill_non_payables(branch_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS tpa_master_branch_id_idx         ON tpa_master(branch_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS credit_accounts_branch_id_idx    ON credit_accounts(branch_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS corporate_accounts_branch_id_idx ON corporate_accounts(branch_id)`);

  let updated = 0;

  const fillFromAdmission = async (table: string) => {
    const cols = await db.execute(sql.raw(
      `SELECT 1 FROM information_schema.columns WHERE table_name='ipd_admissions' AND column_name='branch_id'`,
    ));
    if (cols.rows.length === 0) return 0;
    const r = await db.execute(sql.raw(
      `UPDATE ${table} t SET branch_id = ia.branch_id
       FROM ipd_admissions ia
       WHERE t.branch_id IS NULL AND t.admission_id = ia.id AND ia.branch_id IS NOT NULL`,
    ));
    return (r as any).rowCount ?? 0;
  };

  updated += await fillFromAdmission("preauth_requests");
  updated += await fillFromAdmission("insurance_bills");

  // Backfill bill_non_payables from its parent insurance_bills.
  const r = await db.execute(sql`
    UPDATE bill_non_payables bnp SET branch_id = ib.branch_id
    FROM insurance_bills ib
    WHERE bnp.branch_id IS NULL AND bnp.bill_id = ib.id AND ib.branch_id IS NOT NULL
  `);
  updated += (r as any).rowCount ?? 0;

  // Best-effort backfill from claim_submissions which already has branch_id.
  const csCols = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name='claim_submissions' AND column_name='branch_id'
  `);
  if (csCols.rows.length > 0) {
    const r1 = await db.execute(sql`
      UPDATE insurance_bills ib SET branch_id = cs.branch_id
      FROM claim_submissions cs
      WHERE ib.branch_id IS NULL AND cs.admission_id = ib.admission_id AND cs.branch_id IS NOT NULL
    `);
    const r2 = await db.execute(sql`
      UPDATE preauth_requests pr SET branch_id = cs.branch_id
      FROM claim_submissions cs
      WHERE pr.branch_id IS NULL AND cs.admission_id = pr.admission_id AND cs.branch_id IS NOT NULL
    `);
    updated += ((r1 as any).rowCount ?? 0) + ((r2 as any).rowCount ?? 0);
  }

  // Fallback backfill from patients.registration_branch_id. Patients carry
  // a registration branch from the moment they are created, so this covers
  // historical preauth/bill rows whose admission has no branch yet (or that
  // never had an admission in the first place).
  const patientBranchCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name='patients' AND column_name='registration_branch_id'
  `);
  if (patientBranchCol.rows.length > 0) {
    const r3 = await db.execute(sql`
      UPDATE preauth_requests pr SET branch_id = p.registration_branch_id
      FROM patients p
      WHERE pr.branch_id IS NULL AND pr.patient_id = p.id AND p.registration_branch_id IS NOT NULL
    `);
    const r4 = await db.execute(sql`
      UPDATE insurance_bills ib SET branch_id = p.registration_branch_id
      FROM patients p
      WHERE ib.branch_id IS NULL AND ib.patient_id = p.id AND p.registration_branch_id IS NOT NULL
    `);
    updated += ((r3 as any).rowCount ?? 0) + ((r4 as any).rowCount ?? 0);
  }

  // Re-propagate to bill_non_payables now that insurance_bills is more complete.
  const r5 = await db.execute(sql`
    UPDATE bill_non_payables bnp SET branch_id = ib.branch_id
    FROM insurance_bills ib
    WHERE bnp.branch_id IS NULL AND bnp.bill_id = ib.id AND ib.branch_id IS NOT NULL
  `);
  updated += (r5 as any).rowCount ?? 0;

  // Final fallback for single-branch hospitals: if exactly one active branch
  // exists, any remaining NULLs unambiguously belong to it. Multi-branch
  // hospitals leave the rows NULL — strict-equality scoping in tpa-reports
  // will exclude them rather than risk leaking data across branches.
  const branches = await db.execute(sql`
    SELECT id FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 2
  `);
  if (branches.rows.length === 1) {
    const onlyBranchId = Number((branches.rows[0] as { id: number }).id);
    for (const table of ["preauth_requests", "insurance_bills", "bill_non_payables"]) {
      const r = await db.execute(sql.raw(
        `UPDATE ${table} SET branch_id = ${onlyBranchId} WHERE branch_id IS NULL`,
      ));
      updated += (r as any).rowCount ?? 0;
    }
  }

  console.log(`[TPA Branch Bootstrap] Columns ensured; backfilled ${updated} row(s).`);

  // Once every row is tagged with a branch, promote branch_id to NOT NULL so
  // future inserts cannot slip in unscoped. Verify per-table to avoid blocking
  // startup on tables that still have legitimate NULLs (multi-branch hospitals
  // whose admission/patient/claim sources never carried a branch).
  const tablesToHarden = ["preauth_requests", "insurance_bills", "bill_non_payables"] as const;
  for (const table of tablesToHarden) {
    const nulls = await db.execute(sql.raw(
      `SELECT COUNT(*)::int AS n FROM ${table} WHERE branch_id IS NULL`,
    ));
    const remaining = Number((nulls.rows[0] as { n: number })?.n ?? 0);
    if (remaining > 0) {
      console.warn(
        `[TPA Branch Bootstrap] ${table} still has ${remaining} row(s) with NULL branch_id; ` +
          `leaving column nullable. Backfill these rows and restart to enforce NOT NULL.`,
      );
      continue;
    }
    await db.execute(sql.raw(`ALTER TABLE ${table} ALTER COLUMN branch_id SET NOT NULL`));
    console.log(`[TPA Branch Bootstrap] ${table}.branch_id is now NOT NULL.`);
  }
}
