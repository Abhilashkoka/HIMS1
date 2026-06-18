import { requireAuth, requireRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";
import { hasPermission as rbacHasPermission } from "../services/rbac/engine";
import { logAuditTrail } from "../lib/audit-logger";
import { upsertAdminAlert } from "../services/admin-alerts";
import {
  ensureImmediateOverrideEmailLogTable,
  listFinanceOverrideDigestLog,
  runFinanceOverrideDigest,
  sendImmediateOverrideEmail,
} from "../services/finance-override-digest";
import { loadOrgBrandForPdf } from "../services/orgBrandPdf";

const router: IRouter = Router();

function getUser(req: any) {
  const u = (req as any).user;
  return { userId: u?.id ?? u?.userId ?? 0, orgId: u?.orgId ?? u?.org_id ?? 0, branchId: u?.branchId ?? u?.branch_id ?? 0 };
}

function appendBranchClause(req: any, q: string, params: any[], col: string, idxRef: { i: number }): string {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return q;
  if (scope.length === 0) return q + ` AND FALSE`;
  const placeholders = scope.map(() => `$${idxRef.i++}`);
  scope.forEach(b => params.push(b));
  return q + ` AND ${col} = ANY(ARRAY[${placeholders.join(",")}]::int[])`;
}

async function ensureFinanceBranchAllowed(req: any, res: any, table: string, id: any): Promise<boolean> {
  const r = await pool.query(`SELECT branch_id FROM ${table} WHERE id = $1`, [id]);
  if (r.rows.length === 0) { res.status(404).json({ error: "Not found" }); return false; }
  if (!isBranchAllowed(resolveRequestBranchScope(req), r.rows[0].branch_id)) {
    res.status(403).json({ error: "Forbidden: out of branch scope" });
    return false;
  }
  return true;
}

async function bootstrapFinanceTables() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_account_master (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER,
        account_code VARCHAR(20) NOT NULL,
        account_name VARCHAR(200) NOT NULL,
        account_type VARCHAR(20) NOT NULL CHECK (account_type IN ('asset','liability','income','expense','equity')),
        account_subtype VARCHAR(50),
        parent_account_id INTEGER REFERENCES fin_account_master(id),
        level INTEGER DEFAULT 1,
        is_posting_account BOOLEAN DEFAULT true,
        opening_balance NUMERIC(15,2) DEFAULT 0,
        opening_balance_type VARCHAR(10) DEFAULT 'debit',
        current_balance NUMERIC(15,2) DEFAULT 0,
        balance_type VARCHAR(10) DEFAULT 'debit',
        gst_applicable BOOLEAN DEFAULT false,
        tds_section VARCHAR(20),
        is_bank_account BOOLEAN DEFAULT false,
        bank_name VARCHAR(200),
        bank_account_number VARCHAR(50),
        ifsc_code VARCHAR(20),
        is_active BOOLEAN DEFAULT true,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        deleted_at TIMESTAMP,
        UNIQUE(org_id, account_code)
      );

      CREATE TABLE IF NOT EXISTS fin_financial_periods (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        financial_year VARCHAR(9) NOT NULL,
        period_number INTEGER NOT NULL CHECK (period_number BETWEEN 1 AND 12),
        period_name VARCHAR(50) NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        status VARCHAR(10) DEFAULT 'open' CHECK (status IN ('open','closed','locked')),
        closed_by INTEGER,
        closed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(org_id, financial_year, period_number)
      );

      CREATE TABLE IF NOT EXISTS fin_journal_entries (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        entry_number VARCHAR(50) NOT NULL,
        entry_date DATE NOT NULL,
        period_id INTEGER REFERENCES fin_financial_periods(id),
        entry_type VARCHAR(20) DEFAULT 'manual',
        narration TEXT NOT NULL,
        total_debit NUMERIC(15,2) DEFAULT 0,
        total_credit NUMERIC(15,2) DEFAULT 0,
        status VARCHAR(10) DEFAULT 'draft' CHECK (status IN ('draft','posted','reversed')),
        source_module VARCHAR(50),
        source_id INTEGER,
        reversed_by INTEGER REFERENCES fin_journal_entries(id),
        is_reversal BOOLEAN DEFAULT false,
        prepared_by INTEGER,
        approved_by INTEGER,
        posted_at TIMESTAMP,
        supporting_doc_url TEXT,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(org_id, entry_number)
      );

      CREATE TABLE IF NOT EXISTS fin_journal_lines (
        id SERIAL PRIMARY KEY,
        journal_entry_id INTEGER NOT NULL REFERENCES fin_journal_entries(id) ON DELETE CASCADE,
        line_number INTEGER DEFAULT 1,
        account_id INTEGER NOT NULL REFERENCES fin_account_master(id),
        debit_amount NUMERIC(15,2) DEFAULT 0,
        credit_amount NUMERIC(15,2) DEFAULT 0,
        cost_centre VARCHAR(50),
        narration VARCHAR(500)
      );

      CREATE TABLE IF NOT EXISTS fin_suppliers (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        supplier_name VARCHAR(200) NOT NULL,
        supplier_code VARCHAR(30),
        supplier_type VARCHAR(30) DEFAULT 'other',
        gstin VARCHAR(20),
        pan VARCHAR(15),
        address TEXT,
        contact_person VARCHAR(200),
        email VARCHAR(200),
        phone VARCHAR(20),
        bank_name VARCHAR(200),
        bank_account_number VARCHAR(50),
        ifsc_code VARCHAR(20),
        payment_terms_days INTEGER DEFAULT 30,
        tds_applicable BOOLEAN DEFAULT false,
        tds_section VARCHAR(10),
        tds_rate NUMERIC(5,2) DEFAULT 0,
        credit_limit NUMERIC(15,2) DEFAULT 0,
        current_outstanding NUMERIC(15,2) DEFAULT 0,
        is_active BOOLEAN DEFAULT true,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        deleted_at TIMESTAMP,
        UNIQUE(org_id, supplier_code)
      );

      CREATE TABLE IF NOT EXISTS fin_purchase_invoices (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        invoice_number VARCHAR(100),
        system_reference VARCHAR(50),
        supplier_id INTEGER NOT NULL REFERENCES fin_suppliers(id),
        invoice_date DATE NOT NULL,
        due_date DATE,
        period_id INTEGER REFERENCES fin_financial_periods(id),
        gross_amount NUMERIC(15,2) DEFAULT 0,
        discount_amount NUMERIC(15,2) DEFAULT 0,
        taxable_amount NUMERIC(15,2) DEFAULT 0,
        cgst_amount NUMERIC(15,2) DEFAULT 0,
        sgst_amount NUMERIC(15,2) DEFAULT 0,
        igst_amount NUMERIC(15,2) DEFAULT 0,
        total_amount NUMERIC(15,2) DEFAULT 0,
        tds_amount NUMERIC(15,2) DEFAULT 0,
        net_payable NUMERIC(15,2) DEFAULT 0,
        amount_paid NUMERIC(15,2) DEFAULT 0,
        amount_outstanding NUMERIC(15,2) DEFAULT 0,
        status VARCHAR(20) DEFAULT 'draft',
        three_way_match BOOLEAN DEFAULT false,
        itc_eligible BOOLEAN DEFAULT true,
        itc_claimed BOOLEAN DEFAULT false,
        approved_by INTEGER,
        approved_at TIMESTAMP,
        journal_entry_id INTEGER REFERENCES fin_journal_entries(id),
        notes TEXT,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        deleted_at TIMESTAMP,
        UNIQUE(org_id, system_reference)
      );

      CREATE TABLE IF NOT EXISTS fin_vendor_payments (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        payment_number VARCHAR(50),
        payment_date DATE NOT NULL,
        supplier_id INTEGER NOT NULL REFERENCES fin_suppliers(id),
        payment_mode VARCHAR(20) DEFAULT 'neft',
        bank_account_id INTEGER REFERENCES fin_account_master(id),
        gross_amount NUMERIC(15,2) DEFAULT 0,
        tds_amount NUMERIC(15,2) DEFAULT 0,
        net_amount NUMERIC(15,2) DEFAULT 0,
        utr_number VARCHAR(50),
        cheque_number VARCHAR(20),
        cheque_date DATE,
        status VARCHAR(20) DEFAULT 'draft',
        invoice_allocations JSONB DEFAULT '[]',
        prepared_by INTEGER,
        approved_by INTEGER,
        approved_at TIMESTAMP,
        journal_entry_id INTEGER REFERENCES fin_journal_entries(id),
        notes TEXT,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(org_id, payment_number)
      );

      CREATE TABLE IF NOT EXISTS fin_payroll_runs (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        payroll_month VARCHAR(7) NOT NULL,
        period_id INTEGER REFERENCES fin_financial_periods(id),
        department_id INTEGER,
        status VARCHAR(20) DEFAULT 'draft',
        total_gross_salary NUMERIC(15,2) DEFAULT 0,
        total_pf_employee NUMERIC(15,2) DEFAULT 0,
        total_pf_employer NUMERIC(15,2) DEFAULT 0,
        total_esi_employee NUMERIC(15,2) DEFAULT 0,
        total_esi_employer NUMERIC(15,2) DEFAULT 0,
        total_pt NUMERIC(15,2) DEFAULT 0,
        total_tds NUMERIC(15,2) DEFAULT 0,
        total_deductions NUMERIC(15,2) DEFAULT 0,
        total_net_salary NUMERIC(15,2) DEFAULT 0,
        employee_count INTEGER DEFAULT 0,
        calculated_by INTEGER,
        approved_by INTEGER,
        approved_at TIMESTAMP,
        processed_at TIMESTAMP,
        journal_entry_id INTEGER REFERENCES fin_journal_entries(id),
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS fin_payroll_lines (
        id SERIAL PRIMARY KEY,
        payroll_run_id INTEGER NOT NULL REFERENCES fin_payroll_runs(id) ON DELETE CASCADE,
        employee_id INTEGER NOT NULL,
        basic_salary NUMERIC(15,2) DEFAULT 0,
        hra NUMERIC(15,2) DEFAULT 0,
        da NUMERIC(15,2) DEFAULT 0,
        conveyance NUMERIC(15,2) DEFAULT 0,
        medical_allowance NUMERIC(15,2) DEFAULT 0,
        special_allowance NUMERIC(15,2) DEFAULT 0,
        overtime_amount NUMERIC(15,2) DEFAULT 0,
        other_earnings NUMERIC(15,2) DEFAULT 0,
        gross_salary NUMERIC(15,2) DEFAULT 0,
        pf_employee NUMERIC(15,2) DEFAULT 0,
        esi_employee NUMERIC(15,2) DEFAULT 0,
        pt NUMERIC(15,2) DEFAULT 0,
        tds_salary NUMERIC(15,2) DEFAULT 0,
        advance_recovery NUMERIC(15,2) DEFAULT 0,
        loan_recovery NUMERIC(15,2) DEFAULT 0,
        other_deductions NUMERIC(15,2) DEFAULT 0,
        total_deductions NUMERIC(15,2) DEFAULT 0,
        pf_employer NUMERIC(15,2) DEFAULT 0,
        esi_employer NUMERIC(15,2) DEFAULT 0,
        net_salary NUMERIC(15,2) DEFAULT 0,
        bank_account_number VARCHAR(50),
        ifsc_code VARCHAR(20),
        working_days INTEGER DEFAULT 0,
        leave_days INTEGER DEFAULT 0,
        overtime_hours NUMERIC(5,2) DEFAULT 0,
        payment_status VARCHAR(20) DEFAULT 'pending',
        utr_number VARCHAR(50)
      );

      CREATE TABLE IF NOT EXISTS fin_gst_transactions (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        transaction_type VARCHAR(10) NOT NULL CHECK (transaction_type IN ('sale','purchase')),
        source_type VARCHAR(20),
        source_id INTEGER,
        transaction_date DATE NOT NULL,
        period_id INTEGER REFERENCES fin_financial_periods(id),
        gstin_party VARCHAR(20),
        party_name VARCHAR(200),
        hsn_sac_code VARCHAR(20),
        taxable_amount NUMERIC(15,2) DEFAULT 0,
        cgst_rate NUMERIC(5,2) DEFAULT 0,
        cgst_amount NUMERIC(15,2) DEFAULT 0,
        sgst_rate NUMERIC(5,2) DEFAULT 0,
        sgst_amount NUMERIC(15,2) DEFAULT 0,
        igst_rate NUMERIC(5,2) DEFAULT 0,
        igst_amount NUMERIC(15,2) DEFAULT 0,
        total_tax NUMERIC(15,2) DEFAULT 0,
        itc_eligible BOOLEAN DEFAULT false,
        itc_claimed BOOLEAN DEFAULT false,
        gstr1_included BOOLEAN DEFAULT false,
        gstr3b_included BOOLEAN DEFAULT false,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS fin_tds_transactions (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        tds_section VARCHAR(10) NOT NULL,
        deductee_name VARCHAR(200) NOT NULL,
        deductee_pan VARCHAR(15),
        deductee_type VARCHAR(20) DEFAULT 'vendor',
        deductee_id INTEGER,
        transaction_date DATE NOT NULL,
        period_id INTEGER REFERENCES fin_financial_periods(id),
        gross_amount NUMERIC(15,2) DEFAULT 0,
        tds_rate NUMERIC(5,2) DEFAULT 0,
        tds_amount NUMERIC(15,2) DEFAULT 0,
        payment_reference VARCHAR(50),
        challan_number VARCHAR(30),
        challan_date DATE,
        bsr_code VARCHAR(10),
        form_16a_generated BOOLEAN DEFAULT false,
        quarter VARCHAR(5),
        financial_year VARCHAR(9),
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS fin_fixed_assets (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        asset_number VARCHAR(30),
        asset_name VARCHAR(200) NOT NULL,
        asset_category VARCHAR(30) DEFAULT 'other',
        asset_tag VARCHAR(50),
        department_id INTEGER,
        location VARCHAR(200),
        purchase_date DATE,
        purchase_cost NUMERIC(15,2) DEFAULT 0,
        supplier_id INTEGER REFERENCES fin_suppliers(id),
        depreciation_method VARCHAR(5) DEFAULT 'slm',
        useful_life_years INTEGER DEFAULT 5,
        residual_value NUMERIC(15,2) DEFAULT 0,
        depreciation_rate NUMERIC(7,4) DEFAULT 0,
        accumulated_depreciation NUMERIC(15,2) DEFAULT 0,
        net_book_value NUMERIC(15,2) DEFAULT 0,
        insurance_policy VARCHAR(50),
        insurance_expiry DATE,
        insured_value NUMERIC(15,2),
        status VARCHAR(20) DEFAULT 'active',
        disposal_date DATE,
        disposal_value NUMERIC(15,2),
        disposal_reason TEXT,
        account_id INTEGER REFERENCES fin_account_master(id),
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        deleted_at TIMESTAMP,
        UNIQUE(org_id, asset_number)
      );

      CREATE TABLE IF NOT EXISTS fin_budgets (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        financial_year VARCHAR(9) NOT NULL,
        department_id INTEGER,
        account_id INTEGER REFERENCES fin_account_master(id),
        budget_type VARCHAR(10) DEFAULT 'expense',
        annual_budget NUMERIC(15,2) DEFAULT 0,
        q1_budget NUMERIC(15,2) DEFAULT 0,
        q2_budget NUMERIC(15,2) DEFAULT 0,
        q3_budget NUMERIC(15,2) DEFAULT 0,
        q4_budget NUMERIC(15,2) DEFAULT 0,
        monthly_budgets JSONB DEFAULT '{}',
        status VARCHAR(10) DEFAULT 'draft',
        approved_by INTEGER,
        approved_at TIMESTAMP,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS fin_budget_actuals (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        budget_id INTEGER REFERENCES fin_budgets(id),
        period_id INTEGER REFERENCES fin_financial_periods(id),
        account_id INTEGER REFERENCES fin_account_master(id),
        department_id INTEGER,
        budget_amount NUMERIC(15,2) DEFAULT 0,
        actual_amount NUMERIC(15,2) DEFAULT 0,
        variance_amount NUMERIC(15,2) DEFAULT 0,
        variance_percent NUMERIC(7,2) DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS fin_bank_reconciliations (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        bank_account_id INTEGER REFERENCES fin_account_master(id),
        reconciliation_date DATE NOT NULL,
        bank_closing_balance NUMERIC(15,2) DEFAULT 0,
        system_closing_balance NUMERIC(15,2) DEFAULT 0,
        difference NUMERIC(15,2) DEFAULT 0,
        status VARCHAR(20) DEFAULT 'in_progress',
        completed_by INTEGER,
        completed_at TIMESTAMP,
        notes TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS fin_bank_statements (
        id SERIAL PRIMARY KEY,
        bank_account_id INTEGER REFERENCES fin_account_master(id),
        transaction_date DATE NOT NULL,
        description TEXT,
        cheque_number VARCHAR(20),
        debit_amount NUMERIC(15,2) DEFAULT 0,
        credit_amount NUMERIC(15,2) DEFAULT 0,
        balance NUMERIC(15,2) DEFAULT 0,
        reconciliation_id INTEGER REFERENCES fin_bank_reconciliations(id),
        match_status VARCHAR(20) DEFAULT 'unmatched',
        uploaded_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS fin_corporate_master (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        company_name VARCHAR(200) NOT NULL,
        company_code VARCHAR(30),
        gstin VARCHAR(20),
        pan VARCHAR(15),
        hr_contact_name VARCHAR(200),
        hr_contact_email VARCHAR(200),
        hr_contact_phone VARCHAR(20),
        accounts_email VARCHAR(200),
        billing_address TEXT,
        credit_limit NUMERIC(15,2) DEFAULT 0,
        current_outstanding NUMERIC(15,2) DEFAULT 0,
        credit_days INTEGER DEFAULT 30,
        discount_percent NUMERIC(5,2) DEFAULT 0,
        covered_services JSONB DEFAULT '[]',
        employee_count INTEGER DEFAULT 0,
        contract_start DATE,
        contract_end DATE,
        is_active BOOLEAN DEFAULT true,
        notes TEXT,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        deleted_at TIMESTAMP,
        UNIQUE(org_id, company_code)
      );

      CREATE TABLE IF NOT EXISTS fin_corporate_invoices (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        branch_id INTEGER DEFAULT 1,
        invoice_number VARCHAR(50),
        corporate_id INTEGER NOT NULL REFERENCES fin_corporate_master(id),
        invoice_period_start DATE,
        invoice_period_end DATE,
        invoice_date DATE NOT NULL,
        due_date DATE,
        gross_amount NUMERIC(15,2) DEFAULT 0,
        discount_amount NUMERIC(15,2) DEFAULT 0,
        taxable_amount NUMERIC(15,2) DEFAULT 0,
        gst_amount NUMERIC(15,2) DEFAULT 0,
        total_amount NUMERIC(15,2) DEFAULT 0,
        amount_paid NUMERIC(15,2) DEFAULT 0,
        amount_outstanding NUMERIC(15,2) DEFAULT 0,
        status VARCHAR(20) DEFAULT 'draft',
        bill_ids JSONB DEFAULT '[]',
        generated_by INTEGER,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(org_id, invoice_number)
      );

      CREATE TABLE IF NOT EXISTS fin_purchase_invoice_items (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES fin_purchase_invoices(id) ON DELETE CASCADE,
        line_number INTEGER NOT NULL DEFAULT 1,
        item_id INTEGER,
        po_item_id INTEGER,
        description VARCHAR(300),
        quantity NUMERIC(14,3) NOT NULL DEFAULT 0,
        unit_price NUMERIC(14,4) NOT NULL DEFAULT 0,
        line_total NUMERIC(15,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_fin_pi_items_invoice ON fin_purchase_invoice_items(invoice_id);

      CREATE TABLE IF NOT EXISTS fin_match_tolerances (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL,
        branch_id INTEGER,
        qty_tolerance_pct NUMERIC(6,3) NOT NULL DEFAULT 2,
        price_tolerance_pct NUMERIC(6,3) NOT NULL DEFAULT 2,
        total_tolerance_pct NUMERIC(6,3) NOT NULL DEFAULT 1,
        qty_tolerance_abs NUMERIC(14,3) NOT NULL DEFAULT 0,
        price_tolerance_abs NUMERIC(14,4) NOT NULL DEFAULT 0,
        total_tolerance_abs NUMERIC(15,2) NOT NULL DEFAULT 0,
        updated_by INTEGER,
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(org_id, branch_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_fin_match_tol_org_default ON fin_match_tolerances(org_id) WHERE branch_id IS NULL;

      CREATE TABLE IF NOT EXISTS fin_match_tolerances_history (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL,
        branch_id INTEGER,
        action VARCHAR(20) NOT NULL,
        prev_qty_tolerance_pct NUMERIC(6,3),
        prev_price_tolerance_pct NUMERIC(6,3),
        prev_total_tolerance_pct NUMERIC(6,3),
        prev_qty_tolerance_abs NUMERIC(14,3),
        prev_price_tolerance_abs NUMERIC(14,4),
        prev_total_tolerance_abs NUMERIC(15,2),
        new_qty_tolerance_pct NUMERIC(6,3),
        new_price_tolerance_pct NUMERIC(6,3),
        new_total_tolerance_pct NUMERIC(6,3),
        new_qty_tolerance_abs NUMERIC(14,3),
        new_price_tolerance_abs NUMERIC(14,4),
        new_total_tolerance_abs NUMERIC(15,2),
        changed_by INTEGER,
        changed_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_fin_match_tol_hist_scope ON fin_match_tolerances_history(org_id, branch_id, changed_at DESC);

      CREATE INDEX IF NOT EXISTS idx_fin_journal_entries_date ON fin_journal_entries(entry_date);
      CREATE INDEX IF NOT EXISTS idx_fin_journal_entries_period ON fin_journal_entries(period_id);
      CREATE INDEX IF NOT EXISTS idx_fin_journal_entries_status ON fin_journal_entries(status);
      CREATE INDEX IF NOT EXISTS idx_fin_journal_lines_account ON fin_journal_lines(account_id);
      CREATE INDEX IF NOT EXISTS idx_fin_journal_lines_entry ON fin_journal_lines(journal_entry_id);
      CREATE INDEX IF NOT EXISTS idx_fin_gst_period ON fin_gst_transactions(period_id);
      CREATE INDEX IF NOT EXISTS idx_fin_tds_period ON fin_tds_transactions(period_id);
      CREATE INDEX IF NOT EXISTS idx_fin_purchase_invoices_supplier ON fin_purchase_invoices(supplier_id);
      CREATE INDEX IF NOT EXISTS idx_fin_fixed_assets_status ON fin_fixed_assets(status);
    `);

    // Phase 2c: drop legacy DEFAULT 1 on org_id/branch_id from existing installs.
    // The CREATE TABLE statements above retain `DEFAULT 1` for backward
    // compatibility with already-deployed databases that have rows depending
    // on the column not being NULL during the boot. ALTER COLUMN DROP DEFAULT
    // is idempotent and safe to run on every boot — it removes the silent
    // tenant-1 routing for any future inserts that fail to specify a value.
    await client.query(`
      ALTER TABLE fin_account_master       ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_financial_periods    ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_journal_entries      ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_journal_entries      ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_suppliers            ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_purchase_invoices    ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_purchase_invoices    ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_vendor_payments      ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_vendor_payments      ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_payroll_runs         ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_payroll_runs         ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_gst_transactions     ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_gst_transactions     ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_tds_transactions     ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_tds_transactions     ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_fixed_assets         ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_fixed_assets         ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_budgets              ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_budgets              ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_budget_actuals       ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_budget_actuals       ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE fin_bank_reconciliations ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_corporate_master     ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_corporate_invoices   ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE fin_corporate_invoices   ALTER COLUMN branch_id DROP DEFAULT;
    `);

    // Task #158: advance vendor payments — supports paying a supplier
    // before any invoice arrives. is_advance=true skips invoice allocation
    // and posts to the "Advance to Suppliers" asset account (1150).
    // advance_outstanding tracks the remaining gross balance available to
    // settle against future invoices; advance_settlements records each
    // match as { invoice_id, amount, settled_at, journal_entry_id }.
    await client.query(`
      ALTER TABLE fin_vendor_payments ADD COLUMN IF NOT EXISTS is_advance BOOLEAN DEFAULT false;
      ALTER TABLE fin_vendor_payments ADD COLUMN IF NOT EXISTS advance_outstanding NUMERIC(15,2);
      ALTER TABLE fin_vendor_payments ADD COLUMN IF NOT EXISTS advance_settlements JSONB DEFAULT '[]';
    `);

    // Three-way-match additions on fin_purchase_invoices
    await client.query(`
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS po_id INTEGER;
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS match_status VARCHAR(20);
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS match_result JSONB;
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS match_overridden BOOLEAN DEFAULT false;
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS override_reason TEXT;
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS override_by INTEGER;
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS override_at TIMESTAMP;
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS source_type VARCHAR(20) DEFAULT 'manual';
      ALTER TABLE fin_purchase_invoices ADD COLUMN IF NOT EXISTS reversal_journal_entry_id INTEGER REFERENCES fin_journal_entries(id);
    `);

    // Task #159: link bank statement rows to the journal entry they settle.
    // Used by /finance/bank-recon/match to record one-click confirmations of
    // suggested vendor-payment ↔ bank-line pairings. The partial unique
    // index guarantees two statement rows can never claim the same journal
    // entry even under concurrent confirmations.
    await client.query(`
      ALTER TABLE fin_bank_statements ADD COLUMN IF NOT EXISTS matched_journal_entry_id INTEGER REFERENCES fin_journal_entries(id);
      ALTER TABLE fin_bank_statements ADD COLUMN IF NOT EXISTS matched_at TIMESTAMP;
      ALTER TABLE fin_bank_statements ADD COLUMN IF NOT EXISTS matched_by INTEGER;
      ALTER TABLE fin_bank_statements ADD COLUMN IF NOT EXISTS match_method VARCHAR(20);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_fin_bank_statements_matched_je
        ON fin_bank_statements(matched_journal_entry_id)
        WHERE matched_journal_entry_id IS NOT NULL;
    `);

    // Task #773: per-organisation / per-bank-account toggle controlling
    // whether POST /finance/bank-recon/statement auto-links high-confidence
    // pairs (exact amount + UTR or cheque match + same day) at upload time.
    // A row with bank_account_id IS NULL is the org-wide default; a row with
    // a specific bank_account_id overrides that default for just that
    // account. Both partial unique indexes prevent duplicate config rows.
    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_bank_recon_settings (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL,
        bank_account_id INTEGER REFERENCES fin_account_master(id),
        auto_match_enabled BOOLEAN NOT NULL DEFAULT true,
        date_window_days INTEGER NOT NULL DEFAULT 0,
        amount_tolerance NUMERIC(14,2) NOT NULL DEFAULT 0,
        require_utr BOOLEAN NOT NULL DEFAULT false,
        updated_by INTEGER,
        updated_at TIMESTAMP DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_fin_bank_recon_settings_account
        ON fin_bank_recon_settings(org_id, bank_account_id)
        WHERE bank_account_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_fin_bank_recon_settings_org_default
        ON fin_bank_recon_settings(org_id)
        WHERE bank_account_id IS NULL;
      -- Task #850: per-account tolerance knobs. Added via ALTER so existing
      -- deployments (rows created under Task #773) pick up the new columns
      -- with the strict defaults that preserve today's auto-match behaviour:
      -- same calendar day (window 0), exact amount (tolerance 0), and
      -- UTR-or-cheque hits allowed (require_utr false).
      ALTER TABLE fin_bank_recon_settings ADD COLUMN IF NOT EXISTS date_window_days INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE fin_bank_recon_settings ADD COLUMN IF NOT EXISTS amount_tolerance NUMERIC(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE fin_bank_recon_settings ADD COLUMN IF NOT EXISTS require_utr BOOLEAN NOT NULL DEFAULT false;
    `);

    // Task #103: GRN ↔ Purchase invoice link table.
    // UNIQUE(grn_id) is the idempotency guard preventing the same GRN from
    // producing two auto-drafted bills (or being attached to two drafts).
    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_purchase_invoice_grns (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES fin_purchase_invoices(id) ON DELETE CASCADE,
        grn_id INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(grn_id)
      );
      CREATE INDEX IF NOT EXISTS idx_fin_pi_grns_invoice ON fin_purchase_invoice_grns(invoice_id);
    `);

    console.log("[Finance] Tables bootstrapped successfully");
  } catch (e: any) {
    console.error("[Finance] Bootstrap error:", e.message);
  } finally {
    client.release();
  }
}

async function seedChartOfAccounts(orgId: number) {
  const existing = await pool.query(`SELECT COUNT(*) FROM fin_account_master WHERE org_id = $1`, [orgId]);
  if (parseInt(existing.rows[0].count) > 0) return;

  console.log("[Finance] Seeding Chart of Accounts...");
  const accounts = [
    { code: '1000', name: 'Assets', type: 'asset', subtype: null, level: 1, posting: false, balType: 'debit' },
    { code: '1100', name: 'Current Assets', type: 'asset', subtype: null, level: 2, posting: false, balType: 'debit', parent: '1000' },
    { code: '1101', name: 'Cash in Hand', type: 'asset', subtype: 'cash', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1102', name: 'Petty Cash', type: 'asset', subtype: 'cash', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1110', name: 'Bank Accounts', type: 'asset', subtype: null, level: 2, posting: false, balType: 'debit', parent: '1100' },
    { code: '1111', name: 'SBI Current Account', type: 'asset', subtype: 'bank', level: 3, posting: true, balType: 'debit', parent: '1110', isBank: true, bankName: 'State Bank of India', bankAccNo: '30XXXXXX4567', ifsc: 'SBIN0001234' },
    { code: '1112', name: 'HDFC Current Account', type: 'asset', subtype: 'bank', level: 3, posting: true, balType: 'debit', parent: '1110', isBank: true, bankName: 'HDFC Bank', bankAccNo: '50XXXXXX8901', ifsc: 'HDFC0001234' },
    { code: '1113', name: 'ICICI Savings Account', type: 'asset', subtype: 'bank', level: 3, posting: true, balType: 'debit', parent: '1110', isBank: true, bankName: 'ICICI Bank', bankAccNo: '60XXXXXX2345', ifsc: 'ICIC0001234' },
    { code: '1120', name: 'Accounts Receivable', type: 'asset', subtype: null, level: 2, posting: false, balType: 'debit', parent: '1100' },
    { code: '1121', name: 'Patient Receivables', type: 'asset', subtype: 'receivable', level: 3, posting: true, balType: 'debit', parent: '1120' },
    { code: '1122', name: 'TPA Receivables', type: 'asset', subtype: 'receivable', level: 3, posting: true, balType: 'debit', parent: '1120' },
    { code: '1123', name: 'Corporate Receivables', type: 'asset', subtype: 'receivable', level: 3, posting: true, balType: 'debit', parent: '1120' },
    { code: '1124', name: 'Govt Scheme Receivables', type: 'asset', subtype: 'receivable', level: 3, posting: true, balType: 'debit', parent: '1120' },
    { code: '1130', name: 'Inventory', type: 'asset', subtype: 'inventory', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1131', name: 'Medicine Inventory', type: 'asset', subtype: 'inventory', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1132', name: 'Consumable Inventory', type: 'asset', subtype: 'inventory', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1140', name: 'GST Input Tax Credit', type: 'asset', subtype: 'receivable', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1150', name: 'Advance to Suppliers', type: 'asset', subtype: 'receivable', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1160', name: 'UPI Collections Clearing', type: 'asset', subtype: 'bank', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1170', name: 'Card Collections Clearing', type: 'asset', subtype: 'bank', level: 3, posting: true, balType: 'debit', parent: '1100' },
    { code: '1200', name: 'Fixed Assets', type: 'asset', subtype: null, level: 2, posting: false, balType: 'debit', parent: '1000' },
    { code: '1201', name: 'Medical Equipment', type: 'asset', subtype: 'fixed_asset', level: 3, posting: true, balType: 'debit', parent: '1200' },
    { code: '1202', name: 'Furniture & Fixtures', type: 'asset', subtype: 'fixed_asset', level: 3, posting: true, balType: 'debit', parent: '1200' },
    { code: '1203', name: 'Computers & IT Equipment', type: 'asset', subtype: 'fixed_asset', level: 3, posting: true, balType: 'debit', parent: '1200' },
    { code: '1204', name: 'Vehicles', type: 'asset', subtype: 'fixed_asset', level: 3, posting: true, balType: 'debit', parent: '1200' },
    { code: '1205', name: 'Building', type: 'asset', subtype: 'fixed_asset', level: 3, posting: true, balType: 'debit', parent: '1200' },
    { code: '1210', name: 'Accumulated Depreciation', type: 'asset', subtype: 'fixed_asset', level: 2, posting: false, balType: 'credit', parent: '1200' },
    { code: '1211', name: 'Acc. Dep. - Medical Equipment', type: 'asset', subtype: 'fixed_asset', level: 3, posting: true, balType: 'credit', parent: '1210' },
    { code: '1212', name: 'Acc. Dep. - Furniture', type: 'asset', subtype: 'fixed_asset', level: 3, posting: true, balType: 'credit', parent: '1210' },
    { code: '1213', name: 'Acc. Dep. - Computers', type: 'asset', subtype: 'fixed_asset', level: 3, posting: true, balType: 'credit', parent: '1210' },

    { code: '2000', name: 'Liabilities', type: 'liability', subtype: null, level: 1, posting: false, balType: 'credit' },
    { code: '2100', name: 'Current Liabilities', type: 'liability', subtype: null, level: 2, posting: false, balType: 'credit', parent: '2000' },
    { code: '2101', name: 'Accounts Payable', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2102', name: 'Patient Advances', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2103', name: 'Salaries Payable', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2104', name: 'PF Payable', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2105', name: 'ESI Payable', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2106', name: 'TDS Payable', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2107', name: 'Professional Tax Payable', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2108', name: 'GST Payable - CGST', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2109', name: 'GST Payable - SGST', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2110', name: 'GST Payable - IGST', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2111', name: 'Security Deposits', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2100' },
    { code: '2200', name: 'Long-term Liabilities', type: 'liability', subtype: null, level: 2, posting: false, balType: 'credit', parent: '2000' },
    { code: '2201', name: 'Term Loan - Equipment', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2200' },
    { code: '2202', name: 'Term Loan - Building', type: 'liability', subtype: 'payable', level: 3, posting: true, balType: 'credit', parent: '2200' },

    { code: '3000', name: 'Equity', type: 'equity', subtype: null, level: 1, posting: false, balType: 'credit' },
    { code: '3001', name: 'Share Capital', type: 'equity', subtype: null, level: 3, posting: true, balType: 'credit', parent: '3000' },
    { code: '3002', name: 'Retained Earnings', type: 'equity', subtype: null, level: 3, posting: true, balType: 'credit', parent: '3000' },
    { code: '3003', name: 'Current Year P&L', type: 'equity', subtype: null, level: 3, posting: true, balType: 'credit', parent: '3000' },

    { code: '4000', name: 'Income', type: 'income', subtype: null, level: 1, posting: false, balType: 'credit' },
    { code: '4100', name: 'Patient Revenue', type: 'income', subtype: null, level: 2, posting: false, balType: 'credit', parent: '4000' },
    { code: '4101', name: 'OPD Consultation Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4102', name: 'IPD Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4103', name: 'Lab Investigation Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4104', name: 'Radiology Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4105', name: 'Pharmacy Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4106', name: 'Procedure Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4107', name: 'Room Rent Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4108', name: 'OT Charges Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4109', name: 'Nursing Charges Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4110', name: 'Emergency Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4111', name: 'Health Checkup Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4112', name: 'Ambulance Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4100' },
    { code: '4200', name: 'Other Income', type: 'income', subtype: null, level: 2, posting: false, balType: 'credit', parent: '4000' },
    { code: '4201', name: 'Canteen Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4200' },
    { code: '4202', name: 'Parking Revenue', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4200' },
    { code: '4203', name: 'Interest Income', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4200' },
    { code: '4204', name: 'Miscellaneous Income', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4200' },
    { code: '4205', name: 'Discount Received', type: 'income', subtype: 'revenue', level: 3, posting: true, balType: 'credit', parent: '4200' },

    { code: '5000', name: 'Expenses', type: 'expense', subtype: null, level: 1, posting: false, balType: 'debit' },
    { code: '5100', name: 'Staff Costs', type: 'expense', subtype: null, level: 2, posting: false, balType: 'debit', parent: '5000' },
    { code: '5101', name: 'Salaries & Wages', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5100' },
    { code: '5102', name: 'PF Employer Contribution', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5100' },
    { code: '5103', name: 'ESI Employer Contribution', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5100' },
    { code: '5104', name: 'Staff Welfare', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5100' },
    { code: '5105', name: 'Consultant Fees', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5100', tds: '194J' },
    { code: '5200', name: 'Medical Supplies', type: 'expense', subtype: null, level: 2, posting: false, balType: 'debit', parent: '5000' },
    { code: '5201', name: 'Medicines Consumed', type: 'expense', subtype: 'cogs', level: 3, posting: true, balType: 'debit', parent: '5200' },
    { code: '5202', name: 'Consumables Used', type: 'expense', subtype: 'cogs', level: 3, posting: true, balType: 'debit', parent: '5200' },
    { code: '5203', name: 'Lab Reagents & Kits', type: 'expense', subtype: 'cogs', level: 3, posting: true, balType: 'debit', parent: '5200' },
    { code: '5204', name: 'Radiology Consumables', type: 'expense', subtype: 'cogs', level: 3, posting: true, balType: 'debit', parent: '5200' },
    { code: '5205', name: 'Blood Bank Supplies', type: 'expense', subtype: 'cogs', level: 3, posting: true, balType: 'debit', parent: '5200' },
    { code: '5300', name: 'Operating Expenses', type: 'expense', subtype: null, level: 2, posting: false, balType: 'debit', parent: '5000' },
    { code: '5301', name: 'Electricity', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5302', name: 'Water Charges', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5303', name: 'Diesel / Generator', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5304', name: 'Housekeeping', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300', tds: '194C' },
    { code: '5305', name: 'Laundry', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300', tds: '194C' },
    { code: '5306', name: 'Security Services', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300', tds: '194C' },
    { code: '5307', name: 'Insurance', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5308', name: 'Rent', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300', tds: '194I' },
    { code: '5309', name: 'Repairs & Maintenance', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300', tds: '194C' },
    { code: '5310', name: 'Printing & Stationery', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5311', name: 'Telephone & Internet', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5312', name: 'Legal & Professional Fees', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300', tds: '194J' },
    { code: '5313', name: 'IT Software & Licenses', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300', tds: '194J' },
    { code: '5314', name: 'Biomedical Waste Management', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300', tds: '194C' },
    { code: '5315', name: 'Ambulance Operating Costs', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5316', name: 'Food & Dietary', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5317', name: 'Advertising & Marketing', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5318', name: 'Travel & Conveyance', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5319', name: 'Discount Given', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5320', name: 'Bad Debts Written Off', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5300' },
    { code: '5400', name: 'Depreciation', type: 'expense', subtype: null, level: 2, posting: false, balType: 'debit', parent: '5000' },
    { code: '5401', name: 'Dep. - Medical Equipment', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5400' },
    { code: '5402', name: 'Dep. - Furniture', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5400' },
    { code: '5403', name: 'Dep. - Computers', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5400' },
    { code: '5404', name: 'Dep. - Vehicles', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5400' },
    { code: '5500', name: 'Finance Costs', type: 'expense', subtype: null, level: 2, posting: false, balType: 'debit', parent: '5000' },
    { code: '5501', name: 'Interest on Term Loan', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5500' },
    { code: '5502', name: 'Bank Charges', type: 'expense', subtype: 'opex', level: 3, posting: true, balType: 'debit', parent: '5500' },
  ];

  const codeToId: Record<string, number> = {};

  for (const a of accounts) {
    const parentId = a.parent ? codeToId[a.parent] : null;
    const res = await pool.query(
      `INSERT INTO fin_account_master
        (org_id, account_code, account_name, account_type, account_subtype, parent_account_id, level, is_posting_account, balance_type, gst_applicable, tds_section, is_bank_account, bank_name, bank_account_number, ifsc_code, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,1)
       ON CONFLICT (org_id, account_code) DO NOTHING
       RETURNING id`,
      [orgId, a.code, a.name, a.type, a.subtype || null, parentId, a.level, a.posting, a.balType, (a as any).gst_applicable || false, (a as any).tds || null, (a as any).isBank || false, (a as any).bankName || null, (a as any).bankAccNo || null, (a as any).ifsc || null]
    );
    if (res.rows.length > 0) codeToId[a.code] = res.rows[0].id;
  }
  console.log(`[Finance] Seeded ${Object.keys(codeToId).length} accounts`);
}

async function seedFinancialPeriods(orgId: number) {
  const existing = await pool.query(`SELECT COUNT(*) FROM fin_financial_periods WHERE org_id = $1`, [orgId]);
  if (parseInt(existing.rows[0].count) > 0) return;

  console.log("[Finance] Seeding Financial Periods...");
  const years = [
    { fy: '2025-2026', startYear: 2025 },
    { fy: '2026-2027', startYear: 2026 },
  ];
  const months = ['April','May','June','July','August','September','October','November','December','January','February','March'];

  for (const yr of years) {
    for (let i = 0; i < 12; i++) {
      const pNum = i + 1;
      const actualMonth = (3 + i) % 12;
      const actualYear = i < 9 ? yr.startYear : yr.startYear + 1;
      const mDays = new Date(actualYear, actualMonth + 1, 0).getDate();
      const startDate = `${actualYear}-${String(actualMonth + 1).padStart(2, '0')}-01`;
      const endDate = `${actualYear}-${String(actualMonth + 1).padStart(2, '0')}-${mDays}`;
      const name = `${months[i]} ${actualYear}`;

      const now = new Date();
      const periodStart = new Date(startDate);
      let status = 'closed';
      if (periodStart.getFullYear() === now.getFullYear() && periodStart.getMonth() === now.getMonth()) status = 'open';
      else if (periodStart > now) status = 'open';

      await pool.query(
        `INSERT INTO fin_financial_periods (org_id, financial_year, period_number, period_name, start_date, end_date, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (org_id, financial_year, period_number) DO NOTHING`,
        [orgId, yr.fy, pNum, name, startDate, endDate, status]
      );
    }
  }
  console.log("[Finance] Seeded financial periods for 2025-2026 and 2026-2027");
}

bootstrapFinanceTables().then(() => {
  seedChartOfAccounts(1).catch(e => console.error("[Finance] COA seed error:", e.message));
  seedFinancialPeriods(1).catch(e => console.error("[Finance] Period seed error:", e.message));
}).catch(e => console.error("[Finance] Bootstrap failed:", e.message));


// ═══════════════════════════════════════════════════════
// CHART OF ACCOUNTS
// ═══════════════════════════════════════════════════════

router.get("/finance/accounts", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { tree } = req.query;
    const result = await pool.query(
      `SELECT * FROM fin_account_master WHERE org_id = $1 AND deleted_at IS NULL ORDER BY account_code`,
      [orgId]
    );
    if (tree === 'true') {
      const accounts = result.rows;
      const map = new Map<number, any>();
      accounts.forEach((a: any) => { a.children = []; map.set(a.id, a); });
      const roots: any[] = [];
      accounts.forEach((a: any) => {
        if (a.parent_account_id && map.has(a.parent_account_id)) {
          map.get(a.parent_account_id).children.push(a);
        } else {
          roots.push(a);
        }
      });
      return res.json(roots);
    }
    return res.json(result.rows);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/accounts", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, userId } = getUser(req);
    const { account_code, account_name, account_type, account_subtype, parent_account_id, level, is_posting_account, gst_applicable, tds_section, is_bank_account, bank_name, bank_account_number, ifsc_code } = req.body;
    const result = await pool.query(
      `INSERT INTO fin_account_master (org_id, account_code, account_name, account_type, account_subtype, parent_account_id, level, is_posting_account, gst_applicable, tds_section, is_bank_account, bank_name, bank_account_number, ifsc_code, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [orgId, account_code, account_name, account_type, account_subtype || null, parent_account_id || null, level || 3, is_posting_account !== false, gst_applicable || false, tds_section || null, is_bank_account || false, bank_name || null, bank_account_number || null, ifsc_code || null, userId]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.put("/finance/accounts/:id", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const { account_name, account_subtype, gst_applicable, tds_section, is_active, is_bank_account, bank_name, bank_account_number, ifsc_code } = req.body;
    const result = await pool.query(
      `UPDATE fin_account_master SET account_name=COALESCE($1,account_name), account_subtype=COALESCE($2,account_subtype), gst_applicable=COALESCE($3,gst_applicable), tds_section=COALESCE($4,tds_section), is_active=COALESCE($5,is_active), is_bank_account=COALESCE($6,is_bank_account), bank_name=COALESCE($7,bank_name), bank_account_number=COALESCE($8,bank_account_number), ifsc_code=COALESCE($9,ifsc_code), updated_by=$10, updated_at=NOW() WHERE id=$11 RETURNING *`,
      [account_name, account_subtype, gst_applicable, tds_section, is_active, is_bank_account, bank_name, bank_account_number, ifsc_code, userId, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/accounts/:id/ledger", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { from_date, to_date } = req.query;
    const fd = from_date || '2025-04-01';
    const td = to_date || new Date().toISOString().slice(0, 10);
    const lines = await pool.query(
      `SELECT jl.*, je.entry_number, je.entry_date, je.narration AS entry_narration, je.entry_type, je.status
       FROM fin_journal_lines jl
       JOIN fin_journal_entries je ON je.id = jl.journal_entry_id
       WHERE jl.account_id = $1 AND je.entry_date BETWEEN $2 AND $3 AND je.status = 'posted'
       ORDER BY je.entry_date, je.id`,
      [req.params.id, fd, td]
    );
    let runningBalance = 0;
    const ledger = lines.rows.map((l: any) => {
      runningBalance += parseFloat(l.debit_amount || 0) - parseFloat(l.credit_amount || 0);
      return { ...l, running_balance: runningBalance };
    });
    res.json(ledger);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// FINANCIAL PERIODS
// ═══════════════════════════════════════════════════════

router.get("/finance/periods", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT * FROM fin_financial_periods WHERE org_id = $1 ORDER BY financial_year, period_number`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/periods/:id/close", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const result = await pool.query(
      `UPDATE fin_financial_periods SET status='closed', closed_by=$1, closed_at=NOW() WHERE id=$2 AND status='open' RETURNING *`,
      [userId, req.params.id]
    );
    if (result.rows.length === 0) return res.status(400).json({ error: "Period not open or not found" });
    return res.json(result.rows[0]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// JOURNAL ENTRIES
// ═══════════════════════════════════════════════════════

// `executor` lets callers pass an in-transaction `client` so consecutive
// inserts in the same transaction (e.g. the multi-entry /void-with-reversals
// path) see each other's uncommitted rows and don't collide on entry_number.
async function getNextEntryNumber(
  orgId: number,
  branchId: number,
  executor: { query: (text: string, params?: any[]) => Promise<{ rows: any[] }> } = pool,
): Promise<string> {
  const now = new Date();
  const fy = now.getMonth() >= 3 ? `${now.getFullYear()}-${String(now.getFullYear() + 1).slice(2)}` : `${now.getFullYear() - 1}-${String(now.getFullYear()).slice(2)}`;
  const count = await executor.query(
    `SELECT COUNT(*) FROM fin_journal_entries WHERE org_id = $1`,
    [orgId]
  );
  const num = parseInt(count.rows[0].count) + 1;
  return `JV/${fy}/BR${branchId}/${String(num).padStart(6, '0')}`;
}

// ─── Task #103: GRN → draft purchase invoice helpers ────────────────────────

async function findOrCreateSupplierForVendor(client: any, orgId: number, vendorId: number): Promise<number> {
  const v = await client.query(`SELECT * FROM inv_vendors WHERE id = $1`, [vendorId]);
  if (v.rows.length === 0) throw new Error(`vendor_not_found:${vendorId}`);
  const vendor = v.rows[0];

  if (vendor.gstin) {
    const byGst = await client.query(
      `SELECT id FROM fin_suppliers WHERE org_id=$1 AND gstin=$2 AND deleted_at IS NULL LIMIT 1`,
      [orgId, vendor.gstin],
    );
    if (byGst.rows.length > 0) return byGst.rows[0].id;
  }
  const byName = await client.query(
    `SELECT id FROM fin_suppliers WHERE org_id=$1 AND lower(supplier_name)=lower($2) AND deleted_at IS NULL LIMIT 1`,
    [orgId, vendor.name],
  );
  if (byName.rows.length > 0) return byName.rows[0].id;

  const ins = await client.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code, supplier_type, gstin, pan, address, contact_person, email, phone)
     VALUES ($1,$2,$3,'other',$4,$5,$6,$7,$8,$9) RETURNING id`,
    [orgId, vendor.name, `V${vendorId}`, vendor.gstin, vendor.pan, vendor.address, vendor.contact_person, vendor.email, vendor.phone],
  );
  return ins.rows[0].id;
}

/**
 * Create a draft purchase invoice prefilled from one or more approved GRNs of
 * the same vendor / branch / PO. Returns the existing draft when one is
 * already linked to any of the GRNs (idempotency for auto-draft on approval).
 *
 * If `client` is supplied, the caller owns the transaction; otherwise this
 * helper opens its own connection + BEGIN/COMMIT.
 */
export async function createDraftInvoiceFromGrns(
  grnIds: number[],
  opts: { orgId: number; createdBy?: number | null; sourceType?: 'auto_grn' | 'manual_grn'; client?: any },
): Promise<any> {
  if (!grnIds.length) throw new Error("grn_ids_required");
  const sourceType = opts.sourceType || 'manual_grn';
  const externalClient = opts.client;
  const client = externalClient || await pool.connect();
  const ownTx = !externalClient;
  try {
    if (ownTx) await client.query("BEGIN");

    // Idempotency: if ANY of the requested GRNs is already linked, return that invoice
    const existingLink = await client.query(
      `SELECT l.invoice_id, l.grn_id FROM fin_purchase_invoice_grns l WHERE l.grn_id = ANY($1::int[]) LIMIT 1`,
      [grnIds],
    );
    if (existingLink.rows.length > 0) {
      const inv = await client.query(`SELECT * FROM fin_purchase_invoices WHERE id=$1`, [existingLink.rows[0].invoice_id]);
      if (ownTx) await client.query("COMMIT");
      return { invoice: inv.rows[0], existing: true, linked_grn_id: existingLink.rows[0].grn_id };
    }

    const grns = await client.query(
      `SELECT * FROM inv_grn WHERE id = ANY($1::int[])`,
      [grnIds],
    );
    if (grns.rows.length !== grnIds.length) {
      throw new Error("grns_not_found_or_partial");
    }
    const vendorIds = new Set<number>(grns.rows.map((g: any) => Number(g.vendor_id)));
    if (vendorIds.size > 1) throw new Error("grns_have_different_vendors");
    const branchIds = new Set<number>(grns.rows.map((g: any) => Number(g.branch_id)));
    if (branchIds.size > 1) throw new Error("grns_have_different_branches");
    const poIds = new Set<number>(
      grns.rows.map((g: any) => g.po_id).filter((p: any) => p != null).map((p: any) => Number(p)),
    );
    if (poIds.size > 1) throw new Error("grns_have_different_pos");

    const vendorId = [...vendorIds][0];
    const branchId = [...branchIds][0];
    const poId = poIds.size === 1 ? [...poIds][0] : null;

    const supplierId = await findOrCreateSupplierForVendor(client, opts.orgId, vendorId);

    // Sum header tax/totals across all GRNs.
    let taxable = 0, cgst = 0, sgst = 0, igst = 0, gross = 0;
    for (const g of grns.rows) {
      taxable += Number(g.taxable_amount || 0);
      cgst    += Number(g.cgst_amount || 0);
      sgst    += Number(g.sgst_amount || 0);
      igst    += Number(g.igst_amount || 0);
      gross   += Number(g.invoice_amount || 0);
    }
    const totalTax = cgst + sgst + igst;
    // If GRN didn't carry taxable_amount (older rows), back-fill from invoice_amount - tax.
    if (taxable === 0 && gross > 0) taxable = Math.max(0, gross - totalTax);
    const total = taxable + totalTax;
    const netPayable = total;

    // System reference + invoice_number default to first GRN's invoice number when present.
    const now = new Date();
    const fy = now.getMonth() >= 3
      ? `${now.getFullYear()}-${String(now.getFullYear() + 1).slice(2)}`
      : `${now.getFullYear() - 1}-${String(now.getFullYear()).slice(2)}`;
    const cnt = await client.query(`SELECT COUNT(*) FROM fin_purchase_invoices WHERE org_id = $1`, [opts.orgId]);
    const sysRef = `PI/${fy}/${String(parseInt(cnt.rows[0].count) + 1).padStart(6, '0')}`;

    const firstGrn = grns.rows[0];
    const invoiceDate = firstGrn.invoice_date || firstGrn.receive_date;
    const invoiceNumber = firstGrn.invoice_number || null;

    const period = await getCurrentPeriod(opts.orgId);
    const threeWay = poId != null;

    const ins = await client.query(
      `INSERT INTO fin_purchase_invoices (
         org_id, branch_id, invoice_number, system_reference, supplier_id,
         invoice_date, due_date, period_id,
         gross_amount, discount_amount, taxable_amount,
         cgst_amount, sgst_amount, igst_amount,
         total_amount, tds_amount, net_payable, amount_outstanding,
         status, three_way_match, po_id, source_type, created_by, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$11,$12,$13,$14,0,$15,$15,'draft',$16,$17,$18,$19,$20)
       RETURNING *`,
      [
        opts.orgId, branchId ?? null, invoiceNumber, sysRef, supplierId,
        invoiceDate, invoiceDate, period?.id ?? null,
        gross || total, taxable, cgst, sgst, igst,
        total, netPayable,
        threeWay, poId, sourceType, opts.createdBy ?? null,
        `Auto-drafted from GRN ${grns.rows.map((g: any) => g.grn_number).join(", ")}`,
      ],
    );
    const invoice = ins.rows[0];

    // Aggregate items across GRNs by (po_item_id || item_id+rate) to mirror the GRN line shape.
    const grnItems = await client.query(
      `SELECT gi.*, i.name AS item_name, i.item_code
       FROM inv_grn_items gi
       LEFT JOIN inv_items i ON i.id = gi.item_id
       WHERE gi.grn_id = ANY($1::int[]) AND gi.quantity_accepted > 0
       ORDER BY gi.grn_id, gi.id`,
      [grnIds],
    );

    // Optionally fetch PO items to find a po_item_id match by item_id when poId is set.
    let poItemByItemId: Record<number, number> = {};
    if (poId != null) {
      const poItems = await client.query(`SELECT id, item_id FROM inv_po_items WHERE po_id=$1`, [poId]);
      for (const p of poItems.rows) poItemByItemId[Number(p.item_id)] = Number(p.id);
    }

    let lineNo = 1;
    for (const g of grnItems.rows) {
      const qty = Number(g.quantity_accepted);
      const price = Number(g.unit_rate);
      const lineTotal = Number(g.taxable_amount || (qty * price).toFixed(2));
      await client.query(
        `INSERT INTO fin_purchase_invoice_items (invoice_id, line_number, item_id, po_item_id, description, quantity, unit_price, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          invoice.id, lineNo++, g.item_id,
          poItemByItemId[Number(g.item_id)] ?? null,
          `${g.item_code ?? ''} ${g.item_name ?? ''}`.trim() || null,
          qty, price, lineTotal,
        ],
      );
    }

    // Link all GRNs (UNIQUE(grn_id) enforces no double-link).
    for (const gid of grnIds) {
      await client.query(
        `INSERT INTO fin_purchase_invoice_grns (invoice_id, grn_id) VALUES ($1, $2)
         ON CONFLICT (grn_id) DO NOTHING`,
        [invoice.id, gid],
      );
    }

    if (ownTx) await client.query("COMMIT");
    return { invoice, existing: false };
  } catch (e) {
    if (ownTx) await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    if (ownTx) client.release();
  }
}

async function getCurrentPeriod(orgId: number): Promise<any> {
  const result = await pool.query(
    `SELECT * FROM fin_financial_periods WHERE org_id = $1 AND status = 'open' ORDER BY start_date LIMIT 1`,
    [orgId]
  );
  return result.rows[0] || null;
}

router.get("/finance/journals", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { status, entry_type, from_date, to_date, page = '1', limit = '50' } = req.query;
    let q = `SELECT je.*, p.period_name FROM fin_journal_entries je LEFT JOIN fin_financial_periods p ON p.id = je.period_id WHERE je.org_id = $1`;
    const params: any[] = [orgId];
    const idxRef = { i: 2 };
    if (status) { q += ` AND je.status = $${idxRef.i++}`; params.push(status); }
    if (entry_type) { q += ` AND je.entry_type = $${idxRef.i++}`; params.push(entry_type); }
    if (from_date) { q += ` AND je.entry_date >= $${idxRef.i++}`; params.push(from_date); }
    if (to_date) { q += ` AND je.entry_date <= $${idxRef.i++}`; params.push(to_date); }
    q = appendBranchClause(req, q, params, "je.branch_id", idxRef);
    q += ` ORDER BY je.entry_date DESC, je.id DESC LIMIT $${idxRef.i++} OFFSET $${idxRef.i++}`;
    params.push(parseInt(limit as string), (parseInt(page as string) - 1) * parseInt(limit as string));
    const result = await pool.query(q, params);
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/journals/:id", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const entry = await pool.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [req.params.id]);
    if (entry.rows.length === 0) return res.status(404).json({ error: "Not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), entry.rows[0].branch_id)) return res.status(403).json({ error: "Forbidden: out of branch scope" });
    const lines = await pool.query(
      `SELECT jl.*, a.account_code, a.account_name FROM fin_journal_lines jl JOIN fin_account_master a ON a.id = jl.account_id WHERE jl.journal_entry_id = $1 ORDER BY jl.line_number`,
      [req.params.id]
    );
    return res.json({ ...entry.rows[0], lines: lines.rows });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/journals", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, branchId, userId } = getUser(req);
    const { entry_date, entry_type, narration, lines, source_module, source_id } = req.body;
    if (!lines || lines.length < 2) return res.status(400).json({ error: "At least 2 lines required" });

    const totalDebit = lines.reduce((s: number, l: any) => s + parseFloat(l.debit_amount || 0), 0);
    const totalCredit = lines.reduce((s: number, l: any) => s + parseFloat(l.credit_amount || 0), 0);
    if (Math.abs(totalDebit - totalCredit) > 0.01) {
      return res.status(400).json({ error: `Entry not balanced. Debits: ${totalDebit.toFixed(2)} | Credits: ${totalCredit.toFixed(2)} | Difference: ${(totalDebit - totalCredit).toFixed(2)}` });
    }

    const period = await getCurrentPeriod(orgId);
    if (!period) return res.status(400).json({ error: "No open financial period found" });

    const entryNumber = await getNextEntryNumber(orgId, branchId);
    const entryRes = await pool.query(
      `INSERT INTO fin_journal_entries (org_id, branch_id, entry_number, entry_date, period_id, entry_type, narration, total_debit, total_credit, status, source_module, source_id, prepared_by, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',$10,$11,$12,$12) RETURNING *`,
      [orgId, branchId, entryNumber, entry_date || new Date().toISOString().slice(0, 10), period.id, entry_type || 'manual', narration, totalDebit, totalCredit, source_module || null, source_id || null, userId]
    );
    const entryId = entryRes.rows[0].id;

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      await pool.query(
        `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, cost_centre, narration)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [entryId, i + 1, l.account_id, l.debit_amount || 0, l.credit_amount || 0, l.cost_centre || null, l.narration || null]
      );
    }

    const fullEntry = await pool.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [entryId]);
    const fullLines = await pool.query(`SELECT jl.*, a.account_code, a.account_name FROM fin_journal_lines jl JOIN fin_account_master a ON a.id = jl.account_id WHERE jl.journal_entry_id = $1 ORDER BY jl.line_number`, [entryId]);
    return res.json({ ...fullEntry.rows[0], lines: fullLines.rows });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/journals/:id/approve", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const entry = await pool.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [req.params.id]);
    if (entry.rows.length === 0) return res.status(404).json({ error: "Not found" });
    if (entry.rows[0].status !== 'draft') return res.status(400).json({ error: "Only draft entries can be approved" });
    if (entry.rows[0].prepared_by === userId) return res.status(400).json({ error: "Maker-checker: approver must be different from preparer" });

    const result = await pool.query(
      `UPDATE fin_journal_entries SET approved_by = $1, updated_by = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [userId, req.params.id]
    );
    return res.json(result.rows[0]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/journals/:id/post", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entry = await client.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [req.params.id]);
    if (entry.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: "Not found" }); }
    if (entry.rows[0].status !== 'draft') { await client.query('ROLLBACK'); return res.status(400).json({ error: "Only draft entries can be posted" }); }

    const lines = await client.query(`SELECT * FROM fin_journal_lines WHERE journal_entry_id = $1`, [req.params.id]);
    for (const line of lines.rows) {
      const acct = await client.query(`SELECT * FROM fin_account_master WHERE id = $1`, [line.account_id]);
      if (acct.rows.length === 0) continue;
      const a = acct.rows[0];
      const debit = parseFloat(line.debit_amount || 0);
      const credit = parseFloat(line.credit_amount || 0);
      let balChange = 0;
      if (['asset', 'expense'].includes(a.account_type)) {
        balChange = debit - credit;
      } else {
        balChange = credit - debit;
      }
      await client.query(
        `UPDATE fin_account_master SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2`,
        [balChange, line.account_id]
      );
    }

    await client.query(
      `UPDATE fin_journal_entries SET status = 'posted', posted_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [req.params.id]
    );
    await client.query('COMMIT');

    const updated = await pool.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [req.params.id]);
    return res.json(updated.rows[0]);
  } catch (e: any) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: e.message });
  } finally {
    return client.release();
  }
});

router.post("/finance/journals/:id/reverse", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  const client = await pool.connect();
  try {
    const { orgId, branchId, userId } = getUser(req);
    await client.query('BEGIN');

    const entry = await client.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [req.params.id]);
    if (entry.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: "Not found" }); }
    if (entry.rows[0].status !== 'posted') { await client.query('ROLLBACK'); return res.status(400).json({ error: "Only posted entries can be reversed" }); }

    const period = await getCurrentPeriod(orgId);
    if (!period) { await client.query('ROLLBACK'); return res.status(400).json({ error: "No open period" }); }

    const origLines = await client.query(`SELECT * FROM fin_journal_lines WHERE journal_entry_id = $1`, [req.params.id]);
    const revNumber = await getNextEntryNumber(orgId, branchId);
    const revEntry = await client.query(
      `INSERT INTO fin_journal_entries (org_id, branch_id, entry_number, entry_date, period_id, entry_type, narration, total_debit, total_credit, status, source_module, source_id, is_reversal, prepared_by, created_by)
       VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6,$7,$8,'draft',NULL,NULL,true,$9,$9) RETURNING *`,
      [orgId, branchId, revNumber, period.id, entry.rows[0].entry_type, `Reversal of ${entry.rows[0].entry_number}: ${entry.rows[0].narration}`, entry.rows[0].total_debit, entry.rows[0].total_credit, userId]
    );

    for (const l of origLines.rows) {
      await client.query(
        `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, cost_centre, narration)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [revEntry.rows[0].id, l.line_number, l.account_id, l.credit_amount, l.debit_amount, l.cost_centre, `Reversal: ${l.narration || ''}`]
      );
    }

    await client.query(`UPDATE fin_journal_entries SET status='reversed', reversed_by=$1, updated_at=NOW() WHERE id=$2`, [revEntry.rows[0].id, req.params.id]);

    await client.query('COMMIT');
    return res.json(revEntry.rows[0]);
  } catch (e: any) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: e.message });
  } finally {
    return client.release();
  }
});


// ═══════════════════════════════════════════════════════
// FINANCIAL REPORTS
// ═══════════════════════════════════════════════════════

router.get("/finance/reports/trial-balance", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { from_date, to_date } = req.query;
    const fd = from_date || '2025-04-01';
    const td = to_date || new Date().toISOString().slice(0, 10);
    const result = await pool.query(
      `SELECT a.id, a.account_code, a.account_name, a.account_type, a.level,
              COALESCE(SUM(jl.debit_amount), 0) AS total_debit,
              COALESCE(SUM(jl.credit_amount), 0) AS total_credit,
              COALESCE(SUM(jl.debit_amount), 0) - COALESCE(SUM(jl.credit_amount), 0) AS net_balance
       FROM fin_account_master a
       LEFT JOIN fin_journal_lines jl ON jl.account_id = a.id
       LEFT JOIN fin_journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.entry_date BETWEEN $2 AND $3
       WHERE a.org_id = $1 AND a.is_posting_account = true AND a.deleted_at IS NULL
       GROUP BY a.id, a.account_code, a.account_name, a.account_type, a.level
       HAVING COALESCE(SUM(jl.debit_amount), 0) > 0 OR COALESCE(SUM(jl.credit_amount), 0) > 0 OR a.current_balance != 0
       ORDER BY a.account_code`,
      [orgId, fd, td]
    );
    const totals = result.rows.reduce((t: any, r: any) => ({
      total_debit: t.total_debit + parseFloat(r.total_debit),
      total_credit: t.total_credit + parseFloat(r.total_credit),
    }), { total_debit: 0, total_credit: 0 });
    res.json({ accounts: result.rows, totals });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/reports/pl", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { from_date, to_date } = req.query;
    const fd = from_date || '2025-04-01';
    const td = to_date || new Date().toISOString().slice(0, 10);

    const incomeRes = await pool.query(
      `SELECT a.account_code, a.account_name, a.account_subtype,
              COALESCE(SUM(jl.credit_amount) - SUM(jl.debit_amount), 0) AS amount
       FROM fin_account_master a
       LEFT JOIN fin_journal_lines jl ON jl.account_id = a.id
       LEFT JOIN fin_journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.entry_date BETWEEN $2 AND $3
       WHERE a.org_id = $1 AND a.account_type = 'income' AND a.is_posting_account = true AND a.deleted_at IS NULL
       GROUP BY a.id ORDER BY a.account_code`,
      [orgId, fd, td]
    );

    const expenseRes = await pool.query(
      `SELECT a.account_code, a.account_name, a.account_subtype,
              COALESCE(SUM(jl.debit_amount) - SUM(jl.credit_amount), 0) AS amount
       FROM fin_account_master a
       LEFT JOIN fin_journal_lines jl ON jl.account_id = a.id
       LEFT JOIN fin_journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.entry_date BETWEEN $2 AND $3
       WHERE a.org_id = $1 AND a.account_type = 'expense' AND a.is_posting_account = true AND a.deleted_at IS NULL
       GROUP BY a.id ORDER BY a.account_code`,
      [orgId, fd, td]
    );

    const totalIncome = incomeRes.rows.reduce((s: number, r: any) => s + parseFloat(r.amount), 0);
    const totalExpense = expenseRes.rows.reduce((s: number, r: any) => s + parseFloat(r.amount), 0);
    const depreciation = expenseRes.rows.filter((r: any) => r.account_code?.startsWith('54')).reduce((s: number, r: any) => s + parseFloat(r.amount), 0);
    const interest = expenseRes.rows.filter((r: any) => r.account_code?.startsWith('55')).reduce((s: number, r: any) => s + parseFloat(r.amount), 0);

    res.json({
      income: incomeRes.rows,
      expenses: expenseRes.rows,
      total_income: totalIncome,
      total_expense: totalExpense,
      ebitda: totalIncome - (totalExpense - depreciation - interest),
      depreciation,
      ebit: totalIncome - (totalExpense - interest),
      interest,
      pbt: totalIncome - totalExpense,
      net_profit: totalIncome - totalExpense,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/reports/balance-sheet", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { as_at } = req.query;
    const date = as_at || new Date().toISOString().slice(0, 10);

    const getTypeBalances = async (type: string) => {
      return pool.query(
        `SELECT a.account_code, a.account_name, a.account_subtype, a.current_balance,
                COALESCE(a.opening_balance, 0) + COALESCE(SUM(
                  CASE WHEN a.account_type IN ('asset','expense') THEN jl.debit_amount - jl.credit_amount
                       ELSE jl.credit_amount - jl.debit_amount END
                ), 0) AS balance
         FROM fin_account_master a
         LEFT JOIN fin_journal_lines jl ON jl.account_id = a.id
         LEFT JOIN fin_journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.entry_date <= $2
         WHERE a.org_id = $1 AND a.account_type = $3 AND a.is_posting_account = true AND a.deleted_at IS NULL
         GROUP BY a.id ORDER BY a.account_code`,
        [orgId, date, type]
      );
    };

    const [assets, liabilities, equity] = await Promise.all([
      getTypeBalances('asset'),
      getTypeBalances('liability'),
      getTypeBalances('equity'),
    ]);

    const totalAssets = assets.rows.reduce((s: number, r: any) => s + parseFloat(r.balance || r.current_balance), 0);
    const totalLiabilities = liabilities.rows.reduce((s: number, r: any) => s + parseFloat(r.balance || r.current_balance), 0);
    const totalEquity = equity.rows.reduce((s: number, r: any) => s + parseFloat(r.balance || r.current_balance), 0);

    res.json({
      assets: assets.rows,
      liabilities: liabilities.rows,
      equity: equity.rows,
      total_assets: totalAssets,
      total_liabilities: totalLiabilities,
      total_equity: totalEquity,
      total_liabilities_equity: totalLiabilities + totalEquity,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/reports/cash-flow", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { from_date, to_date } = req.query;
    const fd = from_date || '2025-04-01';
    const td = to_date || new Date().toISOString().slice(0, 10);

    const cashAccounts = await pool.query(
      `SELECT id FROM fin_account_master WHERE org_id = $1 AND (account_subtype = 'cash' OR account_subtype = 'bank') AND is_posting_account = true`,
      [orgId]
    );
    const cashIds = cashAccounts.rows.map((r: any) => r.id);
    if (cashIds.length === 0) return res.json({ operating: 0, investing: 0, financing: 0, net_change: 0 });

    const cashFlows = await pool.query(
      `SELECT jl.debit_amount, jl.credit_amount, je.entry_type
       FROM fin_journal_lines jl
       JOIN fin_journal_entries je ON je.id = jl.journal_entry_id
       WHERE jl.account_id = ANY($1) AND je.status = 'posted' AND je.entry_date BETWEEN $2 AND $3`,
      [cashIds, fd, td]
    );

    let operating = 0, investing = 0, financing = 0;
    for (const f of cashFlows.rows) {
      const net = parseFloat(f.debit_amount) - parseFloat(f.credit_amount);
      if (['billing', 'payment', 'payroll', 'gst', 'tds'].includes(f.entry_type)) operating += net;
      else if (['depreciation', 'purchase'].includes(f.entry_type)) investing += net;
      else financing += net;
    }

    return res.json({ operating, investing, financing, net_change: operating + investing + financing });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/finance/reports/collection-summary", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { from_date, to_date } = req.query;
    const fd = from_date || new Date().toISOString().slice(0, 10);
    const td = to_date || new Date().toISOString().slice(0, 10);
    const result = await pool.query(
      `SELECT payment_mode, COUNT(*) as count, COALESCE(SUM(amount),0) as total
       FROM payment_receipts WHERE payment_date::date BETWEEN $1 AND $2 AND status != 'cancelled'
       GROUP BY payment_mode ORDER BY total DESC`,
      [fd, td]
    );
    const grand = result.rows.reduce((s: number, r: any) => s + parseFloat(r.total), 0);
    res.json({ modes: result.rows, grand_total: grand });
  } catch (e: any) {
    res.json({ modes: [], grand_total: 0 });
  }
});

router.get("/finance/reports/doctor-revenue", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { from_date, to_date } = req.query;
    const fd = from_date || '2025-04-01';
    const td = to_date || new Date().toISOString().slice(0, 10);
    const result = await pool.query(
      `SELECT d.id, d.first_name || ' ' || d.last_name AS doctor_name, dep.name AS department,
              COUNT(pb.id) AS bill_count, COALESCE(SUM(pb.total_amount),0) AS total_revenue,
              COALESCE(SUM(pb.paid_amount),0) AS collected
       FROM patient_bills pb
       JOIN doctors d ON d.id = pb.doctor_id
       LEFT JOIN departments dep ON dep.id = d.department_id
       WHERE pb.created_at::date BETWEEN $1 AND $2 AND pb.status != 'cancelled'
       GROUP BY d.id, d.first_name, d.last_name, dep.name
       ORDER BY total_revenue DESC`,
      [fd, td]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.json([]);
  }
});

router.get("/finance/reports/dept-revenue", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { from_date, to_date } = req.query;
    const fd = from_date || '2025-04-01';
    const td = to_date || new Date().toISOString().slice(0, 10);
    const result = await pool.query(
      `SELECT dep.name AS department, COUNT(pb.id) AS bill_count,
              COALESCE(SUM(pb.total_amount),0) AS total_revenue, COALESCE(SUM(pb.paid_amount),0) AS collected
       FROM patient_bills pb
       LEFT JOIN doctors d ON d.id = pb.doctor_id
       LEFT JOIN departments dep ON dep.id = d.department_id
       WHERE pb.created_at::date BETWEEN $1 AND $2 AND pb.status != 'cancelled'
       GROUP BY dep.name ORDER BY total_revenue DESC`,
      [fd, td]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.json([]);
  }
});

router.get("/finance/reports/ar-ageing", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT pb.id, pb.bill_number, p.first_name || ' ' || p.last_name AS patient_name,
              pb.total_amount, pb.paid_amount, (pb.total_amount - COALESCE(pb.paid_amount,0)) AS outstanding,
              pb.created_at::date AS bill_date,
              CURRENT_DATE - pb.created_at::date AS days_outstanding,
              CASE
                WHEN CURRENT_DATE - pb.created_at::date <= 30 THEN '0-30'
                WHEN CURRENT_DATE - pb.created_at::date <= 60 THEN '31-60'
                WHEN CURRENT_DATE - pb.created_at::date <= 90 THEN '61-90'
                ELSE '90+'
              END AS ageing_bucket
       FROM patient_bills pb
       LEFT JOIN patients p ON p.id = pb.patient_id
       WHERE pb.payment_status IN ('pending','partially_paid') AND (pb.total_amount - COALESCE(pb.paid_amount,0)) > 0
       ORDER BY days_outstanding DESC`
    );
    const buckets = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
    result.rows.forEach((r: any) => { buckets[r.ageing_bucket as keyof typeof buckets] += parseFloat(r.outstanding); });
    res.json({ details: result.rows, summary: buckets, total: Object.values(buckets).reduce((a, b) => a + b, 0) });
  } catch (e: any) {
    res.json({ details: [], summary: { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 }, total: 0 });
  }
});

router.get("/finance/reports/ap-ageing", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT pi.id, pi.system_reference, s.supplier_name, pi.invoice_date, pi.due_date,
              pi.total_amount, pi.amount_paid, pi.amount_outstanding,
              CURRENT_DATE - pi.invoice_date AS days_outstanding,
              CASE
                WHEN CURRENT_DATE - pi.invoice_date <= 30 THEN '0-30'
                WHEN CURRENT_DATE - pi.invoice_date <= 60 THEN '31-60'
                WHEN CURRENT_DATE - pi.invoice_date <= 90 THEN '61-90'
                ELSE '90+'
              END AS ageing_bucket
       FROM fin_purchase_invoices pi
       JOIN fin_suppliers s ON s.id = pi.supplier_id
       WHERE pi.org_id = $1 AND pi.amount_outstanding > 0 AND pi.status NOT IN ('cancelled','paid')
       ORDER BY days_outstanding DESC`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.json([]);
  }
});


// ═══════════════════════════════════════════════════════
// SUPPLIERS
// ═══════════════════════════════════════════════════════

router.get("/finance/suppliers", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { search } = req.query;
    let q = `SELECT * FROM fin_suppliers WHERE org_id = $1 AND deleted_at IS NULL`;
    const params: any[] = [orgId];
    if (search) { q += ` AND (supplier_name ILIKE $2 OR supplier_code ILIKE $2)`; params.push(`%${search}%`); }
    q += ` ORDER BY supplier_name`;
    const result = await pool.query(q, params);
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/suppliers", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, userId } = getUser(req);
    const b = req.body;
    const code = b.supplier_code || `SUP${Date.now().toString(36).toUpperCase()}`;
    const result = await pool.query(
      `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code, supplier_type, gstin, pan, address, contact_person, email, phone, bank_name, bank_account_number, ifsc_code, payment_terms_days, tds_applicable, tds_section, tds_rate, credit_limit, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
      [orgId, b.supplier_name, code, b.supplier_type || 'other', b.gstin, b.pan, b.address, b.contact_person, b.email, b.phone, b.bank_name, b.bank_account_number, b.ifsc_code, b.payment_terms_days || 30, b.tds_applicable || false, b.tds_section, b.tds_rate || 0, b.credit_limit || 0, userId]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.put("/finance/suppliers/:id", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const b = req.body;
    const result = await pool.query(
      `UPDATE fin_suppliers SET supplier_name=COALESCE($1,supplier_name), supplier_type=COALESCE($2,supplier_type), gstin=COALESCE($3,gstin), pan=COALESCE($4,pan), address=COALESCE($5,address), contact_person=COALESCE($6,contact_person), email=COALESCE($7,email), phone=COALESCE($8,phone), bank_name=COALESCE($9,bank_name), bank_account_number=COALESCE($10,bank_account_number), ifsc_code=COALESCE($11,ifsc_code), payment_terms_days=COALESCE($12,payment_terms_days), tds_applicable=COALESCE($13,tds_applicable), tds_section=COALESCE($14,tds_section), tds_rate=COALESCE($15,tds_rate), is_active=COALESCE($16,is_active), updated_by=$17, updated_at=NOW() WHERE id=$18 RETURNING *`,
      [b.supplier_name, b.supplier_type, b.gstin, b.pan, b.address, b.contact_person, b.email, b.phone, b.bank_name, b.bank_account_number, b.ifsc_code, b.payment_terms_days, b.tds_applicable, b.tds_section, b.tds_rate, b.is_active, userId, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/suppliers/:id/ledger", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const supplierId = parseInt(String(req.params.id));
    if (!Number.isFinite(supplierId)) return res.status(400).json({ error: "Invalid supplier id" });

    const supplierCheck = await pool.query(
      `SELECT id FROM fin_suppliers WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
      [supplierId, orgId],
    );
    if (supplierCheck.rows.length === 0) return res.status(404).json({ error: "Supplier not found" });

    const invQ0 = `SELECT 'invoice' AS type, pi.id AS invoice_id, pi.system_reference AS reference,
              pi.invoice_date AS date, pi.total_amount AS debit, 0 AS credit, pi.status,
              pi.match_status, pi.match_overridden, pi.override_reason, pi.override_at,
              COALESCE(u.full_name, u.username) AS override_by_name
       FROM fin_purchase_invoices pi
       LEFT JOIN auth_users u ON u.id = pi.override_by
       WHERE pi.supplier_id = $1 AND pi.org_id = $2 AND pi.deleted_at IS NULL`;
    const invParams: any[] = [supplierId, orgId];
    const invIdx = { i: 3 };
    const invQ = appendBranchClause(req, invQ0, invParams, "pi.branch_id", invIdx) + ` ORDER BY pi.invoice_date`;
    const invoices = await pool.query(invQ, invParams);

    const payQ0 = `SELECT 'payment' AS type, payment_number AS reference, payment_date AS date,
              0 AS debit, net_amount AS credit, status
       FROM fin_vendor_payments vp
       WHERE vp.supplier_id = $1 AND vp.org_id = $2`;
    const payParams: any[] = [supplierId, orgId];
    const payIdx = { i: 3 };
    const payQ = appendBranchClause(req, payQ0, payParams, "vp.branch_id", payIdx) + ` ORDER BY payment_date`;
    const payments = await pool.query(payQ, payParams);
    const all = [...invoices.rows, ...payments.rows].sort((a: any, b: any) => new Date(a.date).getTime() - new Date(b.date).getTime());
    let balance = 0;
    const ledger = all.map((r: any) => {
      balance += parseFloat(r.debit) - parseFloat(r.credit);
      return { ...r, balance };
    });
    return res.json(ledger);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// PURCHASE INVOICES
// ═══════════════════════════════════════════════════════

router.get("/finance/purchase-invoices", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { status, supplier_id, match_status, match_overridden, from_date, to_date } = req.query;
    let q = `SELECT pi.*, s.supplier_name,
                    ob.full_name AS override_by_name, ob.username AS override_by_username
             FROM fin_purchase_invoices pi
             JOIN fin_suppliers s ON s.id = pi.supplier_id
             LEFT JOIN auth_users ob ON ob.id = pi.override_by
             WHERE pi.org_id = $1 AND pi.deleted_at IS NULL`;
    const params: any[] = [orgId];
    const idxRef = { i: 2 };
    if (status) { q += ` AND pi.status = $${idxRef.i++}`; params.push(status); }
    if (supplier_id) { q += ` AND pi.supplier_id = $${idxRef.i++}`; params.push(supplier_id); }
    if (match_status) { q += ` AND pi.match_status = $${idxRef.i++}`; params.push(match_status); }
    if (match_overridden != null && match_overridden !== "") {
      const flag = String(match_overridden) === "true" || String(match_overridden) === "1";
      q += ` AND pi.match_overridden = $${idxRef.i++}`;
      params.push(flag);
    }
    if (from_date) { q += ` AND pi.invoice_date >= $${idxRef.i++}`; params.push(from_date); }
    if (to_date) { q += ` AND pi.invoice_date <= $${idxRef.i++}`; params.push(to_date); }
    q = appendBranchClause(req, q, params, "pi.branch_id", idxRef);
    q += ` ORDER BY pi.invoice_date DESC`;
    const result = await pool.query(q, params);
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Roll-up report: count of three-way-match overrides by user within a period.
router.get("/finance/reports/match-overrides", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { from_date, to_date } = req.query;
    let q = `SELECT pi.override_by AS user_id,
                    COALESCE(u.full_name, u.username, 'User #' || pi.override_by::text) AS user_name,
                    COUNT(*)::int AS override_count,
                    MIN(pi.override_at) AS first_override_at,
                    MAX(pi.override_at) AS last_override_at,
                    COALESCE(SUM(pi.total_amount), 0) AS total_amount
             FROM fin_purchase_invoices pi
             LEFT JOIN auth_users u ON u.id = pi.override_by
             WHERE pi.org_id = $1 AND pi.deleted_at IS NULL
               AND pi.match_overridden = true AND pi.override_by IS NOT NULL`;
    const params: any[] = [orgId];
    const idxRef = { i: 2 };
    if (from_date) { q += ` AND pi.override_at >= $${idxRef.i++}`; params.push(from_date); }
    if (to_date) {
      // Make to_date inclusive of the entire day for timestamp comparison.
      q += ` AND pi.override_at < ($${idxRef.i++}::date + INTERVAL '1 day')`;
      params.push(to_date);
    }
    q = appendBranchClause(req, q, params, "pi.branch_id", idxRef);
    q += ` GROUP BY pi.override_by, u.full_name, u.username ORDER BY override_count DESC`;
    const r = await pool.query(q, params);
    const total = r.rows.reduce((acc: number, row: any) => acc + Number(row.override_count || 0), 0);
    res.json({
      from_date: from_date || null,
      to_date: to_date || null,
      total_overrides: total,
      by_user: r.rows,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Task #148: Show finance leads a history of past weekly override digests.
// Read-only list of `finance_override_digest_log` rows, newest first.
// Branch + date-range filterable. Tenant-isolated to the caller's org and
// branch scope (see `listFinanceOverrideDigestLog`).
router.get(
  "/finance/override-digest-log",
  requireAuth,
  requireRbac("finance", null, null, "view"),
  async (req, res) => {
    try {
      const { orgId } = getUser(req);
      const scope = resolveRequestBranchScope(req);
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 50;
      const fromDate = req.query.from_date ? String(req.query.from_date) : null;
      const toDate = req.query.to_date ? String(req.query.to_date) : null;
      const branchIdRaw =
        req.query.branch_id != null && String(req.query.branch_id) !== ""
          ? parseInt(String(req.query.branch_id))
          : null;
      if (branchIdRaw != null) {
        if (!Number.isFinite(branchIdRaw)) {
          return res.status(400).json({ error: "Invalid branch_id" });
        }
        if (!isBranchAllowed(scope, branchIdRaw)) {
          return res
            .status(403)
            .json({ error: "Forbidden: out of branch scope" });
        }
      }
      const entries = await listFinanceOverrideDigestLog({
        orgId: orgId || null,
        branchScope: scope,
        branchId: branchIdRaw,
        fromDate,
        toDate,
        limit,
      });
      return res.json({ entries });
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  },
);

// Task #148: Manually trigger the weekly override digest now (admin-only).
// Bypasses the per-branch idempotency check via `force: true` so finance
// leads can ask for an immediate refresh after fixing a config issue
// without waiting until next Monday's scheduled run.
//
// Task #768: an optional `branch_id` in the body narrows the resend to a
// single branch — used by the per-row "Resend" action in the Digest History
// view so admins can re-send to just the branch they fixed (e.g. wrong
// recipient list) instead of sweeping every active branch. The branch must
// be within the caller's branch scope.
router.post(
  "/finance/override-digest-log/send-now",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    try {
      const { orgId } = getUser(req);
      const raw = (req.body ?? {}) as { branch_id?: unknown };
      let branchId: number | undefined;
      if (raw.branch_id != null && String(raw.branch_id) !== "") {
        const parsed = parseInt(String(raw.branch_id));
        if (!Number.isFinite(parsed)) {
          return res.status(400).json({ error: "Invalid branch_id" });
        }
        if (!isBranchAllowed(resolveRequestBranchScope(req), parsed)) {
          return res
            .status(403)
            .json({ error: "Forbidden: out of branch scope" });
        }
        // Tenant isolation: an org_admin's branch scope is org-wide (null), so
        // `isBranchAllowed` alone won't stop a branch_id that belongs to a
        // *different* org. Verify the branch is in the caller's org before
        // triggering a real send for it. Mirrors the org-join filtering the
        // read endpoints already apply. Legacy single-tenant installs (no
        // `org_id` column / NULL org_id) skip the check.
        if (orgId != null) {
          const orgCol = await pool.query(
            `SELECT 1 FROM information_schema.columns
              WHERE table_name='auth_branches' AND column_name='org_id'`,
          );
          if (orgCol.rows.length > 0) {
            const br = await pool.query(
              `SELECT org_id FROM auth_branches WHERE id = $1`,
              [parsed],
            );
            if (br.rows.length === 0) {
              return res.status(404).json({ error: "Branch not found" });
            }
            const branchOrgId = br.rows[0].org_id;
            if (branchOrgId != null && Number(branchOrgId) !== Number(orgId)) {
              return res
                .status(403)
                .json({ error: "Forbidden: branch belongs to another org" });
            }
          }
        }
        branchId = parsed;
      }
      const results = await runFinanceOverrideDigest({ force: true, branchId });
      return res.json({ results });
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
  },
);

// Task #103: Look up the auto-drafted bill for a GRN (UI fallback / "Create bill from GRN").
router.get("/finance/grns/:id/draft-bill", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    const grn = await pool.query(`SELECT branch_id FROM inv_grn WHERE id=$1`, [id]);
    if (grn.rows.length === 0) return res.status(404).json({ error: "GRN not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), grn.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const r = await pool.query(
      `SELECT pi.* FROM fin_purchase_invoice_grns l
       JOIN fin_purchase_invoices pi ON pi.id = l.invoice_id
       WHERE l.grn_id = $1 LIMIT 1`,
      [id],
    );
    if (r.rows.length === 0) return res.json(null);
    return res.json(r.rows[0]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/grns/:id/draft-bill", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, userId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    const grn = await pool.query(`SELECT id, branch_id, status FROM inv_grn WHERE id=$1`, [id]);
    if (grn.rows.length === 0) return res.status(404).json({ error: "GRN not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), grn.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    if (grn.rows[0].status !== "complete") {
      return res.status(400).json({ error: "Only approved GRNs can be billed" });
    }
    const result = await createDraftInvoiceFromGrns([id], { orgId, createdBy: userId, sourceType: 'manual_grn' });
    return res.status(result.existing ? 200 : 201).json(result);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/purchase-invoices", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  const client = await pool.connect();
  try {
    const { orgId, branchId, userId } = getUser(req);
    const b = req.body;

    // Task #103: optional grn_ids → prefill from GRN(s) when provided.
    const grnIds: number[] = Array.isArray(b.grn_ids)
      ? b.grn_ids.map((x: any) => parseInt(x)).filter((n: number) => Number.isFinite(n))
      : [];
    if (grnIds.length > 0 && (!Array.isArray(b.items) || b.items.length === 0) && !b.supplier_id) {
      // Prefill-only path: build the bill entirely from the GRNs.
      const result = await createDraftInvoiceFromGrns(grnIds, { orgId, createdBy: userId, sourceType: 'manual_grn' });
      client.release();
      return res.status(result.existing ? 200 : 201).json(result.invoice);
    }
    const now = new Date();
    const fy = now.getMonth() >= 3 ? `${now.getFullYear()}-${String(now.getFullYear() + 1).slice(2)}` : `${now.getFullYear() - 1}-${String(now.getFullYear()).slice(2)}`;
    const countRes = await client.query(`SELECT COUNT(*) FROM fin_purchase_invoices WHERE org_id = $1`, [orgId]);
    const num = parseInt(countRes.rows[0].count) + 1;
    const sysRef = `PI/${fy}/${String(num).padStart(6, '0')}`;

    const period = await getCurrentPeriod(orgId);
    const taxable = (b.gross_amount || 0) - (b.discount_amount || 0);
    const total = taxable + (b.cgst_amount || 0) + (b.sgst_amount || 0) + (b.igst_amount || 0);
    const tds = b.tds_amount || 0;
    const netPayable = total - tds;

    const poId = b.po_id ? parseInt(b.po_id) : null;
    const threeWay = !!b.three_way_match || poId != null;

    await client.query("BEGIN");
    const sourceType = grnIds.length > 0 ? 'manual_grn' : 'manual';
    const result = await client.query(
      `INSERT INTO fin_purchase_invoices (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date, due_date, period_id, gross_amount, discount_amount, taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount, tds_amount, net_payable, amount_outstanding, status, three_way_match, po_id, source_type, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'draft',$19,$20,$21,$22) RETURNING *`,
      [orgId, branchId, b.invoice_number, sysRef, b.supplier_id, b.invoice_date, b.due_date, period?.id, b.gross_amount, b.discount_amount || 0, taxable, b.cgst_amount || 0, b.sgst_amount || 0, b.igst_amount || 0, total, tds, netPayable, netPayable, threeWay, poId, sourceType, userId]
    );
    const invoice = result.rows[0];

    if (Array.isArray(b.items)) {
      for (let i = 0; i < b.items.length; i++) {
        const it = b.items[i];
        const qty = Number(it.quantity || 0);
        const price = Number(it.unit_price || 0);
        const lineTotal = it.line_total != null ? Number(it.line_total) : qty * price;
        await client.query(
          `INSERT INTO fin_purchase_invoice_items (invoice_id, line_number, item_id, po_item_id, description, quantity, unit_price, line_total)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [invoice.id, i + 1, it.item_id || null, it.po_item_id || null, it.description || null, qty, price, lineTotal]
        );
      }
    }

    // Task #103: link any provided GRN ids (idempotent via UNIQUE(grn_id) — collision aborts the txn).
    for (const gid of grnIds) {
      await client.query(
        `INSERT INTO fin_purchase_invoice_grns (invoice_id, grn_id) VALUES ($1, $2)`,
        [invoice.id, gid],
      );
    }

    await client.query("COMMIT");
    return res.json(invoice);
  } catch (e: any) {
    await client.query("ROLLBACK").catch(() => {});
    return res.status(500).json({ error: e.message });
  } finally {
    return client.release();
  }
});

// ─── Three-way-match: tolerances, validator, endpoints ─────────────────────

type ToleranceFields =
  | "qty_tolerance_pct" | "price_tolerance_pct" | "total_tolerance_pct"
  | "qty_tolerance_abs" | "price_tolerance_abs" | "total_tolerance_abs";

const DEFAULT_TOLERANCE: Record<ToleranceFields, number> = {
  qty_tolerance_pct: 2, price_tolerance_pct: 2, total_tolerance_pct: 1,
  qty_tolerance_abs: 0, price_tolerance_abs: 0, total_tolerance_abs: 0,
};

async function getMatchTolerance(orgId: number, branchId: number | null) {
  if (branchId != null) {
    const r = await pool.query(
      `SELECT * FROM fin_match_tolerances WHERE org_id=$1 AND branch_id=$2`,
      [orgId, branchId],
    );
    if (r.rows[0]) return { ...r.rows[0], source: "branch_override" as const };
  }
  const r2 = await pool.query(
    `SELECT * FROM fin_match_tolerances WHERE org_id=$1 AND branch_id IS NULL`,
    [orgId],
  );
  if (r2.rows[0]) return { ...r2.rows[0], source: "org_default" as const };
  return { ...DEFAULT_TOLERANCE, org_id: orgId, branch_id: null, source: "system_default" as const };
}

function withinTolerance(actual: number, expected: number, pct: number, abs: number): boolean {
  // "actual" must be ≤ expected, allowing a slack of max(pct%, abs).
  if (actual <= expected) return true;
  const diff = actual - expected;
  const allowed = Math.max((Math.abs(expected) * pct) / 100, abs);
  return diff <= allowed + 1e-6;
}

type LineCheck = { name: string; passed: boolean; actual?: number; expected?: number; breach?: number; message: string };
type LineResult = { line_number: number; item_id: number | null; quantity: number; unit_price: number; checks: LineCheck[]; passed: boolean };
type ThreeWayMatchResult = {
  passed: boolean;
  applicable: boolean;
  not_found?: boolean;
  errors: string[];
  lines: LineResult[];
  header: LineCheck | { invoice_total: number; po_total: number | null } | null;
  tolerance?: any;
  po?: { id: number; po_number: string; grand_total: number };
  grn_count?: number;
  message?: string;
};

async function runThreeWayMatch(invoiceId: number, orgId: number): Promise<ThreeWayMatchResult> {
  const inv = await pool.query(`SELECT * FROM fin_purchase_invoices WHERE id=$1 AND org_id=$2`, [invoiceId, orgId]);
  if (inv.rows.length === 0) return { passed: false, errors: ["invoice_not_found"], lines: [], header: null, applicable: true, not_found: true };
  const invoice = inv.rows[0];

  const tol = await getMatchTolerance(orgId, invoice.branch_id ?? null);
  const tolNums = {
    qtyPct: Number(tol.qty_tolerance_pct), pricePct: Number(tol.price_tolerance_pct),
    totalPct: Number(tol.total_tolerance_pct), qtyAbs: Number(tol.qty_tolerance_abs),
    priceAbs: Number(tol.price_tolerance_abs), totalAbs: Number(tol.total_tolerance_abs),
  };

  const errors: string[] = [];
  const lineResults: any[] = [];
  const invoiceBranch = invoice.branch_id ?? null;

  // Three-way match is only applicable when invoice is flagged for it OR has PO linked
  if (!invoice.po_id && !invoice.three_way_match) {
    return {
      passed: true, applicable: false, errors: [], lines: [],
      header: null, tolerance: tol,
      message: "Three-way match not applicable to this invoice",
    };
  }

  if (!invoice.po_id) {
    return {
      passed: false, applicable: true,
      header: { invoice_total: Number(invoice.total_amount), po_total: null },
      lines: [], errors: ["no_po_linked"], tolerance: tol,
    };
  }

  // Branch-scoped PO lookup: PO must be in same branch as invoice (or invoice has no branch)
  const poParams: any[] = [invoice.po_id];
  let poClause = `id=$1`;
  if (invoiceBranch != null) {
    poParams.push(invoiceBranch);
    poClause += ` AND (branch_id=$2 OR branch_id IS NULL)`;
  }
  const poRes = await pool.query(`SELECT * FROM inv_purchase_orders WHERE ${poClause}`, poParams);
  if (poRes.rows.length === 0) {
    return { passed: false, applicable: true, errors: ["linked_po_not_found_or_out_of_scope"], lines: [], header: null, tolerance: tol };
  }
  const po = poRes.rows[0];

  const poItems = await pool.query(`SELECT * FROM inv_po_items WHERE po_id=$1`, [po.id]);
  // Branch-scope GRNs to invoice branch
  const grnParams: any[] = [po.id];
  let grnClause = `g.po_id=$1 AND g.status IN ('complete','approved')`;
  if (invoiceBranch != null) {
    grnParams.push(invoiceBranch);
    grnClause += ` AND (g.branch_id=$2 OR g.branch_id IS NULL)`;
  }
  const grnRows = await pool.query(
    `SELECT g.id FROM inv_grn g WHERE ${grnClause}`,
    grnParams,
  );
  const grnIds = grnRows.rows.map((r: any) => r.id);
  const grnItems = grnIds.length
    ? (await pool.query(
        `SELECT * FROM inv_grn_items WHERE grn_id = ANY($1::int[])`,
        [grnIds],
      )).rows
    : [];

  // Aggregate received qty per item across all GRNs for this PO
  const receivedByItem: Record<number, number> = {};
  for (const g of grnItems) {
    const k = Number(g.item_id);
    receivedByItem[k] = (receivedByItem[k] || 0) + Number(g.quantity_accepted || 0);
  }

  // Aggregate PO line price per (po_item_id) and per item_id (fallback)
  const poByItem: Record<number, { unit_rate: number; quantity: number }> = {};
  const poById: Record<number, { unit_rate: number; quantity: number; item_id: number }> = {};
  for (const p of poItems.rows) {
    const k = Number(p.item_id);
    poByItem[k] = poByItem[k] || { unit_rate: Number(p.unit_rate), quantity: 0 };
    poByItem[k].quantity += Number(p.quantity || 0);
    poById[Number(p.id)] = { unit_rate: Number(p.unit_rate), quantity: Number(p.quantity || 0), item_id: k };
  }

  const piItems = await pool.query(
    `SELECT * FROM fin_purchase_invoice_items WHERE invoice_id=$1 ORDER BY line_number`,
    [invoiceId],
  );

  if (piItems.rows.length === 0) {
    errors.push("no_invoice_lines");
  }

  for (const line of piItems.rows) {
    const lineNo = line.line_number;
    const qty = Number(line.quantity);
    const price = Number(line.unit_price);
    const checks: any[] = [];

    let poRef = line.po_item_id ? poById[Number(line.po_item_id)] : null;
    if (!poRef && line.item_id != null) {
      const r = poByItem[Number(line.item_id)];
      if (r) poRef = { unit_rate: r.unit_rate, quantity: r.quantity, item_id: Number(line.item_id) };
    }
    if (!poRef) {
      checks.push({ name: "po_line_match", passed: false, message: "No matching PO line found for this invoice line" });
    } else {
      const priceOk = withinTolerance(price, poRef.unit_rate, tolNums.pricePct, tolNums.priceAbs);
      checks.push({
        name: "unit_price_vs_po", passed: priceOk,
        actual: price, expected: poRef.unit_rate,
        breach: priceOk ? 0 : price - poRef.unit_rate,
        message: priceOk ? "OK" : `Invoice unit price ${price} exceeds PO price ${poRef.unit_rate} beyond tolerance`,
      });
    }

    const itemId = line.item_id != null ? Number(line.item_id) : poRef ? poRef.item_id : null;
    const grnQty = itemId != null ? receivedByItem[itemId] || 0 : 0;
    const qtyOk = withinTolerance(qty, grnQty, tolNums.qtyPct, tolNums.qtyAbs);
    checks.push({
      name: "qty_vs_grn", passed: qtyOk,
      actual: qty, expected: grnQty,
      breach: qtyOk ? 0 : qty - grnQty,
      message: qtyOk ? "OK" : `Invoice qty ${qty} exceeds GRN received qty ${grnQty} beyond tolerance`,
    });

    const linePassed = checks.every(c => c.passed);
    lineResults.push({ line_number: lineNo, item_id: itemId, quantity: qty, unit_price: price, checks, passed: linePassed });
  }

  // Header total check
  const invoiceTotal = Number(invoice.total_amount);
  const poTotal = Number(po.grand_total || po.total_amount || 0);
  const totalOk = withinTolerance(invoiceTotal, poTotal, tolNums.totalPct, tolNums.totalAbs);
  const headerCheck = {
    name: "invoice_total_vs_po_total", passed: totalOk,
    actual: invoiceTotal, expected: poTotal,
    breach: totalOk ? 0 : invoiceTotal - poTotal,
    message: totalOk ? "OK" : `Invoice total ${invoiceTotal} exceeds PO total ${poTotal} beyond tolerance`,
  };

  const passed = errors.length === 0 && totalOk && lineResults.every((l) => l.passed);
  return {
    passed, applicable: true, errors, lines: lineResults, header: headerCheck,
    tolerance: tol,
    po: { id: po.id, po_number: po.po_number, grand_total: poTotal },
    grn_count: grnIds.length,
  };
}

router.get("/finance/purchase-invoices/:id/match", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    const owner = await pool.query(`SELECT branch_id FROM fin_purchase_invoices WHERE id=$1 AND org_id=$2`, [id, orgId]);
    if (owner.rows.length === 0) return res.status(404).json({ error: "Not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), owner.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const result = await runThreeWayMatch(id, orgId);
    const can_override = await callerCanOverrideMatch(req);
    return res.json({ ...result, can_override });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

async function callerCanOverrideMatch(req: any): Promise<boolean> {
  const u = req.user;
  if (!u) return false;
  if (u.role === "super_admin" || u.role === "org_admin") return true;
  try {
    const r = await rbacHasPermission(u.userId, u.orgId ?? 1, "finance", null, null, "override_match");
    return !!r.allowed;
  } catch {
    return false;
  }
}

router.post("/finance/purchase-invoices/:id/approve", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  const client = await pool.connect();
  let inTxn = false;
  try {
    const { orgId, branchId: callerBranchId, userId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    if (!(await ensureFinanceBranchAllowed(req, res, "fin_purchase_invoices", id))) return;

    // Org-scoped existence check before any further work
    const existing = await pool.query(
      `SELECT id, branch_id FROM fin_purchase_invoices WHERE id=$1 AND org_id=$2`,
      [id, orgId],
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: "Not found" });

    const matchResult = await runThreeWayMatch(id, orgId);
    const overrideRequested = !!req.body?.override;
    const overrideReason = (req.body?.override_reason || "").toString().trim();
    if (matchResult.not_found) return res.status(404).json({ error: "Not found" });
    const applicable = matchResult.applicable;

    if (applicable && !matchResult.passed) {
      if (!overrideRequested) {
        await pool.query(
          `UPDATE fin_purchase_invoices SET match_status='failed', match_result=$1, updated_at=NOW() WHERE id=$2 AND org_id=$3`,
          [JSON.stringify(matchResult), id, orgId],
        );
        const can_override = await callerCanOverrideMatch(req);
        return res.status(422).json({
          error: "Three-way match failed",
          match: { ...matchResult, can_override },
          message: "Invoice cannot be approved; lines breach configured tolerances. An override may be supplied by an authorised user.",
        });
      }
      if (!overrideReason || overrideReason.length < 5) {
        return res.status(400).json({ error: "Override reason is required (min 5 characters)" });
      }
      const can = await callerCanOverrideMatch(req);
      if (!can) {
        await logAuditTrail(req, {
          entityType: "purchase_invoice",
          entityId: id,
          action: "match_override_denied",
          changeReason: "Three-way match override attempted without permission",
          metadata: { match: matchResult, attempted_reason: overrideReason },
        }).catch(() => {});
        return res.status(403).json({ error: "You do not have permission to override a failed three-way match" });
      }
    }

    const overridden = applicable && !matchResult.passed;
    const finalStatus = applicable ? (matchResult.passed ? "passed" : "overridden") : "not_applicable";

    // Wrap status flip + supplier-side journal posting in a single
    // transaction so we never end up with an approved invoice that
    // is missing its AP journal (or vice versa). The locked row also
    // protects against concurrent approvals.
    await client.query("BEGIN");
    inTxn = true;
    const lockRes = await client.query(
      `SELECT * FROM fin_purchase_invoices WHERE id=$1 AND org_id=$2 FOR UPDATE`,
      [id, orgId],
    );
    if (lockRes.rows.length === 0) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(404).json({ error: "Not found" });
    }
    const lockedInv = lockRes.rows[0];
    if (!["draft", "pending_approval"].includes(lockedInv.status)) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(400).json({ error: "Cannot approve in current status" });
    }
    if (lockedInv.journal_entry_id) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(400).json({ error: "Invoice already has a linked journal entry" });
    }
    // Revalidate org + branch scope on the locked row to close the TOCTOU
    // window between ensureFinanceBranchAllowed (pre-BEGIN) and the lock.
    if (Number(lockedInv.org_id) !== Number(orgId)) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(404).json({ error: "Not found" });
    }
    if (!isBranchAllowed(resolveRequestBranchScope(req), lockedInv.branch_id)) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }

    // Recompute the three-way match against the locked invoice state so the
    // GL posting decision can't be racy w.r.t. concurrent edits to the
    // invoice / GRN / PO. If a concurrent change flipped passed→failed and
    // the caller didn't override, abort the approval.
    const lockedMatch = await runThreeWayMatch(id, orgId);
    const lockedApplicable = lockedMatch.applicable;
    const lockedFailed = lockedApplicable && !lockedMatch.passed;
    if (lockedFailed && !overridden) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(409).json({
        error: "Three-way match changed during approval. Please retry.",
        match: lockedMatch,
      });
    }
    const lockedOverridden = lockedFailed && overridden;
    const lockedFinalStatus = lockedApplicable
      ? (lockedMatch.passed ? "passed" : "overridden")
      : "not_applicable";

    const journalEntryId = await postPurchaseInvoiceJournal(
      client, lockedInv, orgId, lockedInv.branch_id ?? callerBranchId, userId,
      { debitAccountCode: typeof req.body?.debit_account_code === "string" ? req.body.debit_account_code : undefined },
    );

    const result = await client.query(
      `UPDATE fin_purchase_invoices
       SET status='approved', approved_by=$1, approved_at=NOW(),
           match_status=$2, match_result=$3,
           match_overridden=$4, override_reason=$5, override_by=$6, override_at=$7,
           journal_entry_id=$8,
           updated_by=$1, updated_at=NOW()
       WHERE id=$9 AND org_id=$10 RETURNING *`,
      [
        userId, lockedFinalStatus, JSON.stringify(lockedMatch),
        lockedOverridden, lockedOverridden ? overrideReason : null,
        lockedOverridden ? userId : null, lockedOverridden ? new Date() : null,
        journalEntryId,
        id, orgId,
      ],
    );
    if (result.rows.length === 0) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(400).json({ error: "Cannot approve in current status" });
    }
    await client.query("COMMIT");
    inTxn = false;

    await logAuditTrail(req, {
      entityType: "purchase_invoice",
      entityId: id,
      action: lockedOverridden ? "match_overridden_approve" : "approve",
      changeReason: lockedOverridden ? overrideReason : (lockedApplicable ? "Three-way match passed" : "Three-way match not applicable"),
      metadata: { match: lockedMatch, overridden: lockedOverridden, status: lockedFinalStatus, journal_entry_id: journalEntryId },
    }).catch((e) => { console.error("[Finance] audit log failed:", e?.message); });

    // When an authorised user overrides a failed three-way match, raise a
    // finance admin alert so leadership has near real-time visibility into
    // the override (in addition to the audit trail). The alert reuses the
    // existing admin alert digest plumbing — recipients are configurable
    // there, no new channel introduced.
    if (lockedOverridden) {
      try {
        const inv = result.rows[0];
        const meta = await pool.query(
          `SELECT s.supplier_name,
                  u.full_name  AS approver_name,
                  u.username   AS approver_username,
                  b.name       AS branch_name
             FROM fin_purchase_invoices pi
             JOIN fin_suppliers s   ON s.id = pi.supplier_id
             LEFT JOIN auth_users u ON u.id = $2
             LEFT JOIN auth_branches b ON b.id = pi.branch_id
            WHERE pi.id = $1`,
          [id, userId],
        );
        const supplierName = meta.rows[0]?.supplier_name ?? "Unknown supplier";
        const approverName = meta.rows[0]?.approver_name || meta.rows[0]?.approver_username || `user#${userId}`;
        const branchName: string | null = meta.rows[0]?.branch_name ?? null;
        const breaches: string[] = [];
        for (const line of lockedMatch.lines ?? []) {
          for (const c of line.checks ?? []) {
            if (!c.passed) {
              breaches.push(`line ${line.line_number}: ${c.message}`);
            }
          }
        }
        const header = lockedMatch.header;
        if (header !== null && "passed" in header && header.passed === false) {
          breaches.push(`header: ${header.message ?? "invoice total exceeds PO total"}`);
        }
        const invoiceRef = inv.invoice_number || inv.system_reference || `#${id}`;
        await upsertAdminAlert({
          code: `finance.ap_invoice_override.${orgId}.${id}`,
          title: `AP invoice ${invoiceRef} approved with three-way match override (${supplierName})`,
          severity: "warning",
          orgId,
          payload: {
            kind: "ap_invoice_override",
            org_id: orgId,
            invoice_id: id,
            invoice_ref: invoiceRef,
            supplier_id: inv.supplier_id,
            supplier_name: supplierName,
            approver_id: userId,
            approver_name: approverName,
            override_reason: overrideReason,
            breach_count: breaches.length,
            breach_summary: breaches.slice(0, 10),
            total_amount: inv.total_amount,
            approved_at: inv.approved_at,
          },
        });

        // High-value override fast path: when the invoice total exceeds
        // the configured `immediate_email_threshold` on the alert digest
        // settings, fire an email RIGHT NOW (in addition to the digest
        // entry) so finance leads aren't blocked on the next scheduled
        // window. The helper short-circuits when the threshold is zero,
        // when the invoice is below the threshold, or when SMTP isn't
        // configured — so this call is safe in every deployment shape.
        // Fired-and-forgotten so we don't slow down the approval response;
        // failures are logged inside the helper and via the .catch here.
        const totalAmtNum = Number(inv.total_amount);
        void sendImmediateOverrideEmail({
          orgId,
          branchId: inv.branch_id ?? null,
          branchName,
          invoiceId: id,
          invoiceRef,
          supplierName,
          approverName,
          overrideReason,
          totalAmount: Number.isFinite(totalAmtNum) ? totalAmtNum : 0,
          breachSummary: breaches,
          approvedAt: inv.approved_at,
        }).catch(e => {
          console.error("[Finance] immediate override email failed:", e?.message);
        });
      } catch (e: any) {
        console.error("[Finance] override alert failed:", e?.message);
      }
    }

    return res.json({ ...result.rows[0], match: lockedMatch, journal_entry_id: journalEntryId });
  } catch (e: any) {
    if (inTxn) { try { await client.query("ROLLBACK"); } catch {} }
    const status = e?.statusCode || 500;
    return res.status(status).json({ error: e.message, details: e.details });
  } finally {
    return client.release();
  }
});

/**
 * Post the supplier-side journal for an approved purchase invoice.
 *
 *   Dr Inventory / Expense  (taxable_amount, or full total when ITC ineligible)
 *   Dr GST Input Tax Credit (cgst + sgst + igst, when itc_eligible and any GST > 0)
 *   Cr Accounts Payable     (total_amount)
 *
 * Mirrors the vendor-payment journal helper: caller owns the transaction and
 * the returned id is linked back onto fin_purchase_invoices.journal_entry_id
 * by the approve handler.
 */
interface PostPurchaseJournalOpts {
  /**
   * Override the default Inventory (1130) debit account. Use to post a service
   * / non-stock invoice to a specific expense account (e.g. "5301" for
   * Electricity, "5312" for Legal & Professional Fees). Must be an active,
   * posting-enabled account in the same org with type "asset" or "expense".
   */
  debitAccountCode?: string;
}

async function postPurchaseInvoiceJournal(
  client: any,
  invoice: any,
  orgId: number,
  branchId: number | null,
  userId: number,
  opts: PostPurchaseJournalOpts = {},
): Promise<number> {
  const errors: string[] = [];

  // Defence in depth: even though the locked invoice is org-scoped, verify the
  // supplier still belongs to this org so a corrupt FK can't post AP against
  // someone else's supplier.
  const supRes = await client.query(
    `SELECT id, org_id, deleted_at FROM fin_suppliers WHERE id=$1`,
    [invoice.supplier_id],
  );
  const sup = supRes.rows[0];
  if (!sup || Number(sup.org_id) !== Number(orgId) || sup.deleted_at) {
    errors.push(`Supplier #${invoice.supplier_id} is not valid for org ${orgId}`);
  }

  const apRes = await client.query(
    `SELECT * FROM fin_account_master WHERE org_id=$1 AND account_code='2101' AND deleted_at IS NULL LIMIT 1`,
    [orgId],
  );
  const apAcct = apRes.rows[0];
  if (!apAcct) errors.push("Accounts Payable account (code 2101) not configured");
  else if (apAcct.is_active === false) errors.push("Accounts Payable account (2101) is inactive");

  const debitCode = opts.debitAccountCode?.trim() || "1130";
  const dbRes = await client.query(
    `SELECT * FROM fin_account_master WHERE org_id=$1 AND account_code=$2 AND deleted_at IS NULL LIMIT 1`,
    [orgId, debitCode],
  );
  const debitAcct = dbRes.rows[0];
  if (!debitAcct) errors.push(`Debit account (code ${debitCode}) not configured`);
  else if (debitAcct.is_active === false) errors.push(`Debit account ${debitCode} is inactive`);
  else if (debitAcct.is_posting_account === false) errors.push(`Debit account ${debitCode} is not a posting account`);
  else if (!["asset", "expense"].includes(debitAcct.account_type)) {
    errors.push(`Debit account ${debitCode} must be an asset or expense account (got ${debitAcct.account_type})`);
  }

  const cgst = Number(invoice.cgst_amount || 0);
  const sgst = Number(invoice.sgst_amount || 0);
  const igst = Number(invoice.igst_amount || 0);
  const taxable = Number(invoice.taxable_amount || 0);
  const total = Number(invoice.total_amount || 0);
  const gstTotal = +(cgst + sgst + igst).toFixed(2);
  const itcEligible = invoice.itc_eligible !== false;

  let itcAcct: any = null;
  if (itcEligible && gstTotal > 0) {
    const itcRes = await client.query(
      `SELECT * FROM fin_account_master WHERE org_id=$1 AND account_code='1140' AND deleted_at IS NULL LIMIT 1`,
      [orgId],
    );
    itcAcct = itcRes.rows[0];
    if (!itcAcct) errors.push("GST Input Tax Credit account (code 1140) not configured");
    else if (itcAcct.is_active === false) errors.push("GST Input Tax Credit account (1140) is inactive");
  }

  if (!(total > 0)) errors.push("Invoice total must be greater than zero to post a journal");
  if (taxable < 0) errors.push(`Invoice taxable amount cannot be negative (got ${taxable.toFixed(2)})`);
  if (cgst < 0 || sgst < 0 || igst < 0) errors.push("GST amounts cannot be negative");

  // When ITC is eligible and GST is itemised, taxable + gst should equal total.
  // Otherwise everything goes to inventory at the full total — accept it.
  if (itcEligible && gstTotal > 0 && Math.abs((taxable + gstTotal) - total) > 0.01) {
    errors.push(`Invoice amounts do not balance: taxable ${taxable.toFixed(2)} + GST ${gstTotal.toFixed(2)} ≠ total ${total.toFixed(2)}`);
  }

  if (errors.length > 0) {
    const err: any = new Error("Purchase invoice journal validation failed");
    err.statusCode = 400;
    err.details = errors;
    throw err;
  }

  const invoiceRef = invoice.invoice_number || invoice.system_reference || `#${invoice.id}`;
  const supplierRef = `supplier #${invoice.supplier_id}`;
  const lines: { account_id: number; debit: number; credit: number; narration: string }[] = [];

  if (itcEligible && gstTotal > 0) {
    // Skip a zero-debit inventory line for pure-tax invoices (e.g. an ITC-only
    // RCM correction). Validation above ensures total > 0 and taxable >= 0.
    if (taxable > 0) {
      lines.push({
        account_id: debitAcct.id,
        debit: +taxable.toFixed(2),
        credit: 0,
        narration: `Goods/services from ${supplierRef} on invoice ${invoiceRef}`,
      });
    }
    lines.push({
      account_id: itcAcct.id,
      debit: gstTotal,
      credit: 0,
      narration: `Input GST on invoice ${invoiceRef} (CGST ${cgst.toFixed(2)} + SGST ${sgst.toFixed(2)} + IGST ${igst.toFixed(2)})`,
    });
  } else {
    lines.push({
      account_id: debitAcct.id,
      debit: +total.toFixed(2),
      credit: 0,
      narration: `Goods/services from ${supplierRef} on invoice ${invoiceRef}`,
    });
  }
  lines.push({
    account_id: apAcct.id,
    debit: 0,
    credit: +total.toFixed(2),
    narration: `Payable to ${supplierRef} for invoice ${invoiceRef}`,
  });

  const totalDr = lines.reduce((s, l) => s + l.debit, 0);
  const totalCr = lines.reduce((s, l) => s + l.credit, 0);
  if (Math.abs(totalDr - totalCr) > 0.01) {
    const err: any = new Error(`Journal not balanced: Dr ${totalDr.toFixed(2)} / Cr ${totalCr.toFixed(2)} (taxable=${taxable}, gst=${gstTotal}, total=${total})`);
    err.statusCode = 400;
    throw err;
  }

  let periodId: number | null = invoice.period_id ?? null;
  if (!periodId) {
    const period = await getCurrentPeriod(orgId);
    if (!period) {
      const err: any = new Error("No open financial period to post invoice journal");
      err.statusCode = 400;
      throw err;
    }
    periodId = period.id;
  }

  const branchForNumber = branchId ?? 0;
  const entryNumber = await getNextEntryNumber(orgId, branchForNumber);
  const narration = `Purchase invoice ${invoiceRef} from ${supplierRef}`;
  const entryRes = await client.query(
    `INSERT INTO fin_journal_entries
       (org_id, branch_id, entry_number, entry_date, period_id, entry_type,
        narration, total_debit, total_credit, status, source_module, source_id,
        prepared_by, approved_by, posted_at, created_by)
     VALUES ($1,$2,$3,$4,$5,'purchase',$6,$7,$8,'posted','purchase_invoice',$9,$10,$10,NOW(),$10)
     RETURNING id`,
    [orgId, branchId, entryNumber, invoice.invoice_date, periodId, narration, totalDr, totalCr, invoice.id, userId],
  );
  const entryId = entryRes.rows[0].id;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    await client.query(
      `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [entryId, i + 1, l.account_id, l.debit, l.credit, l.narration],
    );
  }

  // Update account balances (same convention as /journals/:id/post and the
  // vendor payment helper).
  for (const l of lines) {
    const acct = await client.query(`SELECT account_type FROM fin_account_master WHERE id = $1`, [l.account_id]);
    if (acct.rows.length === 0) continue;
    const t = acct.rows[0].account_type;
    const balChange = ['asset', 'expense'].includes(t) ? (l.debit - l.credit) : (l.credit - l.debit);
    await client.query(
      `UPDATE fin_account_master SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2`,
      [balChange, l.account_id],
    );
  }

  // Credit the per-supplier outstanding figure by the invoice total so the
  // suppliers list / AP aging report stay reconciled with the AP GL account
  // (2101). The vendor-payment flow debits this same column on settlement;
  // approval is where the liability is first recognised. Kept inside the
  // caller's transaction so the supplier balance and AP journal move atomically.
  await client.query(
    `UPDATE fin_suppliers SET current_outstanding = COALESCE(current_outstanding,0) + $1, updated_at = NOW() WHERE id = $2`,
    [+total.toFixed(2), invoice.supplier_id],
  );

  return entryId;
}

// ─── Void an approved purchase invoice and reverse its AP journal ──────────
// Mirror of the supplier-side posting done on approval: approving an invoice
// posts a balanced AP journal (Dr Inventory/ITC, Cr Accounts Payable) and links
// it via fin_purchase_invoices.journal_entry_id. Voiding must post the mirror
// reversing journal (Cr Inventory/ITC, Dr Accounts Payable) in the SAME
// transaction so an approved-then-voided invoice never leaves a phantom AP
// liability on the books. The reversing entry shares period_id + branch_id with
// the original journal, and its id is stamped back onto the invoice via
// reversal_journal_entry_id. A second void is rejected (status is no longer
// 'approved'). Follows the vendor-payment /void pattern.
router.post("/finance/purchase-invoices/:id/void", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  const client = await pool.connect();
  let inTxn = false;
  try {
    const { orgId, branchId: callerBranchId, userId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    if (!(await ensureFinanceBranchAllowed(req, res, "fin_purchase_invoices", id))) return;
    const reason = (req.body?.reason || "").toString().trim();
    if (!reason || reason.length < 5) return res.status(400).json({ error: "Reason is required (min 5 characters)" });

    await client.query("BEGIN");
    inTxn = true;
    const lockRes = await client.query(
      `SELECT * FROM fin_purchase_invoices WHERE id=$1 AND org_id=$2 FOR UPDATE`,
      [id, orgId],
    );
    if (lockRes.rows.length === 0) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(404).json({ error: "Not found" });
    }
    const invoice = lockRes.rows[0];
    // Revalidate org + branch scope on the locked row (close TOCTOU window
    // between ensureFinanceBranchAllowed and the FOR UPDATE lock).
    if (Number(invoice.org_id) !== Number(orgId)) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(404).json({ error: "Not found" });
    }
    if (!isBranchAllowed(resolveRequestBranchScope(req), invoice.branch_id)) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    // Only an approved invoice carries an AP journal to reverse. A second void
    // attempt sees status='cancelled' here and is rejected with 400.
    if (invoice.status !== "approved") {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(400).json({ error: "Only approved invoices can be voided" });
    }
    if (!invoice.journal_entry_id) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(400).json({ error: "Invoice has no linked journal entry" });
    }
    // Refuse to void once payments have been recorded against the invoice: the
    // payment journals would also need reversing. Operator must unwind those
    // first (mirrors the vendor-payment /void settled-advance guard).
    if (Number(invoice.amount_paid || 0) > 0.01) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(400).json({
        error: `Cannot void: ${Number(invoice.amount_paid).toFixed(2)} has already been paid against this invoice. Reverse the payments first.`,
      });
    }

    const orig = await client.query(`SELECT * FROM fin_journal_entries WHERE id=$1`, [invoice.journal_entry_id]);
    if (orig.rows.length === 0 || orig.rows[0].status !== "posted") {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(400).json({ error: "Linked journal entry is not in a reversible state" });
    }
    const origLines = await client.query(
      `SELECT * FROM fin_journal_lines WHERE journal_entry_id=$1 ORDER BY line_number`,
      [invoice.journal_entry_id],
    );

    // The reversing journal shares period_id + branch_id with the original AP
    // journal (and therefore the invoice).
    const periodId = orig.rows[0].period_id ?? invoice.period_id ?? null;
    if (!periodId) {
      await client.query("ROLLBACK"); inTxn = false;
      return res.status(400).json({ error: "No financial period to post the reversing journal" });
    }
    const revBranchId = orig.rows[0].branch_id ?? invoice.branch_id ?? callerBranchId;

    // Reverse account balances using the original line direction (swap dr/cr).
    for (const l of origLines.rows) {
      const acct = await client.query(`SELECT account_type FROM fin_account_master WHERE id = $1`, [l.account_id]);
      if (acct.rows.length === 0) continue;
      const t = acct.rows[0].account_type;
      const debit = Number(l.debit_amount || 0);
      const credit = Number(l.credit_amount || 0);
      const origChange = ["asset", "expense"].includes(t) ? (debit - credit) : (credit - debit);
      await client.query(
        `UPDATE fin_account_master SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2`,
        [origChange, l.account_id],
      );
    }

    const invoiceRef = invoice.invoice_number || invoice.system_reference || `#${invoice.id}`;
    const revNumber = await getNextEntryNumber(orgId, revBranchId ?? 0);
    const revRes = await client.query(
      `INSERT INTO fin_journal_entries
         (org_id, branch_id, entry_number, entry_date, period_id, entry_type, narration,
          total_debit, total_credit, status, source_module, source_id, is_reversal,
          prepared_by, approved_by, posted_at, created_by)
       VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6,$7,$8,'posted','purchase_invoice_void',$9,true,$10,$10,NOW(),$10)
       RETURNING id`,
      [
        orgId, revBranchId, revNumber, periodId, orig.rows[0].entry_type,
        `Reversal of ${orig.rows[0].entry_number}: voided purchase invoice ${invoiceRef} (${reason})`,
        orig.rows[0].total_debit, orig.rows[0].total_credit, invoice.id, userId,
      ],
    );
    const revId = revRes.rows[0].id;
    for (const l of origLines.rows) {
      await client.query(
        `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [revId, l.line_number, l.account_id, l.credit_amount, l.debit_amount, `Reversal: ${l.narration || ""}`],
      );
    }
    await client.query(
      `UPDATE fin_journal_entries SET status='reversed', reversed_by=$1, updated_at=NOW() WHERE id=$2`,
      [revId, invoice.journal_entry_id],
    );

    const updated = await client.query(
      `UPDATE fin_purchase_invoices
          SET status='cancelled', reversal_journal_entry_id=$1,
              amount_outstanding=0, updated_by=$2, updated_at=NOW(),
              notes = COALESCE(notes,'') || E'\nVoided: ' || $3
        WHERE id=$4 AND org_id=$5
        RETURNING *`,
      [revId, userId, reason, id, orgId],
    );

    await client.query("COMMIT");
    inTxn = false;

    await logAuditTrail(req, {
      entityType: "purchase_invoice",
      entityId: id,
      action: "void",
      changeReason: reason,
      metadata: { reversed_journal_entry_id: invoice.journal_entry_id, reversal_journal_entry_id: revId },
    }).catch((e: any) => { console.error("[Finance] audit log failed:", e?.message); });

    return res.json({ ...updated.rows[0], reversal_journal_entry_id: revId });
  } catch (e: any) {
    if (inTxn) { try { await client.query("ROLLBACK"); } catch {} }
    const status = e?.statusCode || 500;
    return res.status(status).json({ error: e.message, details: e.details });
  } finally {
    return client.release();
  }
});

router.get("/finance/purchase-invoices/:id/items", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    const owner = await pool.query(`SELECT branch_id FROM fin_purchase_invoices WHERE id=$1 AND org_id=$2`, [id, orgId]);
    if (owner.rows.length === 0) return res.status(404).json({ error: "Not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), owner.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const r = await pool.query(
      `SELECT i.* FROM fin_purchase_invoice_items i
       JOIN fin_purchase_invoices p ON p.id = i.invoice_id
       WHERE i.invoice_id=$1 AND p.org_id=$2 ORDER BY i.line_number`,
      [id, orgId],
    );
    return res.json(r.rows);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/finance/purchase-invoices/:id/grns", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    const owner = await pool.query(`SELECT branch_id FROM fin_purchase_invoices WHERE id=$1 AND org_id=$2`, [id, orgId]);
    if (owner.rows.length === 0) return res.status(404).json({ error: "Not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), owner.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const r = await pool.query(
      `SELECT g.id, g.grn_number, g.receive_date, g.invoice_number, g.invoice_date,
              g.invoice_amount, g.status, g.po_id, p.po_number,
              v.name AS vendor_name, l.created_at AS linked_at
       FROM fin_purchase_invoice_grns l
       JOIN inv_grn g ON g.id = l.grn_id
       LEFT JOIN inv_purchase_orders p ON p.id = g.po_id
       LEFT JOIN inv_vendors v ON v.id = g.vendor_id
       WHERE l.invoice_id = $1
       ORDER BY g.receive_date, g.id`,
      [id],
    );
    return res.json(r.rows);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/finance/match-tolerances", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const scope = resolveRequestBranchScope(req);
    // Always include the org/system default row (branch_id IS NULL); branch rows are
    // filtered to caller's allowed branch scope.
    const params: any[] = [orgId];
    let where = `org_id=$1 AND (branch_id IS NULL`;
    if (scope === null) {
      where += ` OR branch_id IS NOT NULL)`;
    } else if (scope.length === 0) {
      where += `)`;
    } else {
      params.push(scope);
      where += ` OR branch_id = ANY($2::int[]))`;
    }
    const r = await pool.query(
      `SELECT * FROM fin_match_tolerances WHERE ${where} ORDER BY branch_id NULLS FIRST`,
      params,
    );
    const branchIdRaw = req.query.branch_id ? parseInt(String(req.query.branch_id)) : null;
    if (branchIdRaw != null && !isBranchAllowed(scope, branchIdRaw)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const effective = await getMatchTolerance(orgId, branchIdRaw);
    return res.json({ records: r.rows, effective, defaults: DEFAULT_TOLERANCE });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.delete("/finance/match-tolerances", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  try {
    const { orgId, userId } = getUser(req);
    const branchIdRaw = req.query.branch_id;
    if (branchIdRaw == null || branchIdRaw === "") {
      return res.status(400).json({ error: "branch_id is required to clear an override" });
    }
    const branchId = parseInt(String(branchIdRaw));
    if (!Number.isFinite(branchId)) return res.status(400).json({ error: "Invalid branch_id" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), branchId)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const client = await pool.connect();
    let deletedCount = 0;
    try {
      await client.query("BEGIN");
      // Use DELETE ... RETURNING * as a single source of truth so the audit
      // row matches exactly what was removed, even under concurrent edits.
      const delQ = await client.query(
        `DELETE FROM fin_match_tolerances WHERE org_id=$1 AND branch_id=$2 RETURNING *`,
        [orgId, branchId],
      );
      deletedCount = delQ.rowCount ?? 0;
      const prev = delQ.rows[0] || null;
      // Only log a history row if there was actually an override to remove,
      // so a no-op DELETE does not pollute the audit trail.
      if (prev) {
        await client.query(
          `INSERT INTO fin_match_tolerances_history (
             org_id, branch_id, action,
             prev_qty_tolerance_pct, prev_price_tolerance_pct, prev_total_tolerance_pct,
             prev_qty_tolerance_abs, prev_price_tolerance_abs, prev_total_tolerance_abs,
             new_qty_tolerance_pct, new_price_tolerance_pct, new_total_tolerance_pct,
             new_qty_tolerance_abs, new_price_tolerance_abs, new_total_tolerance_abs,
             changed_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            orgId, branchId, "delete",
            prev.qty_tolerance_pct, prev.price_tolerance_pct, prev.total_tolerance_pct,
            prev.qty_tolerance_abs, prev.price_tolerance_abs, prev.total_tolerance_abs,
            null, null, null,
            null, null, null,
            userId,
          ],
        );
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    return res.json({ deleted: deletedCount });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/finance/match-tolerances/history", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const scope = resolveRequestBranchScope(req);
    const params: any[] = [orgId];
    let where = `h.org_id=$1 AND (h.branch_id IS NULL`;
    if (scope === null) {
      where += ` OR h.branch_id IS NOT NULL)`;
    } else if (scope.length === 0) {
      where += `)`;
    } else {
      params.push(scope);
      where += ` OR h.branch_id = ANY($2::int[]))`;
    }
    const branchIdRaw = req.query.branch_id;
    if (branchIdRaw === "org" || branchIdRaw === "null") {
      where += ` AND h.branch_id IS NULL`;
    } else if (branchIdRaw != null && branchIdRaw !== "") {
      const bid = parseInt(String(branchIdRaw));
      if (!Number.isFinite(bid)) return res.status(400).json({ error: "Invalid branch_id" });
      if (!isBranchAllowed(scope, bid)) return res.status(403).json({ error: "Forbidden: out of branch scope" });
      params.push(bid);
      where += ` AND h.branch_id=$${params.length}`;
    }
    const fromDate = req.query.from_date ? String(req.query.from_date) : null;
    const toDate = req.query.to_date ? String(req.query.to_date) : null;
    const isoDate = /^\d{4}-\d{2}-\d{2}$/;
    // Reject malformed shapes AND nonsense calendar dates like 2026-99-99
    // before they reach Postgres (which would 500 on cast).
    const isRealDate = (s: string): boolean => {
      if (!isoDate.test(s)) return false;
      const [y, m, d] = s.split("-").map(Number);
      if (m < 1 || m > 12 || d < 1 || d > 31) return false;
      const dt = new Date(Date.UTC(y, m - 1, d));
      return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
    };
    if (fromDate && !isRealDate(fromDate)) return res.status(400).json({ error: "Invalid from_date (expected YYYY-MM-DD)" });
    if (toDate && !isRealDate(toDate)) return res.status(400).json({ error: "Invalid to_date (expected YYYY-MM-DD)" });
    if (fromDate) { params.push(fromDate); where += ` AND h.changed_at >= $${params.length}::date`; }
    if (toDate)   { params.push(toDate);   where += ` AND h.changed_at <  ($${params.length}::date + INTERVAL '1 day')`; }

    const format = req.query.format ? String(req.query.format).toLowerCase() : "json";

    let sql = `SELECT h.*, u.full_name AS changed_by_name, b.name AS branch_name
       FROM fin_match_tolerances_history h
       LEFT JOIN auth_users u ON u.id = h.changed_by
       LEFT JOIN auth_branches b ON b.id = h.branch_id
       WHERE ${where}
       ORDER BY h.changed_at DESC`;

    const isFileExport = format === "csv" || format === "xlsx";
    if (!isFileExport) {
      const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? "50")) || 50));
      params.push(limit);
      sql += ` LIMIT $${params.length}`;
    }

    const r = await pool.query(sql, params);

    if (isFileExport) {
      // Shared column registry so CSV and XLSX stay in lockstep. `csv` returns a
      // string cell; `xlsx` returns a typed value (number/Date/string) so Excel
      // keeps native formatting (numeric columns, real dates).
      const fields: { key: string; label: string; suffix: string }[] = [
        { key: "qty_tolerance_pct", label: "Qty %", suffix: "%" },
        { key: "qty_tolerance_abs", label: "Qty Abs", suffix: "" },
        { key: "price_tolerance_pct", label: "Price %", suffix: "%" },
        { key: "price_tolerance_abs", label: "Price Abs", suffix: "" },
        { key: "total_tolerance_pct", label: "Total %", suffix: "%" },
        { key: "total_tolerance_abs", label: "Total Abs", suffix: "" },
      ];
      const scopeOf = (row: any) =>
        row.branch_id == null ? "Org default" : (row.branch_name || `Branch #${row.branch_id}`);
      const changedByOf = (row: any) =>
        row.changed_by_name || (row.changed_by ? `User #${row.changed_by}` : "System");

      if (format === "csv") {
        const headers = ["Changed At", "Changed By", "Scope", "Action"];
        for (const f of fields) headers.push(`${f.label} (Before)`, `${f.label} (After)`);
        const escape = (v: any) => {
          if (v == null) return "";
          let s = String(v);
          if (s.length > 0 && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
          if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
          return s;
        };
        const fmtNum = (v: any, suffix: string) => v == null ? "" : `${Number(v)}${suffix}`;
        const lines = [headers.join(",")];
        for (const row of r.rows) {
          const cols: any[] = [
            row.changed_at ? new Date(row.changed_at).toISOString() : "",
            changedByOf(row),
            scopeOf(row),
            row.action || "",
          ];
          for (const f of fields) {
            cols.push(fmtNum(row[`prev_${f.key}`], f.suffix));
            cols.push(fmtNum(row[`new_${f.key}`], f.suffix));
          }
          lines.push(cols.map(escape).join(","));
        }
        const csv = "\uFEFF" + lines.join("\r\n") + "\r\n";
        const filename = `match-tolerances-history-${new Date().toISOString().slice(0, 10)}.csv`;
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        return res.send(csv);
      }

      // format === "xlsx"
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      wb.creator = "HIMS Finance";
      wb.created = new Date();
      const ws = wb.addWorksheet("Tolerance Changes", {
        views: [{ state: "frozen", ySplit: 1 }],
      });
      const numFmt = "#,##0.######";
      const columns: any[] = [
        { header: "Changed At", key: "changed_at", width: 20, style: { numFmt: "yyyy-mm-dd hh:mm:ss" } },
        { header: "Changed By", key: "changed_by", width: 22 },
        { header: "Scope", key: "scope", width: 20 },
        { header: "Action", key: "action", width: 14 },
      ];
      for (const f of fields) {
        columns.push({ header: `${f.label} (Before)`, key: `prev_${f.key}`, width: 14, style: { numFmt } });
        columns.push({ header: `${f.label} (After)`, key: `new_${f.key}`, width: 14, style: { numFmt } });
      }
      ws.columns = columns;
      const headerRow = ws.getRow(1);
      headerRow.font = { bold: true };
      headerRow.alignment = { vertical: "middle" };
      const sanitize = (v: any) => {
        if (typeof v !== "string") return v;
        if (v.length > 0 && /^[=+\-@\t\r]/.test(v)) return "'" + v;
        return v;
      };
      for (const row of r.rows) {
        const cells: Record<string, any> = {
          changed_at: row.changed_at ? new Date(row.changed_at) : null,
          changed_by: sanitize(changedByOf(row)),
          scope: sanitize(scopeOf(row)),
          action: sanitize(row.action || ""),
        };
        for (const f of fields) {
          cells[`prev_${f.key}`] = row[`prev_${f.key}`] == null ? null : Number(row[`prev_${f.key}`]);
          cells[`new_${f.key}`] = row[`new_${f.key}`] == null ? null : Number(row[`new_${f.key}`]);
        }
        ws.addRow(cells);
      }
      const filename = `match-tolerances-history-${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      const buf = await wb.xlsx.writeBuffer();
      return res.send(Buffer.from(buf));
    }

    return res.json({ records: r.rows });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.put("/finance/match-tolerances", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  try {
    const { orgId, userId } = getUser(req);
    const b = req.body || {};
    const branchId = b.branch_id != null && b.branch_id !== "" ? parseInt(b.branch_id) : null;
    if (branchId != null && !isBranchAllowed(resolveRequestBranchScope(req), branchId)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const fields = ["qty_tolerance_pct","price_tolerance_pct","total_tolerance_pct","qty_tolerance_abs","price_tolerance_abs","total_tolerance_abs"];
    const vals: Record<string, number> = {};
    for (const f of fields) {
      const v = b[f];
      const n = v == null || v === "" ? DEFAULT_TOLERANCE[f as ToleranceFields] : Number(v);
      if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: `Invalid ${f}` });
      vals[f] = n;
    }
    // Postgres NULL semantics: a UNIQUE on (org_id, branch_id) does not detect
    // duplicates when branch_id IS NULL. We use a partial unique index for the
    // org-default row, and target each conflict explicitly here.
    const baseInsert = `INSERT INTO fin_match_tolerances (org_id, branch_id, qty_tolerance_pct, price_tolerance_pct, total_tolerance_pct, qty_tolerance_abs, price_tolerance_abs, total_tolerance_abs, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())`;
    const updateClause = `DO UPDATE SET
         qty_tolerance_pct=EXCLUDED.qty_tolerance_pct,
         price_tolerance_pct=EXCLUDED.price_tolerance_pct,
         total_tolerance_pct=EXCLUDED.total_tolerance_pct,
         qty_tolerance_abs=EXCLUDED.qty_tolerance_abs,
         price_tolerance_abs=EXCLUDED.price_tolerance_abs,
         total_tolerance_abs=EXCLUDED.total_tolerance_abs,
         updated_by=EXCLUDED.updated_by, updated_at=NOW()
       RETURNING *`;
    const sql = branchId == null
      ? `${baseInsert} ON CONFLICT (org_id) WHERE branch_id IS NULL ${updateClause}`
      : `${baseInsert} ON CONFLICT (org_id, branch_id) ${updateClause}`;
    const client = await pool.connect();
    let saved: any;
    try {
      await client.query("BEGIN");
      const prevQ = branchId == null
        ? await client.query(`SELECT * FROM fin_match_tolerances WHERE org_id=$1 AND branch_id IS NULL`, [orgId])
        : await client.query(`SELECT * FROM fin_match_tolerances WHERE org_id=$1 AND branch_id=$2`, [orgId, branchId]);
      const prev = prevQ.rows[0] || null;
      const r = await client.query(
        sql,
        [orgId, branchId, vals.qty_tolerance_pct, vals.price_tolerance_pct, vals.total_tolerance_pct, vals.qty_tolerance_abs, vals.price_tolerance_abs, vals.total_tolerance_abs, userId],
      );
      saved = r.rows[0];
      await client.query(
        `INSERT INTO fin_match_tolerances_history (
           org_id, branch_id, action,
           prev_qty_tolerance_pct, prev_price_tolerance_pct, prev_total_tolerance_pct,
           prev_qty_tolerance_abs, prev_price_tolerance_abs, prev_total_tolerance_abs,
           new_qty_tolerance_pct, new_price_tolerance_pct, new_total_tolerance_pct,
           new_qty_tolerance_abs, new_price_tolerance_abs, new_total_tolerance_abs,
           changed_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          orgId, branchId, prev ? "update" : "create",
          prev?.qty_tolerance_pct ?? null, prev?.price_tolerance_pct ?? null, prev?.total_tolerance_pct ?? null,
          prev?.qty_tolerance_abs ?? null, prev?.price_tolerance_abs ?? null, prev?.total_tolerance_abs ?? null,
          vals.qty_tolerance_pct, vals.price_tolerance_pct, vals.total_tolerance_pct,
          vals.qty_tolerance_abs, vals.price_tolerance_abs, vals.total_tolerance_abs,
          userId,
        ],
      );
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    return res.json(saved);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// OVERRIDE HISTORY REPORT
// ═══════════════════════════════════════════════════════

// Lookup: distinct approvers who have actually overridden a three-way match
// in the caller's branch scope. Used to populate the Override History
// report's Approver dropdown so finance staff don't have to know numeric IDs.
router.get("/finance/reports/override-history/approvers", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const params: any[] = [orgId];
    let q = `SELECT DISTINCT u.id, COALESCE(u.full_name, u.username) AS name
             FROM fin_purchase_invoices pi
             JOIN auth_users u ON u.id = pi.override_by
             WHERE pi.org_id = $1
               AND pi.match_overridden = true
               AND pi.override_by IS NOT NULL
               AND pi.deleted_at IS NULL`;
    const idxRef = { i: 2 };
    q = appendBranchClause(req, q, params, "pi.branch_id", idxRef);
    q += ` ORDER BY name`;
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Lookup: branches in the caller's scope. Used by the Override History
// report's Branch dropdown.
router.get("/finance/reports/override-history/branches", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const params: any[] = [orgId];
    let q = `SELECT b.id, b.name
             FROM auth_branches b
             WHERE b.org_id = $1 AND b.is_active = true`;
    const idxRef = { i: 2 };
    q = appendBranchClause(req, q, params, "b.id", idxRef);
    q += ` ORDER BY b.name`;
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/reports/override-history", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const scope = resolveRequestBranchScope(req);

    const fromDate = req.query.from_date ? String(req.query.from_date) : null;
    const toDate = req.query.to_date ? String(req.query.to_date) : null;
    const supplierId = req.query.supplier_id ? parseInt(String(req.query.supplier_id)) : null;
    const branchIdRaw = req.query.branch_id != null && String(req.query.branch_id) !== "" ? parseInt(String(req.query.branch_id)) : null;
    const overrideBy = req.query.override_by ? parseInt(String(req.query.override_by)) : null;

    if (branchIdRaw != null) {
      if (!Number.isFinite(branchIdRaw)) return res.status(400).json({ error: "Invalid branch_id" });
      if (!isBranchAllowed(scope, branchIdRaw)) return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    if (supplierId != null && !Number.isFinite(supplierId)) return res.status(400).json({ error: "Invalid supplier_id" });
    if (overrideBy != null && !Number.isFinite(overrideBy)) return res.status(400).json({ error: "Invalid override_by" });

    // The immediate (high-value) override email outcome is recorded per
    // invoice in finance_override_immediate_email_log. Ensure the table
    // exists before LEFT JOINing so the report works on deployments where no
    // immediate email has ever fired.
    await ensureImmediateOverrideEmailLogTable();

    const params: any[] = [orgId];
    let q = `SELECT pi.id, pi.system_reference, pi.invoice_number, pi.invoice_date,
                    pi.total_amount, pi.match_result, pi.override_reason,
                    pi.override_at, pi.override_by, pi.branch_id, pi.match_status,
                    s.id AS supplier_id, s.supplier_name, s.supplier_code, s.gstin,
                    u.full_name AS override_by_name,
                    b.name AS branch_name,
                    iel.status AS immediate_email_status,
                    iel.recipient_count AS immediate_email_recipient_count,
                    iel.recipients AS immediate_email_recipients,
                    iel.sent_at AS immediate_email_sent_at
             FROM fin_purchase_invoices pi
             JOIN fin_suppliers s ON s.id = pi.supplier_id
             LEFT JOIN auth_users u ON u.id = pi.override_by
             LEFT JOIN auth_branches b ON b.id = pi.branch_id
             LEFT JOIN finance_override_immediate_email_log iel ON iel.invoice_id = pi.id
             WHERE pi.org_id = $1 AND pi.match_overridden = true AND pi.deleted_at IS NULL`;
    const idxRef = { i: 2 };
    q = appendBranchClause(req, q, params, "pi.branch_id", idxRef);
    if (fromDate) { params.push(fromDate); q += ` AND pi.override_at >= $${idxRef.i++}::date`; }
    if (toDate)   { params.push(toDate);   q += ` AND pi.override_at <  ($${idxRef.i++}::date + INTERVAL '1 day')`; }
    if (supplierId != null) { params.push(supplierId); q += ` AND pi.supplier_id = $${idxRef.i++}`; }
    if (branchIdRaw != null) { params.push(branchIdRaw); q += ` AND pi.branch_id = $${idxRef.i++}`; }
    if (overrideBy != null) { params.push(overrideBy); q += ` AND pi.override_by = $${idxRef.i++}`; }
    q += ` ORDER BY pi.override_at DESC NULLS LAST`;

    const r = await pool.query(q, params);

    const rows = r.rows.map((row: any) => {
      const mr = row.match_result || {};
      const headerBreach = Math.abs(Number(mr?.header?.breach || 0));
      let lineBreachTotal = 0;
      if (Array.isArray(mr?.lines)) {
        for (const ln of mr.lines) {
          if (Array.isArray(ln.checks)) {
            for (const c of ln.checks) {
              if (c && !c.passed && c.breach != null) {
                lineBreachTotal += Math.abs(Number(c.breach) || 0);
              }
            }
          }
        }
      }
      const breach_value = headerBreach > 0 ? headerBreach : lineBreachTotal;
      const rawRecipients = row.immediate_email_recipients;
      const immediateRecipients: string[] = Array.isArray(rawRecipients)
        ? rawRecipients.map((e: any) => String(e))
        : [];
      return {
        id: row.id,
        system_reference: row.system_reference,
        invoice_number: row.invoice_number,
        invoice_date: row.invoice_date,
        total_amount: row.total_amount,
        match_status: row.match_status,
        supplier_id: row.supplier_id,
        supplier_name: row.supplier_name,
        supplier_code: row.supplier_code,
        gstin: row.gstin,
        branch_id: row.branch_id,
        branch_name: row.branch_name,
        override_by: row.override_by,
        override_by_name: row.override_by_name,
        override_at: row.override_at,
        override_reason: row.override_reason,
        breach_value,
        header_breach: headerBreach,
        line_breach_total: lineBreachTotal,
        immediate_email_status: row.immediate_email_status ?? null,
        immediate_email_recipient_count:
          row.immediate_email_recipient_count == null
            ? null
            : Number(row.immediate_email_recipient_count),
        immediate_email_recipients: immediateRecipients,
        immediate_email_sent_at: row.immediate_email_sent_at ?? null,
      };
    });

    const totals = {
      count: rows.length,
      total_breach: rows.reduce((s, r) => s + (r.breach_value || 0), 0),
      total_invoice_amount: rows.reduce((s, r) => s + Number(r.total_amount || 0), 0),
    };

    const bySupplier = new Map<number, { supplier_id: number; supplier_name: string; count: number; total_breach: number }>();
    for (const r of rows) {
      const k = r.supplier_id;
      const e = bySupplier.get(k) || { supplier_id: k, supplier_name: r.supplier_name, count: 0, total_breach: 0 };
      e.count += 1;
      e.total_breach += r.breach_value || 0;
      bySupplier.set(k, e);
    }
    const byApprover = new Map<number, { override_by: number; override_by_name: string; count: number; total_breach: number }>();
    for (const r of rows) {
      if (r.override_by == null) continue;
      const k = r.override_by;
      const e = byApprover.get(k) || { override_by: k, override_by_name: r.override_by_name || `User #${k}`, count: 0, total_breach: 0 };
      e.count += 1;
      e.total_breach += r.breach_value || 0;
      byApprover.set(k, e);
    }

    const format = req.query.format ? String(req.query.format).toLowerCase() : "json";
    // Optional grouping for the PDF summary: subtotal per supplier or approver.
    const groupByRaw = req.query.group_by ? String(req.query.group_by).toLowerCase() : "none";
    const groupBy: "supplier" | "approver" | "none" =
      groupByRaw === "supplier" || groupByRaw === "approver" ? groupByRaw : "none";
    // Registry of every column finance can include in the consolidated export.
    // Order here defines the canonical default ordering. `csv` returns a string
    // cell; `xlsx` returns a typed value (number/Date/string) so Excel keeps
    // native formatting. Shared by both the CSV and XLSX export branches so the
    // user's column picker applies to whichever format they download.
    const COLUMN_DEFS: Record<string, { label: string; width: number; numFmt?: string; csv: (r: any) => any; xlsx: (r: any) => any }> = {
      system_reference: { label: "Invoice Reference", width: 22, csv: (r) => r.system_reference, xlsx: (r) => r.system_reference },
      invoice_number: { label: "Invoice Number", width: 20, csv: (r) => r.invoice_number, xlsx: (r) => r.invoice_number },
      supplier_code: { label: "Supplier Code", width: 16, csv: (r) => r.supplier_code, xlsx: (r) => r.supplier_code },
      supplier_name: { label: "Supplier", width: 28, csv: (r) => r.supplier_name, xlsx: (r) => r.supplier_name },
      gstin: { label: "GSTIN", width: 18, csv: (r) => r.gstin, xlsx: (r) => r.gstin },
      branch_name: { label: "Branch", width: 18, csv: (r) => r.branch_name || (r.branch_id ? `#${r.branch_id}` : ""), xlsx: (r) => r.branch_name || (r.branch_id ? `#${r.branch_id}` : "") },
      invoice_date: { label: "Invoice Date", width: 14, numFmt: "yyyy-mm-dd", csv: (r) => (r.invoice_date ? new Date(r.invoice_date).toISOString().slice(0, 10) : ""), xlsx: (r) => (r.invoice_date ? new Date(r.invoice_date) : null) },
      total_amount: { label: "Invoice Total", width: 16, numFmt: '"₹"#,##0.00', csv: (r) => (r.total_amount != null ? Number(r.total_amount).toFixed(2) : ""), xlsx: (r) => (r.total_amount != null ? Number(r.total_amount) : null) },
      breach_value: { label: "Breach Value", width: 16, numFmt: '"₹"#,##0.00', csv: (r) => (r.breach_value != null ? Number(r.breach_value).toFixed(2) : ""), xlsx: (r) => (r.breach_value != null ? Number(r.breach_value) : null) },
      match_status: { label: "Match Status", width: 14, csv: (r) => r.match_status || "", xlsx: (r) => r.match_status || "" },
      approver: { label: "Approver", width: 22, csv: (r) => r.override_by_name || (r.override_by ? `User #${r.override_by}` : ""), xlsx: (r) => r.override_by_name || (r.override_by ? `User #${r.override_by}` : "") },
      override_at: { label: "Overridden At", width: 20, numFmt: "yyyy-mm-dd hh:mm:ss", csv: (r) => (r.override_at ? new Date(r.override_at).toISOString() : ""), xlsx: (r) => (r.override_at ? new Date(r.override_at) : null) },
      override_reason: { label: "Override Reason", width: 40, csv: (r) => r.override_reason || "", xlsx: (r) => r.override_reason || "" },
      invoice_id: { label: "Invoice ID", width: 12, csv: (r) => r.id, xlsx: (r) => r.id },
      supplier_id: { label: "Supplier ID", width: 12, csv: (r) => r.supplier_id, xlsx: (r) => r.supplier_id },
      branch_id: { label: "Branch ID", width: 12, csv: (r) => r.branch_id, xlsx: (r) => r.branch_id },
    };
    const DEFAULT_COLUMNS = [
      "system_reference",
      "invoice_number",
      "supplier_code",
      "supplier_name",
      "branch_name",
      "invoice_date",
      "total_amount",
      "breach_value",
      "match_status",
      "approver",
      "override_at",
      "override_reason",
    ];

    // Resolve requested columns: comma-separated keys, in the requested order,
    // restricted to known keys and de-duplicated. Falls back to the default set.
    let selectedColumns = DEFAULT_COLUMNS;
    if (req.query.columns != null && String(req.query.columns) !== "") {
      const requested = String(req.query.columns)
        .split(",")
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      const seen = new Set<string>();
      const valid = requested.filter((c) => {
        if (!(c in COLUMN_DEFS) || seen.has(c)) return false;
        seen.add(c);
        return true;
      });
      if (valid.length > 0) selectedColumns = valid;
    }

    if (format === "csv") {
      const escape = (v: any) => {
        if (v == null) return "";
        let s = String(v);
        // Neutralize CSV formula injection: prefix risky leading chars with a single quote
        if (s.length > 0 && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
        if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
        return s;
      };
      const lines = [selectedColumns.map((c) => escape(COLUMN_DEFS[c].label)).join(",")];
      for (const row of rows) {
        lines.push(selectedColumns.map((c) => escape(COLUMN_DEFS[c].csv(row))).join(","));
      }
      const csv = "\uFEFF" + lines.join("\r\n") + "\r\n";
      const filename = `override-history-${new Date().toISOString().slice(0, 10)}.csv`;
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      return res.send(csv);
    }

    if (format === "xlsx") {
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      wb.creator = "HIMS Finance";
      wb.created = new Date();
      const ws = wb.addWorksheet("Override History", {
        views: [{ state: "frozen", ySplit: 1 }],
      });
      ws.columns = selectedColumns.map((c) => ({
        header: COLUMN_DEFS[c].label,
        key: c,
        width: COLUMN_DEFS[c].width,
        ...(COLUMN_DEFS[c].numFmt ? { style: { numFmt: COLUMN_DEFS[c].numFmt } } : {}),
      }));
      const headerRow = ws.getRow(1);
      headerRow.font = { bold: true };
      headerRow.alignment = { vertical: "middle" };
      const sanitize = (v: any) => {
        // Only string cells need CSV/formula-injection neutralizing; numbers and
        // Dates pass through so Excel keeps native types.
        if (typeof v !== "string") return v;
        if (v.length > 0 && /^[=+\-@\t\r]/.test(v)) return "'" + v;
        return v;
      };
      for (const row of rows) {
        const cells: Record<string, any> = {};
        for (const c of selectedColumns) {
          cells[c] = sanitize(COLUMN_DEFS[c].xlsx(row));
        }
        ws.addRow(cells);
      }
      const filename = `override-history-${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      const buf = await wb.xlsx.writeBuffer();
      return res.send(Buffer.from(buf));
    }

    if (format === "pdf") {
      const PDFDocument = (await import("pdfkit")).default;

      // Brand header assets (org logo + name + address) plus the branch label
      // (when a branch filter is applied) and the printing user, so the audit
      // pack is presentable in board / auditor packs without re-stamping.
      const brand = await loadOrgBrandForPdf();
      let headerBranchName: string | null = null;
      if (branchIdRaw != null) {
        try {
          const br = await pool.query(
            `SELECT name FROM auth_branches WHERE id = $1 AND org_id = $2`,
            [branchIdRaw, orgId],
          );
          headerBranchName = br.rows[0]?.name || (rows.find((r) => r.branch_id === branchIdRaw)?.branch_name ?? `#${branchIdRaw}`);
        } catch {
          headerBranchName = rows.find((r) => r.branch_id === branchIdRaw)?.branch_name ?? `#${branchIdRaw}`;
        }
      }
      const { userId: printUserId } = getUser(req);
      let printedByName = (req as any).user?.username || `User #${printUserId}`;
      try {
        const pu = await pool.query(`SELECT full_name FROM auth_users WHERE id = $1`, [printUserId]);
        if (pu.rows[0]?.full_name) printedByName = pu.rows[0].full_name;
      } catch {
        // keep username fallback
      }
      const printedAt = `${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC`;

      const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 36, bufferPages: true });
      const filename = `override-history-${new Date().toISOString().slice(0, 10)}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      doc.pipe(res);

      // pdfkit's bundled fonts (Helvetica, etc.) use WinAnsi which lacks the ₹ glyph.
      // Use "Rs." in the PDF to avoid rendering broken/blank glyphs.
      const fmtMoney = (n: any) => {
        if (n == null || n === "") return "";
        const v = Number(n);
        if (!Number.isFinite(v)) return "";
        return "Rs. " + v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      };
      const fmtDate = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : "");
      const fmtDateTime = (d: any) => {
        if (!d) return "";
        const dt = new Date(d);
        return `${dt.toISOString().slice(0, 10)} ${dt.toISOString().slice(11, 19)}`;
      };

      const headers = [
        "Invoice Ref",
        "Invoice No",
        "Sup. Code",
        "Supplier",
        "Branch",
        "Inv Date",
        "Inv Total",
        "Breach",
        "Status",
        "Approver",
        "Overridden At",
        "Reason",
      ];
      const colWidths = [62, 62, 46, 90, 56, 52, 64, 58, 48, 70, 78, 84];
      const rightAlign = new Set([6, 7]);
      const totalWidth = colWidths.reduce((a, b) => a + b, 0);
      const startX = 36;
      const rowHeight = 16;
      const pageBottom = 555; // landscape A4 height ~595, leave room for footer

      // Brand header band: org logo (left), organisation name, and branch name
      // (when a branch filter is selected) plus the org address/tagline. Drawn
      // at the top of every page so each sheet of the audit pack is branded.
      // Returns the Y position where page content should resume.
      const logoSize = 40;
      const drawBrandHeader = (top: number): number => {
        let textX = startX;
        if (brand.logoBuffer) {
          try {
            doc.image(brand.logoBuffer, startX, top, { fit: [logoSize, logoSize] });
            textX = startX + logoSize + 10;
          } catch {
            // ignore decode errors; fall back to text-only header
          }
        }
        const textWidth = totalWidth - (textX - startX);
        let ty = top;
        doc.font("Helvetica-Bold").fontSize(14).fillColor("#111827").text(brand.brandName, textX, ty, { width: textWidth });
        ty = doc.y;
        if (headerBranchName) {
          doc.font("Helvetica-Bold").fontSize(9).fillColor("#374151").text(headerBranchName, textX, ty, { width: textWidth });
          ty = doc.y;
        }
        if (brand.brandTagline) {
          doc.font("Helvetica").fontSize(8).fillColor("#6b7280").text(brand.brandTagline, textX, ty, { width: textWidth });
          ty = doc.y;
        }
        let bottom = Math.max(ty, top + (brand.logoBuffer ? logoSize : 0)) + 4;
        doc.moveTo(startX, bottom).lineTo(startX + totalWidth, bottom).strokeColor("#111827").lineWidth(1).stroke();
        doc.fillColor("#000");
        return bottom + 8;
      };

      doc.y = drawBrandHeader(36);
      doc.x = startX;

      doc.font("Helvetica-Bold").fontSize(14).text("Override History Report", { align: "center" });
      doc.moveDown(0.2);
      doc.font("Helvetica").fontSize(9).text(`Generated: ${printedAt}`, { align: "center" });
      doc.moveDown(0.5);

      // Filters summary
      const supplierName = supplierId != null ? (rows.find(r => r.supplier_id === supplierId)?.supplier_name || `#${supplierId}`) : "All";
      const branchName = branchIdRaw != null ? (headerBranchName || `#${branchIdRaw}`) : "All";
      const approverName = overrideBy != null ? (rows.find(r => r.override_by === overrideBy)?.override_by_name || `User #${overrideBy}`) : "All";
      doc.font("Helvetica-Bold").fontSize(9).text("Filters", { continued: false });
      doc.font("Helvetica").fontSize(9).text(
        `From: ${fromDate || "—"}    To: ${toDate || "—"}    Supplier: ${supplierName}    Branch: ${branchName}    Approver: ${approverName}`,
      );
      doc.moveDown(0.4);

      // Totals header
      doc.font("Helvetica-Bold").fontSize(9).text("Totals");
      doc.font("Helvetica").fontSize(9).text(
        `Overrides: ${totals.count}    Total Breach: ${fmtMoney(totals.total_breach)}    Invoice Value: ${fmtMoney(totals.total_invoice_amount)}`,
      );
      if (groupBy !== "none") {
        doc.font("Helvetica").fontSize(9).text(
          `Grouped by: ${groupBy === "supplier" ? "Supplier" : "Approver"} (subtotals per group, sorted by total breach)`,
        );
      }
      doc.moveDown(0.5);

      let curY = doc.y;

      const drawRow = (cols: string[], opts?: { bold?: boolean; fill?: string }) => {
        const font = opts?.bold ? "Helvetica-Bold" : "Helvetica";
        doc.font(font).fontSize(7);
        // Compute height needed for the tallest cell to support wrapping
        let needed = rowHeight;
        cols.forEach((col, i) => {
          const h = doc.heightOfString(col || "", { width: colWidths[i] - 4 });
          if (h + 4 > needed) needed = Math.min(h + 4, 60);
        });
        if (curY + needed > pageBottom) {
          doc.addPage({ size: "A4", layout: "landscape", margin: 36 });
          curY = drawBrandHeader(36);
          drawRow(headers, { bold: true, fill: "#f3f4f6" });
        }
        if (opts?.fill) {
          doc.save().rect(startX, curY, totalWidth, needed).fill(opts.fill).restore();
        }
        doc.font(font).fontSize(7).fillColor("#000");
        let x = startX;
        cols.forEach((col, i) => {
          doc.text(col || "", x + 2, curY + 3, {
            width: colWidths[i] - 4,
            height: needed - 4,
            ellipsis: true,
            align: rightAlign.has(i) ? "right" : "left",
          });
          x += colWidths[i];
        });
        // Outer + vertical grid
        doc.lineWidth(0.5).strokeColor("#999");
        doc.rect(startX, curY, totalWidth, needed).stroke();
        let cx = startX;
        for (const w of colWidths) {
          doc.moveTo(cx, curY).lineTo(cx, curY + needed).stroke();
          cx += w;
        }
        doc.moveTo(cx, curY).lineTo(cx, curY + needed).stroke();
        curY += needed;
      };

      const renderDataRow = (row: any) => {
        drawRow([
          row.system_reference || "",
          row.invoice_number || "",
          row.supplier_code || "",
          row.supplier_name || "",
          row.branch_name || (row.branch_id ? `#${row.branch_id}` : ""),
          fmtDate(row.invoice_date),
          fmtMoney(row.total_amount),
          fmtMoney(row.breach_value),
          row.match_status || "",
          row.override_by_name || (row.override_by ? `User #${row.override_by}` : ""),
          fmtDateTime(row.override_at),
          row.override_reason || "",
        ]);
      };

      // Render a subtotal row for a group: label in the Supplier column,
      // invoice value + breach value right-aligned under their columns.
      const renderSubtotalRow = (label: string, count: number, invoiceTotal: number, breachTotal: number) => {
        drawRow([
          "",
          "",
          "",
          `${label} (${count} override${count === 1 ? "" : "s"})`,
          "",
          "Subtotal",
          fmtMoney(invoiceTotal),
          fmtMoney(breachTotal),
          "",
          "",
          "",
          "",
        ], { bold: true, fill: "#eef2ff" });
      };

      drawRow(headers, { bold: true, fill: "#f3f4f6" });
      if (rows.length === 0) {
        doc.font("Helvetica-Oblique").fontSize(9).fillColor("#666").text("No overrides match the selected filters.", startX, curY + 6);
        doc.fillColor("#000");
      } else if (groupBy === "none") {
        for (const row of rows) renderDataRow(row);
      } else {
        // Build ordered groups (sorted by total breach descending). Rows with
        // no approver fall into a trailing "Unassigned" group.
        const keyOf = (r: any) => (groupBy === "supplier" ? r.supplier_id : r.override_by);
        const labelOf = (r: any) =>
          groupBy === "supplier"
            ? (r.supplier_name || `Supplier #${r.supplier_id}`)
            : (r.override_by_name || (r.override_by != null ? `User #${r.override_by}` : "Unassigned"));
        const groups = new Map<string, { label: string; rows: any[]; invoiceTotal: number; breachTotal: number }>();
        for (const row of rows) {
          const k = String(keyOf(row) ?? "__none__");
          let g = groups.get(k);
          if (!g) { g = { label: labelOf(row), rows: [], invoiceTotal: 0, breachTotal: 0 }; groups.set(k, g); }
          g.rows.push(row);
          g.invoiceTotal += Number(row.total_amount || 0);
          g.breachTotal += row.breach_value || 0;
        }
        const ordered = Array.from(groups.values()).sort((a, b) => b.breachTotal - a.breachTotal);
        for (const g of ordered) {
          for (const row of g.rows) renderDataRow(row);
          renderSubtotalRow(g.label, g.rows.length, g.invoiceTotal, g.breachTotal);
        }
      }

      // Footer page numbers
      const pageRange = doc.bufferedPageRange();
      const printedByLine = `Printed by ${printedByName} on ${printedAt}`;
      for (let i = pageRange.start; i < pageRange.start + pageRange.count; i++) {
        doc.switchToPage(i);
        doc.font("Helvetica").fontSize(7).fillColor("#666");
        // Printed-by stamp on the left, page-of on the right; both share the
        // same baseline and repeat on every page of the audit pack.
        doc.text(printedByLine, 36, 565, { width: totalWidth, align: "left" });
        doc.text(
          `Page ${i - pageRange.start + 1} of ${pageRange.count}`,
          36,
          565,
          { width: totalWidth, align: "right" },
        );
        doc.fillColor("#000");
      }

      doc.end();
      return;
    }

    return res.json({
      rows,
      totals,
      by_supplier: Array.from(bySupplier.values()).sort((a, b) => b.total_breach - a.total_breach),
      by_approver: Array.from(byApprover.values()).sort((a, b) => b.total_breach - a.total_breach),
      filters: { from_date: fromDate, to_date: toDate, supplier_id: supplierId, branch_id: branchIdRaw, override_by: overrideBy },
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// VENDOR PAYMENTS
// ═══════════════════════════════════════════════════════

router.get("/finance/vendor-payments", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { supplier_id, status, is_advance } = req.query;
    let q = `SELECT vp.*, s.supplier_name FROM fin_vendor_payments vp JOIN fin_suppliers s ON s.id = vp.supplier_id WHERE vp.org_id = $1`;
    const params: any[] = [orgId];
    const idxRef = { i: 2 };
    if (supplier_id) {
      const sid = parseInt(String(supplier_id));
      if (Number.isFinite(sid)) { q += ` AND vp.supplier_id = $${idxRef.i++}`; params.push(sid); }
    }
    if (status) { q += ` AND vp.status = $${idxRef.i++}`; params.push(status); }
    if (is_advance != null && is_advance !== "") {
      const flag = String(is_advance) === "true" || String(is_advance) === "1";
      q += ` AND vp.is_advance = $${idxRef.i++}`;
      params.push(flag);
    }
    q = appendBranchClause(req, q, params, "vp.branch_id", idxRef);
    q += ` ORDER BY vp.payment_date DESC`;
    const result = await pool.query(q, params);
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/vendor-payments", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, branchId, userId } = getUser(req);
    const b = req.body;
    const isAdvance = b.is_advance === true || b.is_advance === "true" || b.is_advance === 1;
    const now = new Date();
    const fy = now.getMonth() >= 3 ? `${now.getFullYear()}-${String(now.getFullYear() + 1).slice(2)}` : `${now.getFullYear() - 1}-${String(now.getFullYear()).slice(2)}`;
    const countRes = await pool.query(`SELECT COUNT(*) FROM fin_vendor_payments WHERE org_id = $1`, [orgId]);
    const num = parseInt(countRes.rows[0].count) + 1;
    // Task #158: distinct numbering for advances so they're easy to spot in
    // ledgers and reports.
    const prefix = isAdvance ? "VPA" : "VP";
    const payNum = `${prefix}/${fy}/${String(num).padStart(6, '0')}`;

    // Advance payments cannot carry invoice allocations at creation time; the
    // upcoming invoice is matched later via the /settle endpoint.
    const allocations = isAdvance ? [] : (b.invoice_allocations || []);

    const result = await pool.query(
      `INSERT INTO fin_vendor_payments (org_id, branch_id, payment_number, payment_date, supplier_id, payment_mode, bank_account_id, gross_amount, tds_amount, net_amount, utr_number, cheque_number, cheque_date, status, invoice_allocations, prepared_by, created_by, notes, is_advance)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'draft',$14,$15,$15,$16,$17) RETURNING *`,
      [orgId, branchId, payNum, b.payment_date, b.supplier_id, b.payment_mode || 'neft', b.bank_account_id, b.gross_amount, b.tds_amount || 0, (b.gross_amount || 0) - (b.tds_amount || 0), b.utr_number, b.cheque_number, b.cheque_date, JSON.stringify(allocations), userId, b.notes, isAdvance]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Task #104: vendor payment approval → cash/bank journal posting ──────────

function parseAllocations(raw: any): { invoice_id: number; amount: number }[] {
  let arr: any[] = [];
  try {
    arr = Array.isArray(raw) ? raw : (typeof raw === "string" ? JSON.parse(raw) : []);
  } catch { arr = []; }
  return arr
    .map((a: any) => ({ invoice_id: Number(a.invoice_id), amount: Number(a.amount || 0) }))
    .filter((a) => Number.isFinite(a.invoice_id) && a.invoice_id > 0);
}

function aggregateAllocations(raw: any): { invoice_id: number; amount: number }[] {
  const map = new Map<number, number>();
  for (const a of parseAllocations(raw)) {
    map.set(a.invoice_id, (map.get(a.invoice_id) || 0) + a.amount);
  }
  return Array.from(map.entries()).map(([invoice_id, amount]) => ({ invoice_id, amount }));
}

async function loadPaymentJournalDetail(paymentId: number, orgId: number) {
  const pay = await pool.query(
    `SELECT vp.*, s.supplier_name,
            ba.account_code AS bank_account_code, ba.account_name AS bank_account_name
       FROM fin_vendor_payments vp
       JOIN fin_suppliers s ON s.id = vp.supplier_id
       LEFT JOIN fin_account_master ba ON ba.id = vp.bank_account_id
      WHERE vp.id = $1 AND vp.org_id = $2`,
    [paymentId, orgId],
  );
  if (pay.rows.length === 0) return null;
  const payment = pay.rows[0];

  let journal: any = null;
  if (payment.journal_entry_id) {
    const je = await pool.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [payment.journal_entry_id]);
    const jl = await pool.query(
      `SELECT jl.*, a.account_code, a.account_name
         FROM fin_journal_lines jl
         JOIN fin_account_master a ON a.id = jl.account_id
        WHERE jl.journal_entry_id = $1
        ORDER BY jl.line_number`,
      [payment.journal_entry_id],
    );
    journal = je.rows[0] ? { ...je.rows[0], lines: jl.rows } : null;
  }

  const allocations = aggregateAllocations(payment.invoice_allocations);
  const invoiceIds = allocations.map((a) => a.invoice_id);
  let enriched: any[] = [];
  if (invoiceIds.length > 0) {
    // Branch-isolated: only return invoices in same org AND same branch as payment
    const inv = await pool.query(
      `SELECT id, invoice_number, system_reference, total_amount, net_payable,
              amount_paid, amount_outstanding, status, invoice_date, due_date, branch_id
         FROM fin_purchase_invoices
        WHERE id = ANY($1::int[]) AND org_id = $2
          AND branch_id IS NOT DISTINCT FROM $3`,
      [invoiceIds, orgId, payment.branch_id],
    );
    const byId = new Map(inv.rows.map((r: any) => [r.id, r]));
    enriched = allocations.map((a) => ({
      ...a,
      invoice: byId.get(a.invoice_id) || null,
    }));
  }

  // Task #158: enrich advance settlements with invoice info for the UI.
  let settlements: any[] = [];
  if (payment.is_advance === true) {
    let raw: any[] = [];
    try {
      raw = Array.isArray(payment.advance_settlements)
        ? payment.advance_settlements
        : (typeof payment.advance_settlements === "string"
            ? JSON.parse(payment.advance_settlements)
            : []);
    } catch { raw = []; }
    if (raw.length > 0) {
      const settleInvoiceIds = Array.from(new Set(raw.map((s: any) => Number(s.invoice_id)).filter(Boolean)));
      let invMap = new Map<number, any>();
      if (settleInvoiceIds.length > 0) {
        const inv = await pool.query(
          `SELECT id, invoice_number, system_reference, total_amount, net_payable,
                  amount_paid, amount_outstanding, status, invoice_date, due_date
             FROM fin_purchase_invoices
            WHERE id = ANY($1::int[]) AND org_id = $2`,
          [settleInvoiceIds, orgId],
        );
        invMap = new Map(inv.rows.map((r: any) => [r.id, r]));
      }
      // Task #846: enrich each settlement with its source journal entry_number
      // so the void-preview dialog can show the human-readable JE number
      // (not just the internal id) before the operator confirms a reversal.
      const settleJeIds = Array.from(
        new Set(raw.map((s: any) => (s.journal_entry_id != null ? Number(s.journal_entry_id) : null)).filter((v: any): v is number => Number.isFinite(v))),
      );
      let jeNumMap = new Map<number, string>();
      if (settleJeIds.length > 0) {
        const je = await pool.query(
          `SELECT id, entry_number FROM fin_journal_entries
            WHERE id = ANY($1::int[]) AND org_id = $2`,
          [settleJeIds, orgId],
        );
        jeNumMap = new Map(je.rows.map((r: any) => [Number(r.id), r.entry_number]));
      }
      settlements = raw.map((s: any) => ({
        invoice_id: Number(s.invoice_id),
        amount: Number(s.amount || 0),
        journal_entry_id: s.journal_entry_id ?? null,
        journal_entry_number: s.journal_entry_id != null ? (jeNumMap.get(Number(s.journal_entry_id)) ?? null) : null,
        settled_at: s.settled_at ?? null,
        settled_by: s.settled_by ?? null,
        invoice: invMap.get(Number(s.invoice_id)) || null,
      }));
    }
  }

  // Task #845: surface the full chain of reversal journals posted when this
  // payment was voided. Both /void and /void-with-reversals tag every reversal
  // entry with source_module='vendor_payment_void' and source_id = payment.id,
  // so the whole chain is recoverable even after advance_settlements is wiped
  // on void. Target-invoice mapping comes from the void_with_reversals audit
  // metadata (the only persistent record once advance_settlements is cleared).
  let reversalJournals: any[] = [];
  if (payment.status === "voided") {
    const revRes = await pool.query(
      `SELECT je.id, je.entry_number, je.entry_date, je.total_debit, je.total_credit,
              je.narration, je.status, je.created_at,
              orig.id AS reversed_entry_id, orig.entry_number AS reversed_entry_number
         FROM fin_journal_entries je
         LEFT JOIN fin_journal_entries orig ON orig.reversed_by = je.id
        WHERE je.org_id = $1 AND je.source_id = $2
          AND je.source_module = 'vendor_payment_void' AND je.is_reversal = true
        ORDER BY je.id`,
      [orgId, paymentId],
    );
    if (revRes.rows.length > 0) {
      // Pull the per-reversal invoice allocations from the void audit entry.
      const revInvoiceMap = new Map<number, { invoice_id: number; amount: number }[]>();
      try {
        const auditRes = await pool.query(
          `SELECT metadata FROM audit_trail_tpa
            WHERE entity_type = 'vendor_payment' AND entity_id = $1
              AND action = 'void_with_reversals'
            ORDER BY id DESC LIMIT 1`,
          [paymentId],
        );
        const rawMeta = auditRes.rows[0]?.metadata;
        const meta = typeof rawMeta === "string" ? JSON.parse(rawMeta) : rawMeta;
        const srs = Array.isArray(meta?.settlement_reversals) ? meta.settlement_reversals : [];
        for (const sr of srs) {
          const rid = Number(sr?.reversal_journal_entry_id);
          if (!Number.isFinite(rid)) continue;
          const allocs = Array.isArray(sr?.allocations)
            ? sr.allocations
                .map((a: any) => ({ invoice_id: Number(a.invoice_id), amount: Number(a.amount || 0) }))
                .filter((a: any) => Number.isFinite(a.invoice_id) && a.invoice_id > 0)
            : [];
          revInvoiceMap.set(rid, allocs);
        }
      } catch { /* audit lookup is best-effort; chain still renders without invoices */ }

      const allRevInvIds = Array.from(
        new Set(Array.from(revInvoiceMap.values()).flat().map((a) => a.invoice_id)),
      );
      let revInvInfo = new Map<number, any>();
      if (allRevInvIds.length > 0) {
        const inv = await pool.query(
          `SELECT id, invoice_number, system_reference, total_amount, net_payable,
                  amount_paid, amount_outstanding, status, invoice_date, due_date
             FROM fin_purchase_invoices
            WHERE id = ANY($1::int[]) AND org_id = $2`,
          [allRevInvIds, orgId],
        );
        revInvInfo = new Map(inv.rows.map((r: any) => [r.id, r]));
      }

      reversalJournals = revRes.rows.map((r: any) => {
        const allocs = revInvoiceMap.get(Number(r.id)) || [];
        return {
          id: Number(r.id),
          entry_number: r.entry_number,
          entry_date: r.entry_date,
          amount: Number(r.total_debit || r.total_credit || 0),
          narration: r.narration,
          status: r.status,
          reversed_entry_id: r.reversed_entry_id != null ? Number(r.reversed_entry_id) : null,
          reversed_entry_number: r.reversed_entry_number || null,
          is_advance_reversal:
            payment.journal_entry_id != null &&
            Number(r.reversed_entry_id) === Number(payment.journal_entry_id),
          target_invoices: allocs.map((a) => ({
            invoice_id: a.invoice_id,
            amount: a.amount,
            invoice: revInvInfo.get(a.invoice_id) || null,
          })),
        };
      });
    }
  }

  return {
    ...payment,
    allocations: enriched,
    advance_settlements_detail: settlements,
    journal_entry: journal,
    reversal_journals: reversalJournals,
  };
}

async function postVendorPaymentJournal(
  client: any,
  payment: any,
  orgId: number,
  branchId: number,
  userId: number,
): Promise<number> {
  const errors: string[] = [];
  const isAdvance = payment.is_advance === true;

  // Bank/Cash account validation
  if (!payment.bank_account_id) errors.push("Bank/Cash account is required on the payment");
  let bankAcct: any = null;
  if (payment.bank_account_id) {
    const r = await client.query(
      `SELECT * FROM fin_account_master WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
      [payment.bank_account_id, orgId],
    );
    bankAcct = r.rows[0];
    if (!bankAcct) errors.push("Bank/Cash account not found");
    else if (bankAcct.is_active === false) errors.push(`Bank/Cash account ${bankAcct.account_code} is inactive`);
    else if (!["cash", "bank"].includes(String(bankAcct.account_subtype || "").toLowerCase())) {
      errors.push(`Account ${bankAcct.account_code} is not a cash/bank account`);
    }
  }

  // Debit account: AP (2101) for invoice-allocated payments,
  // Advance to Suppliers (1150) for advance payments. (Task #158)
  const debitCode = isAdvance ? "1150" : "2101";
  const debitLabel = isAdvance ? "Advance to Suppliers" : "Accounts Payable";
  const debitRes = await client.query(
    `SELECT * FROM fin_account_master
      WHERE org_id = $1 AND account_code = $2 AND deleted_at IS NULL
      LIMIT 1`,
    [orgId, debitCode],
  );
  const debitAcct = debitRes.rows[0];
  if (!debitAcct) errors.push(`${debitLabel} account (code ${debitCode}) not configured`);

  const tdsAmount = Number(payment.tds_amount || 0);
  let tdsAcct: any = null;
  if (tdsAmount > 0) {
    const t = await client.query(
      `SELECT * FROM fin_account_master
        WHERE org_id = $1 AND account_code = '2106' AND deleted_at IS NULL
        LIMIT 1`,
      [orgId],
    );
    tdsAcct = t.rows[0];
    if (!tdsAcct) errors.push("TDS Payable account (code 2106) not configured");
  }

  const netAmount = Number(payment.net_amount || 0);
  const grossAmount = Number(payment.gross_amount || 0);

  // Allocations: aggregate by invoice_id so duplicate entries for the same
  // invoice combine cumulatively before validation/posting. Advances skip
  // this entirely — they are not yet linked to any invoice.
  const allocs = isAdvance ? [] : aggregateAllocations(payment.invoice_allocations);
  if (!isAdvance && allocs.length === 0) errors.push("At least one invoice allocation is required");

  if (!isAdvance) {
    const allocSum = allocs.reduce((s, a) => s + a.amount, 0);
    if (Math.abs(allocSum - netAmount) > 0.01) {
      errors.push(`Allocations total ${allocSum.toFixed(2)} does not equal payment net amount ${netAmount.toFixed(2)}`);
    }
  }

  // Per-invoice validation (lock rows). Branch isolation: invoices MUST be
  // in the same branch as the payment, otherwise the allocation crosses
  // a branch boundary and is rejected.
  const invoiceRows: { row: any; alloc: number }[] = [];
  for (const a of allocs) {
    const invId = a.invoice_id;
    const amt = a.amount;
    if (!(amt > 0)) { errors.push(`Allocation for invoice ${invId} must be positive`); continue; }
    const inv = await client.query(
      `SELECT id, invoice_number, system_reference, supplier_id, branch_id,
              total_amount, net_payable, amount_paid, amount_outstanding, status
         FROM fin_purchase_invoices
        WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL
          AND branch_id IS NOT DISTINCT FROM $3
        FOR UPDATE`,
      [invId, orgId, payment.branch_id],
    );
    if (inv.rows.length === 0) {
      errors.push(`Invoice ${invId} not found in this branch`);
      continue;
    }
    const row = inv.rows[0];
    if (Number(row.supplier_id) !== Number(payment.supplier_id)) {
      errors.push(`Invoice ${row.invoice_number || invId} belongs to a different supplier`);
    }
    const outstanding = Number(row.amount_outstanding || 0);
    if (amt - outstanding > 0.01) {
      errors.push(`Allocation ${amt.toFixed(2)} exceeds outstanding ${outstanding.toFixed(2)} on invoice ${row.invoice_number || invId}`);
    }
    invoiceRows.push({ row, alloc: amt });
  }

  if (errors.length > 0) {
    const err: any = new Error("Vendor payment validation failed");
    err.statusCode = 400;
    err.details = errors;
    throw err;
  }

  // Build journal lines: Dr <debit account> (gross = net + tds),
  //                     Cr Bank (net), Cr TDS Payable (tds)
  const debitNarration = isAdvance
    ? `Advance to vendor ${payment.supplier_id} via ${payment.payment_number}`
    : `Settle vendor ${payment.supplier_id} via ${payment.payment_number}`;
  const lines: { account_id: number; debit: number; credit: number; narration: string }[] = [
    { account_id: debitAcct.id, debit: grossAmount, credit: 0, narration: debitNarration },
    { account_id: bankAcct.id, debit: 0, credit: netAmount, narration: `Payment ${payment.payment_number} to vendor` },
  ];
  if (tdsAmount > 0 && tdsAcct) {
    lines.push({ account_id: tdsAcct.id, debit: 0, credit: tdsAmount, narration: `TDS withheld on ${payment.payment_number}` });
  }

  const totalDr = lines.reduce((s, l) => s + l.debit, 0);
  const totalCr = lines.reduce((s, l) => s + l.credit, 0);
  if (Math.abs(totalDr - totalCr) > 0.01) {
    const err: any = new Error(`Journal not balanced: Dr ${totalDr.toFixed(2)} / Cr ${totalCr.toFixed(2)} (gross=${grossAmount}, net=${netAmount}, tds=${tdsAmount})`);
    err.statusCode = 400;
    throw err;
  }

  const period = await getCurrentPeriod(orgId);
  if (!period) {
    const err: any = new Error("No open financial period to post payment journal");
    err.statusCode = 400;
    throw err;
  }

  const entryNumber = await getNextEntryNumber(orgId, branchId);
  const narration = `Vendor payment ${payment.payment_number} to supplier #${payment.supplier_id}`;
  const entryRes = await client.query(
    `INSERT INTO fin_journal_entries
       (org_id, branch_id, entry_number, entry_date, period_id, entry_type,
        narration, total_debit, total_credit, status, source_module, source_id,
        prepared_by, approved_by, posted_at, created_by)
     VALUES ($1,$2,$3,$4,$5,'payment',$6,$7,$8,'posted','vendor_payment',$9,$10,$10,NOW(),$10)
     RETURNING id`,
    [orgId, branchId, entryNumber, payment.payment_date, period.id, narration, totalDr, totalCr, payment.id, userId],
  );
  const entryId = entryRes.rows[0].id;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    await client.query(
      `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [entryId, i + 1, l.account_id, l.debit, l.credit, l.narration],
    );
  }

  // Update account balances (same convention as /journals/:id/post)
  for (const l of lines) {
    const acct = await client.query(`SELECT account_type FROM fin_account_master WHERE id = $1`, [l.account_id]);
    if (acct.rows.length === 0) continue;
    const t = acct.rows[0].account_type;
    const balChange = ['asset', 'expense'].includes(t) ? (l.debit - l.credit) : (l.credit - l.debit);
    await client.query(
      `UPDATE fin_account_master SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2`,
      [balChange, l.account_id],
    );
  }

  // Update each invoice (only when payment is allocated; advances skip this)
  for (const { row, alloc } of invoiceRows) {
    const newPaid = Number(row.amount_paid || 0) + alloc;
    const newOutstanding = Number(row.amount_outstanding || 0) - alloc;
    const newStatus = newOutstanding <= 0.01 ? 'paid' : 'partially_paid';
    await client.query(
      `UPDATE fin_purchase_invoices
          SET amount_paid = $1, amount_outstanding = $2, status = $3, updated_by = $4, updated_at = NOW()
        WHERE id = $5`,
      [newPaid, Math.max(0, newOutstanding), newStatus, userId, row.id],
    );
  }

  if (isAdvance) {
    // Seed advance_outstanding to the gross paid; future settlements
    // (POST /vendor-payments/:id/settle) decrement this balance.
    await client.query(
      `UPDATE fin_vendor_payments SET advance_outstanding = $1 WHERE id = $2`,
      [grossAmount, payment.id],
    );
  } else {
    // Update supplier outstanding (best-effort, non-fatal). Advances do not
    // reduce supplier outstanding because no AP entry was settled.
    try {
      await client.query(
        `UPDATE fin_suppliers SET current_outstanding = GREATEST(0, COALESCE(current_outstanding,0) - $1), updated_at = NOW() WHERE id = $2`,
        [netAmount, payment.supplier_id],
      );
    } catch {}
  }

  return entryId;
}

// ─── Customer-receipt auto-posting (Task #853) ──────────────────────────────
// Mirror of the outgoing vendor-payment flow for INCOMING money. When a patient
// or corporate receipt is confirmed, post a journal that DEBITS the cash/bank
// account the money landed in and CREDITS the matching AR (or advance) account.
// Tagging the journal with source_module='patient_receipt'/'corporate_receipt'
// and source_id = receipt id is what lets /finance/bank-recon/suggestions surface
// and match it against an imported bank-statement credit line.

// Resolve the cash/bank account a receipt's money lands in, from its payment
// mode: cash → Cash in Hand (1101); UPI → UPI Collections Clearing (1160);
// card → Card Collections Clearing (1170); every other mode (NEFT/RTGS/IMPS/
// cheque/DD/netbanking/bank transfer) → a real declared bank account so the
// incoming bank-recon flow can match it against an imported statement credit.
async function resolveReceiptDebitAccount(
  client: any,
  orgId: number,
  paymentMode: string,
): Promise<any | null> {
  const mode = String(paymentMode || "").toLowerCase();
  const tryCode = async (code: string): Promise<any | null> => {
    const r = await client.query(
      `SELECT * FROM fin_account_master
        WHERE org_id = $1 AND account_code = $2 AND deleted_at IS NULL
          AND COALESCE(is_active, true) = true
        LIMIT 1`,
      [orgId, code],
    );
    return r.rows[0] || null;
  };
  // Prefer a real declared bank account; fall back to any posting bank-subtype
  // account (e.g. the UPI/card clearing accounts also carry subtype 'bank').
  const firstBankAccount = async (): Promise<any | null> => {
    const r = await client.query(
      `SELECT * FROM fin_account_master
        WHERE org_id = $1 AND deleted_at IS NULL
          AND COALESCE(is_active, true) = true
          AND is_posting_account = true
          AND (is_bank_account = true OR LOWER(COALESCE(account_subtype, '')) = 'bank')
        ORDER BY (is_bank_account = true) DESC, account_code
        LIMIT 1`,
      [orgId],
    );
    return r.rows[0] || null;
  };
  if (mode === "cash") return (await tryCode("1101")) || (await tryCode("1102"));
  if (mode === "upi") return (await tryCode("1160")) || (await firstBankAccount());
  if (mode === "card") return (await tryCode("1170")) || (await firstBankAccount());
  return (await firstBankAccount()) || (await tryCode("1160"));
}

export interface ReceiptJournalInput {
  orgId: number;
  branchId: number | null;
  userId: number | null;
  sourceModule: string; // 'patient_receipt' | 'corporate_receipt'
  sourceId: number; // payment_receipts.id (or corporate invoice id)
  amount: number; // positive receipt amount
  paymentMode: string;
  receiptDate?: string | Date | null;
  isAdvance?: boolean; // credit Patient Advances (2102) instead of AR
  creditAccountCode?: string; // explicit override for the credit account code
  reference?: string | null; // UTR/cheque/receipt ref, used for narration
  narration?: string;
}

// Post the receipt journal. Manages its own transaction unless the caller
// supplies a pg client (in which case the caller owns BEGIN/COMMIT). Returns
// the new journal entry id, or null when the amount is non-positive.
export async function postReceiptJournal(
  input: ReceiptJournalInput,
  externalClient?: any,
): Promise<number | null> {
  const amount = Math.round(Number(input.amount) * 100) / 100;
  if (!(amount > 0)) return null;
  const client = externalClient || (await pool.connect());
  const ownTx = !externalClient;
  try {
    if (ownTx) await client.query("BEGIN");

    const bankAcct = await resolveReceiptDebitAccount(client, input.orgId, input.paymentMode);
    if (!bankAcct) {
      throw new Error(`No cash/bank account configured for payment mode '${input.paymentMode}'`);
    }

    // Credit side: advance receipts credit the Patient Advances liability
    // (2102); regular patient receipts settle Patient Receivables (1121) and
    // corporate receipts settle Corporate Receivables (1123).
    const isCorporate =
      input.sourceModule === "corporate_receipt" || input.sourceModule === "corporate_invoice_payment";
    const creditCode =
      input.creditAccountCode || (input.isAdvance ? "2102" : isCorporate ? "1123" : "1121");
    const creditRes = await client.query(
      `SELECT * FROM fin_account_master
        WHERE org_id = $1 AND account_code = $2 AND deleted_at IS NULL
        LIMIT 1`,
      [input.orgId, creditCode],
    );
    const creditAcct = creditRes.rows[0];
    if (!creditAcct) throw new Error(`Credit account (code ${creditCode}) not configured`);

    const period = await getCurrentPeriod(input.orgId);
    if (!period) throw new Error("No open financial period to post receipt journal");

    const entryNumber = await getNextEntryNumber(input.orgId, input.branchId ?? 0, client);
    const entryDate = input.receiptDate ? new Date(input.receiptDate) : new Date();
    const narration =
      input.narration || `Receipt ${input.reference || `#${input.sourceId}`} via ${input.paymentMode}`;

    const lines: { account_id: number; debit: number; credit: number; narration: string }[] = [
      { account_id: bankAcct.id, debit: amount, credit: 0, narration: `Receipt into ${bankAcct.account_code}` },
      { account_id: creditAcct.id, debit: 0, credit: amount, narration },
    ];

    const entryRes = await client.query(
      `INSERT INTO fin_journal_entries
         (org_id, branch_id, entry_number, entry_date, period_id, entry_type,
          narration, total_debit, total_credit, status, source_module, source_id,
          prepared_by, approved_by, posted_at, created_by)
       VALUES ($1,$2,$3,$4,$5,'receipt',$6,$7,$8,'posted',$9,$10,$11,$11,NOW(),$11)
       RETURNING id`,
      [
        input.orgId, input.branchId, entryNumber, entryDate, period.id, narration,
        amount, amount, input.sourceModule, input.sourceId, input.userId,
      ],
    );
    const entryId = entryRes.rows[0].id;

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      await client.query(
        `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [entryId, i + 1, l.account_id, l.debit, l.credit, l.narration],
      );
    }

    // Update account balances (same convention as /journals/:id/post).
    for (const l of lines) {
      const acct = await client.query(`SELECT account_type FROM fin_account_master WHERE id = $1`, [l.account_id]);
      if (acct.rows.length === 0) continue;
      const t = acct.rows[0].account_type;
      const balChange = ["asset", "expense"].includes(t) ? l.debit - l.credit : l.credit - l.debit;
      await client.query(
        `UPDATE fin_account_master SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2`,
        [balChange, l.account_id],
      );
    }

    if (ownTx) await client.query("COMMIT");
    return entryId;
  } catch (e) {
    if (ownTx) {
      try { await client.query("ROLLBACK"); } catch {}
    }
    throw e;
  } finally {
    if (ownTx) client.release();
  }
}

// Reverse the posted receipt journal for a receipt that is being voided. Finds
// the latest posted entry tagged with (sourceModule, sourceId), posts a swapped
// dr/cr reversal tagged source_module='<module>_void' (so it is not re-detected
// as a fresh incoming receipt by the bank-recon allowlist) and marks the
// original 'reversed'. Returns the reversal entry id, or null when there is no
// posted journal to reverse (e.g. the receipt pre-dates auto-posting).
export async function reverseReceiptJournal(
  input: {
    orgId: number;
    branchId: number;
    userId: number | null;
    sourceModule: string;
    sourceId: number;
    reason?: string;
  },
  externalClient?: any,
): Promise<number | null> {
  const client = externalClient || (await pool.connect());
  const ownTx = !externalClient;
  try {
    if (ownTx) await client.query("BEGIN");

    const origRes = await client.query(
      `SELECT * FROM fin_journal_entries
        WHERE org_id = $1 AND source_module = $2 AND source_id = $3 AND status = 'posted'
        ORDER BY id DESC LIMIT 1`,
      [input.orgId, input.sourceModule, input.sourceId],
    );
    const orig = origRes.rows[0];
    if (!orig) {
      if (ownTx) await client.query("COMMIT");
      return null;
    }
    const origLines = await client.query(
      `SELECT * FROM fin_journal_lines WHERE journal_entry_id = $1 ORDER BY line_number`,
      [orig.id],
    );

    const period = await getCurrentPeriod(input.orgId);
    if (!period) throw new Error("No open financial period to reverse receipt journal");

    // Reverse-balance accounts using the original line direction (the reversal
    // swaps dr/cr, so the balance change is opposite of the original).
    for (const l of origLines.rows) {
      const acct = await client.query(`SELECT account_type FROM fin_account_master WHERE id = $1`, [l.account_id]);
      if (acct.rows.length === 0) continue;
      const t = acct.rows[0].account_type;
      const debit = Number(l.debit_amount || 0);
      const credit = Number(l.credit_amount || 0);
      const origChange = ["asset", "expense"].includes(t) ? debit - credit : credit - debit;
      await client.query(
        `UPDATE fin_account_master SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2`,
        [origChange, l.account_id],
      );
    }

    const revNumber = await getNextEntryNumber(input.orgId, input.branchId ?? 0, client);
    const revModule = `${input.sourceModule}_void`;
    const revRes = await client.query(
      `INSERT INTO fin_journal_entries
         (org_id, branch_id, entry_number, entry_date, period_id, entry_type, narration,
          total_debit, total_credit, status, source_module, source_id, is_reversal,
          prepared_by, approved_by, posted_at, created_by)
       VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6,$7,$8,'posted',$9,$10,true,$11,$11,NOW(),$11)
       RETURNING id`,
      [
        input.orgId, input.branchId, revNumber, period.id, orig.entry_type,
        `Reversal of ${orig.entry_number}: voided receipt #${input.sourceId}${input.reason ? ` (${input.reason})` : ""}`,
        orig.total_debit, orig.total_credit, revModule, input.sourceId, input.userId,
      ],
    );
    const revId = revRes.rows[0].id;
    for (const l of origLines.rows) {
      await client.query(
        `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [revId, l.line_number, l.account_id, l.credit_amount, l.debit_amount, `Reversal: ${l.narration || ""}`],
      );
    }
    await client.query(
      `UPDATE fin_journal_entries SET status='reversed', reversed_by=$1, updated_at=NOW() WHERE id=$2`,
      [revId, orig.id],
    );

    if (ownTx) await client.query("COMMIT");
    return revId;
  } catch (e) {
    if (ownTx) {
      try { await client.query("ROLLBACK"); } catch {}
    }
    throw e;
  } finally {
    if (ownTx) client.release();
  }
}

router.get("/finance/vendor-payments/:id", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    if (!(await ensureFinanceBranchAllowed(req, res, "fin_vendor_payments", id))) return;
    const detail = await loadPaymentJournalDetail(id, orgId);
    if (!detail) return res.status(404).json({ error: "Not found" });
    return res.json(detail);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/vendor-payments/:id/approve", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  const client = await pool.connect();
  try {
    const { orgId, branchId, userId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    if (!(await ensureFinanceBranchAllowed(req, res, "fin_vendor_payments", id))) {
      return;
    }

    await client.query("BEGIN");
    const lockRes = await client.query(
      `SELECT * FROM fin_vendor_payments WHERE id = $1 AND org_id = $2 FOR UPDATE`,
      [id, orgId],
    );
    if (lockRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Not found" });
    }
    const payment = lockRes.rows[0];
    if (payment.status !== "draft") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: `Cannot approve: payment is ${payment.status}` });
    }
    if (payment.journal_entry_id) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Payment already has a linked journal entry" });
    }

    const journalEntryId = await postVendorPaymentJournal(client, payment, orgId, payment.branch_id ?? branchId, userId);

    const updated = await client.query(
      `UPDATE fin_vendor_payments
          SET status='approved', approved_by=$1, approved_at=NOW(),
              journal_entry_id=$2, updated_by=$1, updated_at=NOW()
        WHERE id=$3 AND status='draft'
        RETURNING *`,
      [userId, journalEntryId, id],
    );
    if (updated.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Payment status changed concurrently" });
    }

    await client.query("COMMIT");

    await logAuditTrail(req, {
      entityType: "vendor_payment",
      entityId: id,
      action: "approve",
      changeReason: `Vendor payment ${payment.payment_number} approved; journal #${journalEntryId} posted`,
      metadata: { journal_entry_id: journalEntryId, gross: payment.gross_amount, net: payment.net_amount, tds: payment.tds_amount },
    }).catch(() => {});

    const detail = await loadPaymentJournalDetail(id, orgId);
    return res.json(detail);
  } catch (e: any) {
    try { await client.query("ROLLBACK"); } catch {}
    const status = e?.statusCode || 500;
    return res.status(status).json({ error: e.message, details: e.details });
  } finally {
    return client.release();
  }
});

router.post("/finance/vendor-payments/:id/void", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  const client = await pool.connect();
  try {
    const { orgId, branchId, userId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    if (!(await ensureFinanceBranchAllowed(req, res, "fin_vendor_payments", id))) {
      return;
    }
    const reason = (req.body?.reason || "").toString().trim();
    if (!reason || reason.length < 5) return res.status(400).json({ error: "Reason is required (min 5 characters)" });

    await client.query("BEGIN");
    const lockRes = await client.query(
      `SELECT * FROM fin_vendor_payments WHERE id = $1 AND org_id = $2 FOR UPDATE`,
      [id, orgId],
    );
    if (lockRes.rows.length === 0) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Not found" }); }
    const payment = lockRes.rows[0];
    if (payment.status !== "approved") { await client.query("ROLLBACK"); return res.status(400).json({ error: "Only approved payments can be voided" }); }
    if (!payment.journal_entry_id) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Payment has no linked journal entry" }); }

    // Task #158: refuse to void an advance once it has been (partially)
    // settled. The settlement journal would also need reversal; making the
    // operator unwind those individually keeps the audit trail clean.
    if (payment.is_advance === true) {
      const settled = Number(payment.gross_amount || 0) - Number(payment.advance_outstanding ?? payment.gross_amount ?? 0);
      if (settled > 0.01) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: `Cannot void: ${settled.toFixed(2)} of this advance has already been settled. Reverse the settlements first.`,
        });
      }
    }

    const orig = await client.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [payment.journal_entry_id]);
    if (orig.rows.length === 0 || orig.rows[0].status !== 'posted') {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Linked journal entry is not in a reversible state" });
    }
    const origLines = await client.query(`SELECT * FROM fin_journal_lines WHERE journal_entry_id = $1 ORDER BY line_number`, [payment.journal_entry_id]);

    const period = await getCurrentPeriod(orgId);
    if (!period) { await client.query("ROLLBACK"); return res.status(400).json({ error: "No open financial period" }); }

    // Reverse-balance accounts using original line direction (swap dr/cr)
    for (const l of origLines.rows) {
      const acct = await client.query(`SELECT account_type FROM fin_account_master WHERE id = $1`, [l.account_id]);
      if (acct.rows.length === 0) continue;
      const t = acct.rows[0].account_type;
      const debit = Number(l.debit_amount || 0);
      const credit = Number(l.credit_amount || 0);
      // reversal swaps debit/credit, so balance change is opposite of original
      const origChange = ['asset', 'expense'].includes(t) ? (debit - credit) : (credit - debit);
      await client.query(
        `UPDATE fin_account_master SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2`,
        [origChange, l.account_id],
      );
    }

    const revNumber = await getNextEntryNumber(orgId, payment.branch_id ?? branchId);
    const revRes = await client.query(
      `INSERT INTO fin_journal_entries
         (org_id, branch_id, entry_number, entry_date, period_id, entry_type, narration,
          total_debit, total_credit, status, source_module, source_id, is_reversal,
          prepared_by, approved_by, posted_at, created_by)
       VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6,$7,$8,'posted','vendor_payment_void',$9,true,$10,$10,NOW(),$10)
       RETURNING id`,
      [
        orgId, payment.branch_id ?? branchId, revNumber, period.id, orig.rows[0].entry_type,
        `Reversal of ${orig.rows[0].entry_number}: voided payment ${payment.payment_number} (${reason})`,
        orig.rows[0].total_debit, orig.rows[0].total_credit, payment.id, userId,
      ],
    );
    const revId = revRes.rows[0].id;
    for (const l of origLines.rows) {
      await client.query(
        `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [revId, l.line_number, l.account_id, l.credit_amount, l.debit_amount, `Reversal: ${l.narration || ''}`],
      );
    }
    await client.query(`UPDATE fin_journal_entries SET status='reversed', reversed_by=$1, updated_at=NOW() WHERE id=$2`, [revId, payment.journal_entry_id]);

    // Restore invoice balances. Aggregate duplicate allocations and limit
    // to invoices in the same branch as the payment (branch isolation).
    const allocs = aggregateAllocations(payment.invoice_allocations);
    for (const a of allocs) {
      const invId = a.invoice_id;
      const amt = a.amount;
      if (!(amt > 0)) continue;
      const inv = await client.query(
        `SELECT amount_paid, amount_outstanding, total_amount, net_payable
           FROM fin_purchase_invoices
          WHERE id = $1 AND org_id = $2
            AND branch_id IS NOT DISTINCT FROM $3
          FOR UPDATE`,
        [invId, orgId, payment.branch_id],
      );
      if (inv.rows.length === 0) continue;
      const row = inv.rows[0];
      const newPaid = Math.max(0, Number(row.amount_paid || 0) - amt);
      const newOutstanding = Number(row.amount_outstanding || 0) + amt;
      const newStatus = newPaid <= 0.01 ? 'approved' : 'partially_paid';
      await client.query(
        `UPDATE fin_purchase_invoices
            SET amount_paid = $1, amount_outstanding = $2, status = $3, updated_by = $4, updated_at = NOW()
          WHERE id = $5`,
        [newPaid, newOutstanding, newStatus, userId, invId],
      );
    }

    // Advance payments never decremented supplier outstanding on approval, so
    // they must not be incremented on void either. (Task #158)
    if (payment.is_advance !== true) {
      try {
        await client.query(
          `UPDATE fin_suppliers SET current_outstanding = COALESCE(current_outstanding,0) + $1, updated_at = NOW() WHERE id = $2`,
          [Number(payment.net_amount || 0), payment.supplier_id],
        );
      } catch {}
    }

    const updated = await client.query(
      `UPDATE fin_vendor_payments
          SET status = 'voided', updated_by = $1, updated_at = NOW(),
              advance_outstanding = CASE WHEN is_advance THEN 0 ELSE advance_outstanding END,
              notes = COALESCE(notes,'') || E'\nVoided: ' || $2
        WHERE id = $3
        RETURNING *`,
      [userId, reason, id],
    );

    await client.query("COMMIT");

    await logAuditTrail(req, {
      entityType: "vendor_payment",
      entityId: id,
      action: "void",
      changeReason: reason,
      metadata: { reversed_journal_entry_id: payment.journal_entry_id, reversal_journal_entry_id: revId },
    }).catch(() => {});

    const detail = await loadPaymentJournalDetail(id, orgId);
    return res.json({ ...updated.rows[0], reversal_journal_entry_id: revId, detail });
  } catch (e: any) {
    try { await client.query("ROLLBACK"); } catch {}
    const status = e?.statusCode || 500;
    return res.status(status).json({ error: e.message, details: e.details });
  } finally {
    return client.release();
  }
});

// ─── Task #158: settle an approved advance against one or more invoices ────
//
// Posts a single journal entry: Dr Accounts Payable (sum) /
// Cr Advance to Suppliers (sum). Decrements the payment's
// `advance_outstanding`, applies each amount against the invoice's
// outstanding balance, and records the settlement in `advance_settlements`.
router.post("/finance/vendor-payments/:id/settle", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  const client = await pool.connect();
  try {
    const { orgId, branchId, userId } = getUser(req);
    const id = parseInt(String(req.params.id));
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
    if (!(await ensureFinanceBranchAllowed(req, res, "fin_vendor_payments", id))) return;

    const rawAllocs: any[] = Array.isArray(req.body?.allocations) ? req.body.allocations : [];
    const allocs = rawAllocs
      .map((a: any) => ({ invoice_id: Number(a.invoice_id), amount: Number(a.amount || 0) }))
      .filter((a) => Number.isFinite(a.invoice_id) && a.invoice_id > 0 && a.amount > 0);
    if (allocs.length === 0) return res.status(400).json({ error: "At least one positive allocation is required" });

    // Aggregate duplicate invoice rows (same UX as parent payment allocations)
    const aggMap = new Map<number, number>();
    for (const a of allocs) aggMap.set(a.invoice_id, (aggMap.get(a.invoice_id) || 0) + a.amount);
    const aggAllocs = Array.from(aggMap.entries()).map(([invoice_id, amount]) => ({ invoice_id, amount }));
    const sumAlloc = aggAllocs.reduce((s, a) => s + a.amount, 0);

    await client.query("BEGIN");

    const lockRes = await client.query(
      `SELECT * FROM fin_vendor_payments WHERE id = $1 AND org_id = $2 FOR UPDATE`,
      [id, orgId],
    );
    if (lockRes.rows.length === 0) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Not found" }); }
    const payment = lockRes.rows[0];
    if (payment.is_advance !== true) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Only advance payments can be settled" }); }
    if (payment.status !== "approved") { await client.query("ROLLBACK"); return res.status(400).json({ error: `Cannot settle: payment is ${payment.status}` }); }

    const advOutstanding = Number(payment.advance_outstanding ?? 0);
    if (advOutstanding <= 0.01) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Advance is already fully settled" }); }
    if (sumAlloc - advOutstanding > 0.01) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: `Settlement total ${sumAlloc.toFixed(2)} exceeds remaining advance ${advOutstanding.toFixed(2)}` });
    }

    // Resolve accounts: Dr AP (2101), Cr Advance (1150)
    const apRes = await client.query(
      `SELECT * FROM fin_account_master WHERE org_id = $1 AND account_code = '2101' AND deleted_at IS NULL LIMIT 1`,
      [orgId],
    );
    const advRes = await client.query(
      `SELECT * FROM fin_account_master WHERE org_id = $1 AND account_code = '1150' AND deleted_at IS NULL LIMIT 1`,
      [orgId],
    );
    const apAcct = apRes.rows[0];
    const advAcct = advRes.rows[0];
    const errors: string[] = [];
    if (!apAcct) errors.push("Accounts Payable account (code 2101) not configured");
    if (!advAcct) errors.push("Advance to Suppliers account (code 1150) not configured");

    // Lock + validate each invoice (same supplier, same branch, sufficient outstanding)
    const invoiceRows: { row: any; amount: number }[] = [];
    for (const a of aggAllocs) {
      const inv = await client.query(
        `SELECT id, invoice_number, system_reference, supplier_id, branch_id,
                total_amount, net_payable, amount_paid, amount_outstanding, status
           FROM fin_purchase_invoices
          WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL
            AND branch_id IS NOT DISTINCT FROM $3
          FOR UPDATE`,
        [a.invoice_id, orgId, payment.branch_id],
      );
      if (inv.rows.length === 0) { errors.push(`Invoice ${a.invoice_id} not found in this branch`); continue; }
      const row = inv.rows[0];
      if (Number(row.supplier_id) !== Number(payment.supplier_id)) {
        errors.push(`Invoice ${row.invoice_number || a.invoice_id} belongs to a different supplier`);
      }
      const out = Number(row.amount_outstanding || 0);
      if (a.amount - out > 0.01) {
        errors.push(`Settlement ${a.amount.toFixed(2)} exceeds outstanding ${out.toFixed(2)} on invoice ${row.invoice_number || a.invoice_id}`);
      }
      invoiceRows.push({ row, amount: a.amount });
    }

    if (errors.length > 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Advance settlement validation failed", details: errors });
    }

    // Build journal entry
    const period = await getCurrentPeriod(orgId);
    if (!period) { await client.query("ROLLBACK"); return res.status(400).json({ error: "No open financial period to post settlement journal" }); }
    const entryBranchId = payment.branch_id ?? branchId;
    const entryNumber = await getNextEntryNumber(orgId, entryBranchId);
    const narration = `Settle advance ${payment.payment_number} against ${aggAllocs.length} invoice(s)`;
    const entryRes = await client.query(
      `INSERT INTO fin_journal_entries
         (org_id, branch_id, entry_number, entry_date, period_id, entry_type,
          narration, total_debit, total_credit, status, source_module, source_id,
          prepared_by, approved_by, posted_at, created_by)
       VALUES ($1,$2,$3,CURRENT_DATE,$4,'payment',$5,$6,$6,'posted','vendor_advance_settle',$7,$8,$8,NOW(),$8)
       RETURNING id`,
      [orgId, entryBranchId, entryNumber, period.id, narration, sumAlloc, payment.id, userId],
    );
    const entryId = entryRes.rows[0].id;

    await client.query(
      `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
       VALUES ($1,1,$2,$3,0,$4)`,
      [entryId, apAcct.id, sumAlloc, `Settle AP via advance ${payment.payment_number}`],
    );
    await client.query(
      `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
       VALUES ($1,2,$2,0,$3,$4)`,
      [entryId, advAcct.id, sumAlloc, `Apply advance ${payment.payment_number} to invoices`],
    );

    // Update account balances (Dr AP credit-balance liability → balance falls;
    // Cr Advance debit-balance asset → balance falls)
    await client.query(
      `UPDATE fin_account_master SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2`,
      [-sumAlloc, apAcct.id],
    );
    await client.query(
      `UPDATE fin_account_master SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2`,
      [-sumAlloc, advAcct.id],
    );

    // Update each invoice
    for (const { row, amount } of invoiceRows) {
      const newPaid = Number(row.amount_paid || 0) + amount;
      const newOutstanding = Math.max(0, Number(row.amount_outstanding || 0) - amount);
      const newStatus = newOutstanding <= 0.01 ? 'paid' : 'partially_paid';
      await client.query(
        `UPDATE fin_purchase_invoices
            SET amount_paid = $1, amount_outstanding = $2, status = $3, updated_by = $4, updated_at = NOW()
          WHERE id = $5`,
        [newPaid, newOutstanding, newStatus, userId, row.id],
      );
    }

    // Append settlement records and decrement advance_outstanding
    const settledAt = new Date().toISOString();
    const settlementRecords = aggAllocs.map((a) => ({
      invoice_id: a.invoice_id,
      amount: a.amount,
      journal_entry_id: entryId,
      settled_at: settledAt,
      settled_by: userId,
    }));
    await client.query(
      `UPDATE fin_vendor_payments
          SET advance_outstanding = GREATEST(0, COALESCE(advance_outstanding, 0) - $1),
              advance_settlements = COALESCE(advance_settlements, '[]'::jsonb) || $2::jsonb,
              updated_by = $3, updated_at = NOW()
        WHERE id = $4`,
      [sumAlloc, JSON.stringify(settlementRecords), userId, id],
    );

    // Reduce supplier outstanding (the AP credit being settled)
    try {
      await client.query(
        `UPDATE fin_suppliers SET current_outstanding = GREATEST(0, COALESCE(current_outstanding,0) - $1), updated_at = NOW() WHERE id = $2`,
        [sumAlloc, payment.supplier_id],
      );
    } catch {}

    await client.query("COMMIT");

    await logAuditTrail(req, {
      entityType: "vendor_payment",
      entityId: id,
      action: "settle_advance",
      changeReason: `Advance ${payment.payment_number} settled ${sumAlloc.toFixed(2)} against ${aggAllocs.length} invoice(s)`,
      metadata: { journal_entry_id: entryId, allocations: aggAllocs },
    }).catch(() => {});

    const detail = await loadPaymentJournalDetail(id, orgId);
    return res.json({ ...detail, settlement_journal_entry_id: entryId });
  } catch (e: any) {
    try { await client.query("ROLLBACK"); } catch {}
    const status = e?.statusCode || 500;
    return res.status(status).json({ error: e.message, details: e.details });
  } finally {
    return client.release();
  }
});

// ─── Task #780: void an advance and reverse all of its settlement journals ──
//
// The plain /void endpoint refuses once any settlement was recorded against an
// advance — operators were forced to manually reverse each settlement journal
// before voiding. This endpoint does the whole unwind in one transaction:
//   1. Reverse each settlement journal in reverse chronological order, restoring
//      the linked invoice's outstanding balance (and reapplying the AP credit
//      to the supplier's running balance).
//   2. Reverse the original advance journal (mirrors the /void logic).
//   3. Mark the payment voided, clear advance_settlements, zero advance_outstanding.
// Every reversal entry is posted with source_module='vendor_payment_void' and
// is_reversal=true; the audit trail captures every reversal id.
router.post(
  "/finance/vendor-payments/:id/void-with-reversals",
  requireAuth,
  requireRbac("finance", null, null, "approve"),
  async (req, res) => {
    const client = await pool.connect();
    try {
      const { orgId, branchId, userId } = getUser(req);
      const id = parseInt(String(req.params.id));
      if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
      if (!(await ensureFinanceBranchAllowed(req, res, "fin_vendor_payments", id))) {
        return;
      }
      const reason = (req.body?.reason || "").toString().trim();
      if (!reason || reason.length < 5) {
        return res.status(400).json({ error: "Reason is required (min 5 characters)" });
      }

      await client.query("BEGIN");
      const lockRes = await client.query(
        `SELECT * FROM fin_vendor_payments WHERE id = $1 AND org_id = $2 FOR UPDATE`,
        [id, orgId],
      );
      if (lockRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Not found" });
      }
      const payment = lockRes.rows[0];
      if (payment.is_advance !== true) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: "Only advance payments can be voided with reversals — use /void for regular vendor payments",
        });
      }
      if (payment.status !== "approved") {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Only approved payments can be voided" });
      }
      if (!payment.journal_entry_id) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Payment has no linked journal entry" });
      }

      // Parse the recorded settlements. The /settle path stores ONE row per
      // (invoice, settle-call) but reuses the same journal_entry_id across
      // every row that came from the same settle call. We must therefore
      // group by journal_entry_id, reverse each JE exactly once, and restore
      // every invoice linked to that JE in the same step.
      let rawSettlements: any[] = [];
      try {
        rawSettlements = Array.isArray(payment.advance_settlements)
          ? payment.advance_settlements
          : (typeof payment.advance_settlements === "string"
              ? JSON.parse(payment.advance_settlements)
              : []);
      } catch { rawSettlements = []; }
      const settlements = rawSettlements
        .map((s: any) => ({
          invoice_id: Number(s.invoice_id),
          amount: Number(s.amount || 0),
          journal_entry_id: s.journal_entry_id != null ? Number(s.journal_entry_id) : null,
          settled_at: s.settled_at ?? null,
          settled_by: s.settled_by ?? null,
        }))
        .filter((s) => Number.isFinite(s.invoice_id) && s.invoice_id > 0 && s.amount > 0);

      if (settlements.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: "No settlements to reverse — use the regular void endpoint instead",
        });
      }

      // Group by journal_entry_id. Settlements with no JE id are bucketed
      // under the synthetic key "none" so we can refuse cleanly below.
      type SettlementGroup = {
        journal_entry_id: number | null;
        latest_settled_at: number;
        rows: typeof settlements;
        total: number;
      };
      const groupMap = new Map<string, SettlementGroup>();
      for (const s of settlements) {
        const key = s.journal_entry_id != null ? String(s.journal_entry_id) : "none";
        const ts = s.settled_at ? new Date(s.settled_at).getTime() : 0;
        const existing = groupMap.get(key);
        if (existing) {
          existing.rows.push(s);
          existing.total += s.amount;
          if (ts > existing.latest_settled_at) existing.latest_settled_at = ts;
        } else {
          groupMap.set(key, {
            journal_entry_id: s.journal_entry_id,
            latest_settled_at: ts,
            rows: [s],
            total: s.amount,
          });
        }
      }
      // Refuse if any settlement has no JE link — it cannot be auto-reversed.
      const orphanGroup = groupMap.get("none");
      if (orphanGroup) {
        await client.query("ROLLBACK");
        const invIds = orphanGroup.rows.map((r) => r.invoice_id).join(", ");
        return res.status(400).json({
          error: `Settlement(s) against invoice(s) ${invIds} are missing a journal entry reference and cannot be auto-reversed`,
        });
      }
      // Newest JE first.
      const settlementGroups = Array.from(groupMap.values()).sort(
        (a, b) => b.latest_settled_at - a.latest_settled_at,
      );

      const period = await getCurrentPeriod(orgId);
      if (!period) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "No open financial period" });
      }

      const settlementReversals: {
        settlement_journal_entry_id: number;
        reversal_journal_entry_id: number;
        allocations: { invoice_id: number; amount: number }[];
        total_amount: number;
      }[] = [];
      let totalSettlementAmount = 0;

      // Step 1 — reverse each unique settlement journal exactly once and
      // restore every invoice that the journal touched.
      for (const group of settlementGroups) {
        const settleJeRes = await client.query(
          `SELECT * FROM fin_journal_entries WHERE id = $1 AND org_id = $2 FOR UPDATE`,
          [group.journal_entry_id, orgId],
        );
        if (settleJeRes.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(400).json({
            error: `Settlement journal entry ${group.journal_entry_id} not found in this org`,
          });
        }
        const settleJe = settleJeRes.rows[0];
        if (settleJe.status !== "posted") {
          await client.query("ROLLBACK");
          return res.status(400).json({
            error: `Settlement journal ${settleJe.entry_number} is already ${settleJe.status}; cannot reverse it twice — investigate manually`,
          });
        }

        const settleLines = await client.query(
          `SELECT * FROM fin_journal_lines WHERE journal_entry_id = $1 ORDER BY line_number`,
          [group.journal_entry_id],
        );

        // Roll back account balances using the original line direction.
        for (const l of settleLines.rows) {
          const acct = await client.query(
            `SELECT account_type FROM fin_account_master WHERE id = $1`,
            [l.account_id],
          );
          if (acct.rows.length === 0) continue;
          const t = acct.rows[0].account_type;
          const debit = Number(l.debit_amount || 0);
          const credit = Number(l.credit_amount || 0);
          const origChange = ["asset", "expense"].includes(t) ? (debit - credit) : (credit - debit);
          await client.query(
            `UPDATE fin_account_master SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2`,
            [origChange, l.account_id],
          );
        }

        // Post one reversal entry covering all invoices in this settle call.
        const invoiceList = group.rows.map((r) => r.invoice_id).join(", ");
        // Use the in-transaction client so each consecutive reversal entry
        // sees the previous one's INSERT and gets a unique entry_number.
        const revNumber = await getNextEntryNumber(orgId, settleJe.branch_id ?? branchId, client);
        const revRes = await client.query(
          `INSERT INTO fin_journal_entries
             (org_id, branch_id, entry_number, entry_date, period_id, entry_type, narration,
              total_debit, total_credit, status, source_module, source_id, is_reversal,
              prepared_by, approved_by, posted_at, created_by)
           VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6,$7,$8,'posted','vendor_payment_void',$9,true,$10,$10,NOW(),$10)
           RETURNING id`,
          [
            orgId, settleJe.branch_id ?? branchId, revNumber, period.id, settleJe.entry_type,
            `Reversal of ${settleJe.entry_number}: settlement of advance ${payment.payment_number} against invoice(s) ${invoiceList} undone (${reason})`,
            settleJe.total_debit, settleJe.total_credit, payment.id, userId,
          ],
        );
        const revId = revRes.rows[0].id;
        for (const l of settleLines.rows) {
          await client.query(
            `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [revId, l.line_number, l.account_id, l.credit_amount, l.debit_amount, `Reversal: ${l.narration || ""}`],
          );
        }
        await client.query(
          `UPDATE fin_journal_entries SET status='reversed', reversed_by=$1, updated_at=NOW() WHERE id=$2`,
          [revId, settleJe.id],
        );

        // Restore each invoice that this settle call touched. Aggregate
        // allocations defensively in case the same invoice appears twice
        // inside one settle call.
        const perInvoice = new Map<number, number>();
        for (const r of group.rows) {
          perInvoice.set(r.invoice_id, (perInvoice.get(r.invoice_id) || 0) + r.amount);
        }
        const allocations: { invoice_id: number; amount: number }[] = [];
        for (const [invoiceId, amount] of perInvoice.entries()) {
          allocations.push({ invoice_id: invoiceId, amount });
          const invRes = await client.query(
            `SELECT amount_paid, amount_outstanding, total_amount, net_payable
               FROM fin_purchase_invoices
              WHERE id = $1 AND org_id = $2
                AND branch_id IS NOT DISTINCT FROM $3
              FOR UPDATE`,
            [invoiceId, orgId, payment.branch_id],
          );
          // A settlement record always points at an invoice that existed in
          // the same branch when the settle journal was posted; if it has
          // since vanished or moved branches, we must NOT silently skip the
          // restore — that would leave the books inconsistent. Fail hard so
          // the operator can investigate.
          if (invRes.rows.length === 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({
              error: `Linked invoice ${invoiceId} (settled via JE ${settleJe.entry_number}) is no longer accessible in this branch — cannot restore its outstanding balance. Investigate manually before voiding.`,
            });
          }
          const row = invRes.rows[0];
          const newPaid = Math.max(0, Number(row.amount_paid || 0) - amount);
          const newOutstanding = Number(row.amount_outstanding || 0) + amount;
          const newStatus = newPaid <= 0.01 ? "approved" : "partially_paid";
          await client.query(
            `UPDATE fin_purchase_invoices
                SET amount_paid = $1, amount_outstanding = $2, status = $3, updated_by = $4, updated_at = NOW()
              WHERE id = $5`,
            [newPaid, newOutstanding, newStatus, userId, invoiceId],
          );
        }

        settlementReversals.push({
          settlement_journal_entry_id: settleJe.id,
          reversal_journal_entry_id: revId,
          allocations,
          total_amount: group.total,
        });
        totalSettlementAmount += group.total;
      }

      // Step 2 — restore the supplier's outstanding (settle had reduced it).
      if (totalSettlementAmount > 0) {
        try {
          await client.query(
            `UPDATE fin_suppliers SET current_outstanding = COALESCE(current_outstanding,0) + $1, updated_at = NOW() WHERE id = $2`,
            [totalSettlementAmount, payment.supplier_id],
          );
        } catch {}
      }

      // Step 3 — reverse the original advance journal (mirrors the /void logic).
      const orig = await client.query(`SELECT * FROM fin_journal_entries WHERE id = $1`, [payment.journal_entry_id]);
      if (orig.rows.length === 0 || orig.rows[0].status !== "posted") {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Linked advance journal entry is not in a reversible state" });
      }
      const origLines = await client.query(
        `SELECT * FROM fin_journal_lines WHERE journal_entry_id = $1 ORDER BY line_number`,
        [payment.journal_entry_id],
      );
      for (const l of origLines.rows) {
        const acct = await client.query(`SELECT account_type FROM fin_account_master WHERE id = $1`, [l.account_id]);
        if (acct.rows.length === 0) continue;
        const t = acct.rows[0].account_type;
        const debit = Number(l.debit_amount || 0);
        const credit = Number(l.credit_amount || 0);
        const origChange = ["asset", "expense"].includes(t) ? (debit - credit) : (credit - debit);
        await client.query(
          `UPDATE fin_account_master SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2`,
          [origChange, l.account_id],
        );
      }

      // In-transaction client so this entry_number doesn't collide with the
      // settlement reversal(s) inserted earlier in the same transaction.
      const advRevNumber = await getNextEntryNumber(orgId, payment.branch_id ?? branchId, client);
      const advRevRes = await client.query(
        `INSERT INTO fin_journal_entries
           (org_id, branch_id, entry_number, entry_date, period_id, entry_type, narration,
            total_debit, total_credit, status, source_module, source_id, is_reversal,
            prepared_by, approved_by, posted_at, created_by)
         VALUES ($1,$2,$3,CURRENT_DATE,$4,$5,$6,$7,$8,'posted','vendor_payment_void',$9,true,$10,$10,NOW(),$10)
         RETURNING id`,
        [
          orgId, payment.branch_id ?? branchId, advRevNumber, period.id, orig.rows[0].entry_type,
          `Reversal of ${orig.rows[0].entry_number}: voided advance ${payment.payment_number} after reversing ${settlementReversals.length} settlement(s) (${reason})`,
          orig.rows[0].total_debit, orig.rows[0].total_credit, payment.id, userId,
        ],
      );
      const advRevId = advRevRes.rows[0].id;
      for (const l of origLines.rows) {
        await client.query(
          `INSERT INTO fin_journal_lines (journal_entry_id, line_number, account_id, debit_amount, credit_amount, narration)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [advRevId, l.line_number, l.account_id, l.credit_amount, l.debit_amount, `Reversal: ${l.narration || ""}`],
        );
      }
      await client.query(
        `UPDATE fin_journal_entries SET status='reversed', reversed_by=$1, updated_at=NOW() WHERE id=$2`,
        [advRevId, payment.journal_entry_id],
      );

      // Step 4 — mark the payment voided, drop settlements, zero outstanding.
      const reversedIds = settlementReversals.map((r) => `JE#${r.settlement_journal_entry_id}→JE#${r.reversal_journal_entry_id}`).join(", ");
      const noteSuffix = `Voided with reversals: ${reason} | Reversed settlements: ${reversedIds || "none"} | Advance JE reversal: JE#${advRevId}`;
      const updated = await client.query(
        `UPDATE fin_vendor_payments
            SET status = 'voided',
                advance_outstanding = 0,
                advance_settlements = '[]'::jsonb,
                updated_by = $1,
                updated_at = NOW(),
                notes = COALESCE(notes,'') || E'\n' || $2
          WHERE id = $3
          RETURNING *`,
        [userId, noteSuffix, id],
      );

      await client.query("COMMIT");

      await logAuditTrail(req, {
        entityType: "vendor_payment",
        entityId: id,
        action: "void_with_reversals",
        changeReason: reason,
        metadata: {
          settlement_reversals: settlementReversals,
          total_settlement_amount: totalSettlementAmount,
          advance_journal_entry_id: payment.journal_entry_id,
          advance_reversal_journal_entry_id: advRevId,
        },
      }).catch(() => {});

      const detail = await loadPaymentJournalDetail(id, orgId);
      return res.json({
        ...updated.rows[0],
        reversal_journal_entry_id: advRevId,
        settlement_reversals: settlementReversals,
        detail,
      });
    } catch (e: any) {
      try { await client.query("ROLLBACK"); } catch {}
      const status = e?.statusCode || 500;
      return res.status(status).json({ error: e.message, details: e.details });
    } finally {
      return client.release();
    }
  },
);


// ═══════════════════════════════════════════════════════
// PAYROLL
// ═══════════════════════════════════════════════════════

router.post("/finance/payroll/run", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, branchId, userId } = getUser(req);
    const { payroll_month, department_id } = req.body;
    const period = await getCurrentPeriod(orgId);
    const result = await pool.query(
      `INSERT INTO fin_payroll_runs (org_id, branch_id, payroll_month, period_id, department_id, status, created_by)
       VALUES ($1,$2,$3,$4,$5,'draft',$6) RETURNING *`,
      [orgId, branchId, payroll_month, period?.id, department_id || null, userId]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/payroll/run/:id", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const run = await pool.query(`SELECT * FROM fin_payroll_runs WHERE id = $1`, [req.params.id]);
    if (run.rows.length === 0) return res.status(404).json({ error: "Not found" });
    const lines = await pool.query(`SELECT * FROM fin_payroll_lines WHERE payroll_run_id = $1`, [req.params.id]);
    return res.json({ ...run.rows[0], lines: lines.rows });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/payroll/run/:id/calculate", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const run = await pool.query(`SELECT * FROM fin_payroll_runs WHERE id = $1`, [req.params.id]);
    if (run.rows.length === 0) return res.status(404).json({ error: "Not found" });

    let deptFilter = '';
    const params: any[] = [];
    if (run.rows[0].department_id) {
      deptFilter = ` AND department_id = $1`;
      params.push(run.rows[0].department_id);
    }
    const employees = await pool.query(
      `SELECT * FROM employees WHERE is_active = true${deptFilter} ORDER BY id`,
      params
    );

    let totals = { gross: 0, pf_emp: 0, pf_er: 0, esi_emp: 0, esi_er: 0, pt: 0, tds: 0, deductions: 0, net: 0 };

    await pool.query(`DELETE FROM fin_payroll_lines WHERE payroll_run_id = $1`, [req.params.id]);

    for (const emp of employees.rows) {
      const basic = parseFloat(emp.basic_salary || emp.salary || 30000);
      const hra = basic * 0.4;
      const da = basic * 0.1;
      const conveyance = 1600;
      const medical = 1250;
      const special = basic * 0.15;
      const gross = basic + hra + da + conveyance + medical + special;

      const pfBasic = Math.min(basic, 15000);
      const pfEmp = Math.round(pfBasic * 0.12);
      const pfEr = Math.round(pfBasic * 0.12);
      let esiEmp = 0, esiEr = 0;
      if (gross <= 21000) { esiEmp = Math.round(gross * 0.0075); esiEr = Math.round(gross * 0.0325); }
      let pt = 0;
      if (gross >= 15000) pt = 200;
      else if (gross >= 10000) pt = 150;
      else if (gross >= 7500) pt = 100;
      const annualGross = gross * 12;
      const taxableIncome = annualGross - 50000;
      let tax = 0;
      if (taxableIncome > 1500000) tax = (taxableIncome - 1500000) * 0.3 + 112500 + 100000;
      else if (taxableIncome > 1000000) tax = (taxableIncome - 1000000) * 0.2 + 112500;
      else if (taxableIncome > 500000) tax = (taxableIncome - 500000) * 0.2;
      const monthlyTds = Math.round(Math.max(tax / 12, 0));

      const totalDed = pfEmp + esiEmp + pt + monthlyTds;
      const net = Math.round(gross - totalDed);

      await pool.query(
        `INSERT INTO fin_payroll_lines (payroll_run_id, employee_id, basic_salary, hra, da, conveyance, medical_allowance, special_allowance, gross_salary, pf_employee, esi_employee, pt, tds_salary, total_deductions, pf_employer, esi_employer, net_salary, working_days, bank_account_number, ifsc_code)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [req.params.id, emp.id, basic, hra, da, conveyance, medical, special, gross, pfEmp, esiEmp, pt, monthlyTds, totalDed, pfEr, esiEr, net, 30, emp.bank_account || '', emp.ifsc || '']
      );

      totals.gross += gross; totals.pf_emp += pfEmp; totals.pf_er += pfEr;
      totals.esi_emp += esiEmp; totals.esi_er += esiEr; totals.pt += pt;
      totals.tds += monthlyTds; totals.deductions += totalDed; totals.net += net;
    }

    await pool.query(
      `UPDATE fin_payroll_runs SET status='calculated', total_gross_salary=$1, total_pf_employee=$2, total_pf_employer=$3, total_esi_employee=$4, total_esi_employer=$5, total_pt=$6, total_tds=$7, total_deductions=$8, total_net_salary=$9, employee_count=$10, calculated_by=$11, updated_at=NOW() WHERE id=$12`,
      [totals.gross, totals.pf_emp, totals.pf_er, totals.esi_emp, totals.esi_er, totals.pt, totals.tds, totals.deductions, totals.net, employees.rows.length, userId, req.params.id]
    );

    const updated = await pool.query(`SELECT * FROM fin_payroll_runs WHERE id = $1`, [req.params.id]);
    const lines = await pool.query(`SELECT * FROM fin_payroll_lines WHERE payroll_run_id = $1`, [req.params.id]);
    return res.json({ ...updated.rows[0], lines: lines.rows });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/payroll/run/:id/approve", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const result = await pool.query(
      `UPDATE fin_payroll_runs SET status='approved', approved_by=$1, approved_at=NOW(), updated_at=NOW() WHERE id=$2 AND status='calculated' RETURNING *`,
      [userId, req.params.id]
    );
    if (result.rows.length === 0) return res.status(400).json({ error: "Cannot approve" });
    return res.json(result.rows[0]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/payroll/run/:id/process", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const result = await pool.query(
      `UPDATE fin_payroll_runs SET status='processed', processed_at=NOW(), updated_at=NOW() WHERE id=$1 AND status='approved' RETURNING *`,
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(400).json({ error: "Cannot process" });
    return res.json(result.rows[0]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/finance/payroll/summary", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT * FROM fin_payroll_runs WHERE org_id = $1 ORDER BY payroll_month DESC LIMIT 12`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// GST
// ═══════════════════════════════════════════════════════

router.get("/finance/gst/gstr1", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { period_id, from_date, to_date } = req.query;
    let q = `SELECT * FROM fin_gst_transactions WHERE org_id = $1 AND transaction_type = 'sale'`;
    const params: any[] = [orgId];
    let idx = 2;
    if (period_id) { q += ` AND period_id = $${idx++}`; params.push(period_id); }
    if (from_date) { q += ` AND transaction_date >= $${idx++}`; params.push(from_date); }
    if (to_date) { q += ` AND transaction_date <= $${idx++}`; params.push(to_date); }
    q += ` ORDER BY transaction_date`;
    const result = await pool.query(q, params);
    const totals = result.rows.reduce((t: any, r: any) => ({
      taxable: t.taxable + parseFloat(r.taxable_amount),
      cgst: t.cgst + parseFloat(r.cgst_amount),
      sgst: t.sgst + parseFloat(r.sgst_amount),
      igst: t.igst + parseFloat(r.igst_amount),
      total_tax: t.total_tax + parseFloat(r.total_tax),
    }), { taxable: 0, cgst: 0, sgst: 0, igst: 0, total_tax: 0 });
    res.json({ transactions: result.rows, totals });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/gst/gstr3b", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { period_id } = req.query;
    const sales = await pool.query(
      `SELECT COALESCE(SUM(taxable_amount),0) AS taxable, COALESCE(SUM(cgst_amount),0) AS cgst, COALESCE(SUM(sgst_amount),0) AS sgst, COALESCE(SUM(igst_amount),0) AS igst
       FROM fin_gst_transactions WHERE org_id = $1 AND transaction_type = 'sale' AND ($2::int IS NULL OR period_id = $2)`,
      [orgId, period_id || null]
    );
    const purchases = await pool.query(
      `SELECT COALESCE(SUM(taxable_amount),0) AS taxable, COALESCE(SUM(cgst_amount),0) AS cgst, COALESCE(SUM(sgst_amount),0) AS sgst, COALESCE(SUM(igst_amount),0) AS igst
       FROM fin_gst_transactions WHERE org_id = $1 AND transaction_type = 'purchase' AND itc_eligible = true AND ($2::int IS NULL OR period_id = $2)`,
      [orgId, period_id || null]
    );
    const s = sales.rows[0];
    const p = purchases.rows[0];
    res.json({
      output_tax: { taxable: s.taxable, cgst: s.cgst, sgst: s.sgst, igst: s.igst },
      input_tax: { taxable: p.taxable, cgst: p.cgst, sgst: p.sgst, igst: p.igst },
      net_payable: {
        cgst: parseFloat(s.cgst) - parseFloat(p.cgst),
        sgst: parseFloat(s.sgst) - parseFloat(p.sgst),
        igst: parseFloat(s.igst) - parseFloat(p.igst),
      },
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/gst/itc-summary", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT itc_eligible, itc_claimed, COUNT(*) as count,
              COALESCE(SUM(cgst_amount + sgst_amount + igst_amount),0) AS total_tax
       FROM fin_gst_transactions WHERE org_id = $1 AND transaction_type = 'purchase'
       GROUP BY itc_eligible, itc_claimed`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// TDS
// ═══════════════════════════════════════════════════════

router.get("/finance/tds/transactions", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { quarter, financial_year } = req.query;
    let q = `SELECT * FROM fin_tds_transactions WHERE org_id = $1`;
    const params: any[] = [orgId];
    let idx = 2;
    if (quarter) { q += ` AND quarter = $${idx++}`; params.push(quarter); }
    if (financial_year) { q += ` AND financial_year = $${idx++}`; params.push(financial_year); }
    q += ` ORDER BY transaction_date DESC`;
    const result = await pool.query(q, params);
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/tds/liability", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { financial_year } = req.query;
    const fy = financial_year || '2026-2027';
    const result = await pool.query(
      `SELECT tds_section, quarter, COUNT(*) AS deduction_count,
              COALESCE(SUM(gross_amount),0) AS total_gross,
              COALESCE(SUM(tds_amount),0) AS total_tds,
              COUNT(CASE WHEN challan_number IS NOT NULL THEN 1 END) AS paid_count,
              SUM(CASE WHEN challan_number IS NOT NULL THEN tds_amount ELSE 0 END) AS paid_amount
       FROM fin_tds_transactions WHERE org_id = $1 AND financial_year = $2
       GROUP BY tds_section, quarter ORDER BY quarter, tds_section`,
      [orgId, fy]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/tds/challan", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { challan_number, challan_date, bsr_code, transaction_ids } = req.body;
    if (!transaction_ids?.length) return res.status(400).json({ error: "No transactions specified" });
    await pool.query(
      `UPDATE fin_tds_transactions SET challan_number = $1, challan_date = $2, bsr_code = $3 WHERE id = ANY($4)`,
      [challan_number, challan_date, bsr_code, transaction_ids]
    );
    return res.json({ updated: transaction_ids.length });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// FIXED ASSETS
// ═══════════════════════════════════════════════════════

router.get("/finance/assets", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { status, category } = req.query;
    let q = `SELECT fa.*, d.name AS department_name FROM fin_fixed_assets fa LEFT JOIN departments d ON d.id = fa.department_id WHERE fa.org_id = $1 AND fa.deleted_at IS NULL`;
    const params: any[] = [orgId];
    let idx = 2;
    if (status) { q += ` AND fa.status = $${idx++}`; params.push(status); }
    if (category) { q += ` AND fa.asset_category = $${idx++}`; params.push(category); }
    q += ` ORDER BY fa.asset_number`;
    const result = await pool.query(q, params);
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/assets", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, branchId, userId } = getUser(req);
    const b = req.body;
    const countRes = await pool.query(`SELECT COUNT(*) FROM fin_fixed_assets WHERE org_id = $1`, [orgId]);
    const num = parseInt(countRes.rows[0].count) + 1;
    const now = new Date();
    const fy = now.getMonth() >= 3 ? `${now.getFullYear()}-${String(now.getFullYear() + 1).slice(2)}` : `${now.getFullYear() - 1}-${String(now.getFullYear()).slice(2)}`;
    const assetNum = `AST/${fy}/${String(num).padStart(6, '0')}`;
    const depRate = b.depreciation_method === 'wdv' ? (b.depreciation_rate || 15) : (100 / (b.useful_life_years || 5));

    const result = await pool.query(
      `INSERT INTO fin_fixed_assets (org_id, branch_id, asset_number, asset_name, asset_category, asset_tag, department_id, location, purchase_date, purchase_cost, supplier_id, depreciation_method, useful_life_years, residual_value, depreciation_rate, net_book_value, account_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [orgId, branchId, assetNum, b.asset_name, b.asset_category || 'other', b.asset_tag, b.department_id, b.location, b.purchase_date, b.purchase_cost, b.supplier_id, b.depreciation_method || 'slm', b.useful_life_years || 5, b.residual_value || 0, depRate, b.purchase_cost, b.account_id, userId]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.put("/finance/assets/:id", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const b = req.body;
    const result = await pool.query(
      `UPDATE fin_fixed_assets SET asset_name=COALESCE($1,asset_name), location=COALESCE($2,location), department_id=COALESCE($3,department_id), insurance_policy=COALESCE($4,insurance_policy), insurance_expiry=COALESCE($5,insurance_expiry), insured_value=COALESCE($6,insured_value), status=COALESCE($7,status), updated_by=$8, updated_at=NOW() WHERE id=$9 RETURNING *`,
      [b.asset_name, b.location, b.department_id, b.insurance_policy, b.insurance_expiry, b.insured_value, b.status, userId, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/assets/depreciation/run", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const assets = await pool.query(
      `SELECT * FROM fin_fixed_assets WHERE org_id = $1 AND status = 'active' AND deleted_at IS NULL`,
      [orgId]
    );
    let totalDep = 0;
    const results: any[] = [];
    for (const a of assets.rows) {
      let monthlyDep = 0;
      if (a.depreciation_method === 'slm') {
        const annualDep = (parseFloat(a.purchase_cost) - parseFloat(a.residual_value)) / (a.useful_life_years || 5);
        monthlyDep = annualDep / 12;
      } else {
        monthlyDep = (parseFloat(a.net_book_value) * parseFloat(a.depreciation_rate) / 100) / 12;
      }
      monthlyDep = Math.round(monthlyDep * 100) / 100;
      const newAccDep = parseFloat(a.accumulated_depreciation) + monthlyDep;
      const newNbv = parseFloat(a.purchase_cost) - newAccDep;

      await pool.query(
        `UPDATE fin_fixed_assets SET accumulated_depreciation = $1, net_book_value = $2, updated_at = NOW() WHERE id = $3`,
        [newAccDep, Math.max(newNbv, parseFloat(a.residual_value)), a.id]
      );
      totalDep += monthlyDep;
      results.push({ asset_number: a.asset_number, asset_name: a.asset_name, depreciation: monthlyDep, new_nbv: Math.max(newNbv, 0) });
    }
    res.json({ total_depreciation: totalDep, assets_processed: results.length, details: results });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/assets/schedule", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT asset_number, asset_name, asset_category, purchase_date, purchase_cost, depreciation_method, useful_life_years, depreciation_rate, accumulated_depreciation, net_book_value, residual_value, status
       FROM fin_fixed_assets WHERE org_id = $1 AND deleted_at IS NULL ORDER BY asset_number`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/assets/insurance-expiry", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT * FROM fin_fixed_assets WHERE org_id = $1 AND insurance_expiry IS NOT NULL AND insurance_expiry <= CURRENT_DATE + INTERVAL '30 days' AND status = 'active' AND deleted_at IS NULL ORDER BY insurance_expiry`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// BUDGET
// ═══════════════════════════════════════════════════════

router.get("/finance/budget", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { financial_year } = req.query;
    const fy = financial_year || '2026-2027';
    const result = await pool.query(
      `SELECT b.*, a.account_code, a.account_name, d.name AS department_name
       FROM fin_budgets b
       LEFT JOIN fin_account_master a ON a.id = b.account_id
       LEFT JOIN departments d ON d.id = b.department_id
       WHERE b.org_id = $1 AND b.financial_year = $2 ORDER BY a.account_code`,
      [orgId, fy]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/budget", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, branchId, userId } = getUser(req);
    const b = req.body;
    const q1 = (b.annual_budget || 0) * 0.25;
    const result = await pool.query(
      `INSERT INTO fin_budgets (org_id, branch_id, financial_year, department_id, account_id, budget_type, annual_budget, q1_budget, q2_budget, q3_budget, q4_budget, monthly_budgets, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [orgId, branchId, b.financial_year, b.department_id, b.account_id, b.budget_type || 'expense', b.annual_budget, b.q1_budget || q1, b.q2_budget || q1, b.q3_budget || q1, b.q4_budget || q1, JSON.stringify(b.monthly_budgets || {}), userId]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/budget/:id/approve", requireAuth, requireRbac("finance",null,null,"approve"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const result = await pool.query(
      `UPDATE fin_budgets SET status='approved', approved_by=$1, approved_at=NOW(), updated_at=NOW() WHERE id=$2 AND status='draft' RETURNING *`,
      [userId, req.params.id]
    );
    if (result.rows.length === 0) return res.status(400).json({ error: "Cannot approve" });
    return res.json(result.rows[0]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/finance/budget/variance", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { financial_year } = req.query;
    const fy = financial_year || '2026-2027';
    const result = await pool.query(
      `SELECT ba.*, a.account_code, a.account_name, d.name AS department_name, p.period_name
       FROM fin_budget_actuals ba
       LEFT JOIN fin_account_master a ON a.id = ba.account_id
       LEFT JOIN departments d ON d.id = ba.department_id
       LEFT JOIN fin_financial_periods p ON p.id = ba.period_id
       LEFT JOIN fin_budgets b ON b.id = ba.budget_id
       WHERE ba.org_id = $1 AND b.financial_year = $2
       ORDER BY p.period_number, a.account_code`,
      [orgId, fy]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// BANK RECONCILIATION
// ═══════════════════════════════════════════════════════

router.get("/finance/bank-recon/history", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT br.*, a.account_name AS bank_name
       FROM fin_bank_reconciliations br
       LEFT JOIN fin_account_master a ON a.id = br.bank_account_id
       WHERE br.org_id = $1 ORDER BY br.reconciliation_date DESC`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Returns bank statement rows that have not yet been linked to a journal
// entry. A statement is treated as "unmatched" only when both the
// matched_journal_entry_id link is empty AND the legacy match_status flag
// is not 'matched' — i.e. neither the new vendor-payment auto-match flow
// (Task #159) nor the older manual flow has reconciled the row.
router.get("/finance/bank-recon/unmatched", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const bankAccountId = parseInt(String(req.query.bank_account_id || ""));
    if (!Number.isFinite(bankAccountId)) return res.status(400).json({ error: "bank_account_id required" });
    const acct = await pool.query(
      `SELECT id, branch_id FROM fin_account_master WHERE id = $1 AND org_id = $2`,
      [bankAccountId, orgId],
    );
    if (acct.rows.length === 0) return res.status(404).json({ error: "Bank account not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), acct.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const result = await pool.query(
      `SELECT * FROM fin_bank_statements
        WHERE bank_account_id = $1
          AND matched_journal_entry_id IS NULL
          AND COALESCE(match_status, 'unmatched') <> 'matched'
        ORDER BY transaction_date, id`,
      [bankAccountId],
    );
    return res.json(result.rows);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// Bank statement rows that have already been reconciled against a journal
// entry via the new vendor-payment auto-match flow. Powers the "Matched
// lines" pane so finance staff can spot a wrong suggestion they confirmed
// and undo it via POST /finance/bank-recon/unmatch. Only rows with an
// explicit matched_journal_entry_id link are returned (legacy 'matched'
// rows without a journal link cannot be unmatched here).
router.get("/finance/bank-recon/matched", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const bankAccountId = parseInt(String(req.query.bank_account_id || ""));
    if (!Number.isFinite(bankAccountId)) return res.status(400).json({ error: "bank_account_id required" });
    const acct = await pool.query(
      `SELECT id, branch_id FROM fin_account_master WHERE id = $1 AND org_id = $2`,
      [bankAccountId, orgId],
    );
    if (acct.rows.length === 0) return res.status(404).json({ error: "Bank account not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), acct.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const result = await pool.query(
      `SELECT
         bs.id                       AS statement_id,
         bs.transaction_date         AS statement_date,
         bs.description              AS statement_description,
         bs.cheque_number            AS statement_cheque_number,
         bs.debit_amount             AS statement_debit_amount,
         bs.credit_amount            AS statement_credit_amount,
         bs.matched_at,
         bs.match_method,
         bs.matched_by,
         u.full_name                 AS matched_by_name,
         je.id                       AS journal_entry_id,
         je.entry_number,
         je.entry_date,
         je.narration,
         vp.id                       AS payment_id,
         vp.payment_number,
         vp.payment_date,
         vp.payment_mode,
         vp.utr_number,
         vp.cheque_number            AS payment_cheque_number,
         vp.net_amount,
         s.supplier_name
       FROM fin_bank_statements bs
       LEFT JOIN fin_journal_entries je ON je.id = bs.matched_journal_entry_id AND je.org_id = $2
       LEFT JOIN fin_vendor_payments vp ON vp.journal_entry_id = je.id AND vp.org_id = $2
       LEFT JOIN fin_suppliers       s  ON s.id = vp.supplier_id AND s.org_id = $2
       LEFT JOIN auth_users          u  ON u.id = bs.matched_by AND u.org_id = $2
        WHERE bs.bank_account_id = $1
          AND bs.matched_journal_entry_id IS NOT NULL
        ORDER BY bs.matched_at DESC NULLS LAST, bs.transaction_date DESC, bs.id DESC`,
      [bankAccountId, orgId],
    );
    return res.json(result.rows);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// Task #852: surfaces the "who unmatched what, and when" audit feed for a bank
// account. The unmatch handler (POST /finance/bank-recon/unmatch) writes an
// append-only audit_trail_tpa row (entity_type='bank_statement', action=
// 'unmatch') stamping metadata.bank_account_id, so we can scope the feed to one
// account without an org_id column on the audit table — the account itself is
// org/branch validated first (same guard as /matched). Joined back to the
// statement so finance leads see the statement reference alongside the user +
// timestamp. Capped at the 50 most recent so the panel stays readable.
router.get("/finance/bank-recon/unmatch-history", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const bankAccountId = parseInt(String(req.query.bank_account_id || ""));
    if (!Number.isFinite(bankAccountId)) return res.status(400).json({ error: "bank_account_id required" });
    const acct = await pool.query(
      `SELECT id, branch_id FROM fin_account_master WHERE id = $1 AND org_id = $2`,
      [bankAccountId, orgId],
    );
    if (acct.rows.length === 0) return res.status(404).json({ error: "Bank account not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), acct.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const result = await pool.query(
      `SELECT
         at.entity_id              AS statement_id,
         at.user_id,
         at.user_name,
         at.created_at             AS unmatched_at,
         at.change_reason,
         (at.metadata->>'previous_journal_entry_id')::bigint AS previous_journal_entry_id,
         bs.transaction_date       AS statement_date,
         bs.description            AS statement_description,
         bs.cheque_number          AS statement_cheque_number,
         bs.debit_amount           AS statement_debit_amount,
         bs.credit_amount          AS statement_credit_amount
       FROM audit_trail_tpa at
       LEFT JOIN fin_bank_statements bs ON bs.id = at.entity_id
      WHERE at.entity_type = 'bank_statement'
        AND at.action = 'unmatch'
        AND (at.metadata->>'bank_account_id')::int = $1
      ORDER BY at.created_at DESC
      LIMIT 50`,
      [bankAccountId],
    );
    return res.json(result.rows);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// Task #849: "Recently auto-matched" spot-check panel. Returns only statements
// auto-linked by the high-confidence engine (match_method='auto', see Task
// #773) within the last N days (default 7, capped 1..90), so finance staff can
// audit what got linked without human review and undo any false positive via
// POST /finance/bank-recon/unmatch. Mirrors the /matched shape but adds the
// match_method='auto' filter and a recency window on matched_at.
router.get("/finance/bank-recon/auto-matched", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const bankAccountId = parseInt(String(req.query.bank_account_id || ""));
    if (!Number.isFinite(bankAccountId)) return res.status(400).json({ error: "bank_account_id required" });
    const daysRaw = parseInt(String(req.query.days ?? "7"));
    const days = Number.isFinite(daysRaw) ? Math.min(90, Math.max(1, daysRaw)) : 7;
    const acct = await pool.query(
      `SELECT id, branch_id FROM fin_account_master WHERE id = $1 AND org_id = $2`,
      [bankAccountId, orgId],
    );
    if (acct.rows.length === 0) return res.status(404).json({ error: "Bank account not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), acct.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    const result = await pool.query(
      `SELECT
         bs.id                       AS statement_id,
         bs.transaction_date         AS statement_date,
         bs.description              AS statement_description,
         bs.cheque_number            AS statement_cheque_number,
         bs.debit_amount             AS statement_debit_amount,
         bs.credit_amount            AS statement_credit_amount,
         bs.matched_at,
         bs.match_method,
         bs.matched_by,
         u.full_name                 AS matched_by_name,
         je.id                       AS journal_entry_id,
         je.entry_number,
         je.entry_date,
         je.narration,
         vp.id                       AS payment_id,
         vp.payment_number,
         vp.payment_date,
         vp.payment_mode,
         vp.utr_number,
         vp.cheque_number            AS payment_cheque_number,
         vp.net_amount,
         s.supplier_name
       FROM fin_bank_statements bs
       LEFT JOIN fin_journal_entries je ON je.id = bs.matched_journal_entry_id AND je.org_id = $2
       LEFT JOIN fin_vendor_payments vp ON vp.journal_entry_id = je.id AND vp.org_id = $2
       LEFT JOIN fin_suppliers       s  ON s.id = vp.supplier_id AND s.org_id = $2
       LEFT JOIN auth_users          u  ON u.id = bs.matched_by AND u.org_id = $2
        WHERE bs.bank_account_id = $1
          AND bs.matched_journal_entry_id IS NOT NULL
          AND bs.match_method = 'auto'
          AND bs.matched_at >= now() - ($3 || ' days')::interval
        ORDER BY bs.matched_at DESC NULLS LAST, bs.transaction_date DESC, bs.id DESC`,
      [bankAccountId, orgId, String(days)],
    );
    return res.json(result.rows);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// Source modules that always represent money flowing OUT of the bank (so they
// must never be considered as candidates for an incoming-receipt match even
// if some odd manual posting happens to debit the bank account).
const OUTGOING_BANK_SOURCE_MODULES = [
  "vendor_payment",
  "vendor_payment_void",
  "vendor_advance_settle",
  "purchase_invoice",
];

// Source modules whose journals legitimately represent customer/patient
// receipts hitting the bank as debit lines. Used as an explicit allowlist for
// incoming bank-recon candidate selection and match validation, so we don't
// silently treat unrelated manual journals (e.g. inter-account transfers,
// expense reversals) as receipts.
const INCOMING_BANK_SOURCE_MODULES = [
  "patient_receipt",
  "corporate_receipt",
  "corporate_invoice_payment",
];


// Powers the "unmatched payments" pane on the bank-recon screen so finance
// staff can see what should hit the next imported statement. Returns BOTH
// outgoing vendor-payment journals (bank credit lines) AND incoming receipt
// journals (bank debit lines), each tagged with `direction` so the UI can
// split them into incoming vs outgoing panes. Customer/patient names for
// incoming receipts are resolved best-effort by joining on payment_receipts
// (source_module='patient_receipt') or fin_corporate_invoices /
// fin_corporate_master (source_module IN ('corporate_receipt',
// 'corporate_invoice_payment')); other journals fall back to the narration.
router.get("/finance/bank-recon/unmatched-payments", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const bankAccountId = parseInt(String(req.query.bank_account_id || ""));
    if (!Number.isFinite(bankAccountId)) return res.status(400).json({ error: "bank_account_id required" });
    const acct = await pool.query(
      `SELECT id, branch_id FROM fin_account_master WHERE id = $1 AND org_id = $2`,
      [bankAccountId, orgId],
    );
    if (acct.rows.length === 0) return res.status(404).json({ error: "Bank account not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), acct.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }

    // OUTGOING — vendor payments hitting the bank as credits.
    const outParams: any[] = [orgId, bankAccountId];
    let outQ = `
      SELECT
        je.id            AS journal_entry_id,
        je.entry_number,
        je.entry_date,
        je.narration,
        je.branch_id,
        vp.id            AS payment_id,
        vp.payment_number,
        vp.payment_date,
        vp.payment_mode,
        vp.utr_number,
        vp.cheque_number,
        vp.cheque_date,
        vp.net_amount,
        vp.gross_amount,
        vp.tds_amount,
        s.supplier_name,
        jl.credit_amount AS bank_credit_amount
      FROM fin_journal_entries je
      JOIN fin_journal_lines  jl ON jl.journal_entry_id = je.id AND jl.account_id = $2 AND COALESCE(jl.credit_amount,0) > 0
      JOIN fin_vendor_payments vp ON vp.journal_entry_id = je.id
      LEFT JOIN fin_suppliers   s ON s.id = vp.supplier_id
      WHERE je.org_id = $1
        AND je.status = 'posted'
        AND je.source_module = 'vendor_payment'
        AND NOT EXISTS (
          SELECT 1 FROM fin_bank_statements bs
           WHERE bs.matched_journal_entry_id = je.id
        )
    `;
    const outIdx = { i: 3 };
    outQ = appendBranchClause(req, outQ, outParams, "je.branch_id", outIdx);
    outQ += ` ORDER BY vp.payment_date DESC, vp.id DESC`;
    const outResult = await pool.query(outQ, outParams);

    // INCOMING — posted journal entries from receipt-source modules that
    // DEBIT the bank account. Restricted to an explicit allowlist so unrelated
    // manual journals (transfers, reversals) don't surface as receipts.
    const inParams: any[] = [orgId, bankAccountId, INCOMING_BANK_SOURCE_MODULES];
    let inQ = `
      SELECT
        je.id            AS journal_entry_id,
        je.entry_number,
        je.entry_date,
        je.narration,
        je.branch_id,
        je.source_module,
        je.source_id,
        SUM(COALESCE(jl.debit_amount,0)) AS bank_debit_amount,
        COALESCE(
          CASE WHEN je.source_module = 'patient_receipt' THEN (
            SELECT TRIM(BOTH ' ' FROM CONCAT(p.first_name, ' ', p.last_name))
              FROM payment_receipts pr
              LEFT JOIN patients p ON p.id = pr.patient_id
             WHERE pr.id = je.source_id
             LIMIT 1
          ) END,
          CASE WHEN je.source_module IN ('corporate_receipt','corporate_invoice_payment') THEN (
            SELECT cm.company_name
              FROM fin_corporate_invoices ci
              JOIN fin_corporate_master cm ON cm.id = ci.corporate_id
             WHERE ci.id = je.source_id
             LIMIT 1
          ) END
        ) AS customer_name,
        (SELECT pr.receipt_number FROM payment_receipts pr WHERE pr.id = je.source_id AND je.source_module = 'patient_receipt' LIMIT 1) AS receipt_number,
        (SELECT pr.payment_mode FROM payment_receipts pr WHERE pr.id = je.source_id AND je.source_module = 'patient_receipt' LIMIT 1) AS payment_mode,
        (SELECT pr.payment_reference FROM payment_receipts pr WHERE pr.id = je.source_id AND je.source_module = 'patient_receipt' LIMIT 1) AS payment_reference
      FROM fin_journal_entries je
      JOIN fin_journal_lines  jl ON jl.journal_entry_id = je.id AND jl.account_id = $2 AND COALESCE(jl.debit_amount,0) > 0
      WHERE je.org_id = $1
        AND je.status = 'posted'
        AND je.source_module = ANY($3::text[])
        AND NOT EXISTS (
          SELECT 1 FROM fin_bank_statements bs
           WHERE bs.matched_journal_entry_id = je.id
        )
      GROUP BY je.id
    `;
    const inIdx = { i: 4 };
    inQ = appendBranchClause(req, inQ, inParams, "je.branch_id", inIdx);
    inQ += ` ORDER BY je.entry_date DESC, je.id DESC`;
    const inResult = await pool.query(inQ, inParams);

    const outgoing = outResult.rows.map((r: any) => ({ ...r, direction: "outgoing" }));
    const incoming = inResult.rows.map((r: any) => ({ ...r, direction: "incoming" }));
    return res.json([...outgoing, ...incoming]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// Suggested matches between unmatched bank-statement lines and posted journal
// entries hitting the same bank account in the matching direction:
//   - Statement DEBIT (money out) ↔ vendor-payment journal CREDIT on the bank
//     account (the original Task #159 flow).
//   - Statement CREDIT (money in) ↔ posted receipts journal DEBIT on the bank
//     account (Task #774 — patient/corporate receipts).
// Each pair gets a score derived from UTR / cheque / amount / date proximity
// so the UI can rank them; only matches within a +/- 7 day window and exact
// amount equality (to the cent) are returned. Each suggestion carries a
// `direction` field so the UI can render incoming vs outgoing differently
// and show the right counterparty (supplier_name vs customer_name).
router.get("/finance/bank-recon/suggestions", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const bankAccountId = parseInt(String(req.query.bank_account_id || ""));
    if (!Number.isFinite(bankAccountId)) return res.status(400).json({ error: "bank_account_id required" });
    const acct = await pool.query(
      `SELECT id, branch_id FROM fin_account_master WHERE id = $1 AND org_id = $2`,
      [bankAccountId, orgId],
    );
    if (acct.rows.length === 0) return res.status(404).json({ error: "Bank account not found" });
    if (!isBranchAllowed(resolveRequestBranchScope(req), acct.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }

    const stmts = await pool.query(
      `SELECT id, transaction_date, description, cheque_number, debit_amount, credit_amount
         FROM fin_bank_statements
        WHERE bank_account_id = $1
          AND matched_journal_entry_id IS NULL
          AND COALESCE(match_status, 'unmatched') <> 'matched'
          AND (COALESCE(debit_amount, 0) > 0 OR COALESCE(credit_amount, 0) > 0)
        ORDER BY transaction_date, id`,
      [bankAccountId],
    );

    if (stmts.rows.length === 0) return res.json([]);

    // OUTGOING candidates — vendor-payment journals that credit the bank.
    const outParams: any[] = [orgId, bankAccountId];
    let payQ = `
      SELECT
        je.id            AS journal_entry_id,
        je.entry_number,
        je.entry_date,
        je.branch_id,
        vp.id            AS payment_id,
        vp.payment_number,
        vp.payment_date,
        vp.payment_mode,
        vp.utr_number,
        vp.cheque_number,
        vp.net_amount,
        s.supplier_name,
        jl.credit_amount AS bank_credit_amount
      FROM fin_journal_entries je
      JOIN fin_journal_lines  jl ON jl.journal_entry_id = je.id AND jl.account_id = $2 AND COALESCE(jl.credit_amount,0) > 0
      JOIN fin_vendor_payments vp ON vp.journal_entry_id = je.id
      LEFT JOIN fin_suppliers   s ON s.id = vp.supplier_id
      WHERE je.org_id = $1
        AND je.status = 'posted'
        AND je.source_module = 'vendor_payment'
        AND NOT EXISTS (
          SELECT 1 FROM fin_bank_statements bs WHERE bs.matched_journal_entry_id = je.id
        )
    `;
    const payIdx = { i: 3 };
    payQ = appendBranchClause(req, payQ, outParams, "je.branch_id", payIdx);
    const payments = await pool.query(payQ, outParams);

    // INCOMING candidates — posted receipt journals that debit the bank.
    // Restricted to receipt-source modules to avoid suggesting transfers/
    // reversals/manual journals as customer receipts.
    const inParams: any[] = [orgId, bankAccountId, INCOMING_BANK_SOURCE_MODULES];
    let recQ = `
      SELECT
        je.id            AS journal_entry_id,
        je.entry_number,
        je.entry_date,
        je.branch_id,
        je.narration,
        je.source_module,
        je.source_id,
        SUM(COALESCE(jl.debit_amount,0)) AS bank_debit_amount,
        COALESCE(
          CASE WHEN je.source_module = 'patient_receipt' THEN (
            SELECT TRIM(BOTH ' ' FROM CONCAT(p.first_name, ' ', p.last_name))
              FROM payment_receipts pr
              LEFT JOIN patients p ON p.id = pr.patient_id
             WHERE pr.id = je.source_id
             LIMIT 1
          ) END,
          CASE WHEN je.source_module IN ('corporate_receipt','corporate_invoice_payment') THEN (
            SELECT cm.company_name
              FROM fin_corporate_invoices ci
              JOIN fin_corporate_master cm ON cm.id = ci.corporate_id
             WHERE ci.id = je.source_id
             LIMIT 1
          ) END
        ) AS customer_name,
        (SELECT pr.receipt_number FROM payment_receipts pr WHERE pr.id = je.source_id AND je.source_module = 'patient_receipt' LIMIT 1) AS receipt_number,
        (SELECT pr.payment_mode FROM payment_receipts pr WHERE pr.id = je.source_id AND je.source_module = 'patient_receipt' LIMIT 1) AS payment_mode,
        (SELECT pr.payment_reference FROM payment_receipts pr WHERE pr.id = je.source_id AND je.source_module = 'patient_receipt' LIMIT 1) AS payment_reference
      FROM fin_journal_entries je
      JOIN fin_journal_lines  jl ON jl.journal_entry_id = je.id AND jl.account_id = $2 AND COALESCE(jl.debit_amount,0) > 0
      WHERE je.org_id = $1
        AND je.status = 'posted'
        AND je.source_module = ANY($3::text[])
        AND NOT EXISTS (
          SELECT 1 FROM fin_bank_statements bs WHERE bs.matched_journal_entry_id = je.id
        )
      GROUP BY je.id
    `;
    const recIdx = { i: 4 };
    recQ = appendBranchClause(req, recQ, inParams, "je.branch_id", recIdx);
    const receipts = await pool.query(recQ, inParams);

    const norm = (s: any) => String(s ?? "").trim().toUpperCase().replace(/\s+/g, "");
    const dayDiff = (a: any, b: any) => {
      const da = new Date(a).getTime();
      const db = new Date(b).getTime();
      if (!Number.isFinite(da) || !Number.isFinite(db)) return 9999;
      return Math.abs(Math.round((da - db) / 86400000));
    };

    const suggestions: any[] = [];
    for (const stmt of stmts.rows) {
      const stmtDebit = Number(stmt.debit_amount || 0);
      const stmtCredit = Number(stmt.credit_amount || 0);
      const stmtRef = norm(stmt.description) + " " + norm(stmt.cheque_number);

      // Outgoing: stmt debit ↔ vendor-payment journal credit on bank.
      if (stmtDebit > 0) {
        for (const p of payments.rows) {
          const payAmt = Number(p.bank_credit_amount || 0);
          if (Math.abs(stmtDebit - payAmt) > 0.01) continue;
          const days = dayDiff(stmt.transaction_date, p.payment_date);
          if (days > 7) continue;
          let score = 0;
          const reasons: string[] = ["amount"];
          const utr = norm(p.utr_number);
          const chq = norm(p.cheque_number);
          if (utr && stmtRef.includes(utr)) { score += 100; reasons.push("UTR"); }
          if (chq && stmtRef.includes(chq)) { score += 100; reasons.push("cheque"); }
          if (days === 0) { score += 30; reasons.push("same day"); }
          else { score += Math.max(0, 20 - days * 2); reasons.push(`${days}d apart`); }
          suggestions.push({
            direction: "outgoing",
            statement_id: stmt.id,
            statement_date: stmt.transaction_date,
            statement_description: stmt.description,
            statement_cheque_number: stmt.cheque_number,
            statement_amount: stmtDebit,
            journal_entry_id: p.journal_entry_id,
            entry_number: p.entry_number,
            entry_date: p.entry_date,
            payment_id: p.payment_id,
            payment_number: p.payment_number,
            payment_date: p.payment_date,
            payment_mode: p.payment_mode,
            utr_number: p.utr_number,
            cheque_number: p.cheque_number,
            supplier_name: p.supplier_name,
            amount: payAmt,
            days_apart: days,
            score,
            reasons,
          });
        }
      }

      // Incoming: stmt credit ↔ receipts journal debit on bank.
      if (stmtCredit > 0) {
        for (const r of receipts.rows) {
          const recAmt = Number(r.bank_debit_amount || 0);
          if (Math.abs(stmtCredit - recAmt) > 0.01) continue;
          const days = dayDiff(stmt.transaction_date, r.entry_date);
          if (days > 7) continue;
          let score = 0;
          const reasons: string[] = ["amount"];
          const ref = norm(r.payment_reference);
          if (ref && stmtRef.includes(ref)) { score += 100; reasons.push("ref"); }
          if (r.receipt_number && stmtRef.includes(norm(r.receipt_number))) { score += 50; reasons.push("receipt#"); }
          if (days === 0) { score += 30; reasons.push("same day"); }
          else { score += Math.max(0, 20 - days * 2); reasons.push(`${days}d apart`); }
          suggestions.push({
            direction: "incoming",
            statement_id: stmt.id,
            statement_date: stmt.transaction_date,
            statement_description: stmt.description,
            statement_cheque_number: stmt.cheque_number,
            statement_amount: stmtCredit,
            journal_entry_id: r.journal_entry_id,
            entry_number: r.entry_number,
            entry_date: r.entry_date,
            payment_number: r.receipt_number,
            payment_date: r.entry_date,
            payment_mode: r.payment_mode,
            utr_number: r.payment_reference,
            cheque_number: null,
            customer_name: r.customer_name || r.narration || null,
            source_module: r.source_module,
            amount: recAmt,
            days_apart: days,
            score,
            reasons,
          });
        }
      }
    }

    suggestions.sort((a, b) => b.score - a.score);
    return res.json(suggestions);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

// Confirm a suggested (or manually selected) match. Links the bank statement
// row to the journal entry, marks the row matched, and records who/when so
// the audit trail shows how the bank line got reconciled.
router.post("/finance/bank-recon/match", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  const client = await pool.connect();
  try {
    const { orgId, userId } = getUser(req);
    const statementId = parseInt(String(req.body?.statement_id ?? ""));
    const journalEntryId = parseInt(String(req.body?.journal_entry_id ?? ""));
    const method = (req.body?.method ? String(req.body.method) : "manual").slice(0, 20);
    if (!Number.isFinite(statementId) || !Number.isFinite(journalEntryId)) {
      return res.status(400).json({ error: "statement_id and journal_entry_id are required" });
    }

    await client.query("BEGIN");
    const stmtRes = await client.query(
      `SELECT bs.*, am.org_id AS account_org_id, am.branch_id AS account_branch_id
         FROM fin_bank_statements bs
         JOIN fin_account_master am ON am.id = bs.bank_account_id
        WHERE bs.id = $1
        FOR UPDATE`,
      [statementId],
    );
    if (stmtRes.rows.length === 0) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Bank statement row not found" }); }
    const stmt = stmtRes.rows[0];
    if (Number(stmt.account_org_id) !== Number(orgId)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Forbidden: bank statement belongs to another organisation" });
    }
    if (!isBranchAllowed(resolveRequestBranchScope(req), stmt.account_branch_id)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    if (stmt.matched_journal_entry_id) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Bank statement row is already matched" });
    }
    // Legacy rows reconciled via the older manual flow have match_status='matched'
    // but no journal link. Refuse to layer a vendor-payment match on top of those
    // so direct API callers cannot quietly attach a journal to an already
    // reconciled statement row.
    if (String(stmt.match_status || "").toLowerCase() === "matched") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Bank statement row is already reconciled (legacy)" });
    }

    const jeRes = await client.query(
      `SELECT je.id, je.org_id, je.branch_id, je.status, je.source_module
         FROM fin_journal_entries je
        WHERE je.id = $1
        FOR UPDATE`,
      [journalEntryId],
    );
    if (jeRes.rows.length === 0) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Journal entry not found" }); }
    const je = jeRes.rows[0];
    if (Number(je.org_id) !== Number(orgId)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Forbidden: journal entry belongs to another organisation" });
    }
    if (!isBranchAllowed(resolveRequestBranchScope(req), je.branch_id)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    if (je.status !== "posted") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: `Journal entry is ${je.status}, only posted entries can be matched` });
    }

    // Direction is derived from the bank statement row: a debit line is money
    // leaving the bank (outgoing — match against a journal CREDIT on the bank
    // account), a credit line is money landing in the bank (incoming — match
    // against a journal DEBIT on the bank account). Each direction has its
    // own source-module allowlist so a privileged caller cannot link an
    // arbitrary posted journal (e.g. a salary or GL adjustment) to a bank
    // statement row.
    const stmtDebit = Number(stmt.debit_amount || 0);
    const stmtCredit = Number(stmt.credit_amount || 0);
    const direction: "outgoing" | "incoming" | null =
      stmtDebit > 0 && stmtCredit <= 0 ? "outgoing"
      : stmtCredit > 0 && stmtDebit <= 0 ? "incoming"
      : null;
    if (direction === null) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Bank statement row has no debit or credit amount to match" });
    }

    if (direction === "outgoing") {
      if (je.source_module !== "vendor_payment") {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Only posted vendor-payment journals can be matched against a bank debit line" });
      }
      // The journal entry must credit the same bank account, and the credit
      // amount must equal the statement debit so we never link a 1,000
      // outflow to a 12,000 statement row.
      const lineRes = await client.query(
        `SELECT id, debit_amount, credit_amount FROM fin_journal_lines
          WHERE journal_entry_id = $1 AND account_id = $2 AND COALESCE(credit_amount,0) > 0`,
        [journalEntryId, stmt.bank_account_id],
      );
      if (lineRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Journal entry does not credit this bank account" });
      }
      const bankCredit = lineRes.rows.reduce((s: number, r: any) => s + Number(r.credit_amount || 0), 0);
      if (Math.abs(bankCredit - stmtDebit) > 0.01) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: `Amount mismatch: bank statement Rs. ${stmtDebit.toFixed(2)} vs journal credit Rs. ${bankCredit.toFixed(2)}` });
      }
    } else {
      // Incoming receipts: source_module must be from the receipt allowlist,
      // mirroring the /suggestions endpoint so operators can't manually link
      // unrelated journals (transfers, reversals) under the incoming flow.
      // The journal entry must debit the same bank account, with the debit
      // equal to the statement credit.
      if (!je.source_module || !INCOMING_BANK_SOURCE_MODULES.includes(String(je.source_module))) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: `Journal source_module '${je.source_module ?? "(none)"}' is not a recognised receipt source and cannot be matched against a bank credit line` });
      }
      const lineRes = await client.query(
        `SELECT id, debit_amount, credit_amount FROM fin_journal_lines
          WHERE journal_entry_id = $1 AND account_id = $2 AND COALESCE(debit_amount,0) > 0`,
        [journalEntryId, stmt.bank_account_id],
      );
      if (lineRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Journal entry does not debit this bank account" });
      }
      const bankDebit = lineRes.rows.reduce((s: number, r: any) => s + Number(r.debit_amount || 0), 0);
      if (Math.abs(bankDebit - stmtCredit) > 0.01) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: `Amount mismatch: bank statement Rs. ${stmtCredit.toFixed(2)} vs journal debit Rs. ${bankDebit.toFixed(2)}` });
      }
    }
    // When the caller claims this is a suggestion confirmation, also enforce
    // the suggestion endpoint's ±7-day window so the server can't be tricked
    // into accepting a wildly out-of-window pair under that label. For
    // outgoing matches we compare against fin_vendor_payments.payment_date
    // (with entry_date as fallback); for incoming matches we use the
    // journal's entry_date directly. Other method values (e.g. 'manual')
    // intentionally allow operator override.
    if (method === "suggested") {
      const stmtDate = new Date(stmt.transaction_date).getTime();
      const jeDateRow = await client.query(
        `SELECT COALESCE(vp.payment_date, je.entry_date) AS d
           FROM fin_journal_entries je
           LEFT JOIN fin_vendor_payments vp ON vp.journal_entry_id = je.id
          WHERE je.id = $1
          LIMIT 1`,
        [journalEntryId],
      );
      const jeDate = new Date(jeDateRow.rows[0]?.d).getTime();
      const daysApart = Number.isFinite(stmtDate) && Number.isFinite(jeDate)
        ? Math.abs(Math.round((stmtDate - jeDate) / 86400000))
        : 9999;
      if (daysApart > 7) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: `Suggested match rejected: dates are ${daysApart} days apart (limit 7)` });
      }
    }

    // Make sure no other statement row has already taken this journal.
    const dupe = await client.query(
      `SELECT id FROM fin_bank_statements WHERE matched_journal_entry_id = $1`,
      [journalEntryId],
    );
    if (dupe.rows.length > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Journal entry is already linked to another bank statement row" });
    }

    const updated = await client.query(
      `UPDATE fin_bank_statements
          SET matched_journal_entry_id = $1,
              matched_at = NOW(),
              matched_by = $2,
              match_method = $3,
              match_status = 'matched'
        WHERE id = $4
        RETURNING *`,
      [journalEntryId, userId, method, statementId],
    );

    await client.query("COMMIT");

    await logAuditTrail(req, {
      entityType: "bank_statement",
      entityId: statementId,
      action: "match",
      changeReason: `Bank statement #${statementId} matched to journal #${journalEntryId} (${direction}, ${method})`,
      metadata: {
        journal_entry_id: journalEntryId,
        method,
        direction,
        bank_account_id: stmt.bank_account_id,
        amount: direction === "outgoing" ? stmt.debit_amount : stmt.credit_amount,
      },
    }).catch(() => {});

    return res.json(updated.rows[0]);
  } catch (e: any) {
    try { await client.query("ROLLBACK"); } catch {}
    return res.status(500).json({ error: e.message });
  } finally {
    return client.release();
  }
});

// Undo a previously confirmed match — useful if a user clicks the wrong
// suggestion. Leaves the journal entry intact and just clears the link.
router.post("/finance/bank-recon/unmatch", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  const client = await pool.connect();
  try {
    const { orgId } = getUser(req);
    const statementId = parseInt(String(req.body?.statement_id ?? ""));
    if (!Number.isFinite(statementId)) return res.status(400).json({ error: "statement_id required" });

    await client.query("BEGIN");
    const stmtRes = await client.query(
      `SELECT bs.*, am.org_id AS account_org_id, am.branch_id AS account_branch_id
         FROM fin_bank_statements bs
         JOIN fin_account_master am ON am.id = bs.bank_account_id
        WHERE bs.id = $1
        FOR UPDATE`,
      [statementId],
    );
    if (stmtRes.rows.length === 0) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Bank statement row not found" }); }
    const stmt = stmtRes.rows[0];
    if (Number(stmt.account_org_id) !== Number(orgId)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Forbidden: bank statement belongs to another organisation" });
    }
    if (!isBranchAllowed(resolveRequestBranchScope(req), stmt.account_branch_id)) {
      await client.query("ROLLBACK");
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }
    if (!stmt.matched_journal_entry_id) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Bank statement row is not matched" });
    }

    const prevJe = stmt.matched_journal_entry_id;
    const updated = await client.query(
      `UPDATE fin_bank_statements
          SET matched_journal_entry_id = NULL,
              matched_at = NULL,
              matched_by = NULL,
              match_method = NULL,
              match_status = 'unmatched'
        WHERE id = $1
        RETURNING *`,
      [statementId],
    );

    await client.query("COMMIT");

    await logAuditTrail(req, {
      entityType: "bank_statement",
      entityId: statementId,
      action: "unmatch",
      changeReason: `Bank statement #${statementId} unlinked from journal #${prevJe}`,
      metadata: { previous_journal_entry_id: prevJe, bank_account_id: stmt.bank_account_id },
    }).catch(() => {});

    return res.json(updated.rows[0]);
  } catch (e: any) {
    try { await client.query("ROLLBACK"); } catch {}
    return res.status(500).json({ error: e.message });
  } finally {
    return client.release();
  }
});

// Task #773 / #850: the effective auto-match configuration for a bank
// account. `enabled` is the original on/off toggle; the tolerance knobs
// (Task #850) let finance staff loosen the otherwise-strict rule per
// account. The strict defaults (window 0 = same day, tolerance 0 = exact
// amount, require_utr false = accept UTR or cheque) reproduce the Task #773
// behaviour when nothing has been configured.
type AutoMatchConfig = {
  enabled: boolean;
  dateWindowDays: number;
  amountTolerance: number;
  requireUtr: boolean;
};

const STRICT_AUTO_MATCH: AutoMatchConfig = {
  enabled: true,
  dateWindowDays: 0,
  amountTolerance: 0,
  requireUtr: false,
};

function autoMatchConfigFromRow(row: any): AutoMatchConfig {
  return {
    enabled: Boolean(row.auto_match_enabled),
    dateWindowDays: Math.max(0, Number(row.date_window_days ?? 0) || 0),
    amountTolerance: Math.max(0, Number(row.amount_tolerance ?? 0) || 0),
    requireUtr: Boolean(row.require_utr),
  };
}

// Returns the effective auto-match config for a bank account, preferring a
// per-account override over the org-wide default and falling back to the
// strict defaults when nothing has been configured. Splitting this out keeps
// the upload handler honest and lets the GET /settings endpoint surface what
// would happen without re-deriving the rule client-side.
async function getAutoMatchConfig(orgId: number, bankAccountId: number): Promise<AutoMatchConfig> {
  const r = await pool.query(
    `SELECT bank_account_id, auto_match_enabled, date_window_days, amount_tolerance, require_utr
       FROM fin_bank_recon_settings
      WHERE org_id = $1 AND (bank_account_id = $2 OR bank_account_id IS NULL)`,
    [orgId, bankAccountId],
  );
  if (r.rows.length === 0) return { ...STRICT_AUTO_MATCH };
  // Prefer the per-account override when both rows exist.
  const account = r.rows.find((row: any) => Number(row.bank_account_id) === Number(bankAccountId));
  if (account) return autoMatchConfigFromRow(account);
  const orgDefault = r.rows.find((row: any) => row.bank_account_id === null);
  return orgDefault ? autoMatchConfigFromRow(orgDefault) : { ...STRICT_AUTO_MATCH };
}

// Task #773: walks the just-inserted statement rows and links any pair that
// scores high-confidence against an unmatched vendor-payment journal in the
// same bank account. The rule mirrors /suggestions but is intentionally
// stricter: exact amount + same transaction date + UTR or cheque hit. Each
// candidate journal can only be claimed by one statement row in this batch
// (we track `usedJournals`) and the UPDATE is guarded by both the partial
// unique index `uq_fin_bank_statements_matched_je` and a `WHERE
// matched_journal_entry_id IS NULL` clause so concurrent uploads cannot
// double-link a journal entry.
async function autoMatchInsertedStatements(
  client: any,
  req: any,
  orgId: number,
  bankAccountId: number,
  statementIds: number[],
  userId: number,
  config: AutoMatchConfig = STRICT_AUTO_MATCH,
): Promise<{ pairs: Array<{ statement_id: number; journal_entry_id: number; amount: number }> }> {
  if (statementIds.length === 0) return { pairs: [] };

  // Pull the freshly inserted debit-side rows that are still unmatched.
  // Credits aren't auto-matched because vendor payments hit the bank as a
  // debit on the bank statement (money leaving the bank).
  const stmts = await client.query(
    `SELECT id, transaction_date, description, cheque_number, debit_amount
       FROM fin_bank_statements
      WHERE id = ANY($1::int[])
        AND bank_account_id = $2
        AND matched_journal_entry_id IS NULL
        AND COALESCE(match_status, 'unmatched') <> 'matched'
        AND COALESCE(debit_amount, 0) > 0
      ORDER BY transaction_date, id`,
    [statementIds, bankAccountId],
  );
  if (stmts.rows.length === 0) return { pairs: [] };

  // Apply the same branch-scope gate that /bank-recon/suggestions and
  // /unmatched-payments use, so a branch-restricted user can never auto-link
  // a journal entry that belongs to a branch outside their scope. The base
  // query uses positional params $1 (orgId) and $2 (bankAccountId); the
  // branch-clause helper appends $3+ as needed.
  const payParams: any[] = [orgId, bankAccountId];
  const payIdx = { i: payParams.length + 1 };
  const payQ0 = `SELECT
        je.id            AS journal_entry_id,
        je.entry_date,
        vp.payment_date,
        vp.utr_number,
        vp.cheque_number,
        SUM(jl.credit_amount) AS bank_credit_amount
       FROM fin_journal_entries je
       JOIN fin_journal_lines  jl ON jl.journal_entry_id = je.id
                                  AND jl.account_id = $2
                                  AND COALESCE(jl.credit_amount,0) > 0
       JOIN fin_vendor_payments vp ON vp.journal_entry_id = je.id
      WHERE je.org_id = $1
        AND je.status = 'posted'
        AND je.source_module = 'vendor_payment'
        AND NOT EXISTS (
          SELECT 1 FROM fin_bank_statements bs WHERE bs.matched_journal_entry_id = je.id
        )`;
  const payQ = appendBranchClause(req, payQ0, payParams, "je.branch_id", payIdx)
    + ` GROUP BY je.id, je.entry_date, vp.payment_date, vp.utr_number, vp.cheque_number`;
  const payments = await client.query(payQ, payParams);

  const norm = (s: any) => String(s ?? "").trim().toUpperCase().replace(/\s+/g, "");
  // Task #850: the date gate is now a configurable +/- window rather than a
  // hard "same calendar day". A window of 0 reproduces the original rule.
  const withinDateWindow = (a: any, b: any, windowDays: number) => {
    const da = new Date(a).getTime();
    const db = new Date(b).getTime();
    if (!Number.isFinite(da) || !Number.isFinite(db)) return false;
    return Math.abs(Math.round((da - db) / 86400000)) <= Math.max(0, windowDays);
  };
  // Float-comparison epsilon kept below any sane rupee tolerance so that a
  // tolerance of 0 still means "exact to the paisa".
  const AMOUNT_EPS = 0.005;

  const usedJournals = new Set<number>();
  const pairs: Array<{ statement_id: number; journal_entry_id: number; amount: number }> = [];

  for (const stmt of stmts.rows) {
    const stmtAmt = Number(stmt.debit_amount || 0);
    const stmtRef = norm(stmt.description) + " " + norm(stmt.cheque_number);
    let chosen: any = null;
    for (const p of payments.rows) {
      if (usedJournals.has(Number(p.journal_entry_id))) continue;
      const payAmt = Number(p.bank_credit_amount || 0);
      if (Math.abs(stmtAmt - payAmt) > config.amountTolerance + AMOUNT_EPS) continue;
      const payDate = p.payment_date || p.entry_date;
      if (!withinDateWindow(stmt.transaction_date, payDate, config.dateWindowDays)) continue;
      const utr = norm(p.utr_number);
      const chq = norm(p.cheque_number);
      const utrHit = utr.length > 0 && stmtRef.includes(utr);
      const chqHit = chq.length > 0 && stmtRef.includes(chq);
      // require_utr drops the cheque-only fallback: only a UTR hit qualifies.
      if (config.requireUtr) {
        if (!utrHit) continue;
      } else if (!utrHit && !chqHit) {
        continue;
      }
      chosen = p;
      break;
    }
    if (!chosen) continue;

    // Re-check no other row has claimed this journal in another concurrent
    // upload before we attempt the UPDATE.
    const dupe = await client.query(
      `SELECT 1 FROM fin_bank_statements WHERE matched_journal_entry_id = $1`,
      [chosen.journal_entry_id],
    );
    if (dupe.rows.length > 0) continue;

    const upd = await client.query(
      `UPDATE fin_bank_statements
          SET matched_journal_entry_id = $1,
              matched_at = NOW(),
              matched_by = $2,
              match_method = 'auto',
              match_status = 'matched'
        WHERE id = $3
          AND matched_journal_entry_id IS NULL
        RETURNING id`,
      [chosen.journal_entry_id, userId, stmt.id],
    );
    if (upd.rows.length === 0) continue;

    usedJournals.add(Number(chosen.journal_entry_id));
    pairs.push({
      statement_id: Number(stmt.id),
      journal_entry_id: Number(chosen.journal_entry_id),
      amount: stmtAmt,
    });
  }

  // Audit each auto-link AFTER the loop so a slow logger never holds the
  // statement-insert transaction open. logAuditTrail uses its own pool
  // connection so this is safe to fire-and-forget.
  for (const pair of pairs) {
    logAuditTrail(req, {
      entityType: "bank_statement",
      entityId: pair.statement_id,
      action: "match",
      changeReason: `Bank statement #${pair.statement_id} auto-matched to journal #${pair.journal_entry_id} on upload`,
      metadata: {
        journal_entry_id: pair.journal_entry_id,
        method: "auto",
        bank_account_id: bankAccountId,
        amount: pair.amount,
      },
    }).catch(() => {});
  }

  return { pairs };
}

router.post("/finance/bank-recon/statement", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  const client = await pool.connect();
  try {
    const { orgId, userId } = getUser(req);
    const bankAccountId = parseInt(String(req.body?.bank_account_id ?? ""));
    const transactions: any[] = Array.isArray(req.body?.transactions) ? req.body.transactions : [];
    if (!Number.isFinite(bankAccountId)) {
      return res.status(400).json({ error: "bank_account_id required" });
    }
    if (transactions.length === 0) {
      return res.status(400).json({ error: "No transactions" });
    }

    // Validate the bank account belongs to the caller's org and falls in
    // their branch scope. Without this check a privileged caller could
    // upload statement rows against another org's bank account, which would
    // then become eligible for auto-matching against that org's journals.
    const acct = await pool.query(
      `SELECT id, branch_id FROM fin_account_master WHERE id = $1 AND org_id = $2`,
      [bankAccountId, orgId],
    );
    if (acct.rows.length === 0) {
      return res.status(404).json({ error: "Bank account not found" });
    }
    if (!isBranchAllowed(resolveRequestBranchScope(req), acct.rows[0].branch_id)) {
      return res.status(403).json({ error: "Forbidden: out of branch scope" });
    }

    const autoMatchConfig = await getAutoMatchConfig(orgId, bankAccountId);
    const autoMatchEnabled = autoMatchConfig.enabled;

    await client.query("BEGIN");
    const insertedIds: number[] = [];
    for (const t of transactions) {
      const r = await client.query(
        `INSERT INTO fin_bank_statements (bank_account_id, transaction_date, description, cheque_number, debit_amount, credit_amount, balance, uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [bankAccountId, t.transaction_date, t.description, t.cheque_number, t.debit_amount || 0, t.credit_amount || 0, t.balance || 0, userId],
      );
      insertedIds.push(Number(r.rows[0].id));
    }

    let autoMatched = 0;
    if (autoMatchEnabled) {
      const result = await autoMatchInsertedStatements(client, req, orgId, bankAccountId, insertedIds, userId, autoMatchConfig);
      autoMatched = result.pairs.length;
    }
    await client.query("COMMIT");

    const inserted = insertedIds.length;
    // "needs review" = the freshly inserted debit rows we did NOT auto-match.
    // Credits / non-debit rows aren't candidates for vendor-payment matching
    // and shouldn't inflate the review queue, so we count from the same pool
    // the auto-matcher considered.
    const debitsRes = await pool.query(
      `SELECT COUNT(*)::int AS c FROM fin_bank_statements
        WHERE id = ANY($1::int[]) AND COALESCE(debit_amount,0) > 0`,
      [insertedIds],
    );
    const debitCount = debitsRes.rows[0]?.c ?? 0;
    const needsReview = Math.max(0, debitCount - autoMatched);

    return res.json({
      inserted,
      auto_matched: autoMatched,
      needs_review: needsReview,
      auto_match_enabled: autoMatchEnabled,
    });
  } catch (e: any) {
    try { await client.query("ROLLBACK"); } catch {}
    return res.status(500).json({ error: e.message });
  } finally {
    return client.release();
  }
});

// Task #773: read the auto-match configuration for the caller's org so the
// UI can render a settings panel showing the org default plus any
// per-account overrides. The org default is synthesised as `enabled=true`
// when no row exists, mirroring `getAutoMatchEnabled`.
router.get("/finance/bank-recon/settings", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const r = await pool.query(
      `SELECT bank_account_id, auto_match_enabled, date_window_days, amount_tolerance, require_utr, updated_at, updated_by
         FROM fin_bank_recon_settings
        WHERE org_id = $1
        ORDER BY bank_account_id NULLS FIRST`,
      [orgId],
    );
    const orgDefaultRow = r.rows.find((row: any) => row.bank_account_id === null);
    const overrides = r.rows.filter((row: any) => row.bank_account_id !== null);
    res.json({
      // Task #850: expose the strict defaults so the UI can render sensible
      // values even before anything has been configured.
      defaults: { ...STRICT_AUTO_MATCH },
      org_default: {
        auto_match_enabled: orgDefaultRow ? Boolean(orgDefaultRow.auto_match_enabled) : STRICT_AUTO_MATCH.enabled,
        date_window_days: orgDefaultRow ? Number(orgDefaultRow.date_window_days) : STRICT_AUTO_MATCH.dateWindowDays,
        amount_tolerance: orgDefaultRow ? Number(orgDefaultRow.amount_tolerance) : STRICT_AUTO_MATCH.amountTolerance,
        require_utr: orgDefaultRow ? Boolean(orgDefaultRow.require_utr) : STRICT_AUTO_MATCH.requireUtr,
        is_explicit: Boolean(orgDefaultRow),
        updated_at: orgDefaultRow?.updated_at ?? null,
      },
      account_overrides: overrides.map((row: any) => ({
        bank_account_id: Number(row.bank_account_id),
        auto_match_enabled: Boolean(row.auto_match_enabled),
        date_window_days: Number(row.date_window_days),
        amount_tolerance: Number(row.amount_tolerance),
        require_utr: Boolean(row.require_utr),
        updated_at: row.updated_at,
      })),
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Task #773: upsert one auto-match config row. `bank_account_id` may be
// null/omitted to update the org-wide default. The 'edit' permission gate
// matches other finance config endpoints (e.g. /finance/match-tolerances).
router.put("/finance/bank-recon/settings", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  try {
    const { orgId, userId } = getUser(req);
    const rawAccount = req.body?.bank_account_id;
    const enabled = Boolean(req.body?.auto_match_enabled);
    let bankAccountId: number | null = null;
    if (rawAccount !== null && rawAccount !== undefined && rawAccount !== "") {
      const parsed = parseInt(String(rawAccount));
      if (!Number.isFinite(parsed)) return res.status(400).json({ error: "bank_account_id must be an integer or null" });
      const acct = await pool.query(
        `SELECT id, branch_id FROM fin_account_master WHERE id = $1 AND org_id = $2`,
        [parsed, orgId],
      );
      if (acct.rows.length === 0) return res.status(404).json({ error: "Bank account not found" });
      if (!isBranchAllowed(resolveRequestBranchScope(req), acct.rows[0].branch_id)) {
        return res.status(403).json({ error: "Forbidden: out of branch scope" });
      }
      bankAccountId = parsed;
    }

    // Task #850: tolerance knobs. Each is optional in the request — when a
    // field is omitted we preserve the existing row value (so a toggle-only
    // PUT never silently resets tolerances), falling back to the strict
    // default when no row exists yet. Bounds keep the values sane: a 0-30 day
    // window, a non-negative amount tolerance capped to avoid runaway matches.
    const existing = await pool.query(
      bankAccountId === null
        ? `SELECT date_window_days, amount_tolerance, require_utr FROM fin_bank_recon_settings WHERE org_id = $1 AND bank_account_id IS NULL`
        : `SELECT date_window_days, amount_tolerance, require_utr FROM fin_bank_recon_settings WHERE org_id = $1 AND bank_account_id = $2`,
      bankAccountId === null ? [orgId] : [orgId, bankAccountId],
    );
    const prior = existing.rows[0];

    const resolveNumber = (
      raw: any,
      fallback: number,
      min: number,
      max: number,
      mustBeInt: boolean,
    ): number | null => {
      if (raw === undefined) return fallback;
      const n = Number(raw);
      if (!Number.isFinite(n)) return null;
      if (mustBeInt && !Number.isInteger(n)) return null;
      if (n < min || n > max) return null;
      return n;
    };

    const dateWindowInt = resolveNumber(
      req.body?.date_window_days,
      prior ? Number(prior.date_window_days) : STRICT_AUTO_MATCH.dateWindowDays,
      0, 30, true,
    );
    if (dateWindowInt === null) return res.status(400).json({ error: "date_window_days must be an integer between 0 and 30" });

    const amountTolerance = resolveNumber(
      req.body?.amount_tolerance,
      prior ? Number(prior.amount_tolerance) : STRICT_AUTO_MATCH.amountTolerance,
      0, 100000, false,
    );
    if (amountTolerance === null) return res.status(400).json({ error: "amount_tolerance must be a number between 0 and 100000" });

    // Parse require_utr as a strict boolean rather than truthy-coercing, so a
    // string body value like "false" from a third-party client isn't read as
    // true. Accept real booleans and the canonical string forms.
    const rawRequireUtr = req.body?.require_utr;
    let requireUtr: boolean;
    if (rawRequireUtr === undefined) {
      requireUtr = prior ? Boolean(prior.require_utr) : STRICT_AUTO_MATCH.requireUtr;
    } else if (typeof rawRequireUtr === "boolean") {
      requireUtr = rawRequireUtr;
    } else if (rawRequireUtr === "true" || rawRequireUtr === "false") {
      requireUtr = rawRequireUtr === "true";
    } else {
      return res.status(400).json({ error: "require_utr must be a boolean" });
    }

    // Two upsert paths because the partial unique indexes can't both be
    // referenced by a single ON CONFLICT clause: bank_account_id NULL uses
    // `uq_fin_bank_recon_settings_org_default`, the rest use
    // `uq_fin_bank_recon_settings_account`.
    if (bankAccountId === null) {
      await pool.query(
        `INSERT INTO fin_bank_recon_settings (org_id, bank_account_id, auto_match_enabled, date_window_days, amount_tolerance, require_utr, updated_by)
         VALUES ($1, NULL, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id) WHERE bank_account_id IS NULL
         DO UPDATE SET auto_match_enabled = EXCLUDED.auto_match_enabled,
                       date_window_days = EXCLUDED.date_window_days,
                       amount_tolerance = EXCLUDED.amount_tolerance,
                       require_utr = EXCLUDED.require_utr,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = NOW()`,
        [orgId, enabled, dateWindowInt, amountTolerance, requireUtr, userId],
      );
    } else {
      await pool.query(
        `INSERT INTO fin_bank_recon_settings (org_id, bank_account_id, auto_match_enabled, date_window_days, amount_tolerance, require_utr, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (org_id, bank_account_id) WHERE bank_account_id IS NOT NULL
         DO UPDATE SET auto_match_enabled = EXCLUDED.auto_match_enabled,
                       date_window_days = EXCLUDED.date_window_days,
                       amount_tolerance = EXCLUDED.amount_tolerance,
                       require_utr = EXCLUDED.require_utr,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = NOW()`,
        [orgId, bankAccountId, enabled, dateWindowInt, amountTolerance, requireUtr, userId],
      );
    }

    await logAuditTrail(req, {
      entityType: "bank_recon_settings",
      entityId: bankAccountId ?? 0,
      action: "update",
      changeReason: bankAccountId === null
        ? `Org-default bank-recon auto-match set to ${enabled} (window ${dateWindowInt}d, tolerance ${amountTolerance}, require UTR ${requireUtr})`
        : `Bank account #${bankAccountId} auto-match set to ${enabled} (window ${dateWindowInt}d, tolerance ${amountTolerance}, require UTR ${requireUtr})`,
      metadata: {
        auto_match_enabled: enabled,
        bank_account_id: bankAccountId,
        date_window_days: dateWindowInt,
        amount_tolerance: amountTolerance,
        require_utr: requireUtr,
      },
    }).catch(() => {});

    return res.json({
      org_id: orgId,
      bank_account_id: bankAccountId,
      auto_match_enabled: enabled,
      date_window_days: dateWindowInt,
      amount_tolerance: amountTolerance,
      require_utr: requireUtr,
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/finance/bank-recon/complete", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, userId } = getUser(req);
    const { bank_account_id, reconciliation_date, bank_closing_balance, system_closing_balance, notes } = req.body;
    const diff = (bank_closing_balance || 0) - (system_closing_balance || 0);
    const result = await pool.query(
      `INSERT INTO fin_bank_reconciliations (org_id, bank_account_id, reconciliation_date, bank_closing_balance, system_closing_balance, difference, status, completed_by, completed_at, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'completed',$7,NOW(),$8,$7) RETURNING *`,
      [orgId, bank_account_id, reconciliation_date, bank_closing_balance, system_closing_balance, diff, userId, notes]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// CORPORATE MANAGEMENT
// ═══════════════════════════════════════════════════════

router.get("/finance/corporate", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT * FROM fin_corporate_master WHERE org_id = $1 AND deleted_at IS NULL ORDER BY company_name`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/corporate", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { orgId, userId } = getUser(req);
    const b = req.body;
    const code = b.company_code || `CORP${Date.now().toString(36).toUpperCase()}`;
    const result = await pool.query(
      `INSERT INTO fin_corporate_master (org_id, company_name, company_code, gstin, pan, hr_contact_name, hr_contact_email, hr_contact_phone, accounts_email, billing_address, credit_limit, credit_days, discount_percent, covered_services, employee_count, contract_start, contract_end, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [orgId, b.company_name, code, b.gstin, b.pan, b.hr_contact_name, b.hr_contact_email, b.hr_contact_phone, b.accounts_email, b.billing_address, b.credit_limit || 0, b.credit_days || 30, b.discount_percent || 0, JSON.stringify(b.covered_services || []), b.employee_count || 0, b.contract_start, b.contract_end, userId]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.put("/finance/corporate/:id", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  try {
    const { userId } = getUser(req);
    const b = req.body;
    const result = await pool.query(
      `UPDATE fin_corporate_master SET company_name=COALESCE($1,company_name), gstin=COALESCE($2,gstin), pan=COALESCE($3,pan), hr_contact_name=COALESCE($4,hr_contact_name), hr_contact_email=COALESCE($5,hr_contact_email), hr_contact_phone=COALESCE($6,hr_contact_phone), accounts_email=COALESCE($7,accounts_email), billing_address=COALESCE($8,billing_address), credit_limit=COALESCE($9,credit_limit), credit_days=COALESCE($10,credit_days), discount_percent=COALESCE($11,discount_percent), is_active=COALESCE($12,is_active), updated_by=$13, updated_at=NOW() WHERE id=$14 RETURNING *`,
      [b.company_name, b.gstin, b.pan, b.hr_contact_name, b.hr_contact_email, b.hr_contact_phone, b.accounts_email, b.billing_address, b.credit_limit, b.credit_days, b.discount_percent, b.is_active, userId, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/corporate/outstanding", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT c.id, c.company_name, c.company_code, c.credit_limit,
              COALESCE(SUM(ci.amount_outstanding),0) AS total_outstanding,
              COUNT(ci.id) AS invoice_count
       FROM fin_corporate_master c
       LEFT JOIN fin_corporate_invoices ci ON ci.corporate_id = c.id AND ci.amount_outstanding > 0
       WHERE c.org_id = $1 AND c.deleted_at IS NULL AND c.is_active = true
       GROUP BY c.id ORDER BY total_outstanding DESC`,
      [orgId]
    );
    res.json(result.rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// FINANCE DASHBOARD
// ═══════════════════════════════════════════════════════

router.get("/finance/dashboard", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

    let todayRevenue = 0, yesterdayRevenue = 0, todayCollection = 0, totalOutstanding = 0, cashPosition = 0;
    let tpaPending = 0, corporateDue = 0, billsToday = 0;

    try {
      const trRes = await pool.query(`SELECT COALESCE(SUM(total_amount),0) AS total FROM patient_bills WHERE created_at::date = $1 AND status != 'cancelled'`, [today]);
      todayRevenue = parseFloat(trRes.rows[0].total);
      const yrRes = await pool.query(`SELECT COALESCE(SUM(total_amount),0) AS total FROM patient_bills WHERE created_at::date = $1 AND status != 'cancelled'`, [yesterday]);
      yesterdayRevenue = parseFloat(yrRes.rows[0].total);
      const tcRes = await pool.query(`SELECT COALESCE(SUM(amount),0) AS total FROM payment_receipts WHERE payment_date::date = $1 AND status != 'cancelled'`, [today]);
      todayCollection = parseFloat(tcRes.rows[0].total);
      const osRes = await pool.query(`SELECT COALESCE(SUM(total_amount - COALESCE(paid_amount,0)),0) AS total FROM patient_bills WHERE payment_status IN ('pending','partially_paid')`);
      totalOutstanding = parseFloat(osRes.rows[0].total);
      const btRes = await pool.query(`SELECT COUNT(*) FROM patient_bills WHERE created_at::date = $1`, [today]);
      billsToday = parseInt(btRes.rows[0].count);
    } catch (e) {}

    try {
      const { orgId } = getUser(req);
      const cpRes = await pool.query(`SELECT COALESCE(SUM(current_balance),0) AS total FROM fin_account_master WHERE org_id = $1 AND (account_subtype = 'cash' OR account_subtype = 'bank') AND is_posting_account = true`, [orgId]);
      cashPosition = parseFloat(cpRes.rows[0].total);
    } catch (e) {}

    const revenueChange = yesterdayRevenue > 0 ? ((todayRevenue - yesterdayRevenue) / yesterdayRevenue * 100) : 0;
    const collectionRate = todayRevenue > 0 ? (todayCollection / todayRevenue * 100) : 0;

    res.json({
      today_revenue: todayRevenue,
      yesterday_revenue: yesterdayRevenue,
      revenue_change_pct: Math.round(revenueChange * 10) / 10,
      today_collection: todayCollection,
      collection_rate: Math.round(collectionRate * 10) / 10,
      total_outstanding: totalOutstanding,
      cash_position: cashPosition,
      tpa_pending: tpaPending,
      corporate_due: corporateDue,
      bills_today: billsToday,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


// ═══════════════════════════════════════════════════════
// AI FINANCE ENDPOINTS
// ═══════════════════════════════════════════════════════

router.post("/finance/ai/revenue-forecast", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const last30 = await pool.query(
      `SELECT created_at::date AS day, COALESCE(SUM(total_amount),0) AS revenue
       FROM patient_bills WHERE created_at >= CURRENT_DATE - INTERVAL '30 days' AND status != 'cancelled'
       GROUP BY created_at::date ORDER BY day`
    );
    const avgDaily = last30.rows.length > 0 ? last30.rows.reduce((s: number, r: any) => s + parseFloat(r.revenue), 0) / last30.rows.length : 0;
    const forecast30 = avgDaily * 30;
    const variance = avgDaily * 0.15;

    res.json({
      daily_revenue_trend: last30.rows,
      avg_daily_revenue: Math.round(avgDaily),
      forecast_30_days: Math.round(forecast30),
      forecast_range: { lower: Math.round(forecast30 - variance * 30), upper: Math.round(forecast30 + variance * 30) },
      confidence: 0.85,
      insights: avgDaily > 0 ? [
        `Average daily revenue: Rs. ${Math.round(avgDaily).toLocaleString('en-IN')}`,
        `30-day forecast: Rs. ${Math.round(forecast30).toLocaleString('en-IN')}`,
        `Range: Rs. ${Math.round(forecast30 - variance * 30).toLocaleString('en-IN')} - Rs. ${Math.round(forecast30 + variance * 30).toLocaleString('en-IN')}`,
      ] : ['Insufficient data for forecasting. At least 7 days of billing data required.'],
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/finance/ai/bill-anomaly", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  try {
    const { bill_id } = req.body;
    if (!bill_id) return res.status(400).json({ error: "bill_id required" });
    const bill = await pool.query(`SELECT * FROM patient_bills WHERE id = $1`, [bill_id]);
    if (bill.rows.length === 0) return res.status(404).json({ error: "Bill not found" });
    const b = bill.rows[0];

    const avgRes = await pool.query(`SELECT AVG(total_amount) AS avg_amount, STDDEV(total_amount) AS stddev FROM patient_bills WHERE status != 'cancelled'`);
    const avg = parseFloat(avgRes.rows[0].avg_amount || 0);
    const stddev = parseFloat(avgRes.rows[0].stddev || 0);
    const billAmount = parseFloat(b.total_amount);
    const zScore = stddev > 0 ? (billAmount - avg) / stddev : 0;
    const isAnomaly = Math.abs(zScore) > 2;

    return res.json({
      bill_id,
      bill_amount: billAmount,
      average_amount: Math.round(avg),
      z_score: Math.round(zScore * 100) / 100,
      is_anomaly: isAnomaly,
      severity: isAnomaly ? (Math.abs(zScore) > 3 ? 'high' : 'medium') : 'none',
      message: isAnomaly
        ? `Bill amount Rs. ${billAmount.toLocaleString('en-IN')} is ${Math.round(Math.abs(zScore))}x standard deviations from average (Rs. ${Math.round(avg).toLocaleString('en-IN')}). Flagged for review.`
        : 'Bill amount is within normal range.',
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/finance/ai/ar-risk", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT p.first_name || ' ' || p.last_name AS patient_name, pb.bill_number, pb.total_amount,
              COALESCE(pb.paid_amount, 0) AS paid, (pb.total_amount - COALESCE(pb.paid_amount,0)) AS outstanding,
              CURRENT_DATE - pb.created_at::date AS days_old
       FROM patient_bills pb
       LEFT JOIN patients p ON p.id = pb.patient_id
       WHERE pb.payment_status IN ('pending','partially_paid') AND (pb.total_amount - COALESCE(pb.paid_amount,0)) > 0
       ORDER BY (pb.total_amount - COALESCE(pb.paid_amount,0)) DESC LIMIT 20`
    );

    const totalRisk = result.rows.reduce((s: number, r: any) => s + parseFloat(r.outstanding), 0);
    const highRisk = result.rows.filter((r: any) => r.days_old > 60);
    const insights = [
      `Total AR at risk: Rs. ${Math.round(totalRisk).toLocaleString('en-IN')}`,
      `${highRisk.length} bills outstanding > 60 days`,
      highRisk.length > 0 ? `Highest risk: ${highRisk[0]?.patient_name} - Rs. ${Math.round(parseFloat(highRisk[0]?.outstanding)).toLocaleString('en-IN')} (${highRisk[0]?.days_old} days)` : 'No high-risk accounts currently.',
    ];

    res.json({ high_risk_bills: result.rows, total_at_risk: totalRisk, insights });
  } catch (e: any) {
    res.json({ high_risk_bills: [], total_at_risk: 0, insights: ['Unable to compute AR risk analysis.'] });
  }
});

router.get("/finance/ai/cash-flow-forecast", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const cashRes = await pool.query(
      `SELECT COALESCE(SUM(current_balance),0) AS total FROM fin_account_master WHERE org_id = $1 AND (account_subtype = 'cash' OR account_subtype = 'bank') AND is_posting_account = true`,
      [orgId]
    );
    const currentCash = parseFloat(cashRes.rows[0].total);

    const avgDailyCollection = await pool.query(
      `SELECT COALESCE(AVG(daily_total),0) AS avg FROM (SELECT payment_date::date, SUM(amount) AS daily_total FROM payment_receipts WHERE payment_date >= CURRENT_DATE - INTERVAL '30 days' AND status != 'cancelled' GROUP BY payment_date::date) sub`
    );
    const avgInflow = parseFloat(avgDailyCollection.rows[0].avg || 0);

    const forecast: any[] = [];
    let balance = currentCash;
    for (let d = 0; d < 30; d++) {
      const date = new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
      const inflow = avgInflow;
      const outflow = avgInflow * 0.7;
      balance += inflow - outflow;
      forecast.push({ date, inflow: Math.round(inflow), outflow: Math.round(outflow), balance: Math.round(balance) });
    }

    const stressDays = forecast.filter(f => f.balance < 0);
    res.json({
      current_cash_position: currentCash,
      avg_daily_inflow: Math.round(avgInflow),
      forecast,
      stress_points: stressDays,
      insights: stressDays.length > 0
        ? [`Cash flow stress detected on ${stressDays.length} days in the next 30 days.`]
        : ['Cash flow appears healthy for the next 30 days.'],
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/ai/budget-advisory", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const result = await pool.query(
      `SELECT b.financial_year, a.account_name, d.name AS department_name,
              b.annual_budget, COALESCE(SUM(ba.actual_amount),0) AS total_actual,
              b.annual_budget - COALESCE(SUM(ba.actual_amount),0) AS remaining,
              CASE WHEN b.annual_budget > 0 THEN ROUND((COALESCE(SUM(ba.actual_amount),0) / b.annual_budget * 100)::numeric, 1) ELSE 0 END AS utilization_pct
       FROM fin_budgets b
       LEFT JOIN fin_budget_actuals ba ON ba.budget_id = b.id
       LEFT JOIN fin_account_master a ON a.id = b.account_id
       LEFT JOIN departments d ON d.id = b.department_id
       WHERE b.org_id = $1 AND b.status = 'approved'
       GROUP BY b.id, a.account_name, d.name ORDER BY utilization_pct DESC`,
      [orgId]
    );

    const overBudget = result.rows.filter((r: any) => parseFloat(r.utilization_pct) > 100);
    const insights = overBudget.length > 0
      ? overBudget.map((r: any) => `${r.account_name}${r.department_name ? ` (${r.department_name})` : ''}: ${r.utilization_pct}% utilized - ${parseFloat(r.utilization_pct) > 110 ? 'CRITICAL' : 'WARNING'}`)
      : ['All budgets within allocated limits.'];

    res.json({ budgets: result.rows, over_budget_count: overBudget.length, insights });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/finance/ai/cost-analysis", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { orgId } = getUser(req);
    const { from_date, to_date } = req.query;
    const fd = from_date || '2025-04-01';
    const td = to_date || new Date().toISOString().slice(0, 10);

    const expenses = await pool.query(
      `SELECT a.account_name, a.account_code,
              COALESCE(SUM(jl.debit_amount - jl.credit_amount), 0) AS amount
       FROM fin_account_master a
       JOIN fin_journal_lines jl ON jl.account_id = a.id
       JOIN fin_journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.entry_date BETWEEN $2 AND $3
       WHERE a.org_id = $1 AND a.account_type = 'expense' AND a.is_posting_account = true
       GROUP BY a.id HAVING SUM(jl.debit_amount - jl.credit_amount) > 0
       ORDER BY amount DESC`,
      [orgId, fd, td]
    );

    const totalExpense = expenses.rows.reduce((s: number, r: any) => s + parseFloat(r.amount), 0);
    const costBreakdown = expenses.rows.map((r: any) => ({
      ...r,
      percentage: totalExpense > 0 ? Math.round(parseFloat(r.amount) / totalExpense * 1000) / 10 : 0,
    }));

    res.json({ cost_breakdown: costBreakdown, total_expense: totalExpense });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


export default router;
