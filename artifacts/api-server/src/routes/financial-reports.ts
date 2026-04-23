import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchScopeRawClause } from "../lib/branch-scope";
import { requireUserOrgId } from "../lib/tenant-scope";
import { paramId } from "../lib/query";

const router: IRouter = Router();

router.use("/financial-reports", requireAuth);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function sanitizeDate(v: string | undefined): string | null {
  if (!v) return null;
  return DATE_RE.test(v) ? v : null;
}
const ALLOWED_PAYMENT_MODES = ["cash", "card", "upi", "neft", "cheque", "insurance", "credit", "online", "wallet"];
const ALLOWED_BILL_TYPES = ["opd", "consultation", "ipd", "lab", "radiology", "pharmacy", "other", "emergency", "ot"];
const ALLOWED_PATIENT_CATEGORIES = ["general", "staff", "vip", "insurance", "corporate", "bpl", "government", "esi"];

interface ReportFilters {
  dateFrom: string;
  dateTo: string;
  department: string | null;
  paymentMode: string | null;
  branchId: number | null;
  branchScope: number[] | null;
  patientCategory: string | null;
}

function parseFilters(query: any, defaultDays = 0, req?: any): ReportFilters {
  const today = new Date().toISOString().split("T")[0];
  const defaultFrom = defaultDays > 0
    ? new Date(Date.now() - defaultDays * 86400000).toISOString().split("T")[0]
    : today;
  const requestedBranch = query.branchId && Number.isFinite(Number(query.branchId)) && Number(query.branchId) > 0 ? Number(query.branchId) : null;
  const allowed = req ? resolveRequestBranchScope(req) : null;
  let branchId = requestedBranch;
  let branchScope: number[] | null = allowed;
  if (allowed !== null && requestedBranch !== null && !allowed.includes(requestedBranch)) {
    branchId = null;
    branchScope = [];
  } else if (allowed !== null && requestedBranch !== null) {
    branchScope = null;
  }
  return {
    dateFrom: sanitizeDate(query.from) || defaultFrom,
    dateTo: sanitizeDate(query.to) || today,
    department: query.department && ALLOWED_BILL_TYPES.includes(query.department) ? query.department : null,
    paymentMode: query.paymentMode && ALLOWED_PAYMENT_MODES.includes(query.paymentMode) ? query.paymentMode : null,
    branchId,
    branchScope,
    patientCategory: query.patientCategory && ALLOWED_PATIENT_CATEGORIES.includes(query.patientCategory) ? query.patientCategory : null,
  };
}

function branchScopeCond(f: ReportFilters, alias: string, column = "branch_id") {
  const colExpr = `${alias}.${column}`;
  if (f.branchId !== null) return sql`${sql.raw(colExpr)} = ${f.branchId}`;
  if (f.branchScope === null) return null;
  return sql.raw(branchScopeRawClause(f.branchScope, colExpr));
}

function receiptDateConds(f: ReportFilters) {
  const parts = [];
  parts.push(sql`pr.receipt_date::date >= ${f.dateFrom}::date`);
  parts.push(sql`pr.receipt_date::date <= ${f.dateTo}::date`);
  if (f.paymentMode) parts.push(sql`pr.payment_mode = ${f.paymentMode}`);
  const bs = branchScopeCond(f, "pr");
  if (bs) parts.push(bs);
  return parts;
}

function billDateConds(f: ReportFilters, alias = "pb") {
  const parts = [];
  parts.push(sql`${sql.raw(alias)}.bill_date::date >= ${f.dateFrom}::date`);
  parts.push(sql`${sql.raw(alias)}.bill_date::date <= ${f.dateTo}::date`);
  if (f.department) parts.push(sql`${sql.raw(alias)}.bill_type = ${f.department}`);
  const bs = branchScopeCond(f, alias);
  if (bs) parts.push(bs);
  if (f.patientCategory) parts.push(sql`${sql.raw(alias)}.patient_category = ${f.patientCategory}`);
  return parts;
}

function buildWhere(parts: any[]) {
  if (parts.length === 0) return sql`1=1`;
  return sql.join(parts, sql` AND `);
}

(async () => {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS report_schedules (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        report_type VARCHAR(60) NOT NULL,
        report_name VARCHAR(120) NOT NULL,
        frequency VARCHAR(20) NOT NULL DEFAULT 'daily',
        recipient_emails JSONB NOT NULL DEFAULT '[]'::jsonb,
        filters JSONB,
        is_active BOOLEAN NOT NULL DEFAULT true,
        last_sent_at TIMESTAMPTZ,
        next_due_at TIMESTAMPTZ,
        created_by INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // Phase 2c: drop legacy DEFAULT 1 on org_id from existing installs.
    await db.execute(sql`ALTER TABLE report_schedules ALTER COLUMN org_id DROP DEFAULT`);
    await computeNextDueDates();
  } catch (_) {}
})();

async function computeNextDueDates() {
  try {
    await db.execute(sql`
      UPDATE report_schedules
      SET next_due_at = CASE
        WHEN frequency = 'daily' THEN COALESCE(last_sent_at, created_at) + interval '1 day'
        WHEN frequency = 'weekly' THEN COALESCE(last_sent_at, created_at) + interval '7 days'
        WHEN frequency = 'monthly' THEN COALESCE(last_sent_at, created_at) + interval '1 month'
        ELSE COALESCE(last_sent_at, created_at) + interval '1 day'
      END
      WHERE is_active = true AND (next_due_at IS NULL OR next_due_at < NOW())
    `);
  } catch (_) {}
}

setInterval(() => computeNextDueDates(), 60 * 60 * 1000);

