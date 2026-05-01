import { Router, type IRouter } from "express";
import { eq, sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import {
  db,
  bedBlockingRequestsTable,
  ipdAdvanceDepositsTable,
  ipdDepositLedgerTable,
  ipdRunningBillsTable,
  ipdRefundsTable,
  ipdAdmissionsTable,
  bedsTable,
  ipdUtilizationAlertsTable,
  paymentReceiptsTable,
} from "@workspace/db";
import { paramId } from "../lib/query";
import { resolveRequestBranchScope, branchScopeRawClause, patientInScope, admissionInScope } from "../lib/branch-scope";
import { emitAdvanceDepositReceived, emitAdvanceDepositRefunded } from "../services/public-api/domain-events";

const router: IRouter = Router();

router.use("/ipd/bed-blocking", requireAuth);
router.use("/ipd/deposits", requireAuth);
router.use("/ipd/running-bills", requireAuth);
router.use("/ipd/discharge-billing", requireAuth);
router.use("/ipd/refunds", requireAuth);
router.use("/ipd/deposit-dashboard", requireAuth);
router.use("/ipd/utilization-alerts", requireAuth);

const ADVANCE_PERCENT: Record<string, number> = {
  surgical: 50,
  icu: 75,
  general: 25,
  maternity: 40,
  emergency: 30,
};

const UTILIZATION_WARNING_THRESHOLD = 80;
const UTILIZATION_CRITICAL_THRESHOLD = 100;
const BED_BLOCKING_TIMEOUT_HOURS = 4;

interface SequenceRow { seq: string }
interface BalanceRow { balance: string }
interface TotalRow { total: string }
interface CountRow { count: string }
interface ExistsRow { done: boolean }
interface ExpiredRow { id: number; bed_id: number }
interface AlertRow { id: number }
interface CategoryRow { charge_category: string; total: string }
interface ChargeRow { charge_category: string; description: string; quantity: number; unit_rate: string; amount: string; charge_date: string; department_name: string | null }
interface DepositDetailRow { deposit_number: string; deposit_type: string; amount: string; payment_mode: string; created_at: string }
interface DashboardRow {
  admission_id: number; patient_id: number; patient_name: string; patient_mrn: string;
  bed_number: string; ward_name: string; admission_date: string; admission_days: number;
  running_bill_total: string; deposit_balance: string; total_deposited: string;
}
interface TableExistsRow { table_exists: boolean }

async function generateDepositNumber(branchId?: number): Promise<string> {
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS ipd_advance_deposit_seq`);
  const result = await db.execute(sql`SELECT nextval('ipd_advance_deposit_seq') as seq`);
  const seq = String((result.rows[0] as SequenceRow).seq).padStart(4, "0");
  return `ADV/${year}/${branch}/${seq}`;
}

async function generateReceiptNumber(branchId?: number): Promise<string> {
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS payment_receipt_seq`);
  const result = await db.execute(sql`SELECT nextval('payment_receipt_seq') as seq`);
  const seq = String((result.rows[0] as SequenceRow).seq).padStart(4, "0");
  return `RCP/${year}/${branch}/${seq}`;
}

async function getDepositBalance(admissionId: number): Promise<number> {
  const result = await db.execute(sql`
    SELECT COALESCE(SUM(
      CASE WHEN entry_type IN ('deposit', 'topup') THEN amount
           WHEN entry_type IN ('adjustment', 'refund', 'write_off') THEN -amount
           ELSE 0 END
    ), 0) as balance
    FROM ipd_deposit_ledger WHERE admission_id = ${admissionId}
  `);
  return Number((result.rows[0] as BalanceRow).balance) || 0;
}

async function getTotalDeposited(admissionId: number): Promise<number> {
  const result = await db.execute(sql`
    SELECT COALESCE(SUM(amount), 0) as total
    FROM ipd_advance_deposits WHERE admission_id = ${admissionId}
  `);
  return Number((result.rows[0] as TotalRow).total) || 0;
}

async function getRunningBillTotal(admissionId: number): Promise<number> {
  const result = await db.execute(sql`
    SELECT COALESCE(SUM(amount), 0) as total
    FROM ipd_running_bills
    WHERE admission_id = ${admissionId} AND is_final_billed = false
  `);
  return Number((result.rows[0] as TotalRow).total) || 0;
}

async function createAdvanceReceipt(params: {
  patientId: number;
  amount: number;
  paymentMode: string;
  paymentReference?: string | null;
  depositId: number;
  branchId?: number;
  cashierId?: number | null;
  notes?: string | null;
}): Promise<{ receiptId: number; receiptNumber: string }> {
  const receiptNumber = await generateReceiptNumber(params.branchId);
  const [receipt] = await db.insert(paymentReceiptsTable).values({
    receiptNumber,
    billId: null,
    patientId: params.patientId,
    paymentMode: params.paymentMode,
    amount: String(params.amount),
    paymentReference: params.paymentReference || null,
    isAdvancePayment: true,
    advanceDepositId: params.depositId,
    cashierId: params.cashierId || null,
    branchId: params.branchId || null,
    notes: params.notes || `Advance deposit receipt`,
  }).returning();
  return { receiptId: receipt.id, receiptNumber };
}

