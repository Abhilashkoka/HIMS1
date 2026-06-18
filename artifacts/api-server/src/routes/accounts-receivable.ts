import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchScopeSql } from "../lib/branch-scope";

const router = Router();

router.use("/ar", requireAuth);

// Branch scoping note: tpa_master, tpa_receivables_ledger, tpa_monthly_reconciliation,
// corporate_accounts are org-wide TPA-management entities (no branch_id). Only
// claim_submissions has a branch_id, so aging buckets there are scoped per branch.

router.get("/ar/dashboard", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const [outstanding, thisMonth, aging, topTpas] = await Promise.all([
      db.execute(sql`
        SELECT
          COALESCE(sum(CASE WHEN transaction_type = 'claim_submitted' THEN amount ELSE 0 END), 0) as total_submitted,
          COALESCE(sum(CASE WHEN transaction_type = 'settlement_received' THEN amount ELSE 0 END), 0) as total_received,
          COALESCE(sum(CASE WHEN transaction_type = 'deduction' THEN amount ELSE 0 END), 0) as total_deductions,
          COALESCE(sum(CASE WHEN transaction_type = 'tds' THEN amount ELSE 0 END), 0) as total_tds,
          COALESCE(sum(CASE WHEN transaction_type = 'write_off' THEN amount ELSE 0 END), 0) as total_writeoffs
        FROM tpa_receivables_ledger
      `),
      db.execute(sql`
        SELECT
          COALESCE(sum(CASE WHEN transaction_type = 'claim_submitted' THEN amount ELSE 0 END), 0) as submitted,
          COALESCE(sum(CASE WHEN transaction_type = 'settlement_received' THEN amount ELSE 0 END), 0) as received
        FROM tpa_receivables_ledger
        WHERE transaction_date >= date_trunc('month', CURRENT_DATE)
      `),
      db.execute(sql`
        SELECT
          COALESCE(sum(amount) FILTER (WHERE transaction_date >= NOW() - INTERVAL '90 days' AND transaction_type = 'claim_submitted'), 0)
          - COALESCE(sum(amount) FILTER (WHERE transaction_date >= NOW() - INTERVAL '90 days' AND transaction_type IN ('settlement_received','deduction','tds','write_off')), 0)
          as within_90,
          COALESCE(sum(amount) FILTER (WHERE transaction_date < NOW() - INTERVAL '90 days' AND transaction_type = 'claim_submitted'), 0)
          - COALESCE(sum(amount) FILTER (WHERE transaction_date < NOW() - INTERVAL '90 days' AND transaction_type IN ('settlement_received','deduction','tds','write_off')), 0)
          as overdue_90
        FROM tpa_receivables_ledger
      `),
      db.execute(sql`
        SELECT t.id, t.tpa_name,
          COALESCE(sum(CASE WHEN l.transaction_type = 'claim_submitted' THEN l.amount ELSE 0 END), 0)
          - COALESCE(sum(CASE WHEN l.transaction_type IN ('settlement_received','deduction','tds','write_off') THEN l.amount ELSE 0 END), 0)
          as outstanding
        FROM tpa_master t
        LEFT JOIN tpa_receivables_ledger l ON l.tpa_id = t.id
        GROUP BY t.id, t.tpa_name
        HAVING COALESCE(sum(CASE WHEN l.transaction_type = 'claim_submitted' THEN l.amount ELSE 0 END), 0)
          - COALESCE(sum(CASE WHEN l.transaction_type IN ('settlement_received','deduction','tds','write_off') THEN l.amount ELSE 0 END), 0) > 0
        ORDER BY outstanding DESC LIMIT 10
      `),
    ]);
    const o = outstanding.rows[0] || {};
    const m = thisMonth.rows[0] || {};
    const a = aging.rows[0] || {};
    res.json({
      totalOutstanding: Number(o.total_submitted || 0) - Number(o.total_received || 0) - Number(o.total_deductions || 0) - Number(o.total_tds || 0) - Number(o.total_writeoffs || 0),
      totalSubmitted: Number(o.total_submitted || 0),
      totalReceived: Number(o.total_received || 0),
      totalDeductions: Number(o.total_deductions || 0),
      totalTds: Number(o.total_tds || 0),
      monthSubmitted: Number(m.submitted || 0),
      monthReceived: Number(m.received || 0),
      overdue90: Number(a.overdue_90 || 0),
      topTpas: topTpas.rows,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/ar/ledger", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, from_date, to_date } = req.query;
    let conditions = sql`1=1`;
    if (tpa_id) conditions = sql`${conditions} AND l.tpa_id = ${Number(tpa_id)}`;
    if (from_date) conditions = sql`${conditions} AND l.transaction_date >= ${String(from_date)}::date`;
    if (to_date) conditions = sql`${conditions} AND l.transaction_date <= ${String(to_date)}::date`;

    const result = await db.execute(sql`
      SELECT l.*, t.tpa_name
      FROM tpa_receivables_ledger l
      LEFT JOIN tpa_master t ON t.id = l.tpa_id
      WHERE ${conditions}
      ORDER BY l.transaction_date DESC, l.id DESC
      LIMIT 500
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/ar/ledger", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { tpaId, transactionType, amount, transactionDate, referenceNumber, narration, claimId, settlementId } = req.body;
    if (!tpaId || !transactionType || !amount) {
      return res.status(400).json({ error: "tpaId, transactionType, amount required" });
    }

    const lastBalance = await db.execute(sql`
      SELECT running_balance FROM tpa_receivables_ledger
      WHERE tpa_id = ${Number(tpaId)}
      ORDER BY id DESC LIMIT 1
    `);
    const prevBalance = Number(lastBalance.rows[0]?.running_balance || 0);
    const amt = Number(amount);
    const isDebit = transactionType === 'claim_submitted' || transactionType === 'dispute_credit';
    const newBalance = isDebit ? prevBalance + amt : prevBalance - amt;

    const result = await db.execute(sql`
      INSERT INTO tpa_receivables_ledger (tpa_id, transaction_type, claim_id, settlement_id, transaction_date, amount, running_balance, reference_number, narration, posted_by)
      VALUES (${Number(tpaId)}, ${transactionType}, ${claimId ? Number(claimId) : null}, ${settlementId ? Number(settlementId) : null},
        ${transactionDate || new Date().toISOString().slice(0,10)}, ${amt}, ${newBalance}, ${referenceNumber || null}, ${narration || null}, 1)
      RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/ar/aging", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  const csScope = branchScopeSql(resolveRequestBranchScope(req), "cs.branch_id") ?? sql`TRUE`;
  try {
    const result = await db.execute(sql`
      SELECT t.id as tpa_id, t.tpa_name,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '30 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_0_30,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '30 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_0_30,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_31_60,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_31_60,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_61_90,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_61_90,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_91_180,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_91_180,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at < NOW() - INTERVAL '180 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_above_180,
        count(*) FILTER (WHERE cs.created_at < NOW() - INTERVAL '180 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_above_180,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status NOT IN ('settled','rejected','closed')), 0) as total_outstanding
      FROM tpa_master t
      LEFT JOIN claim_submissions cs ON cs.tpa_id = t.id AND ${csScope}
      WHERE t.status = 'active'
      GROUP BY t.id, t.tpa_name
      ORDER BY total_outstanding DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Persist a point-in-time TPA aging rollup into tpa_aging_report_snapshots.
//
// Where this is called from in production: the "Save Snapshot" button on the
// Accounts Receivable → Aging Analysis tab (artifacts/hims AccountsReceivable
// AgingTab → POST /ar/aging/snapshot). It is a user-triggered archive action,
// NOT a scheduler/cron job, and the resulting rows are write-only history (no
// endpoint currently reads them back). If a nightly automated snapshot is ever
// wanted it should run as a service account / org_admin so it captures the full
// org-wide rollup (see branch-scope note below).
//
// Branch-scope behaviour (intentional): the snapshot mirrors what the caller
// can see in the live read endpoint (GET /ar/aging). A branch-scoped user
// snapshots only the aging of claim_submissions in their own branch(es); an
// org_admin / super_admin (scope === null → `TRUE`) captures the full org-wide
// rollup. tpa_aging_report_snapshots itself has no branch_id column, so a branch
// user's row reflects a partial (branch-only) view — acceptable today because
// the rows are archival and unread, but it means a true org-wide history should
// be generated by an admin/service account.
router.post("/ar/aging/snapshot", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    // The snapshot archive table is created lazily (idempotent) the same way
    // other reporting tables in this codebase are, so the endpoint works on a
    // fresh database without a separate migration step.
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS tpa_aging_report_snapshots (
        id SERIAL PRIMARY KEY,
        tpa_id INTEGER NOT NULL REFERENCES tpa_master(id),
        snapshot_date DATE NOT NULL DEFAULT CURRENT_DATE,
        bucket_0_30 NUMERIC(14,2) NOT NULL DEFAULT 0,
        count_0_30 INTEGER NOT NULL DEFAULT 0,
        bucket_31_60 NUMERIC(14,2) NOT NULL DEFAULT 0,
        count_31_60 INTEGER NOT NULL DEFAULT 0,
        bucket_61_90 NUMERIC(14,2) NOT NULL DEFAULT 0,
        count_61_90 INTEGER NOT NULL DEFAULT 0,
        bucket_91_180 NUMERIC(14,2) NOT NULL DEFAULT 0,
        count_91_180 INTEGER NOT NULL DEFAULT 0,
        bucket_above_180 NUMERIC(14,2) NOT NULL DEFAULT 0,
        count_above_180 INTEGER NOT NULL DEFAULT 0,
        total_outstanding NUMERIC(14,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const csScope = branchScopeSql(resolveRequestBranchScope(req), "cs.branch_id") ?? sql`TRUE`;
    const aging = await db.execute(sql`
      SELECT t.id as tpa_id,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '30 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_0_30,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '30 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_0_30,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_31_60,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_31_60,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_61_90,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_61_90,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_91_180,
        count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '180 days' AND cs.created_at < NOW() - INTERVAL '90 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_91_180,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.created_at < NOW() - INTERVAL '180 days' AND cs.status NOT IN ('settled','rejected','closed')), 0) as bucket_above_180,
        count(*) FILTER (WHERE cs.created_at < NOW() - INTERVAL '180 days' AND cs.status NOT IN ('settled','rejected','closed')) as count_above_180,
        COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status NOT IN ('settled','rejected','closed')), 0) as total_outstanding
      FROM tpa_master t
      LEFT JOIN claim_submissions cs ON cs.tpa_id = t.id AND ${csScope}
      WHERE t.status = 'active'
      GROUP BY t.id
    `);

    for (const row of aging.rows) {
      await db.execute(sql`
        INSERT INTO tpa_aging_report_snapshots (tpa_id, snapshot_date, bucket_0_30, count_0_30, bucket_31_60, count_31_60, bucket_61_90, count_61_90, bucket_91_180, count_91_180, bucket_above_180, count_above_180, total_outstanding)
        VALUES (${row.tpa_id}, CURRENT_DATE, ${row.bucket_0_30}, ${row.count_0_30}, ${row.bucket_31_60}, ${row.count_31_60}, ${row.bucket_61_90}, ${row.count_61_90}, ${row.bucket_91_180}, ${row.count_91_180}, ${row.bucket_above_180}, ${row.count_above_180}, ${row.total_outstanding})
      `);
    }
    res.json({ message: "Snapshot saved", count: aging.rows.length });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/ar/reconciliation", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, year } = req.query;
    let conditions = sql`1=1`;
    if (tpa_id) conditions = sql`${conditions} AND r.tpa_id = ${Number(tpa_id)}`;
    if (year) conditions = sql`${conditions} AND r.reconciliation_year = ${Number(year)}`;

    const result = await db.execute(sql`
      SELECT r.*, t.tpa_name
      FROM tpa_monthly_reconciliation r
      LEFT JOIN tpa_master t ON t.id = r.tpa_id
      WHERE ${conditions}
      ORDER BY r.reconciliation_year DESC, r.reconciliation_month DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/ar/reconciliation", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { tpaId, month, year } = req.body;
    if (!tpaId || !month || !year) {
      return res.status(400).json({ error: "tpaId, month, year required" });
    }

    const existing = await db.execute(sql`
      SELECT id FROM tpa_monthly_reconciliation WHERE tpa_id = ${Number(tpaId)} AND reconciliation_month = ${Number(month)} AND reconciliation_year = ${Number(year)}
    `);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: "Reconciliation already exists for this TPA/month" });
    }

    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDate = month === 12 ? `${Number(year) + 1}-01-01` : `${year}-${String(Number(month) + 1).padStart(2, '0')}-01`;

    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear = month === 1 ? Number(year) - 1 : Number(year);
    const prevRecon = await db.execute(sql`
      SELECT closing_balance FROM tpa_monthly_reconciliation
      WHERE tpa_id = ${Number(tpaId)} AND reconciliation_month = ${prevMonth} AND reconciliation_year = ${prevYear}
    `);
    const openingBalance = Number(prevRecon.rows[0]?.closing_balance || 0);

    const monthData = await db.execute(sql`
      SELECT
        COALESCE(sum(amount) FILTER (WHERE transaction_type = 'claim_submitted'), 0) as claims_amt,
        count(*) FILTER (WHERE transaction_type = 'claim_submitted') as claims_count,
        COALESCE(sum(amount) FILTER (WHERE transaction_type = 'settlement_received'), 0) as settlements_amt,
        count(*) FILTER (WHERE transaction_type = 'settlement_received') as settlements_count,
        COALESCE(sum(amount) FILTER (WHERE transaction_type = 'deduction'), 0) as deductions_amt,
        COALESCE(sum(amount) FILTER (WHERE transaction_type = 'tds'), 0) as tds_amt
      FROM tpa_receivables_ledger
      WHERE tpa_id = ${Number(tpaId)}
        AND transaction_date >= ${startDate}::date
        AND transaction_date < ${endDate}::date
    `);
    const d = monthData.rows[0] || {};
    const closingBalance = openingBalance + Number(d.claims_amt || 0) - Number(d.settlements_amt || 0) - Number(d.deductions_amt || 0) - Number(d.tds_amt || 0);

    const result = await db.execute(sql`
      INSERT INTO tpa_monthly_reconciliation (tpa_id, reconciliation_month, reconciliation_year, opening_balance, claims_submitted_amount, claims_submitted_count, settlements_received_amount, settlements_received_count, deductions_amount, tds_amount, closing_balance, status)
      VALUES (${Number(tpaId)}, ${Number(month)}, ${Number(year)}, ${openingBalance}, ${Number(d.claims_amt || 0)}, ${Number(d.claims_count || 0)}, ${Number(d.settlements_amt || 0)}, ${Number(d.settlements_count || 0)}, ${Number(d.deductions_amt || 0)}, ${Number(d.tds_amt || 0)}, ${closingBalance}, 'draft')
      RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.put("/ar/reconciliation/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { discrepancyAmount, discrepancyNotes, status } = req.body;
    const parts: any[] = [];
    if (discrepancyAmount !== undefined) parts.push(sql`discrepancy_amount = ${Number(discrepancyAmount)}`);
    if (discrepancyNotes !== undefined) parts.push(sql`discrepancy_notes = ${discrepancyNotes}`);
    if (status) {
      parts.push(sql`status = ${status}`);
      if (status === 'reconciled' || status === 'approved') {
        parts.push(sql`reconciled_by = 1`);
        parts.push(sql`reconciled_at = NOW()`);
      }
    }
    if (parts.length === 0) return res.status(400).json({ error: "No fields to update" });

    const setClauses = sql.join(parts, sql`, `);
    const result = await db.execute(sql`UPDATE tpa_monthly_reconciliation SET ${setClauses} WHERE id = ${Number(id)} RETURNING *`);
    if (!result.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/ar/tds-tracker", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { year } = req.query;
    const fy = Number(year || new Date().getFullYear());
    const result = await db.execute(sql`
      SELECT t.id as tpa_id, t.tpa_name,
        COALESCE(sum(l.amount) FILTER (WHERE l.transaction_date >= ${`${fy}-04-01`}::date AND l.transaction_date < ${`${fy}-07-01`}::date), 0) as q1_tds,
        COALESCE(sum(l.amount) FILTER (WHERE l.transaction_date >= ${`${fy}-07-01`}::date AND l.transaction_date < ${`${fy}-10-01`}::date), 0) as q2_tds,
        COALESCE(sum(l.amount) FILTER (WHERE l.transaction_date >= ${`${fy}-10-01`}::date AND l.transaction_date < ${`${fy + 1}-01-01`}::date), 0) as q3_tds,
        COALESCE(sum(l.amount) FILTER (WHERE l.transaction_date >= ${`${fy + 1}-01-01`}::date AND l.transaction_date < ${`${fy + 1}-04-01`}::date), 0) as q4_tds,
        COALESCE(sum(l.amount), 0) as total_tds
      FROM tpa_master t
      LEFT JOIN tpa_receivables_ledger l ON l.tpa_id = t.id AND l.transaction_type = 'tds'
        AND l.transaction_date >= ${`${fy}-04-01`}::date AND l.transaction_date < ${`${fy + 1}-04-01`}::date
      WHERE t.status = 'active'
      GROUP BY t.id, t.tpa_name
      ORDER BY total_tds DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/ar/corporate-outstanding", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT ca.id, ca.company_name, ca.credit_limit,
        COALESCE(ca.current_outstanding, 0) as outstanding_balance,
        CASE WHEN COALESCE(ca.current_outstanding, 0) > COALESCE(ca.credit_limit, 0) AND COALESCE(ca.credit_limit, 0) > 0
          THEN true ELSE false END as credit_limit_breached,
        ca.is_active
      FROM corporate_accounts ca
      WHERE ca.is_active = true
      ORDER BY ca.current_outstanding DESC NULLS LAST
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/ar/lookup-options", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const tpas = await db.execute(sql`SELECT id, tpa_name FROM tpa_master WHERE status = 'active' ORDER BY tpa_name`);
    res.json({ tpas: tpas.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

export default router;