router.get("/financial-reports/daily-collection", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const conditions = [
      sql`pr.is_cancelled = false`,
      ...receiptDateConds(f),
    ];
    if (f.department) conditions.push(sql`pb.bill_type = ${f.department}`);
    if (f.patientCategory) conditions.push(sql`pb.patient_category = ${f.patientCategory}`);

    const [byCounter, byDept, byMode, byShift, totals] = await Promise.all([
      db.execute(sql`
        SELECT pr.counter_id, COALESCE(u.full_name, 'Counter ' || pr.counter_id) as counter_name,
          pr.payment_mode, COUNT(*) as txn_count,
          COALESCE(SUM(pr.amount::numeric), 0) as total_amount
        FROM payment_receipts pr
        LEFT JOIN auth_users u ON pr.cashier_id = u.id
        LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
        WHERE ${buildWhere(conditions)}
        GROUP BY pr.counter_id, u.full_name, pr.payment_mode
        ORDER BY counter_name, pr.payment_mode
      `),
      db.execute(sql`
        SELECT COALESCE(pb.bill_type, 'other') as department, COUNT(*) as txn_count,
          COALESCE(SUM(pr.amount::numeric), 0) as total_amount
        FROM payment_receipts pr
        LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
        WHERE ${buildWhere(conditions)}
        GROUP BY pb.bill_type ORDER BY total_amount DESC
      `),
      db.execute(sql`
        SELECT pr.payment_mode, COUNT(*) as txn_count,
          COALESCE(SUM(pr.amount::numeric), 0) as total_amount
        FROM payment_receipts pr
        LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
        WHERE ${buildWhere(conditions)}
        GROUP BY pr.payment_mode ORDER BY total_amount DESC
      `),
      db.execute(sql`
        SELECT pr.shift_id, COUNT(*) as txn_count,
          COALESCE(SUM(pr.amount::numeric), 0) as total_amount
        FROM payment_receipts pr
        LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
        WHERE ${buildWhere(conditions)}
        GROUP BY pr.shift_id ORDER BY pr.shift_id
      `),
      db.execute(sql`
        SELECT COUNT(*) as total_transactions,
          COALESCE(SUM(pr.amount::numeric), 0) as total_collected
        FROM payment_receipts pr
        LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
        WHERE ${buildWhere(conditions)}
      `),
    ]);

    res.json({
      dateFrom: f.dateFrom, dateTo: f.dateTo,
      summary: totals.rows[0],
      byCounter: byCounter.rows,
      byDepartment: byDept.rows,
      byPaymentMode: byMode.rows,
      byShift: byShift.rows,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/daily-cash-register", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const collectionConds = [
      sql`pr.is_cancelled = false`,
      sql`pr.receipt_date::date = ${f.dateFrom}::date`,
    ];
    { const _bs = branchScopeCond(f, "pr"); if (_bs) collectionConds.push(_bs); }
    if (f.paymentMode) collectionConds.push(sql`pr.payment_mode = ${f.paymentMode}`);

    const refundConds = [
      sql`r.status = 'processed'`,
      sql`r.processed_at::date = ${f.dateFrom}::date`,
    ];
    { const _bs = branchScopeCond(f, "r"); if (_bs) refundConds.push(_bs); }

    const [collections, refunds] = await Promise.all([
      db.execute(sql`
        SELECT pr.payment_mode,
          COALESCE(SUM(pr.amount::numeric), 0) as total
        FROM payment_receipts pr
        WHERE ${buildWhere(collectionConds)}
        GROUP BY pr.payment_mode
      `),
      db.execute(sql`
        SELECT COALESCE(SUM(r.refund_amount::numeric), 0) as total_refunds
        FROM ipd_refunds r
        WHERE ${buildWhere(refundConds)}
      `),
    ]);

    const totalCollections = collections.rows.reduce((s: number, r: any) => s + Number(r.total), 0);
    const totalRefunds = Number((refunds.rows[0] as any)?.total_refunds || 0);

    res.json({
      date: f.dateFrom,
      openingBalance: 0,
      collections: collections.rows,
      totalCollections,
      totalRefunds,
      expectedClosing: totalCollections - totalRefunds,
      actualClosing: null,
      variance: null,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/ipd-advance-register", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const conds = [sql`d.created_at::date = ${f.dateFrom}::date`];
    { const _bs = branchScopeCond(f, "d"); if (_bs) conds.push(_bs); }
    if (f.paymentMode) conds.push(sql`d.payment_mode = ${f.paymentMode}`);
    if (f.patientCategory) conds.push(sql`p.category = ${f.patientCategory}`);

    const result = await db.execute(sql`
      SELECT d.id, d.deposit_number, d.amount, d.payment_mode, d.deposit_type,
        d.created_at,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        d.admission_id, d.notes
      FROM ipd_advance_deposits d
      LEFT JOIN patients p ON d.patient_id = p.id
      WHERE ${buildWhere(conds)}
      ORDER BY d.created_at DESC
    `);

    const total = result.rows.reduce((s: number, r: any) => s + Number(r.amount), 0);
    res.json({ date: f.dateFrom, deposits: result.rows, totalAmount: total, count: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/discharge-settlement", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const conds = [
      sql`a.status = 'discharged'`,
      sql`a.discharge_date::date >= ${f.dateFrom}::date`,
      sql`a.discharge_date::date <= ${f.dateTo}::date`,
    ];
    { const _bs = branchScopeCond(f, "a"); if (_bs) conds.push(_bs); }
    if (f.department) conds.push(sql`a.department = ${f.department}`);
    if (f.patientCategory) conds.push(sql`p.category = ${f.patientCategory}`);

    const result = await db.execute(sql`
      SELECT a.id as admission_id,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        a.admission_date, a.discharge_date,
        COALESCE((SELECT SUM(rb.amount::numeric) FROM ipd_running_bills rb WHERE rb.admission_id = a.id), 0) as final_bill,
        COALESCE((SELECT SUM(dl.amount::numeric) FROM ipd_deposit_ledger dl WHERE dl.admission_id = a.id AND dl.entry_type = 'deposit'), 0) as total_advance,
        COALESCE((SELECT SUM(r.refund_amount::numeric) FROM ipd_refunds r WHERE r.admission_id = a.id AND r.status = 'processed'), 0) as refund_issued
      FROM ipd_admissions a
      LEFT JOIN patients p ON a.patient_id = p.id
      WHERE ${buildWhere(conds)}
      ORDER BY a.discharge_date DESC
    `);

    const rows = result.rows.map((r: any) => ({
      ...r,
      advanceAdjusted: Number(r.total_advance) - Number(r.refund_issued),
      balanceCollected: Math.max(0, Number(r.final_bill) - Number(r.total_advance) + Number(r.refund_issued)),
    }));

    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, settlements: rows, count: rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/pending-payments", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const baseConds: string[] = [];
    const _bsPr2 = branchScopeCond(f, "pr2");
    let branchFilter = _bsPr2 ? sql`AND ${_bsPr2}` : sql``;
    let catFilter = f.patientCategory ? sql`AND p.category = ${f.patientCategory}` : sql``;

    const result = await db.execute(sql`
      (SELECT 'payment_exception' as type, pl.id, pl.service_type, pl.service_id,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        pl.override_reason as reason, pl.check_timestamp as created_at,
        COALESCE(pb.balance_due::numeric, 0) as amount_pending
      FROM payment_gate_log pl
      LEFT JOIN patients p ON pl.patient_id = p.id
      LEFT JOIN patient_bills pb ON pl.bill_id = pb.id
      WHERE pl.override_granted = true
        AND (pb.payment_status IS NULL OR pb.payment_status != 'paid')
        AND pl.check_timestamp::date >= ${f.dateFrom}::date
        AND pl.check_timestamp::date <= ${f.dateTo}::date
        ${branchFilter} ${catFilter}
      ORDER BY pl.check_timestamp DESC LIMIT 100)
      UNION ALL
      (SELECT 'pending_advance' as type, a.id, 'ipd' as service_type, a.id::text as service_id,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        'Pending admission advance' as reason, a.admission_date as created_at,
        COALESCE(
          (SELECT SUM(rb.amount::numeric) FROM ipd_running_bills rb WHERE rb.admission_id = a.id) -
          (SELECT COALESCE(SUM(dl.amount::numeric), 0) FROM ipd_deposit_ledger dl WHERE dl.admission_id = a.id AND dl.entry_type = 'deposit'),
          0
        ) as amount_pending
      FROM ipd_admissions a
      LEFT JOIN patients p ON a.patient_id = p.id
      WHERE a.status = 'admitted'
        AND NOT EXISTS (SELECT 1 FROM ipd_advance_deposits d WHERE d.admission_id = a.id)
        ${catFilter}
      ORDER BY a.admission_date DESC LIMIT 50)
      ORDER BY created_at DESC
    `);

    res.json({ exceptions: result.rows, count: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/active-deposit-status", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const conds = [sql`a.status = 'admitted'`];
    { const _bs = branchScopeCond(f, "a"); if (_bs) conds.push(_bs); }
    if (f.department) conds.push(sql`a.department = ${f.department}`);
    if (f.patientCategory) conds.push(sql`p.category = ${f.patientCategory}`);

    const result = await db.execute(sql`
      SELECT a.id as admission_id,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        a.admission_date, a.status,
        COALESCE((SELECT SUM(dl.amount::numeric) FROM ipd_deposit_ledger dl WHERE dl.admission_id = a.id AND dl.entry_type = 'deposit'), 0) as total_deposit,
        COALESCE((SELECT SUM(rb.amount::numeric) FROM ipd_running_bills rb WHERE rb.admission_id = a.id), 0) as running_bill,
        COALESCE(
          (SELECT dl2.running_balance::numeric FROM ipd_deposit_ledger dl2 WHERE dl2.admission_id = a.id ORDER BY dl2.id DESC LIMIT 1),
          0
        ) as deposit_balance
      FROM ipd_admissions a
      LEFT JOIN patients p ON a.patient_id = p.id
      WHERE ${buildWhere(conds)}
      ORDER BY a.admission_date
    `);

    const rows = result.rows.map((r: any) => {
      const deposit = Number(r.total_deposit);
      const bill = Number(r.running_bill);
      const utilization = deposit > 0 ? Math.round((bill / deposit) * 100) : 0;
      return {
        ...r,
        utilizationPercent: utilization,
        isAtRisk: utilization >= 80,
      };
    });

    const atRiskCount = rows.filter((r: any) => r.isAtRisk).length;
    res.json({ admissions: rows, totalActive: rows.length, atRiskCount });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/advance-deposit-ledger/:admissionId", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const admissionId = (paramId(req.params.admissionId) ?? NaN);

    const branchScope = resolveRequestBranchScope(req);
    if (branchScope !== null) {
      if (branchScope.length === 0) { res.status(403).json({ error: "Forbidden" }); return; }
      const check = await db.execute(sql`
        SELECT p.registration_branch_id AS branch_id
        FROM ipd_admissions a
        LEFT JOIN patients p ON a.patient_id = p.id
        WHERE a.id = ${admissionId}
      `);
      const row = check.rows[0] as any;
      if (!row) { res.status(404).json({ error: "Admission not found" }); return; }
      if (row.branch_id != null && !branchScope.includes(Number(row.branch_id))) {
        res.status(403).json({ error: "Forbidden" }); return;
      }
    }

    const [ledger, admission] = await Promise.all([
      db.execute(sql`
        SELECT dl.*, concat(p.first_name, ' ', p.last_name) as patient_name
        FROM ipd_deposit_ledger dl
        LEFT JOIN patients p ON dl.patient_id = p.id
        WHERE dl.admission_id = ${admissionId}
        ORDER BY dl.created_at ASC
      `),
      db.execute(sql`
        SELECT a.*, concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn
        FROM ipd_admissions a
        LEFT JOIN patients p ON a.patient_id = p.id
        WHERE a.id = ${admissionId}
      `),
    ]);

    res.json({
      admission: admission.rows[0] || null,
      transactions: ledger.rows,
      count: ledger.rows.length,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/running-bill-summary", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const conds = [sql`a.status = 'admitted'`, sql`rb.id IS NOT NULL`];
    { const _bs = branchScopeCond(f, "a"); if (_bs) conds.push(_bs); }
    if (f.department) conds.push(sql`a.department = ${f.department}`);
    if (f.patientCategory) conds.push(sql`p.category = ${f.patientCategory}`);

    const result = await db.execute(sql`
      SELECT a.id as admission_id,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        a.admission_date,
        rb.charge_category,
        COALESCE(SUM(rb.amount::numeric), 0) as category_total,
        COUNT(*) as item_count
      FROM ipd_admissions a
      LEFT JOIN patients p ON a.patient_id = p.id
      LEFT JOIN ipd_running_bills rb ON rb.admission_id = a.id
      WHERE ${buildWhere(conds)}
      GROUP BY a.id, p.first_name, p.last_name, p.mrn, a.admission_date, rb.charge_category
      ORDER BY a.id, rb.charge_category
    `);

    const grouped: Record<number, any> = {};
    result.rows.forEach((r: any) => {
      if (!grouped[r.admission_id]) {
        grouped[r.admission_id] = {
          admissionId: r.admission_id,
          patientName: r.patient_name,
          mrn: r.mrn,
          admissionDate: r.admission_date,
          categories: [],
          grandTotal: 0,
        };
      }
      grouped[r.admission_id].categories.push({
        chargeCategory: r.charge_category,
        total: Number(r.category_total),
        itemCount: Number(r.item_count),
      });
      grouped[r.admission_id].grandTotal += Number(r.category_total);
    });

    res.json({ admissions: Object.values(grouped), count: Object.keys(grouped).length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/discharge-pending", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const conds = [sql`a.status = 'admitted'`];
    { const _bs = branchScopeCond(f, "a"); if (_bs) conds.push(_bs); }
    if (f.department) conds.push(sql`a.department = ${f.department}`);
    if (f.patientCategory) conds.push(sql`p.category = ${f.patientCategory}`);

    const result = await db.execute(sql`
      SELECT a.id as admission_id,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        a.admission_date, a.diagnosis,
        concat(d.first_name, ' ', d.last_name) as doctor_name,
        COALESCE((SELECT SUM(rb.amount::numeric) FROM ipd_running_bills rb WHERE rb.admission_id = a.id), 0) as total_bill,
        COALESCE((SELECT dl2.running_balance::numeric FROM ipd_deposit_ledger dl2 WHERE dl2.admission_id = a.id ORDER BY dl2.id DESC LIMIT 1), 0) as deposit_balance
      FROM ipd_admissions a
      LEFT JOIN patients p ON a.patient_id = p.id
      LEFT JOIN doctors d ON a.doctor_id = d.id
      WHERE ${buildWhere(conds)}
        AND EXISTS (
          SELECT 1 FROM ipd_running_bills rb WHERE rb.admission_id = a.id
          HAVING SUM(rb.amount::numeric) > COALESCE(
            (SELECT dl3.running_balance::numeric FROM ipd_deposit_ledger dl3 WHERE dl3.admission_id = a.id ORDER BY dl3.id DESC LIMIT 1), 0
          )
        )
      ORDER BY a.admission_date
    `);

    const rows = result.rows.map((r: any) => ({
      ...r,
      shortfall: Math.max(0, Number(r.total_bill) - Number(r.deposit_balance)),
    }));

    res.json({ patients: rows, count: rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/appointment-payment-status", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const baseConds = [
      sql`apt.appointment_date::date >= ${f.dateFrom}::date`,
      sql`apt.appointment_date::date <= ${f.dateTo}::date`,
    ];
    { const _bs = branchScopeCond(f, "apt"); if (_bs) baseConds.push(_bs); }
    if (f.department) baseConds.push(sql`pb.bill_type = ${f.department}`);
    if (f.patientCategory) baseConds.push(sql`pb.patient_category = ${f.patientCategory}`);

    const result = await db.execute(sql`
      SELECT
        COUNT(*) as total_appointments,
        COUNT(*) FILTER (WHERE pb.payment_status = 'paid') as confirmed_paid,
        COUNT(*) FILTER (WHERE pb.payment_status = 'pending' OR pb.payment_status IS NULL) as payment_pending,
        COUNT(*) FILTER (WHERE pb.payment_status = 'pending' AND pb.created_at < NOW() - interval '24 hours') as overdue
      FROM appointments apt
      LEFT JOIN appointment_bills ab ON ab.appointment_id = apt.id
      LEFT JOIN patient_bills pb ON ab.bill_id = pb.id
      WHERE ${buildWhere(baseConds)}
    `);

    const detail = await db.execute(sql`
      SELECT apt.id, apt.appointment_date, apt.status as apt_status,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        concat(d.first_name, ' ', d.last_name) as doctor_name,
        COALESCE(pb.payment_status, 'no_bill') as payment_status,
        COALESCE(pb.net_amount::numeric, 0) as bill_amount,
        COALESCE(pb.amount_paid::numeric, 0) as amount_paid,
        COALESCE(pb.balance_due::numeric, 0) as balance_due
      FROM appointments apt
      LEFT JOIN patients p ON apt.patient_id = p.id
      LEFT JOIN doctors d ON apt.doctor_id = d.id
      LEFT JOIN appointment_bills ab ON ab.appointment_id = apt.id
      LEFT JOIN patient_bills pb ON ab.bill_id = pb.id
      WHERE ${buildWhere(baseConds)}
      ORDER BY apt.appointment_date DESC
      LIMIT 500
    `);

    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, summary: result.rows[0], appointments: detail.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/opd-revenue", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const conds = [
      sql`pb.bill_type IN ('opd', 'consultation')`,
      sql`pb.is_cancelled = false`,
      ...billDateConds(f),
    ];

    const [byDoctor, byDept] = await Promise.all([
      db.execute(sql`
        SELECT concat(d.first_name, ' ', d.last_name) as doctor_name,
          dep.name as department_name,
          COUNT(pb.id) as bill_count,
          COALESCE(SUM(pb.net_amount::numeric), 0) as total_revenue,
          COALESCE(SUM(pb.amount_paid::numeric), 0) as total_collected
        FROM patient_bills pb
        LEFT JOIN doctors d ON pb.doctor_id = d.id
        LEFT JOIN departments dep ON d.department_id = dep.id
        WHERE ${buildWhere(conds)}
        GROUP BY d.first_name, d.last_name, dep.name
        ORDER BY total_revenue DESC
      `),
      db.execute(sql`
        SELECT COALESCE(dep.name, 'Unassigned') as department_name,
          COUNT(pb.id) as bill_count,
          COALESCE(SUM(pb.net_amount::numeric), 0) as total_revenue,
          COALESCE(SUM(pb.amount_paid::numeric), 0) as total_collected
        FROM patient_bills pb
        LEFT JOIN doctors d ON pb.doctor_id = d.id
        LEFT JOIN departments dep ON d.department_id = dep.id
        WHERE ${buildWhere(conds)}
        GROUP BY dep.name
        ORDER BY total_revenue DESC
      `),
    ]);

    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, byDoctor: byDoctor.rows, byDepartment: byDept.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/lab-order-payment-status", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const emptyResponse = { dateFrom: f.dateFrom, dateTo: f.dateTo, summary: { prescribed: 0, paid: 0, sample_collected: 0, reported: 0 }, orders: [] };

    const tableCheck = await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'path_orders' AND table_schema = 'public') as exists
    `);
    if (!(tableCheck.rows[0] as any).exists) {
      res.json(emptyResponse);
      return;
    }

    const hasSamples = await db.execute(sql`SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'path_samples' AND table_schema = 'public') as exists`);
    const hasReports = await db.execute(sql`SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'path_reports' AND table_schema = 'public') as exists`);
    const samplesExist = (hasSamples.rows[0] as any).exists;
    const reportsExist = (hasReports.rows[0] as any).exists;

    const conds = [
      sql`po.created_at::date >= ${f.dateFrom}::date`,
      sql`po.created_at::date <= ${f.dateTo}::date`,
    ];
    const _bsLab = branchScopeCond(f, "p", "registration_branch_id");
    if (_bsLab) conds.push(_bsLab);

    const summary = await db.execute(sql`
      SELECT
        COUNT(*) as prescribed,
        COUNT(*) FILTER (WHERE po.status = 'paid' OR po.status = 'completed') as paid,
        COUNT(*) FILTER (WHERE po.status IN ('in_progress', 'sample_collected', 'completed')) as sample_collected,
        COUNT(*) FILTER (WHERE po.status = 'completed') as reported
      FROM path_orders po
      LEFT JOIN patients p ON po.patient_id = p.id
      WHERE ${buildWhere(conds)}
    `);

    const orders = await db.execute(sql`
      SELECT po.id, po.order_number, po.created_at, po.status as pipeline_stage,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        po.status as payment_status,
        0 as bill_amount,
        0 as amount_paid
      FROM path_orders po
      LEFT JOIN patients p ON po.patient_id = p.id
      WHERE ${buildWhere(conds)}
      ORDER BY po.created_at DESC
      LIMIT 500
    `);

    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, summary: summary.rows[0], orders: orders.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/radiology-order-payment-status", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const emptyResponse = { dateFrom: f.dateFrom, dateTo: f.dateTo, summary: { prescribed: 0, paid: 0, performed: 0, reported: 0 }, orders: [] };

    const tableCheck = await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'radiology_order_bills' AND table_schema = 'public') as exists
    `);
    if (!(tableCheck.rows[0] as any).exists) {
      res.json(emptyResponse);
      return;
    }

    const conds = [
      sql`rob.created_at::date >= ${f.dateFrom}::date`,
      sql`rob.created_at::date <= ${f.dateTo}::date`,
    ];
    { const _bs = branchScopeCond(f, "pb"); if (_bs) conds.push(_bs); }
    if (f.patientCategory) conds.push(sql`pb.patient_category = ${f.patientCategory}`);

    const summary = await db.execute(sql`
      SELECT
        COUNT(*) as prescribed,
        COUNT(*) FILTER (WHERE pb.payment_status = 'paid') as paid,
        COUNT(*) FILTER (WHERE rob.slot_blocked = true) as performed,
        COUNT(*) FILTER (WHERE pb.payment_status = 'paid' AND rob.slot_blocked = true) as reported
      FROM radiology_order_bills rob
      LEFT JOIN patient_bills pb ON rob.bill_id = pb.id
      WHERE ${buildWhere(conds)}
    `);

    const orders = await db.execute(sql`
      SELECT rob.id, rob.created_at,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        COALESCE(pb.payment_status, 'unpaid') as payment_status,
        CASE
          WHEN rob.slot_blocked = true AND pb.payment_status = 'paid' THEN 'reported'
          WHEN rob.slot_blocked = true THEN 'performed'
          WHEN pb.payment_status = 'paid' THEN 'paid'
          ELSE 'prescribed'
        END as pipeline_stage,
        rob.investigations,
        COALESCE(pb.net_amount::numeric, 0) as bill_amount,
        COALESCE(pb.amount_paid::numeric, 0) as amount_paid,
        pb.bill_number as order_number
      FROM radiology_order_bills rob
      LEFT JOIN patient_bills pb ON rob.bill_id = pb.id
      LEFT JOIN patients p ON rob.patient_id = p.id
      WHERE ${buildWhere(conds)}
      ORDER BY rob.created_at DESC
      LIMIT 500
    `);

    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, summary: summary.rows[0], orders: orders.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/revenue-by-department", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const conds = [sql`pb.is_cancelled = false`, ...billDateConds(f)];

    const result = await db.execute(sql`
      SELECT COALESCE(dep.name, pb.bill_type, 'Other') as department,
        COUNT(*) as bill_count,
        COALESCE(SUM(pb.net_amount::numeric), 0) as revenue,
        COALESCE(SUM(pb.amount_paid::numeric), 0) as collected
      FROM patient_bills pb
      LEFT JOIN doctors d ON pb.doctor_id = d.id
      LEFT JOIN departments dep ON d.department_id = dep.id
      WHERE ${buildWhere(conds)}
      GROUP BY COALESCE(dep.name, pb.bill_type, 'Other')
      ORDER BY revenue DESC
    `);

    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, departments: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/revenue-by-payment-mode", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const conds = [
      sql`pr.is_cancelled = false`,
      ...receiptDateConds(f),
    ];

    const result = await db.execute(sql`
      SELECT pr.payment_mode,
        COUNT(*) as txn_count,
        COALESCE(SUM(pr.amount::numeric), 0) as total_amount
      FROM payment_receipts pr
      WHERE ${buildWhere(conds)}
      GROUP BY pr.payment_mode
      ORDER BY total_amount DESC
    `);

    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, modes: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/monthly-revenue-trend", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const months = Math.min(Math.max(parseInt(req.query.months as string) || 12, 1), 60);
    const f = parseFilters(req.query, 0, req);
    const conds = [
      sql`pb.is_cancelled = false`,
      sql`pb.bill_date >= NOW() - (${months} || ' months')::interval`,
    ];
    if (f.department) conds.push(sql`pb.bill_type = ${f.department}`);
    { const _bs = branchScopeCond(f, "pb"); if (_bs) conds.push(_bs); }
    if (f.patientCategory) conds.push(sql`pb.patient_category = ${f.patientCategory}`);

    const result = await db.execute(sql`
      SELECT date_trunc('month', pb.bill_date) as month,
        COUNT(*) as bill_count,
        COALESCE(SUM(pb.net_amount::numeric), 0) as revenue,
        COALESCE(SUM(pb.amount_paid::numeric), 0) as collected
      FROM patient_bills pb
      WHERE ${buildWhere(conds)}
      GROUP BY date_trunc('month', pb.bill_date)
      ORDER BY month
    `);

    res.json({ months, trend: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/concession-waiver", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const conds = [
      sql`pb.is_cancelled = false`,
      sql`pb.concession_amount::numeric > 0`,
      ...billDateConds(f),
    ];

    const result = await db.execute(sql`
      SELECT pb.id, pb.bill_number, pb.bill_date,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        pb.concession_amount::numeric as concession_amount,
        pb.concession_reason, pb.concession_status,
        u.full_name as approved_by,
        COALESCE(dep.name, pb.bill_type) as department
      FROM patient_bills pb
      LEFT JOIN patients p ON pb.patient_id = p.id
      LEFT JOIN auth_users u ON pb.concession_approved_by = u.id
      LEFT JOIN doctors d ON pb.doctor_id = d.id
      LEFT JOIN departments dep ON d.department_id = dep.id
      WHERE ${buildWhere(conds)}
      ORDER BY pb.bill_date DESC
      LIMIT 500
    `);

    const total = result.rows.reduce((s: number, r: any) => s + Number(r.concession_amount), 0);
    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, concessions: result.rows, totalConcession: total, count: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/refund-report", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const conds = [
      sql`r.created_at::date >= ${f.dateFrom}::date`,
      sql`r.created_at::date <= ${f.dateTo}::date`,
    ];
    { const _bs = branchScopeCond(f, "r"); if (_bs) conds.push(_bs); }
    if (f.paymentMode) conds.push(sql`r.refund_mode = ${f.paymentMode}`);
    if (f.patientCategory) conds.push(sql`p.category = ${f.patientCategory}`);

    const result = await db.execute(sql`
      SELECT r.id, r.refund_amount::numeric, r.refund_mode, r.status, r.reason,
        r.created_at, r.processed_at,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        r.admission_id
      FROM ipd_refunds r
      LEFT JOIN patients p ON r.patient_id = p.id
      WHERE ${buildWhere(conds)}
      ORDER BY r.created_at DESC
      LIMIT 500
    `);

    const total = result.rows.reduce((s: number, r: any) => s + Number(r.refund_amount), 0);
    const byStatus: Record<string, number> = {};
    result.rows.forEach((r: any) => {
      byStatus[r.status] = (byStatus[r.status] || 0) + Number(r.refund_amount);
    });

    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, refunds: result.rows, totalRefunds: total, byStatus, count: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/outstanding-dues", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 0, req);
    const conds = [
      sql`pb.is_cancelled = false`,
      sql`pb.balance_due::numeric > 0`,
      sql`pb.payment_status IN ('pending', 'partial')`,
    ];
    if (f.department) conds.push(sql`pb.bill_type = ${f.department}`);
    { const _bs = branchScopeCond(f, "pb"); if (_bs) conds.push(_bs); }
    if (f.patientCategory) conds.push(sql`pb.patient_category = ${f.patientCategory}`);
    if (f.paymentMode) conds.push(sql`pb.payment_mode = ${f.paymentMode}`);

    const result = await db.execute(sql`
      SELECT pb.id, pb.bill_number, pb.bill_date, pb.bill_type,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        pb.net_amount::numeric, pb.amount_paid::numeric, pb.balance_due::numeric,
        pb.payment_status, pb.patient_category
      FROM patient_bills pb
      LEFT JOIN patients p ON pb.patient_id = p.id
      WHERE ${buildWhere(conds)}
      ORDER BY pb.balance_due::numeric DESC
      LIMIT 500
    `);

    const totalDue = result.rows.reduce((s: number, r: any) => s + Number(r.balance_due), 0);
    res.json({ outstanding: result.rows, totalOutstanding: totalDue, count: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/gst-collection", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const f = parseFilters(req.query, 30, req);
    const conds = [
      sql`pb.is_cancelled = false`,
      sql`pb.gst_amount::numeric > 0`,
      ...billDateConds(f),
    ];

    const result = await db.execute(sql`
      SELECT pb.id, pb.bill_number, pb.bill_date,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        pb.taxable_amount::numeric, pb.gst_amount::numeric,
        pb.net_amount::numeric, pb.bill_type
      FROM patient_bills pb
      LEFT JOIN patients p ON pb.patient_id = p.id
      WHERE ${buildWhere(conds)}
      ORDER BY pb.bill_date DESC
      LIMIT 500
    `);

    const totalTaxable = result.rows.reduce((s: number, r: any) => s + Number(r.taxable_amount), 0);
    const totalGst = result.rows.reduce((s: number, r: any) => s + Number(r.gst_amount), 0);
    res.json({ dateFrom: f.dateFrom, dateTo: f.dateTo, bills: result.rows, totalTaxable, totalGst, count: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/dashboard-kpis", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const today = new Date().toISOString().split("T")[0];
    const monthStart = `${today.slice(0, 7)}-01`;
    const lastMonthEnd = new Date(new Date(monthStart).getTime() - 86400000).toISOString().split("T")[0];
    const lastMonthStart = `${lastMonthEnd.slice(0, 7)}-01`;

    const branchScope = resolveRequestBranchScope(req);
    if (branchScope !== null && branchScope.length === 0) {
      res.json({
        todayCollections: 0, todayAdvances: 0, activeAdmissions: 0,
        totalAdvance: 0, totalRunningBill: 0, netExposure: 0,
        depositAlerts: 0, pendingExceptions: 0,
        pendingRefundsCount: 0, pendingRefundsAmount: 0,
        mtdRevenue: 0, lastMonthRevenue: 0, departmentRevenue: [],
      });
      return;
    }
    const bsArr = branchScope;
    const bFilterPr = bsArr ? sql` AND pr.branch_id = ANY(${bsArr}::int[])` : sql``;
    const bFilterPb = bsArr ? sql` AND pb.branch_id = ANY(${bsArr}::int[])` : sql``;
    const patBranchFilter = bsArr ? sql` AND p.registration_branch_id = ANY(${bsArr}::int[])` : sql``;

    const [
      todayCollections, todayAdvances, activeAdmissions,
      depositAlerts, pendingExceptions, pendingRefunds,
      mtdRevenue, lastMonthRevenue, deptRevenue
    ] = await Promise.all([
      db.execute(sql`
        SELECT COALESCE(SUM(pr.amount::numeric), 0) as total
        FROM payment_receipts pr
        WHERE pr.is_cancelled = false AND pr.receipt_date::date = ${today}::date${bFilterPr}
      `),
      db.execute(sql`
        SELECT COALESCE(SUM(d.amount::numeric), 0) as total
        FROM ipd_advance_deposits d
        ${bsArr ? sql`LEFT JOIN ipd_admissions a ON d.admission_id = a.id LEFT JOIN patients p ON a.patient_id = p.id` : sql``}
        WHERE d.created_at::date = ${today}::date${bsArr ? patBranchFilter : sql``}
      `),
      db.execute(sql`
        SELECT COUNT(*) as count,
          COALESCE(SUM((SELECT COALESCE(SUM(dl.amount::numeric), 0) FROM ipd_deposit_ledger dl WHERE dl.admission_id = a.id AND dl.entry_type = 'deposit')), 0) as total_advance,
          COALESCE(SUM((SELECT COALESCE(SUM(rb.amount::numeric), 0) FROM ipd_running_bills rb WHERE rb.admission_id = a.id)), 0) as total_running_bill
        FROM ipd_admissions a
        ${bsArr ? sql`LEFT JOIN patients p ON a.patient_id = p.id` : sql``}
        WHERE a.status = 'admitted'${bsArr ? patBranchFilter : sql``}
      `),
      db.execute(sql`
        SELECT COUNT(*) as count FROM ipd_utilization_alerts ua
        ${bsArr ? sql`LEFT JOIN ipd_admissions a ON ua.admission_id = a.id LEFT JOIN patients p ON a.patient_id = p.id` : sql``}
        WHERE ua.acknowledged = false${bsArr ? patBranchFilter : sql``}
      `),
      db.execute(sql`
        SELECT COUNT(*) as count FROM payment_gate_log pgl
        ${bsArr ? sql`LEFT JOIN patient_bills pb ON pgl.bill_id = pb.id` : sql``}
        WHERE pgl.override_granted = true
          AND pgl.check_timestamp::date >= (NOW() - interval '7 days')::date${bsArr ? sql` AND pb.branch_id = ANY(${bsArr}::int[])` : sql``}
      `),
      db.execute(sql`
        SELECT COUNT(*) as count, COALESCE(SUM(r.refund_amount::numeric), 0) as total
        FROM ipd_refunds r
        ${bsArr ? sql`LEFT JOIN ipd_admissions a ON r.admission_id = a.id LEFT JOIN patients p ON a.patient_id = p.id` : sql``}
        WHERE r.status IN ('requested', 'approved')${bsArr ? patBranchFilter : sql``}
      `),
      db.execute(sql`
        SELECT COALESCE(SUM(pb.net_amount::numeric), 0) as total
        FROM patient_bills pb
        WHERE pb.is_cancelled = false AND pb.bill_date::date >= ${monthStart}::date${bFilterPb}
      `),
      db.execute(sql`
        SELECT COALESCE(SUM(pb.net_amount::numeric), 0) as total
        FROM patient_bills pb
        WHERE pb.is_cancelled = false
          AND pb.bill_date::date >= ${lastMonthStart}::date
          AND pb.bill_date::date <= ${lastMonthEnd}::date${bFilterPb}
      `),
      db.execute(sql`
        SELECT COALESCE(dep.name, pb.bill_type, 'Other') as department,
          COALESCE(SUM(pb.net_amount::numeric), 0) as revenue
        FROM patient_bills pb
        LEFT JOIN doctors d ON pb.doctor_id = d.id
        LEFT JOIN departments dep ON d.department_id = dep.id
        WHERE pb.is_cancelled = false AND pb.bill_date::date >= ${monthStart}::date${bFilterPb}
        GROUP BY COALESCE(dep.name, pb.bill_type, 'Other')
        ORDER BY revenue DESC LIMIT 10
      `),
    ]);

    const admData = activeAdmissions.rows[0] as any;
    const netExposure = Number(admData?.total_running_bill || 0) - Number(admData?.total_advance || 0);

    res.json({
      todayCollections: Number((todayCollections.rows[0] as any)?.total || 0),
      todayAdvances: Number((todayAdvances.rows[0] as any)?.total || 0),
      activeAdmissions: Number(admData?.count || 0),
      totalAdvance: Number(admData?.total_advance || 0),
      totalRunningBill: Number(admData?.total_running_bill || 0),
      netExposure,
      depositAlerts: Number((depositAlerts.rows[0] as any)?.count || 0),
      pendingExceptions: Number((pendingExceptions.rows[0] as any)?.count || 0),
      pendingRefundsCount: Number((pendingRefunds.rows[0] as any)?.count || 0),
      pendingRefundsAmount: Number((pendingRefunds.rows[0] as any)?.total || 0),
      mtdRevenue: Number((mtdRevenue.rows[0] as any)?.total || 0),
      lastMonthRevenue: Number((lastMonthRevenue.rows[0] as any)?.total || 0),
      departmentRevenue: deptRevenue.rows,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/schedules", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const result = await db.execute(sql`SELECT * FROM report_schedules WHERE org_id = ${orgId} ORDER BY created_at DESC`);
    res.json({ schedules: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/financial-reports/schedules/due", requireRbac("finance",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const result = await db.execute(sql`
      SELECT * FROM report_schedules
      WHERE org_id = ${orgId} AND is_active = true AND next_due_at <= NOW()
      ORDER BY next_due_at ASC
    `);
    res.json({ dueSchedules: result.rows, count: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/financial-reports/schedules", requireRbac("finance",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { reportType, reportName, frequency, recipientEmails, filters } = req.body;
    if (!reportType || !reportName || !recipientEmails || recipientEmails.length === 0) {
      res.status(400).json({ error: "reportType, reportName, and recipientEmails are required" });
      return;
    }
    const validFreq = ["daily", "weekly", "monthly"].includes(frequency) ? frequency : "daily";
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;

    const nextDue = validFreq === "daily"
      ? sql`NOW() + interval '1 day'`
      : validFreq === "weekly"
        ? sql`NOW() + interval '7 days'`
        : sql`NOW() + interval '1 month'`;

    const result = await db.execute(sql`
      INSERT INTO report_schedules (org_id, report_type, report_name, frequency, recipient_emails, filters, created_by, next_due_at)
      VALUES (${orgId}, ${reportType}, ${reportName}, ${validFreq}, ${JSON.stringify(recipientEmails)}::jsonb, ${filters ? JSON.stringify(filters) : null}::jsonb, ${req.user?.userId || null}, ${nextDue})
      RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/financial-reports/schedules/:id", requireRbac("finance",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { frequency, recipientEmails, isActive, filters } = req.body;
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;

    const parts: any[] = [sql`updated_at = NOW()`];
    if (frequency && ["daily", "weekly", "monthly"].includes(frequency)) parts.push(sql`frequency = ${frequency}`);
    if (recipientEmails) parts.push(sql`recipient_emails = ${JSON.stringify(recipientEmails)}::jsonb`);
    if (isActive !== undefined) parts.push(sql`is_active = ${isActive}`);
    if (filters !== undefined) parts.push(sql`filters = ${JSON.stringify(filters)}::jsonb`);

    const setClauses = sql.join(parts, sql`, `);
    const result = await db.execute(sql`UPDATE report_schedules SET ${setClauses} WHERE id = ${id} AND org_id = ${orgId} RETURNING *`);
    if (!result.rows.length) { res.status(404).json({ error: "Schedule not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.delete("/financial-reports/schedules/:id", requireRbac("finance",null,null,"void"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    await db.execute(sql`DELETE FROM report_schedules WHERE id = ${id} AND org_id = ${orgId}`);
    res.json({ success: true });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