async function expireOverdueBlockingRequests(): Promise<void> {
  const now = new Date();
  const expired = await db.execute(sql`
    SELECT id, bed_id FROM bed_blocking_requests
    WHERE status = 'PENDING_PAYMENT' AND expires_at IS NOT NULL AND expires_at < ${now}
  `);
  for (const row of expired.rows as ExpiredRow[]) {
    await db.update(bedBlockingRequestsTable).set({
      status: "EXPIRED",
      cancelledReason: "Auto-expired: advance not collected within timeout period",
    }).where(eq(bedBlockingRequestsTable.id, row.id));
  }
}

async function checkAndRecordUtilizationAlert(admissionId: number, patientId: number): Promise<{ alertType: string; message: string } | null> {
  const depositBalance = await getDepositBalance(admissionId);
  const runningBillTotal = await getRunningBillTotal(admissionId);
  if (depositBalance <= 0) return null;

  const utilizationPercent = Math.round((runningBillTotal / depositBalance) * 100);

  let alertType = "";
  let message = "";

  if (utilizationPercent >= UTILIZATION_CRITICAL_THRESHOLD) {
    alertType = "critical";
    message = "Deposit exhausted. Non-emergency services may be soft-blocked. Immediate top-up required.";
  } else if (utilizationPercent >= UTILIZATION_WARNING_THRESHOLD) {
    alertType = "warning";
    message = `Deposit utilization at ${utilizationPercent}%. Please arrange for additional deposit.`;
  } else {
    return null;
  }

  const existing = await db.execute(sql`
    SELECT id FROM ipd_utilization_alerts
    WHERE admission_id = ${admissionId} AND alert_type = ${alertType} AND acknowledged = false
    LIMIT 1
  `);

  if ((existing.rows as AlertRow[]).length === 0) {
    await db.insert(ipdUtilizationAlertsTable).values({
      admissionId,
      patientId,
      alertType,
      utilizationPercent,
      depositBalance: String(depositBalance),
      runningBillTotal: String(runningBillTotal),
      message,
    });
  }

  return { alertType, message };
}

