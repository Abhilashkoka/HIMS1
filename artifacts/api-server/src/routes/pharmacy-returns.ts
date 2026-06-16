import { paramId } from "../lib/query";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope, branchScopeSql } from "../lib/branch-scope";

const router = Router();
router.use("/pharmacy/returns", requireAuth, requirePharmacyAccess("returns"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

router.get("/pharmacy/returns", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const returnType = req.query.return_type as string || null;
  const status = req.query.status as string || null;
  const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
  try {
    const scope = resolveRequestBranchScope(req);
    let cond = branchScopeSql(scope, "pr.branch_id") ?? sql`TRUE`;
    if (returnType) cond = sql`${cond} AND pr.return_type = ${returnType}`;
    if (status) cond = sql`${cond} AND pr.status = ${status}`;
    const rows = await db.execute(sql`
      SELECT pr.*, pp.name as patient_name
      FROM pharmacy_returns pr
      LEFT JOIN pharm_patients pp ON pr.patient_id = pp.id
      WHERE ${cond}
      ORDER BY pr.created_at DESC LIMIT ${limit}
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/returns/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const row = await db.execute(sql`
      SELECT pr.*, pp.name as patient_name, pp.phone as patient_phone
      FROM pharmacy_returns pr
      LEFT JOIN pharm_patients pp ON pr.patient_id = pp.id
      WHERE pr.id = ${id} AND ${branchScopeSql(resolveRequestBranchScope(req), "pr.branch_id") ?? sql`TRUE`}
    `);
    if (!row.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/returns/lookup-bill/:billNumber", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const billNumber = String(req.params.billNumber).trim();
  if (!billNumber) { res.status(400).json({ error: "Bill number required" }); return; }
  try {
    const bill = await db.execute(sql`
      SELECT pb.*, pp.name as patient_name, pp.phone as patient_phone
      FROM pharmacy_bills pb
      LEFT JOIN pharm_patients pp ON pb.patient_id = pp.id
      WHERE pb.bill_number = ${billNumber} AND pb.payment_status != 'refunded' AND ${branchScopeSql(resolveRequestBranchScope(req), "pb.branch_id") ?? sql`TRUE`}
      LIMIT 1
    `);
    if (!bill.rows.length) {
      const posTxn = await db.execute(sql`
        SELECT t.*, t.transaction_number as bill_number
        FROM pos_transactions t
        WHERE t.transaction_number = ${billNumber} AND t.status = 'completed' AND ${branchScopeSql(resolveRequestBranchScope(req), "t.branch_id") ?? sql`TRUE`}
        LIMIT 1
      `);
      if (!posTxn.rows.length) { res.status(404).json({ error: "Bill not found or already refunded" }); return; }
      res.json({ source: 'pos', ...posTxn.rows[0] });
      return;
    }
    res.json({ source: 'pharmacy_bill', ...bill.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/returns/ipd-items/:admissionId", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const admissionId = paramId(req.params.admissionId);
  if (!admissionId) { res.status(400).json({ error: "Invalid admission id" }); return; }
  try {
    const bills = await db.execute(sql`
      SELECT pb.id, pb.bill_number, pb.items, pb.created_at
      FROM pharmacy_bills pb
      WHERE pb.admission_id = ${admissionId} AND pb.bill_type = 'IPD' AND ${branchScopeSql(resolveRequestBranchScope(req), "pb.branch_id") ?? sql`TRUE`}
      ORDER BY pb.created_at
    `);
    const allItems: any[] = [];
    for (const bill of bills.rows as any[]) {
      const items = typeof bill.items === 'string' ? JSON.parse(bill.items) : bill.items || [];
      items.forEach((it: any) => {
        allItems.push({
          ...it,
          bill_id: bill.id,
          bill_number: bill.bill_number,
          issued_at: bill.created_at,
          return_qty: 0,
          condition: 'good',
          selected: false,
        });
      });
    }
    res.json({ admission_id: admissionId, items: allItems, bill_count: bills.rows.length });
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/returns", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    return_type: z.enum(["patient_return", "IPD_discharge_return", "expired_return", "vendor_return", "damaged_return"]),
    original_bill_id: z.number().optional(),
    original_bill_number: z.string().optional(),
    patient_id: z.number().optional(),
    admission_id: z.number().optional(),
    items: z.array(z.object({
      drug_name: z.string(),
      generic_name: z.string().optional(),
      drug_id: z.number().nullable().optional(),
      batch_no: z.string().optional(),
      expiry: z.string().optional(),
      qty_returned: z.number().min(1),
      mrp: z.number().default(0),
      refund_line_total: z.number().default(0),
      reason: z.string().optional(),
      condition: z.enum(["good", "opened", "damaged", "expired"]).default("good"),
    })).min(1),
    total_refund_amount: z.number(),
    refund_mode: z.enum(["cash", "credit_note", "bill_adjustment"]).default("cash"),
    stock_action: z.enum(["reinstate", "quarantine", "dispose"]).default("reinstate"),
    return_reason: z.string().optional(),
    approved_by: z.string().min(1),
    notes: z.string().optional(),
    created_by: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;

    if (d.return_type === 'patient_return' && d.original_bill_id) {
      const bill = await db.execute(sql`SELECT id, created_at FROM pharmacy_bills WHERE id = ${d.original_bill_id} LIMIT 1`);
      if (!bill.rows.length) { res.status(400).json({ error: "Original bill not found" }); return; }
    }

    const itemsWithActions = d.items.map(it => {
      let itemStockAction = d.stock_action;
      if (it.condition === 'expired') itemStockAction = 'dispose';
      else if (it.condition === 'damaged' || it.condition === 'opened') itemStockAction = 'quarantine';
      else itemStockAction = 'reinstate';
      return { ...it, stock_action: itemStockAction };
    });

    const seqResult = await db.execute(sql`SELECT nextval('pharmacy_return_number_seq') as num`);
    const returnNum = `RET-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;

    const overallStockAction = itemsWithActions.every(it => it.stock_action === 'reinstate') ? 'reinstate'
      : itemsWithActions.every(it => it.stock_action === 'dispose') ? 'dispose' : 'quarantine';

    const scope = resolveRequestBranchScope(req);
    const branchId = scope === null ? null : (scope[0] ?? null);
    const result = await db.execute(sql`
      INSERT INTO pharmacy_returns (branch_id, return_number, return_type, original_bill_id, original_bill_number,
        patient_id, admission_id, items, total_refund_amount, refund_mode, stock_action,
        return_reason, approved_by, status, notes, created_by)
      VALUES (${branchId}, ${returnNum}, ${d.return_type}, ${d.original_bill_id || null}, ${d.original_bill_number || null},
        ${d.patient_id || null}, ${d.admission_id || null}, ${JSON.stringify(itemsWithActions)}::jsonb,
        ${d.total_refund_amount}, ${d.refund_mode}, ${overallStockAction},
        ${d.return_reason || null}, ${d.approved_by}, 'approved', ${d.notes || null}, ${d.created_by || null})
      RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/returns/:id/status", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    status: z.enum(["pending", "approved", "completed", "rejected"]),
    approved_by: z.string().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      UPDATE pharmacy_returns SET status=${d.status},
        approved_by=COALESCE(${d.approved_by || null}, approved_by),
        notes=COALESCE(${d.notes || null}, notes), updated_at=now()
      WHERE id=${id} AND ${branchScopeSql(resolveRequestBranchScope(req), "branch_id") ?? sql`TRUE`} RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/returns/stats/summary", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const bs = branchScopeSql(resolveRequestBranchScope(req), "branch_id") ?? sql`TRUE`;
    const stats = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM pharmacy_returns WHERE created_at > now() - interval '24 hours' AND ${bs}) as today_returns,
        (SELECT COALESCE(SUM(total_refund_amount),0) FROM pharmacy_returns WHERE status IN ('approved','completed') AND created_at > now() - interval '24 hours' AND ${bs}) as today_refunds,
        (SELECT count(*) FROM pharmacy_returns WHERE status = 'pending' AND ${bs}) as pending_returns,
        (SELECT count(*) FROM pharmacy_returns WHERE return_type = 'patient_return' AND ${bs}) as patient_returns,
        (SELECT count(*) FROM pharmacy_returns WHERE return_type = 'IPD_discharge_return' AND ${bs}) as ipd_returns,
        (SELECT count(*) FROM pharmacy_returns WHERE return_type = 'expired_return' AND ${bs}) as expired_returns,
        (SELECT count(*) FROM pharmacy_returns WHERE return_type = 'vendor_return' AND ${bs}) as vendor_returns,
        (SELECT count(*) FROM pharmacy_returns WHERE return_type = 'damaged_return' AND ${bs}) as damaged_returns,
        (SELECT count(*) FROM pharmacy_returns WHERE stock_action = 'reinstate' AND status IN ('approved','completed') AND ${bs}) as reinstated,
        (SELECT count(*) FROM pharmacy_returns WHERE stock_action = 'quarantine' AND status IN ('approved','completed') AND ${bs}) as quarantined,
        (SELECT count(*) FROM pharmacy_returns WHERE stock_action = 'dispose' AND status IN ('approved','completed') AND ${bs}) as disposed
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/returns/reports/by-type", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const days = parseInt(req.query.days as string) || 30;
  try {
    const rows = await db.execute(sql`
      SELECT return_type, count(*) as count,
        COALESCE(SUM(total_refund_amount),0) as total_amount,
        COUNT(*) FILTER (WHERE stock_action='reinstate') as reinstated,
        COUNT(*) FILTER (WHERE stock_action='quarantine') as quarantined,
        COUNT(*) FILTER (WHERE stock_action='dispose') as disposed
      FROM pharmacy_returns
      WHERE created_at > now() - (${days} || ' days')::interval AND ${branchScopeSql(resolveRequestBranchScope(req), "branch_id") ?? sql`TRUE`}
      GROUP BY return_type ORDER BY count DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

export default router;
