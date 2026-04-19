import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope } from "../lib/branch-scope";

const router = Router();
router.use("/pharmacy/billing", requireAuth, requirePharmacyAccess("pos_billing"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

function branchScopeSql(req: any, alias = "", column = "branch_id") {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return sql`TRUE`;
  if (scope.length === 0) return sql`FALSE`;
  const col = alias ? sql.raw(`${alias}.${column}`) : sql.raw(column);
  return sql`${col} = ANY(${scope}::int[])`;
}

// ===================== TPA / INSURANCE MASTER =====================

router.get("/pharmacy/billing/tpa", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT t.*,
        (SELECT count(*) FROM insurance_claims ic WHERE ic.tpa_id = t.id) as claim_count,
        (SELECT COALESCE(SUM(claim_amount),0) FROM insurance_claims ic WHERE ic.tpa_id = t.id) as total_claims
      FROM tpa_insurance_master t ORDER BY t.tpa_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/billing/tpa", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    tpa_name: z.string().min(1),
    insurance_company: z.string().min(1),
    contact_person: z.string().optional(),
    phone: z.string().optional(),
    email: z.string().optional(),
    empanelment_number: z.string().optional(),
    claim_submission_mode: z.enum(["online", "offline"]).default("online"),
    payment_cycle_days: z.number().default(30),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO tpa_insurance_master (tpa_name, insurance_company, contact_person, phone, email, empanelment_number, claim_submission_mode, payment_cycle_days)
      VALUES (${d.tpa_name}, ${d.insurance_company}, ${d.contact_person || null}, ${d.phone || null}, ${d.email || null}, ${d.empanelment_number || null}, ${d.claim_submission_mode}, ${d.payment_cycle_days})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.put("/pharmacy/billing/tpa/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    tpa_name: z.string().min(1),
    insurance_company: z.string().min(1),
    contact_person: z.string().optional(),
    phone: z.string().optional(),
    email: z.string().optional(),
    empanelment_number: z.string().optional(),
    claim_submission_mode: z.enum(["online", "offline"]).default("online"),
    payment_cycle_days: z.number().default(30),
    is_active: z.boolean().default(true),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      UPDATE tpa_insurance_master SET tpa_name=${d.tpa_name}, insurance_company=${d.insurance_company},
        contact_person=${d.contact_person || null}, phone=${d.phone || null}, email=${d.email || null},
        empanelment_number=${d.empanelment_number || null}, claim_submission_mode=${d.claim_submission_mode},
        payment_cycle_days=${d.payment_cycle_days}, is_active=${d.is_active}, updated_at=now()
      WHERE id=${id} RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== CREDIT ACCOUNTS =====================

router.get("/pharmacy/billing/credit-accounts", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`SELECT * FROM credit_accounts ORDER BY account_name`);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/billing/credit-accounts", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    account_name: z.string().min(1),
    account_type: z.enum(["corporate", "govt", "staff"]),
    credit_limit: z.number().default(0),
    payment_cycle_days: z.number().default(30),
    contact_person: z.string().optional(),
    phone: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO credit_accounts (account_name, account_type, credit_limit, payment_cycle_days, contact_person, phone)
      VALUES (${d.account_name}, ${d.account_type}, ${d.credit_limit}, ${d.payment_cycle_days}, ${d.contact_person || null}, ${d.phone || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.put("/pharmacy/billing/credit-accounts/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    account_name: z.string().min(1),
    account_type: z.enum(["corporate", "govt", "staff"]),
    credit_limit: z.number().default(0),
    payment_cycle_days: z.number().default(30),
    contact_person: z.string().optional(),
    phone: z.string().optional(),
    is_active: z.boolean().default(true),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      UPDATE credit_accounts SET account_name=${d.account_name}, account_type=${d.account_type},
        credit_limit=${d.credit_limit}, payment_cycle_days=${d.payment_cycle_days},
        contact_person=${d.contact_person || null}, phone=${d.phone || null}, is_active=${d.is_active}, updated_at=now()
      WHERE id=${id} RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== PHARMACY BILLS =====================

router.get("/pharmacy/billing/bills", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const billType = req.query.bill_type as string || null;
  const status = req.query.payment_status as string || null;
  const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
  try {
    let cond = branchScopeSql(req, "pb");
    if (billType) cond = sql`${cond} AND pb.bill_type = ${billType}`;
    if (status) cond = sql`${cond} AND pb.payment_status = ${status}`;
    const rows = await db.execute(sql`
      SELECT pb.*, pp.name as patient_name, t.tpa_name, t.insurance_company,
        ca.account_name as credit_account_name
      FROM pharmacy_bills pb
      LEFT JOIN pharm_patients pp ON pb.patient_id = pp.id
      LEFT JOIN tpa_insurance_master t ON pb.tpa_id = t.id
      LEFT JOIN credit_accounts ca ON pb.credit_account_id = ca.id
      WHERE ${cond}
      ORDER BY pb.created_at DESC LIMIT ${limit}
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/billing/bills/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const row = await db.execute(sql`
      SELECT pb.*, pp.name as patient_name, pp.phone as patient_phone,
        t.tpa_name, t.insurance_company, ca.account_name as credit_account_name
      FROM pharmacy_bills pb
      LEFT JOIN pharm_patients pp ON pb.patient_id = pp.id
      LEFT JOIN tpa_insurance_master t ON pb.tpa_id = t.id
      LEFT JOIN credit_accounts ca ON pb.credit_account_id = ca.id
      WHERE pb.id = ${id} AND ${branchScopeSql(req,"pb")}
    `);
    if (!row.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/billing/bills", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    patient_id: z.number().optional(),
    prescription_id: z.number().optional(),
    bill_type: z.enum(["OPD", "IPD", "retail", "insurance"]),
    admission_id: z.number().optional(),
    pos_transaction_id: z.number().optional(),
    credit_account_id: z.number().optional(),
    tpa_id: z.number().optional(),
    items: z.array(z.object({
      drug_name: z.string(),
      generic_name: z.string().optional(),
      batch_no: z.string().optional(),
      qty: z.number(),
      mrp: z.number(),
      discount: z.number().default(0),
      gst_rate: z.number().default(0),
      gst_amount: z.number().default(0),
      amount: z.number(),
      hsn_code: z.string().optional(),
    })).min(1),
    subtotal: z.number(),
    discount_amount: z.number().default(0),
    discount_type: z.string().optional(),
    gst_amount: z.number().default(0),
    net_amount: z.number(),
    payment_status: z.enum(["paid", "credit", "insurance_pending", "partially_paid"]).default("paid"),
    payment_mode: z.string().optional(),
    payment_reference: z.string().optional(),
    policy_number: z.string().optional(),
    preauth_code: z.string().optional(),
    customer_name: z.string().optional(),
    customer_phone: z.string().optional(),
    notes: z.string().optional(),
    created_by: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const seqResult = await db.execute(sql`SELECT nextval('pharmacy_bill_number_seq') as num`);
    const billNum = `PB-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;

    const result = await db.execute(sql`
      INSERT INTO pharmacy_bills (bill_number, patient_id, prescription_id, bill_type, admission_id, pos_transaction_id,
        credit_account_id, tpa_id, items, subtotal, discount_amount, discount_type, gst_amount, net_amount,
        payment_status, payment_mode, payment_reference, policy_number, preauth_code, customer_name, customer_phone, notes, created_by)
      VALUES (${billNum}, ${d.patient_id || null}, ${d.prescription_id || null}, ${d.bill_type}, ${d.admission_id || null},
        ${d.pos_transaction_id || null}, ${d.credit_account_id || null}, ${d.tpa_id || null},
        ${JSON.stringify(d.items)}::jsonb, ${d.subtotal}, ${d.discount_amount}, ${d.discount_type || null},
        ${d.gst_amount}, ${d.net_amount}, ${d.payment_status}, ${d.payment_mode || null},
        ${d.payment_reference || null}, ${d.policy_number || null}, ${d.preauth_code || null},
        ${d.customer_name || null}, ${d.customer_phone || null}, ${d.notes || null}, ${d.created_by || null})
      RETURNING *
    `);

    if (d.credit_account_id && d.payment_status === 'credit') {
      await db.execute(sql`
        UPDATE credit_accounts SET current_outstanding = current_outstanding + ${d.net_amount}, updated_at = now()
        WHERE id = ${d.credit_account_id}
      `);
    }

    if (d.bill_type === 'insurance' && d.tpa_id) {
      const claimSeq = await db.execute(sql`SELECT nextval('insurance_claim_number_seq') as num`);
      const claimNum = `CLM-${String((claimSeq.rows[0] as any).num).padStart(6, '0')}`;
      await db.execute(sql`
        INSERT INTO insurance_claims (pharmacy_bill_id, tpa_id, claim_number, claim_amount, status)
        VALUES (${(result.rows[0] as any).id}, ${d.tpa_id}, ${claimNum}, ${d.net_amount}, 'submitted')
      `);
    }

    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/billing/bills/:id/payment", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    payment_status: z.enum(["paid", "credit", "insurance_pending", "partially_paid"]),
    payment_mode: z.string().optional(),
    payment_reference: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      UPDATE pharmacy_bills SET payment_status=${d.payment_status},
        payment_mode=${d.payment_mode || null}, payment_reference=${d.payment_reference || null}, updated_at=now()
      WHERE id=${id} AND ${branchScopeSql(req,"pharmacy_bills")} RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// IPD charge posting
router.post("/pharmacy/billing/ipd-charges", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    admission_id: z.number(),
    patient_id: z.number(),
    items: z.array(z.object({
      drug_name: z.string(),
      generic_name: z.string().optional(),
      batch_no: z.string().optional(),
      qty: z.number(),
      mrp: z.number(),
      discount: z.number().default(0),
      gst_rate: z.number().default(0),
      gst_amount: z.number().default(0),
      amount: z.number(),
    })).min(1),
    created_by: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const subtotal = d.items.reduce((s, it) => s + it.amount, 0);
    const gstTotal = d.items.reduce((s, it) => s + it.gst_amount, 0);
    const netAmount = subtotal + gstTotal;

    const seqResult = await db.execute(sql`SELECT nextval('pharmacy_bill_number_seq') as num`);
    const billNum = `PB-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;

    const result = await db.execute(sql`
      INSERT INTO pharmacy_bills (bill_number, patient_id, bill_type, admission_id, items, subtotal, gst_amount, net_amount,
        payment_status, created_by)
      VALUES (${billNum}, ${d.patient_id}, 'IPD', ${d.admission_id}, ${JSON.stringify(d.items)}::jsonb,
        ${subtotal}, ${gstTotal}, ${netAmount}, 'credit', ${d.created_by || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== INSURANCE CLAIMS =====================

router.get("/pharmacy/billing/claims", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const status = req.query.status as string || null;
  const tpaId = req.query.tpa_id ? validId(req.query.tpa_id as string) : null;
  try {
    let cond = sql`1=1`;
    if (status) cond = sql`${cond} AND ic.status = ${status}`;
    if (tpaId) cond = sql`${cond} AND ic.tpa_id = ${tpaId}`;
    const rows = await db.execute(sql`
      SELECT ic.*, pb.bill_number, pb.net_amount as bill_amount, pb.bill_type,
        t.tpa_name, t.insurance_company,
        pp.name as patient_name, pb.policy_number, pb.preauth_code
      FROM insurance_claims ic
      JOIN pharmacy_bills pb ON ic.pharmacy_bill_id = pb.id
      JOIN tpa_insurance_master t ON ic.tpa_id = t.id
      LEFT JOIN pharm_patients pp ON pb.patient_id = pp.id
      WHERE ${cond}
      ORDER BY ic.created_at DESC LIMIT 100
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/billing/claims/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    status: z.enum(["submitted", "under_review", "approved", "partially_approved", "rejected", "paid"]),
    approved_amount: z.number().optional(),
    rejected_amount: z.number().optional(),
    rejection_reason: z.string().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    let dateUpdates = sql``;
    if (['approved', 'partially_approved'].includes(d.status)) dateUpdates = sql`, approved_at = now()`;
    if (d.status === 'paid') dateUpdates = sql`, paid_at = now()`;

    const result = await db.execute(sql`
      UPDATE insurance_claims SET status=${d.status},
        approved_amount=COALESCE(${d.approved_amount || null}, approved_amount),
        rejected_amount=COALESCE(${d.rejected_amount || null}, rejected_amount),
        rejection_reason=COALESCE(${d.rejection_reason || null}, rejection_reason),
        notes=COALESCE(${d.notes || null}, notes),
        updated_at=now() ${dateUpdates}
      WHERE id=${id} RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }

    if (d.status === 'paid' || d.status === 'approved') {
      const claim = result.rows[0] as any;
      await db.execute(sql`UPDATE pharmacy_bills SET payment_status='paid', updated_at=now() WHERE id=${claim.pharmacy_bill_id}`);
    }

    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== BILLING STATS =====================

router.get("/pharmacy/billing/stats", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM pharmacy_bills WHERE created_at > now() - interval '24 hours') as today_bills,
        (SELECT COALESCE(SUM(net_amount),0) FROM pharmacy_bills WHERE payment_status='paid' AND created_at > now() - interval '24 hours') as today_revenue,
        (SELECT count(*) FROM insurance_claims WHERE status IN ('submitted','under_review')) as pending_claims,
        (SELECT COALESCE(SUM(claim_amount),0) FROM insurance_claims WHERE status IN ('submitted','under_review')) as pending_claim_amount,
        (SELECT COALESCE(SUM(current_outstanding),0) FROM credit_accounts WHERE is_active=true) as total_outstanding,
        (SELECT count(*) FROM pharmacy_bills WHERE payment_status='insurance_pending') as insurance_pending_bills,
        (SELECT count(*) FROM pharmacy_bills WHERE payment_status='credit') as credit_bills
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

export default router;