async function checkBillingClearanceForDischarge(admissionId: number): Promise<{ cleared: boolean; message: string }> {
  try {
    const tableCheck = await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables WHERE table_name = 'ipd_running_bills'
      ) as table_exists
    `);
    if (!(tableCheck.rows[0] as TableExistsRow).table_exists) {
      return { cleared: true, message: "IPD billing not configured — billing clearance not required" };
    }

    const totalCharges = await getRunningBillTotal(admissionId);
    if (totalCharges <= 0) {
      return { cleared: true, message: "No running bill charges — billing clearance granted" };
    }

    const depositBalance = await getDepositBalance(admissionId);
    const balanceDue = totalCharges - depositBalance;

    if (balanceDue > 0) {
      return {
        cleared: false,
        message: `Outstanding balance of ₹${balanceDue.toFixed(2)} must be settled before discharge. Use IPD Advance Deposits > Final Bill to process.`,
      };
    }

    return { cleared: true, message: "Billing clearance approved — deposits cover all charges" };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { cleared: false, message: `Billing clearance check failed: ${msg}. Please resolve before discharge.` };
  }
}

router.post("/ipd/bed-blocking", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { patientId, bedId, admissionType, expectedAdmissionDate, costEstimate, notes } = req.body as {
      patientId: number; bedId: number; admissionType?: string; expectedAdmissionDate?: string;
      costEstimate?: number; notes?: string;
    };
    if (!patientId || !bedId) {
      res.status(400).json({ error: "patientId and bedId are required" });
      return;
    }

    if (!(await patientInScope(req, res, patientId))) return;

    await expireOverdueBlockingRequests();

    const [bed] = await db.select().from(bedsTable).where(eq(bedsTable.id, bedId));
    if (!bed) { res.status(404).json({ error: "Bed not found" }); return; }
    if (bed.status !== "available") { res.status(400).json({ error: "Bed is not available" }); return; }

    const type = admissionType || "general";
    const estimate = Number(costEstimate) || 0;
    const advPct = ADVANCE_PERCENT[type] || 25;
    const advRequired = Math.round(estimate * advPct / 100 * 100) / 100;

    const expiresAt = new Date(Date.now() + BED_BLOCKING_TIMEOUT_HOURS * 60 * 60 * 1000);

    const [request] = await db.insert(bedBlockingRequestsTable).values({
      patientId,
      bedId,
      admissionType: type,
      expectedAdmissionDate: expectedAdmissionDate ? new Date(expectedAdmissionDate) : null,
      costEstimate: String(estimate),
      advanceRequired: String(advRequired),
      status: "PENDING_PAYMENT",
      expiresAt,
      notes,
      createdBy: req.user?.userId || null,
    }).returning();

    res.status(201).json(request);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/ipd/bed-blocking/:id/pay", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { amount, paymentMode, paymentReference } = req.body as {
      amount: number; paymentMode?: string; paymentReference?: string;
    };

    const [request] = await db.select().from(bedBlockingRequestsTable).where(eq(bedBlockingRequestsTable.id, id));
    if (!request) { res.status(404).json({ error: "Bed blocking request not found" }); return; }
    if (!(await patientInScope(req, res, request.patientId))) return;

    if (request.status === "EXPIRED") {
      res.status(400).json({ error: "This bed blocking request has expired. Please create a new one." }); return;
    }
    if (request.status !== "PENDING_PAYMENT") {
      res.status(400).json({ error: `Cannot pay for request in status: ${request.status}` }); return;
    }

    if (request.expiresAt && new Date(request.expiresAt) < new Date()) {
      await db.update(bedBlockingRequestsTable).set({ status: "EXPIRED", cancelledReason: "Auto-expired: advance not collected within timeout period" }).where(eq(bedBlockingRequestsTable.id, id));
      res.status(400).json({ error: "This bed blocking request has expired. Please create a new one." }); return;
    }

    const payAmount = Number(amount) || 0;
    if (payAmount < Number(request.advanceRequired)) {
      res.status(400).json({ error: `Minimum advance required is ${request.advanceRequired}` }); return;
    }

    const depositNumber = await generateDepositNumber(req.user?.branchId || undefined);
    const [deposit] = await db.insert(ipdAdvanceDepositsTable).values({
      depositNumber,
      patientId: request.patientId,
      bedBlockingId: id,
      depositType: "pre_admission",
      amount: String(payAmount),
      paymentMode: paymentMode || "cash",
      paymentReference: paymentReference || null,
      createdBy: req.user?.userId || null,
    }).returning();

    const { receiptId, receiptNumber } = await createAdvanceReceipt({
      patientId: request.patientId,
      amount: payAmount,
      paymentMode: paymentMode || "cash",
      paymentReference,
      depositId: deposit.id,
      branchId: req.user?.branchId || undefined,
      cashierId: req.user?.userId || null,
      notes: `Pre-admission advance for bed blocking #${id}`,
    });

    await db.update(ipdAdvanceDepositsTable).set({ receiptId }).where(eq(ipdAdvanceDepositsTable.id, deposit.id));

    await db.update(bedBlockingRequestsTable).set({
      advanceCollected: String(payAmount),
      status: "BED_BLOCKED",
    }).where(eq(bedBlockingRequestsTable.id, id));

    await db.update(bedsTable).set({
      status: "reserved",
      patientId: request.patientId,
    }).where(eq(bedsTable.id, request.bedId));

    emitAdvanceDepositReceived({
      orgId: Number(req.user?.orgId ?? 0),
      deposit: {
        id: deposit.id,
        deposit_number: deposit.depositNumber,
        deposit_type: deposit.depositType,
        patient_id: deposit.patientId,
        admission_id: deposit.admissionId,
        bed_blocking_id: deposit.bedBlockingId,
        amount: deposit.amount,
        payment_mode: deposit.paymentMode,
        payment_reference: deposit.paymentReference,
        created_at: deposit.createdAt,
      },
      receipt: { id: receiptId, receipt_number: receiptNumber },
      branchId: req.user?.branchId ?? null,
      depositBalanceAfter: null,
    });

    res.json({
      request: { ...request, status: "BED_BLOCKED", advanceCollected: String(payAmount) },
      deposit: { ...deposit, receiptId },
      receiptNumber,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/ipd/bed-blocking/:id/cancel", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { reason } = req.body as { reason?: string };

    const [request] = await db.select().from(bedBlockingRequestsTable).where(eq(bedBlockingRequestsTable.id, id));
    if (!request) { res.status(404).json({ error: "Bed blocking request not found" }); return; }
    if (!(await patientInScope(req, res, request.patientId))) return;

    if (request.status === "CANCELLED" || request.status === "CONVERTED" || request.status === "EXPIRED") {
      res.status(400).json({ error: `Cannot cancel request in status: ${request.status}` }); return;
    }

    await db.update(bedBlockingRequestsTable).set({
      status: "CANCELLED",
      cancelledReason: reason || "Cancelled by user",
    }).where(eq(bedBlockingRequestsTable.id, id));

    if (request.status === "BED_BLOCKED") {
      await db.update(bedsTable).set({ status: "available", patientId: null }).where(eq(bedsTable.id, request.bedId));
    }

    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/bed-blocking", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    await expireOverdueBlockingRequests();

    const status = req.query.status as string | undefined;
    const scope = resolveRequestBranchScope(req);
    const conditions = [];
    if (status) conditions.push(sql`bbr.status = ${status}`);
    if (scope !== null) conditions.push(sql`(p.registration_branch_id IS NULL OR ${sql.raw(branchScopeRawClause(scope, "p.registration_branch_id"))})`);

    const whereClause = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;

    const result = await db.execute(sql`
      SELECT bbr.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        b.bed_number,
        w.name as ward_name
      FROM bed_blocking_requests bbr
      LEFT JOIN patients p ON bbr.patient_id = p.id
      LEFT JOIN beds b ON bbr.bed_id = b.id
      LEFT JOIN wards w ON b.ward_id = w.id
      ${whereClause}
      ORDER BY bbr.created_at DESC
    `);

    res.json(result.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/bed-blocking/:id", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const [bbr] = await db.select().from(bedBlockingRequestsTable).where(eq(bedBlockingRequestsTable.id, id));
    if (!bbr) { res.status(404).json({ error: "Not found" }); return; }
    if (!(await patientInScope(req, res, bbr.patientId))) return;
    const result = await db.execute(sql`
      SELECT bbr.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        b.bed_number, w.name as ward_name
      FROM bed_blocking_requests bbr
      LEFT JOIN patients p ON bbr.patient_id = p.id
      LEFT JOIN beds b ON bbr.bed_id = b.id
      LEFT JOIN wards w ON b.ward_id = w.id
      WHERE bbr.id = ${id}
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/ipd/deposits", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { patientId, admissionId, depositType, amount, paymentMode, paymentReference, notes } = req.body as {
      patientId: number; admissionId?: number; depositType?: string; amount: number;
      paymentMode?: string; paymentReference?: string; notes?: string;
    };
    if (!patientId || !amount) {
      res.status(400).json({ error: "patientId and amount are required" }); return;
    }

    if (!(await patientInScope(req, res, patientId))) return;
    if (admissionId && !(await admissionInScope(req, res, admissionId))) return;

    const depositNumber = await generateDepositNumber(req.user?.branchId || undefined);
    const [deposit] = await db.insert(ipdAdvanceDepositsTable).values({
      depositNumber,
      patientId,
      admissionId: admissionId || null,
      depositType: depositType || "admission",
      amount: String(Number(amount)),
      paymentMode: paymentMode || "cash",
      paymentReference: paymentReference || null,
      notes,
      createdBy: req.user?.userId || null,
    }).returning();

    const { receiptId, receiptNumber } = await createAdvanceReceipt({
      patientId,
      amount: Number(amount),
      paymentMode: paymentMode || "cash",
      paymentReference,
      depositId: deposit.id,
      branchId: req.user?.branchId || undefined,
      cashierId: req.user?.userId || null,
      notes: `Advance deposit ${depositNumber}`,
    });

    await db.update(ipdAdvanceDepositsTable).set({ receiptId }).where(eq(ipdAdvanceDepositsTable.id, deposit.id));

    let depositBalanceAfter: number | null = null;
    if (admissionId) {
      const currentBalance = await getDepositBalance(admissionId);
      const newBalance = currentBalance + Number(amount);
      depositBalanceAfter = newBalance;

      await db.insert(ipdDepositLedgerTable).values({
        admissionId,
        patientId,
        depositId: deposit.id,
        entryType: depositType === "topup" ? "topup" : "deposit",
        amount: String(Number(amount)),
        runningBalance: String(newBalance),
        description: `${depositType === "topup" ? "Top-up" : "Advance"} deposit via ${paymentMode || "cash"} (Receipt: ${receiptNumber})`,
        referenceType: "deposit",
        referenceId: deposit.id,
        createdBy: req.user?.userId || null,
      });
    }

    emitAdvanceDepositReceived({
      orgId: Number(req.user?.orgId ?? 0),
      deposit: {
        id: deposit.id,
        deposit_number: deposit.depositNumber,
        deposit_type: deposit.depositType,
        patient_id: deposit.patientId,
        admission_id: deposit.admissionId,
        bed_blocking_id: deposit.bedBlockingId,
        amount: deposit.amount,
        payment_mode: deposit.paymentMode,
        payment_reference: deposit.paymentReference,
        created_at: deposit.createdAt,
      },
      receipt: { id: receiptId, receipt_number: receiptNumber },
      branchId: req.user?.branchId ?? null,
      depositBalanceAfter,
    });

    res.status(201).json({ ...deposit, receiptId, receiptNumber });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/deposits", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const admissionId = req.query.admissionId ? parseInt(req.query.admissionId as string) : undefined;
    const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
    const scope = resolveRequestBranchScope(req);

    const conditions = [];
    if (admissionId) conditions.push(sql`d.admission_id = ${admissionId}`);
    if (patientId) conditions.push(sql`d.patient_id = ${patientId}`);
    if (scope !== null) conditions.push(sql`(p.registration_branch_id IS NULL OR ${sql.raw(branchScopeRawClause(scope, "p.registration_branch_id"))})`);

    const whereClause = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;

    const result = await db.execute(sql`
      SELECT d.*, r.receipt_number,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn
      FROM ipd_advance_deposits d
      LEFT JOIN patients p ON d.patient_id = p.id
      LEFT JOIN payment_receipts r ON d.receipt_id = r.id
      ${whereClause}
      ORDER BY d.created_at DESC
    `);

    res.json(result.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/deposits/ledger", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const admissionId = req.query.admissionId ? parseInt(req.query.admissionId as string) : undefined;
    if (!admissionId) { res.status(400).json({ error: "admissionId required" }); return; }
    if (!(await admissionInScope(req, res, admissionId))) return;

    const result = await db.execute(sql`
      SELECT l.*,
        concat(p.first_name, ' ', p.last_name) as patient_name
      FROM ipd_deposit_ledger l
      LEFT JOIN patients p ON l.patient_id = p.id
      WHERE l.admission_id = ${admissionId}
      ORDER BY l.created_at ASC
    `);

    res.json(result.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/ipd/deposits/topup", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { patientId, admissionId, amount, paymentMode, paymentReference, notes } = req.body as {
      patientId: number; admissionId: number; amount: number;
      paymentMode?: string; paymentReference?: string; notes?: string;
    };
    if (!patientId || !admissionId || !amount) {
      res.status(400).json({ error: "patientId, admissionId, and amount are required" }); return;
    }

    if (!(await admissionInScope(req, res, admissionId))) return;

    const depositNumber = await generateDepositNumber(req.user?.branchId || undefined);
    const [deposit] = await db.insert(ipdAdvanceDepositsTable).values({
      depositNumber,
      patientId,
      admissionId,
      depositType: "topup",
      amount: String(Number(amount)),
      paymentMode: paymentMode || "cash",
      paymentReference: paymentReference || null,
      notes,
      createdBy: req.user?.userId || null,
    }).returning();

    const { receiptId, receiptNumber } = await createAdvanceReceipt({
      patientId,
      amount: Number(amount),
      paymentMode: paymentMode || "cash",
      paymentReference,
      depositId: deposit.id,
      branchId: req.user?.branchId || undefined,
      cashierId: req.user?.userId || null,
      notes: `Top-up deposit ${depositNumber} for admission #${admissionId}`,
    });

    await db.update(ipdAdvanceDepositsTable).set({ receiptId }).where(eq(ipdAdvanceDepositsTable.id, deposit.id));

    const currentBalance = await getDepositBalance(admissionId);
    const newBalance = currentBalance + Number(amount);

    await db.insert(ipdDepositLedgerTable).values({
      admissionId,
      patientId,
      depositId: deposit.id,
      entryType: "topup",
      amount: String(Number(amount)),
      runningBalance: String(newBalance),
      description: `Top-up deposit via ${paymentMode || "cash"} (Receipt: ${receiptNumber})`,
      referenceType: "deposit",
      referenceId: deposit.id,
      createdBy: req.user?.userId || null,
    });

    emitAdvanceDepositReceived({
      orgId: Number(req.user?.orgId ?? 0),
      deposit: {
        id: deposit.id,
        deposit_number: deposit.depositNumber,
        deposit_type: deposit.depositType,
        patient_id: deposit.patientId,
        admission_id: deposit.admissionId,
        bed_blocking_id: deposit.bedBlockingId,
        amount: deposit.amount,
        payment_mode: deposit.paymentMode,
        payment_reference: deposit.paymentReference,
        created_at: deposit.createdAt,
      },
      receipt: { id: receiptId, receipt_number: receiptNumber },
      branchId: req.user?.branchId ?? null,
      depositBalanceAfter: newBalance,
    });

    res.status(201).json({ deposit: { ...deposit, receiptId, receiptNumber }, newBalance });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/ipd/running-bills", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { admissionId, patientId, chargeCategory, description, quantity, unitRate, departmentName, orderedBy } = req.body as {
      admissionId: number; patientId: number; chargeCategory: string; description: string;
      quantity?: number; unitRate: number; departmentName?: string; orderedBy?: string;
    };
    if (!admissionId || !patientId || !chargeCategory || !description || !unitRate) {
      res.status(400).json({ error: "admissionId, patientId, chargeCategory, description, and unitRate are required" }); return;
    }

    if (!(await admissionInScope(req, res, admissionId))) return;

    const qty = Number(quantity) || 1;
    const rate = Number(unitRate);
    const calculatedAmount = Math.round(qty * rate * 100) / 100;

    const [bill] = await db.insert(ipdRunningBillsTable).values({
      admissionId,
      patientId,
      chargeCategory,
      description,
      quantity: qty,
      unitRate: String(rate),
      amount: String(calculatedAmount),
      departmentName: departmentName || null,
      orderedBy: orderedBy || null,
    }).returning();

    await checkAndRecordUtilizationAlert(admissionId, patientId);

    res.status(201).json(bill);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.patch("/ipd/running-bills/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { chargeCategory, description, quantity, unitRate, departmentName } = req.body as {
      chargeCategory?: string; description?: string; quantity?: number; unitRate?: number; departmentName?: string;
    };

    const [existing] = await db.select().from(ipdRunningBillsTable).where(eq(ipdRunningBillsTable.id, id));
    if (!existing) { res.status(404).json({ error: "Running bill item not found" }); return; }
    if (!(await admissionInScope(req, res, existing.admissionId))) return;
    if (existing.isFinalBilled) { res.status(400).json({ error: "Cannot update a finalized charge" }); return; }

    const newQty = quantity !== undefined ? Number(quantity) : Number(existing.quantity);
    const newRate = unitRate !== undefined ? Number(unitRate) : Number(existing.unitRate);
    const newAmount = Math.round(newQty * newRate * 100) / 100;

    const updateValues: Record<string, string | number | null> = {
      quantity: newQty,
      unitRate: String(newRate),
      amount: String(newAmount),
    };
    if (chargeCategory) updateValues.chargeCategory = chargeCategory;
    if (description) updateValues.description = description;
    if (departmentName !== undefined) updateValues.departmentName = departmentName;

    const [updated] = await db.update(ipdRunningBillsTable).set(updateValues).where(eq(ipdRunningBillsTable.id, id)).returning();

    await checkAndRecordUtilizationAlert(existing.admissionId, existing.patientId);

    res.json(updated);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.delete("/ipd/running-bills/:id", requireAuth, requireRbac("ipd",null,null,"void"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const [existing] = await db.select().from(ipdRunningBillsTable).where(eq(ipdRunningBillsTable.id, id));
    if (!existing) { res.status(404).json({ error: "Running bill item not found" }); return; }
    if (!(await admissionInScope(req, res, existing.admissionId))) return;
    if (existing.isFinalBilled) { res.status(400).json({ error: "Cannot delete a finalized charge" }); return; }

    await db.execute(sql`DELETE FROM ipd_running_bills WHERE id = ${id}`);
    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/running-bills", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const admissionId = req.query.admissionId ? parseInt(req.query.admissionId as string) : undefined;
    if (!admissionId) { res.status(400).json({ error: "admissionId required" }); return; }
    if (!(await admissionInScope(req, res, admissionId))) return;

    const result = await db.execute(sql`
      SELECT * FROM ipd_running_bills
      WHERE admission_id = ${admissionId}
      ORDER BY charge_date DESC
    `);

    res.json(result.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/running-bills/summary", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const admissionId = req.query.admissionId ? parseInt(req.query.admissionId as string) : undefined;
    if (!admissionId) { res.status(400).json({ error: "admissionId required" }); return; }
    if (!(await admissionInScope(req, res, admissionId))) return;

    const totalCharges = await getRunningBillTotal(admissionId);
    const depositBalance = await getDepositBalance(admissionId);

    const categoryResult = await db.execute(sql`
      SELECT charge_category, SUM(amount) as total
      FROM ipd_running_bills
      WHERE admission_id = ${admissionId} AND is_final_billed = false
      GROUP BY charge_category
      ORDER BY total DESC
    `);

    const chargeCountResult = await db.execute(sql`
      SELECT COUNT(*) as count FROM ipd_running_bills
      WHERE admission_id = ${admissionId} AND is_final_billed = false
    `);

    const utilizationPercent = depositBalance > 0 ? Math.round((totalCharges / depositBalance) * 100) : 0;

    let alertStatus = "green";
    let alertMessage = "";
    if (utilizationPercent >= UTILIZATION_CRITICAL_THRESHOLD) {
      alertStatus = "critical";
      alertMessage = "Deposit exhausted. Non-emergency services may be soft-blocked. Immediate top-up required.";
    } else if (utilizationPercent >= UTILIZATION_WARNING_THRESHOLD) {
      alertStatus = "warning";
      alertMessage = `Deposit utilization at ${utilizationPercent}%. Please arrange for additional deposit.`;
    }

    const alertsResult = await db.execute(sql`
      SELECT * FROM ipd_utilization_alerts
      WHERE admission_id = ${admissionId} AND acknowledged = false
      ORDER BY created_at DESC
    `);

    res.json({
      admissionId,
      totalCharges,
      depositBalance,
      utilizationPercent,
      alertStatus,
      alertMessage,
      chargeBreakdown: categoryResult.rows as CategoryRow[],
      chargeCount: Number((chargeCountResult.rows[0] as CountRow).count) || 0,
      activeAlerts: alertsResult.rows,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/utilization-alerts", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const admissionId = req.query.admissionId ? parseInt(req.query.admissionId as string) : undefined;
    const scope = resolveRequestBranchScope(req);
    const conditions = [sql`a.acknowledged = false`];
    if (admissionId) conditions.push(sql`a.admission_id = ${admissionId}`);
    if (scope !== null) conditions.push(sql`(p.registration_branch_id IS NULL OR ${sql.raw(branchScopeRawClause(scope, "p.registration_branch_id"))})`);

    const whereClause = sql.join(conditions, sql` AND `);
    const result = await db.execute(sql`
      SELECT a.*, concat(p.first_name, ' ', p.last_name) as patient_name
      FROM ipd_utilization_alerts a
      LEFT JOIN patients p ON a.patient_id = p.id
      WHERE ${whereClause}
      ORDER BY a.created_at DESC
    `);
    res.json(result.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.patch("/ipd/utilization-alerts/:id/acknowledge", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const [a] = await db.select().from(ipdUtilizationAlertsTable).where(eq(ipdUtilizationAlertsTable.id, id));
    if (!a) { res.status(404).json({ error: "Alert not found" }); return; }
    if (!(await patientInScope(req, res, a.patientId))) return;
    await db.update(ipdUtilizationAlertsTable).set({
      acknowledged: true,
      acknowledgedBy: req.user?.userId || null,
      acknowledgedAt: new Date(),
    }).where(eq(ipdUtilizationAlertsTable.id, id));
    res.json({ success: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/ipd/discharge-billing/finalize", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { admissionId } = req.body as { admissionId: number };
    if (!admissionId) { res.status(400).json({ error: "admissionId required" }); return; }
    if (!(await admissionInScope(req, res, admissionId))) return;

    const [admission] = await db.select().from(ipdAdmissionsTable).where(eq(ipdAdmissionsTable.id, admissionId));
    if (!admission) { res.status(404).json({ error: "Admission not found" }); return; }

    const chargesResult = await db.execute(sql`
      SELECT charge_category, description, quantity, unit_rate, amount, charge_date, department_name
      FROM ipd_running_bills
      WHERE admission_id = ${admissionId}
      ORDER BY charge_date ASC
    `);

    const depositsDetail = await db.execute(sql`
      SELECT d.deposit_number, d.deposit_type, d.amount, d.payment_mode, d.created_at, r.receipt_number
      FROM ipd_advance_deposits d
      LEFT JOIN payment_receipts r ON d.receipt_id = r.id
      WHERE d.admission_id = ${admissionId}
      ORDER BY d.created_at ASC
    `);

    const charges = chargesResult.rows as ChargeRow[];
    const totalCharges = charges.reduce((sum: number, r) => sum + Number(r.amount), 0);
    const depositBalance = await getDepositBalance(admissionId);
    const totalDeposited = await getTotalDeposited(admissionId);
    const balanceDue = Math.max(0, Math.round((totalCharges - depositBalance) * 100) / 100);
    const refundAmount = Math.max(0, Math.round((depositBalance - totalCharges) * 100) / 100);

    const categoryTotals: Record<string, number> = {};
    for (const row of charges) {
      const cat = row.charge_category;
      categoryTotals[cat] = (categoryTotals[cat] || 0) + Number(row.amount);
    }

    res.json({
      admissionId,
      patientId: admission.patientId,
      charges,
      categoryTotals,
      totalCharges,
      deposits: depositsDetail.rows as DepositDetailRow[],
      totalDeposited,
      netDepositBalance: depositBalance,
      balanceDue,
      refundAmount,
      status: refundAmount > 0 ? "refund_due" : balanceDue > 0 ? "balance_due" : "settled",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/ipd/discharge-billing/clearance", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { admissionId } = req.body as { admissionId: number };
    if (!admissionId) { res.status(400).json({ error: "admissionId required" }); return; }
    if (!(await admissionInScope(req, res, admissionId))) return;

    const [admission] = await db.select().from(ipdAdmissionsTable).where(eq(ipdAdmissionsTable.id, admissionId));
    if (!admission) { res.status(404).json({ error: "Admission not found" }); return; }

    const alreadyFinalized = await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM ipd_deposit_ledger
        WHERE admission_id = ${admissionId} AND reference_type = 'discharge'
      ) as done
    `);
    if ((alreadyFinalized.rows[0] as ExistsRow).done) {
      res.json({ cleared: true, message: "Billing clearance already processed for this admission.", refundAmount: 0 });
      return;
    }

    const totalCharges = await getRunningBillTotal(admissionId);
    const depositBalance = await getDepositBalance(admissionId);
    const balanceDue = totalCharges - depositBalance;

    if (balanceDue > 0) {
      res.json({
        cleared: false,
        message: `Outstanding balance of ₹${balanceDue.toFixed(2)} must be settled before discharge.`,
        balanceDue,
      });
      return;
    }

    await db.execute(sql`
      UPDATE ipd_running_bills SET is_final_billed = true WHERE admission_id = ${admissionId}
    `);

    if (depositBalance > totalCharges) {
      const remainingDeposit = depositBalance - totalCharges;

      await db.insert(ipdDepositLedgerTable).values({
        admissionId,
        patientId: admission.patientId,
        entryType: "adjustment",
        amount: String(totalCharges),
        runningBalance: String(remainingDeposit),
        description: `Final bill settlement — ₹${totalCharges.toFixed(2)} applied against charges`,
        referenceType: "discharge",
        createdBy: req.user?.userId || null,
      });
    } else {
      await db.insert(ipdDepositLedgerTable).values({
        admissionId,
        patientId: admission.patientId,
        entryType: "adjustment",
        amount: String(depositBalance),
        runningBalance: "0",
        description: `Final bill settlement — full deposit of ₹${depositBalance.toFixed(2)} applied against charges`,
        referenceType: "discharge",
        createdBy: req.user?.userId || null,
      });
    }

    const refundAmount = Math.max(0, depositBalance - totalCharges);

    res.json({
      cleared: true,
      message: refundAmount > 0
        ? `Billing clearance granted. Refund of ₹${refundAmount.toFixed(2)} due to patient.`
        : "Billing clearance granted. Discharge may proceed.",
      refundAmount,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/ipd/refunds", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { admissionId, patientId, refundAmount, refundMode, reason } = req.body as {
      admissionId: number; patientId: number; refundAmount: number; refundMode?: string; reason?: string;
    };
    if (!admissionId || !patientId || !refundAmount) {
      res.status(400).json({ error: "admissionId, patientId, and refundAmount are required" }); return;
    }

    if (!(await admissionInScope(req, res, admissionId))) return;

    const depositBalance = await getDepositBalance(admissionId);
    const runningBillTotal = await getRunningBillTotal(admissionId);
    const refundableAmount = Math.max(0, depositBalance - runningBillTotal);

    if (Number(refundAmount) > refundableAmount + 0.01) {
      res.status(400).json({
        error: `Refund amount ₹${Number(refundAmount).toFixed(2)} exceeds refundable balance of ₹${refundableAmount.toFixed(2)} (deposits: ₹${depositBalance.toFixed(2)}, charges: ₹${runningBillTotal.toFixed(2)})`,
      }); return;
    }

    const unclaimedAfter = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const [refund] = await db.insert(ipdRefundsTable).values({
      admissionId,
      patientId,
      refundAmount: String(Number(refundAmount)),
      refundMode: refundMode || null,
      reason: reason || null,
      status: "requested",
      requestedBy: req.user?.userId || null,
      unclaimedAfter,
    }).returning();

    res.status(201).json(refund);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.patch("/ipd/refunds/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { action, refundMode, refundReference } = req.body as {
      action: string; refundMode?: string; refundReference?: string;
    };

    const [refund] = await db.select().from(ipdRefundsTable).where(eq(ipdRefundsTable.id, id));
    if (!refund) { res.status(404).json({ error: "Refund not found" }); return; }
    if (!(await admissionInScope(req, res, refund.admissionId))) return;

    const userId = req.user?.userId || null;

    if (action === "approve") {
      if (refund.status !== "requested") { res.status(400).json({ error: "Can only approve requested refunds" }); return; }
      const [updated] = await db.update(ipdRefundsTable).set({
        status: "approved",
        approvedBy: userId,
        approvedAt: new Date(),
      }).where(eq(ipdRefundsTable.id, id)).returning();
      res.json(updated);
    } else if (action === "process") {
      if (refund.status !== "approved") { res.status(400).json({ error: "Can only process approved refunds" }); return; }

      const refundUpdates: Record<string, string | number | Date | null> = {
        status: "processed",
        processedBy: userId,
        processedAt: new Date(),
      };
      if (refundMode) refundUpdates.refundMode = refundMode;
      if (refundReference) refundUpdates.refundReference = refundReference;

      const [updated] = await db.update(ipdRefundsTable).set(refundUpdates).where(eq(ipdRefundsTable.id, id)).returning();

      const currentBalance = await getDepositBalance(refund.admissionId);
      const newBalance = currentBalance - Number(refund.refundAmount);
      const ledgerBalance = Math.max(0, newBalance);

      await db.insert(ipdDepositLedgerTable).values({
        admissionId: refund.admissionId,
        patientId: refund.patientId,
        entryType: "refund",
        amount: String(refund.refundAmount),
        runningBalance: String(ledgerBalance),
        description: `Refund processed via ${refundMode || refund.refundMode || "cash"}`,
        referenceType: "refund",
        referenceId: refund.id,
        createdBy: userId,
      });

      emitAdvanceDepositRefunded({
        orgId: Number(req.user?.orgId ?? 0),
        refund: {
          id: updated.id,
          admission_id: updated.admissionId,
          patient_id: updated.patientId,
          refund_amount: updated.refundAmount,
          refund_mode: updated.refundMode,
          refund_reference: updated.refundReference,
          reason: updated.reason,
          processed_by: updated.processedBy,
          processed_at: updated.processedAt,
        },
        branchId: req.user?.branchId ?? null,
        depositBalanceAfter: ledgerBalance,
      });

      res.json(updated);
    } else if (action === "collect") {
      if (refund.status !== "processed") { res.status(400).json({ error: "Can only collect processed refunds" }); return; }
      const [updated] = await db.update(ipdRefundsTable).set({
        status: "collected",
        collectedAt: new Date(),
      }).where(eq(ipdRefundsTable.id, id)).returning();
      res.json(updated);
    } else if (action === "unclaimed") {
      const [updated] = await db.update(ipdRefundsTable).set({
        status: "unclaimed",
      }).where(eq(ipdRefundsTable.id, id)).returning();
      res.json(updated);
    } else {
      res.status(400).json({ error: "Invalid action. Use: approve, process, collect, or unclaimed" }); return;
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/refunds", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const admissionId = req.query.admissionId ? parseInt(req.query.admissionId as string) : undefined;
    const status = req.query.status as string | undefined;

    const scope = resolveRequestBranchScope(req);
    const conditions = [];
    if (admissionId) conditions.push(sql`r.admission_id = ${admissionId}`);
    if (status) conditions.push(sql`r.status = ${status}`);
    if (scope !== null) conditions.push(sql`(p.registration_branch_id IS NULL OR ${sql.raw(branchScopeRawClause(scope, "p.registration_branch_id"))})`);

    const whereClause = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;

    const result = await db.execute(sql`
      SELECT r.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn
      FROM ipd_refunds r
      LEFT JOIN patients p ON r.patient_id = p.id
      ${whereClause}
      ORDER BY r.created_at DESC
    `);

    res.json(result.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

router.get("/ipd/deposit-dashboard", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const scope = resolveRequestBranchScope(req);
    const branchClause = scope === null
      ? sql`TRUE`
      : sql`(a.branch_id IS NULL OR ${sql.raw(branchScopeRawClause(scope, "a.branch_id"))})`;
    const result = await db.execute(sql`
      SELECT
        a.id as admission_id,
        a.patient_id,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        b.bed_number,
        w.name as ward_name,
        a.admission_date,
        EXTRACT(DAY FROM NOW() - a.admission_date)::int as admission_days,
        COALESCE((SELECT SUM(amount) FROM ipd_running_bills WHERE admission_id = a.id AND is_final_billed = false), 0) as running_bill_total,
        COALESCE((SELECT SUM(
          CASE WHEN entry_type IN ('deposit', 'topup') THEN amount
               WHEN entry_type IN ('adjustment', 'refund', 'write_off') THEN -amount
               ELSE 0 END
        ) FROM ipd_deposit_ledger WHERE admission_id = a.id), 0) as deposit_balance,
        COALESCE((SELECT SUM(amount) FROM ipd_advance_deposits WHERE admission_id = a.id), 0) as total_deposited
      FROM ipd_admissions a
      LEFT JOIN patients p ON a.patient_id = p.id
      LEFT JOIN beds b ON a.bed_id = b.id
      LEFT JOIN wards w ON b.ward_id = w.id
      WHERE a.status = 'admitted' AND ${branchClause}
      ORDER BY a.admission_date DESC
    `);

    const dashboard = (result.rows as DashboardRow[]).map((row) => {
      const depositBalance = Number(row.deposit_balance) || 0;
      const runningBill = Number(row.running_bill_total) || 0;
      const balance = depositBalance - runningBill;
      const utilizationPercent = depositBalance > 0 ? Math.round((runningBill / depositBalance) * 100) : 0;

      let balanceIndicator = "green";
      if (depositBalance <= 0) balanceIndicator = "black";
      else if (balance / depositBalance < 0.2) balanceIndicator = "red";
      else if (balance / depositBalance < 0.4) balanceIndicator = "yellow";

      return {
        ...row,
        balance,
        utilizationPercent,
        balanceIndicator,
      };
    });

    res.json(dashboard);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

export { checkBillingClearanceForDischarge };
export default router;
