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

  console.log(`[TPA Branch Bootstrap] Columns ensured; backfilled ${updated} row(s).`);
}
