import { Router, type Request, type Response, type NextFunction } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { pool } from "@workspace/db";
import { branchFilterRaw as branchFilter, resolveRequestBranchScope } from "../lib/branch-scope";
import { emitVisitCreated, emitVisitCancelled } from "../services/public-api/domain-events";
import { paramId } from "../lib/query";

const router = Router();

function sanitizeError(err: any): string {
  if (err.code === "23505") return "A record with this identifier already exists";
  if (err.code === "23503") return "Referenced record not found";
  return "Internal server error";
}

import { requireUserBranchId } from "../lib/branch-scope";

function getUserBranchId(req: Request, res: Response, bodyBranchId?: any): number | null {
  return requireUserBranchId(req, res, bodyBranchId);
}

const VALID_STATUS_TRANSITIONS: Record<string, string[]> = {
  registered_unpaid: ["registered_paid", "cancelled"],
  registered_paid: ["nurse_assessed", "cancelled"],
  nurse_assessed: ["in_consultation", "cancelled"],
  in_consultation: ["consultation_complete"],
  consultation_complete: ["investigations_pending", "prescription_collected", "visit_complete"],
  investigations_pending: ["prescription_collected", "visit_complete"],
  prescription_collected: ["visit_complete"],
};

const PAYMENT_REQUIRED_BEFORE: string[] = ["nurse_assessed", "in_consultation", "consultation_complete"];

async function generateVisitNumber(branchId: number): Promise<string> {
  const year = new Date().getFullYear();
  const branchRes = await pool.query("SELECT code FROM auth_branches WHERE id = $1", [branchId]);
  const branchCode = branchRes.rows[0]?.code || "GEN";
  const seqRes = await pool.query("SELECT nextval('visit_number_seq') as seq");
  const seq = seqRes.rows[0].seq.toString().padStart(7, "0");
  return `OPD/${year}/${branchCode}/${seq}`;
}

async function generateReceiptNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const seqRes = await pool.query(
    "SELECT COALESCE(MAX(id), 0) + 1 as next_id FROM opd_visit_payments"
  );
  const seq = seqRes.rows[0].next_id.toString().padStart(7, "0");
  return `RCP/${year}/${seq}`;
}

async function recalcVisitBilling(client: any, visitId: number): Promise<void> {
  const billRes = await client.query(
    `SELECT COALESCE(SUM(net_amount), 0) as total_billed 
     FROM opd_billing_items WHERE visit_id = $1 AND status NOT IN ('cancelled','waived')`,
    [visitId]
  );
  const paidRes = await client.query(
    `SELECT COALESCE(SUM(amount), 0) as total_paid FROM opd_visit_payments WHERE visit_id = $1`,
    [visitId]
  );
  const totalBilled = parseFloat(billRes.rows[0].total_billed);
  const totalPaid = parseFloat(paidRes.rows[0].total_paid);
  const billingStatus = totalPaid >= totalBilled && totalBilled > 0 ? "paid" : totalPaid > 0 ? "partial" : "unpaid";
  await client.query(
    `UPDATE opd_visits SET total_billed = $1, total_paid = $2, billing_status = $3, updated_at = NOW() WHERE id = $4`,
    [totalBilled, totalPaid, billingStatus, visitId]
  );
}

router.post("/opd/visits/register", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { appointment_id, patient_id, doctor_id, department_id, visit_type, chief_complaint, notes } = req.body;
    const branchId = getUserBranchId(req, res, req.body.branch_id); if (branchId === null) return;
    const userId = (req as any).user?.id;

    if (!patient_id || !doctor_id) {
      res.status(400).json({ error: "patient_id and doctor_id are required" });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      if (appointment_id) {
        const apt = await client.query(
          "SELECT id, status, consultation_fees, department_id FROM opd_appointments WHERE id = $1",
          [appointment_id]
        );
        if (!apt.rows[0]) { await client.query("ROLLBACK"); res.status(404).json({ error: "Appointment not found" }); return; }
        if (!["booked", "confirmed"].includes(apt.rows[0].status)) {
          await client.query("ROLLBACK");
          res.status(400).json({ error: `Cannot check in appointment with status: ${apt.rows[0].status}` });
          return;
        }
        const existingVisit = await client.query(
          "SELECT id FROM opd_visits WHERE appointment_id = $1", [appointment_id]
        );
        if (existingVisit.rows[0]) {
          await client.query("ROLLBACK");
          res.status(409).json({ error: "Visit already registered for this appointment" });
          return;
        }
        await client.query(
          "UPDATE opd_appointments SET status = 'checked_in', check_in_time = NOW(), updated_at = NOW() WHERE id = $1",
          [appointment_id]
        );
      }

      const visitNumber = await generateVisitNumber(branchId);
      const consultFees = appointment_id
        ? (await client.query("SELECT consultation_fees FROM opd_appointments WHERE id = $1", [appointment_id])).rows[0]?.consultation_fees || 0
        : req.body.consultation_fees || 0;
      const deptId = department_id || (appointment_id
        ? (await client.query("SELECT department_id FROM opd_appointments WHERE id = $1", [appointment_id])).rows[0]?.department_id
        : null);

      const visitRes = await client.query(
        `INSERT INTO opd_visits 
         (visit_number, patient_id, doctor_id, branch_id, appointment_id, department_id, visit_date, 
          visit_type, visit_status, billing_status, consultation_fees, total_billed, chief_complaint, notes,
          registered_by, status)
         VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, 'registered_unpaid', 'unpaid', $8, $8, $9, $10, $11, 'active')
         RETURNING *`,
        [visitNumber, patient_id, doctor_id, branchId, appointment_id || null, deptId,
         visit_type || "new", consultFees, chief_complaint || null, notes || null, userId]
      );
      const visit = visitRes.rows[0];

      if (parseFloat(consultFees) > 0) {
        const netAmount = parseFloat(consultFees);
        await client.query(
          `INSERT INTO opd_billing_items 
           (visit_id, item_type, item_name, item_code, quantity, unit_price, net_amount, status, created_by)
           VALUES ($1, 'consultation', 'Consultation Fee', 'CONSULT', 1, $2, $2, 'pending', $3)`,
          [visit.id, netAmount, userId]
        );
      }

      await client.query("COMMIT");

      const patientRes = await pool.query(
        "SELECT first_name, last_name, uhid FROM patients WHERE id = $1", [patient_id]
      );
      const doctorRes = await pool.query(
        "SELECT first_name, last_name FROM doctors WHERE id = $1", [doctor_id]
      );

      emitVisitCreated({
        orgId: Number((req as any).user?.orgId ?? 0),
        visit,
      });

      res.status(201).json({
        ...visit,
        patient_name: `${patientRes.rows[0]?.first_name || ""} ${patientRes.rows[0]?.last_name || ""}`.trim(),
        patient_uhid: patientRes.rows[0]?.uhid,
        doctor_name: `${doctorRes.rows[0]?.first_name || ""} ${doctorRes.rows[0]?.last_name || ""}`.trim(),
      });
    } catch (txErr) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/visits", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { date, doctor_id, visit_status, patient_id, from_date, to_date } = req.query as Record<string, string>;
    const bf = branchFilter(req, "v", 1);
    let conditions = [bf.clause];
    let params: any[] = [...bf.params];
    let pi = bf.nextParam;

    if (date) { conditions.push(`v.visit_date::date = $${pi}`); params.push(date); pi++; }
    if (doctor_id) { conditions.push(`v.doctor_id = $${pi}`); params.push(parseInt(doctor_id)); pi++; }
    if (visit_status) { conditions.push(`v.visit_status = $${pi}`); params.push(visit_status); pi++; }
    if (patient_id) { conditions.push(`v.patient_id = $${pi}`); params.push(parseInt(patient_id)); pi++; }
    if (from_date) { conditions.push(`v.visit_date::date >= $${pi}`); params.push(from_date); pi++; }
    if (to_date) { conditions.push(`v.visit_date::date <= $${pi}`); params.push(to_date); pi++; }

    const r = await pool.query(
      `SELECT v.*, 
        p.first_name || ' ' || p.last_name as patient_name, p.uhid as patient_uhid, p.phone as patient_phone,
        d.first_name || ' ' || d.last_name as doctor_name,
        a.appointment_number, a.token_number
       FROM opd_visits v
       LEFT JOIN patients p ON v.patient_id = p.id
       LEFT JOIN doctors d ON v.doctor_id = d.id
       LEFT JOIN opd_appointments a ON v.appointment_id = a.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY v.visit_date DESC
       LIMIT 200`,
      params
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/visits/stats", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const date = (req.query.date as string) || new Date().toISOString().slice(0, 10);
    const bf = branchFilter(req, "v", 2);
    const r = await pool.query(
      `SELECT 
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE v.visit_status = 'registered_unpaid') as unpaid,
        COUNT(*) FILTER (WHERE v.visit_status = 'registered_paid') as paid,
        COUNT(*) FILTER (WHERE v.visit_status = 'nurse_assessed') as nurse_assessed,
        COUNT(*) FILTER (WHERE v.visit_status = 'in_consultation') as in_consultation,
        COUNT(*) FILTER (WHERE v.visit_status = 'consultation_complete') as consultation_complete,
        COUNT(*) FILTER (WHERE v.visit_status = 'visit_complete') as visit_complete,
        COUNT(*) FILTER (WHERE v.visit_status = 'cancelled') as cancelled,
        COALESCE(SUM(v.total_paid), 0) as total_collected
       FROM opd_visits v
       WHERE v.visit_date::date = $1 AND ${bf.clause}`,
      [date, ...bf.params]
    );
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/visits/checkin-ready", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const date = (req.query.date as string) || new Date().toISOString().slice(0, 10);
    const bf = branchFilter(req, "a", 2);
    const r = await pool.query(
      `SELECT a.id as appointment_id, a.appointment_number, a.token_number, a.slot_start, a.slot_end,
        a.appointment_type, a.consultation_fees, a.patient_id, a.doctor_id, a.department_id,
        p.first_name || ' ' || p.last_name as patient_name, p.uhid as patient_uhid, p.phone as patient_phone,
        d.first_name || ' ' || d.last_name as doctor_name
       FROM opd_appointments a
       LEFT JOIN patients p ON a.patient_id = p.id
       LEFT JOIN doctors d ON a.doctor_id = d.id
       WHERE a.appointment_date = $1 AND a.status IN ('booked','confirmed') AND ${bf.clause}
       ORDER BY a.slot_start, a.token_number`,
      [date, ...bf.params]
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/visits/:id", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const r = await pool.query(
      `SELECT v.*,
        p.first_name || ' ' || p.last_name as patient_name, p.uhid as patient_uhid, 
        p.phone as patient_phone, p.date_of_birth, p.gender, p.blood_group,
        d.first_name || ' ' || d.last_name as doctor_name, d.specialization,
        a.appointment_number, a.token_number, a.appointment_type
       FROM opd_visits v
       LEFT JOIN patients p ON v.patient_id = p.id
       LEFT JOIN doctors d ON v.doctor_id = d.id
       LEFT JOIN opd_appointments a ON v.appointment_id = a.id
       WHERE v.id = $1 AND ${bf.clause}`,
      [id, ...bf.params]
    );
    if (!r.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }

    const billingItems = await pool.query(
      "SELECT * FROM opd_billing_items WHERE visit_id = $1 ORDER BY created_at", [id]
    );
    const payments = await pool.query(
      "SELECT * FROM opd_visit_payments WHERE visit_id = $1 ORDER BY payment_date", [id]
    );

    res.json({
      ...r.rows[0],
      billing_items: billingItems.rows,
      payments: payments.rows,
    });
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.patch("/opd/visits/:id/status", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { status } = req.body;
    if (!status) { res.status(400).json({ error: "status is required" }); return; }

    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(
      `SELECT id, visit_status, billing_status, total_billed, total_paid FROM opd_visits WHERE id = $1 AND ${bf.clause}`,
      [id, ...bf.params]
    );
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }

    const current = visit.rows[0].visit_status;
    const allowed = VALID_STATUS_TRANSITIONS[current];
    if (!allowed || !allowed.includes(status)) {
      res.status(400).json({ error: `Cannot transition from '${current}' to '${status}'` });
      return;
    }

    if (PAYMENT_REQUIRED_BEFORE.includes(status)) {
      const billed = parseFloat(visit.rows[0].total_billed);
      const paid = parseFloat(visit.rows[0].total_paid);
      if (billed > 0 && paid < billed) {
        res.status(402).json({
          error: "Payment required before proceeding",
          total_billed: billed,
          total_paid: paid,
          balance_due: billed - paid,
        });
        return;
      }
    }

    const updates: string[] = ["visit_status = $2", "updated_at = NOW()"];
    const updateParams: any[] = [id, status];
    if (status === "in_consultation") {
      updates.push("consultation_started_at = NOW()");
    }
    if (status === "consultation_complete") {
      updates.push("consultation_ended_at = NOW()");
    }
    if (status === "cancelled") {
      if (visit.rows[0].appointment_id) {
        await pool.query(
          "UPDATE opd_appointments SET status = 'cancelled', updated_at = NOW() WHERE id = $1",
          [visit.rows[0].appointment_id]
        );
      }
    }

    await pool.query(
      `UPDATE opd_visits SET ${updates.join(", ")} WHERE id = $1`,
      updateParams
    );

    const updated = await pool.query("SELECT * FROM opd_visits WHERE id = $1", [id]);

    if (status === "cancelled" && updated.rows[0]) {
      emitVisitCancelled({
        orgId: Number((req as any).user?.orgId ?? 0),
        visit: updated.rows[0],
      });
    }

    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/billing-items", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const { item_type, item_name, item_code, quantity, unit_price, discount_pct, discount_amt, tax_pct } = req.body;
    const userId = (req as any).user?.id;

    if (!item_name || !unit_price) {
      res.status(400).json({ error: "item_name and unit_price are required" });
      return;
    }

    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id, visit_status FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    if (["visit_complete", "cancelled"].includes(visit.rows[0].visit_status)) {
      res.status(400).json({ error: "Cannot add items to a completed or cancelled visit" });
      return;
    }

    const qty = quantity || 1;
    const price = parseFloat(unit_price);
    const discPct = parseFloat(discount_pct || "0");
    const discAmt = parseFloat(discount_amt || "0");
    const txPct = parseFloat(tax_pct || "0");
    const subtotal = qty * price;
    const discountTotal = discAmt > 0 ? discAmt : subtotal * (discPct / 100);
    const taxable = subtotal - discountTotal;
    const taxAmt = taxable * (txPct / 100);
    const netAmount = taxable + taxAmt;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query(
        `INSERT INTO opd_billing_items 
         (visit_id, item_type, item_name, item_code, quantity, unit_price, 
          discount_pct, discount_amt, tax_pct, tax_amt, net_amount, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', $12)
         RETURNING *`,
        [visitId, item_type || "procedure", item_name, item_code || null, qty, price,
         discPct, discountTotal, txPct, taxAmt, netAmount, userId]
      );
      await recalcVisitBilling(client, visitId);
      await client.query("COMMIT");
      res.status(201).json(r.rows[0]);
    } catch (txErr) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/visits/:id/billing-items", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    const r = await pool.query(
      "SELECT * FROM opd_billing_items WHERE visit_id = $1 ORDER BY created_at", [visitId]
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.delete("/opd/visits/:id/billing-items/:itemId", requireAuth, requireRbac("opd",null,null,"void"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const itemId = (paramId(req.params.itemId) ?? NaN);

    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id, visit_status FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query(
        "UPDATE opd_billing_items SET status = 'cancelled' WHERE id = $1 AND visit_id = $2 RETURNING *",
        [itemId, visitId]
      );
      if (!r.rows[0]) { await client.query("ROLLBACK"); res.status(404).json({ error: "Billing item not found" }); return; }
      await recalcVisitBilling(client, visitId);
      await client.query("COMMIT");
      res.json({ message: "Item cancelled", item: r.rows[0] });
    } catch (txErr) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/payments", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const { payment_mode, amount, reference_number, notes } = req.body;
    const userId = (req as any).user?.id;

    if (!amount || parseFloat(amount) <= 0) {
      res.status(400).json({ error: "Valid payment amount is required" });
      return;
    }
    if (!["cash", "card", "upi", "insurance", "wallet", "bank_transfer"].includes(payment_mode || "cash")) {
      res.status(400).json({ error: "Invalid payment mode" });
      return;
    }

    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id, visit_status, total_billed, total_paid FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }

    const receiptNumber = await generateReceiptNumber();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query(
        `INSERT INTO opd_visit_payments 
         (visit_id, payment_mode, amount, reference_number, receipt_number, received_by, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [visitId, payment_mode || "cash", parseFloat(amount), reference_number || null, receiptNumber, userId, notes || null]
      );
      await recalcVisitBilling(client, visitId);

      const updatedVisit = await client.query("SELECT total_billed, total_paid, billing_status, visit_status FROM opd_visits WHERE id = $1", [visitId]);
      const v = updatedVisit.rows[0];
      if (v.visit_status === "registered_unpaid" && v.billing_status === "paid") {
        await client.query("UPDATE opd_visits SET visit_status = 'registered_paid', updated_at = NOW() WHERE id = $1", [visitId]);
      }

      await client.query("COMMIT");
      res.status(201).json({
        payment: r.rows[0],
        billing_summary: {
          total_billed: parseFloat(v.total_billed),
          total_paid: parseFloat(v.total_paid) + parseFloat(amount),
          billing_status: v.billing_status,
        },
      });
    } catch (txErr) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/visits/:id/billing-summary", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(
      `SELECT total_billed, total_paid, billing_status, consultation_fees FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]
    );
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    const items = await pool.query(
      "SELECT * FROM opd_billing_items WHERE visit_id = $1 AND status != 'cancelled' ORDER BY created_at", [visitId]
    );
    const payments = await pool.query(
      "SELECT * FROM opd_visit_payments WHERE visit_id = $1 ORDER BY payment_date", [visitId]
    );
    const v = visit.rows[0];
    res.json({
      total_billed: parseFloat(v.total_billed),
      total_paid: parseFloat(v.total_paid),
      balance_due: parseFloat(v.total_billed) - parseFloat(v.total_paid),
      billing_status: v.billing_status,
      consultation_fees: parseFloat(v.consultation_fees),
      items: items.rows,
      payments: payments.rows,
    });
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/nurse-assessment", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const userId = (req as any).user?.id;
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(
      `SELECT id, visit_status FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]
    );
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    if (!["registered_paid", "nurse_assessed"].includes(visit.rows[0].visit_status)) {
      res.status(400).json({ error: `Cannot record assessment for visit with status: ${visit.rows[0].visit_status}` });
      return;
    }

    const {
      bp_systolic, bp_diastolic, pulse, temperature, spo2, respiratory_rate,
      height_cm, weight_kg, blood_sugar_mg, pain_score,
      chief_complaint, history_of_present_illness, allergies_noted,
      current_medications, triage_category, nurse_notes
    } = req.body;

    const heightVal = height_cm ? parseFloat(height_cm) : null;
    const weightVal = weight_kg ? parseFloat(weight_kg) : null;
    const bmi = (heightVal && weightVal && heightVal > 0) ? parseFloat((weightVal / ((heightVal / 100) ** 2)).toFixed(1)) : null;

    const existing = await pool.query("SELECT id FROM opd_nurse_assessments WHERE visit_id = $1", [visitId]);

    let result;
    if (existing.rows[0]) {
      result = await pool.query(
        `UPDATE opd_nurse_assessments SET
          bp_systolic=$2, bp_diastolic=$3, pulse=$4, temperature=$5, spo2=$6, respiratory_rate=$7,
          height_cm=$8, weight_kg=$9, bmi=$10, blood_sugar_mg=$11, pain_score=$12,
          chief_complaint=$13, history_of_present_illness=$14, allergies_noted=$15,
          current_medications=$16, triage_category=$17, nurse_notes=$18, assessed_by=$19, updated_at=NOW()
         WHERE visit_id = $1 RETURNING *`,
        [visitId, bp_systolic||null, bp_diastolic||null, pulse||null, temperature||null, spo2||null, respiratory_rate||null,
         heightVal, weightVal, bmi, blood_sugar_mg||null, pain_score||null,
         chief_complaint||null, history_of_present_illness||null, allergies_noted||null,
         current_medications||null, triage_category||"routine", nurse_notes||null, userId]
      );
    } else {
      result = await pool.query(
        `INSERT INTO opd_nurse_assessments 
         (visit_id, bp_systolic, bp_diastolic, pulse, temperature, spo2, respiratory_rate,
          height_cm, weight_kg, bmi, blood_sugar_mg, pain_score,
          chief_complaint, history_of_present_illness, allergies_noted,
          current_medications, triage_category, nurse_notes, assessed_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING *`,
        [visitId, bp_systolic||null, bp_diastolic||null, pulse||null, temperature||null, spo2||null, respiratory_rate||null,
         heightVal, weightVal, bmi, blood_sugar_mg||null, pain_score||null,
         chief_complaint||null, history_of_present_illness||null, allergies_noted||null,
         current_medications||null, triage_category||"routine", nurse_notes||null, userId]
      );
    }

    if (visit.rows[0].visit_status === "registered_paid") {
      await pool.query(
        "UPDATE opd_visits SET visit_status = 'nurse_assessed', vitals_recorded_at = NOW(), updated_at = NOW() WHERE id = $1",
        [visitId]
      );
    }

    res.status(existing.rows[0] ? 200 : 201).json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/visits/:id/nurse-assessment", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    const r = await pool.query("SELECT * FROM opd_nurse_assessments WHERE visit_id = $1", [visitId]);
    if (!r.rows[0]) { res.status(404).json({ error: "No assessment found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/consultation", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const userId = (req as any).user?.id;
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(
      `SELECT id, visit_status, doctor_id FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]
    );
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    if (!["nurse_assessed", "in_consultation"].includes(visit.rows[0].visit_status)) {
      res.status(400).json({ error: `Cannot start consultation for visit with status: ${visit.rows[0].visit_status}` });
      return;
    }

    const {
      subjective, objective, assessment, plan,
      diagnosis_codes, prescriptions, investigations_ordered,
      follow_up_date, follow_up_notes, doctor_notes,
      consultation_duration_min, asr_transcript, asr_summary
    } = req.body;

    const existing = await pool.query("SELECT id FROM opd_consultations WHERE visit_id = $1", [visitId]);

    let result;
    if (existing.rows[0]) {
      result = await pool.query(
        `UPDATE opd_consultations SET
          subjective=$2, objective=$3, assessment=$4, plan=$5,
          diagnosis_codes=$6, prescriptions=$7, investigations_ordered=$8,
          follow_up_date=$9, follow_up_notes=$10, doctor_notes=$11,
          consultation_duration_min=$12, asr_transcript=$13, asr_summary=$14,
          consulted_by=$15, updated_at=NOW()
         WHERE visit_id = $1 RETURNING *`,
        [visitId, subjective||null, objective||null, assessment||null, plan||null,
         JSON.stringify(diagnosis_codes||[]), JSON.stringify(prescriptions||[]), JSON.stringify(investigations_ordered||[]),
         follow_up_date||null, follow_up_notes||null, doctor_notes||null,
         consultation_duration_min||null, asr_transcript||null, asr_summary||null, userId]
      );
    } else {
      result = await pool.query(
        `INSERT INTO opd_consultations 
         (visit_id, subjective, objective, assessment, plan,
          diagnosis_codes, prescriptions, investigations_ordered,
          follow_up_date, follow_up_notes, doctor_notes,
          consultation_duration_min, asr_transcript, asr_summary, consulted_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING *`,
        [visitId, subjective||null, objective||null, assessment||null, plan||null,
         JSON.stringify(diagnosis_codes||[]), JSON.stringify(prescriptions||[]), JSON.stringify(investigations_ordered||[]),
         follow_up_date||null, follow_up_notes||null, doctor_notes||null,
         consultation_duration_min||null, asr_transcript||null, asr_summary||null, userId]
      );
      if (visit.rows[0].visit_status === "nurse_assessed") {
        await pool.query(
          "UPDATE opd_visits SET visit_status = 'in_consultation', consultation_started_at = NOW(), updated_at = NOW() WHERE id = $1",
          [visitId]
        );
      }
    }

    res.status(existing.rows[0] ? 200 : 201).json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/visits/:id/consultation", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    const r = await pool.query("SELECT * FROM opd_consultations WHERE visit_id = $1", [visitId]);
    if (!r.rows[0]) { res.status(404).json({ error: "No consultation found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.patch("/opd/visits/:id/consultation/complete", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(
      `SELECT id, visit_status FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]
    );
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    if (visit.rows[0].visit_status !== "in_consultation") {
      res.status(400).json({ error: "Visit is not currently in consultation" });
      return;
    }
    const consultation = await pool.query("SELECT id FROM opd_consultations WHERE visit_id = $1", [visitId]);
    if (!consultation.rows[0]) {
      res.status(400).json({ error: "No consultation record found" });
      return;
    }
    await pool.query(
      "UPDATE opd_visits SET visit_status = 'consultation_complete', consultation_ended_at = NOW(), updated_at = NOW() WHERE id = $1",
      [visitId]
    );
    const updated = await pool.query("SELECT * FROM opd_visits WHERE id = $1", [visitId]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/medasr/summarize", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { transcript, patient_context } = req.body;
    if (!transcript) { res.status(400).json({ error: "transcript is required" }); return; }
    const aiPort = process.env.AI_SERVICE_PORT || "8000";
    const resp = await fetch(`http://localhost:${aiPort}/medasr/summarize-consultation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript, patient_context }),
    });
    if (resp.ok) {
      res.json(await resp.json());
    } else {
      res.status(502).json({ error: "AI service unavailable" });
    }
  } catch (err: any) { res.status(502).json({ error: "AI service not reachable" }); }
});

// ── Stage 7: Investigation Tracking ──

router.get("/opd/visits/:id/investigations", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const rows = await pool.query("SELECT * FROM opd_investigation_orders WHERE visit_id = $1 ORDER BY ordered_at DESC", [visitId]);
    res.json(rows.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/investigations", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id, visit_status, branch_id FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const vs = visit.rows[0].visit_status;
    if (!["in_consultation", "consultation_complete", "investigations_pending"].includes(vs)) {
      res.status(400).json({ error: "Cannot order investigations in current status" }); return;
    }
    const { tests } = req.body;
    if (!tests || !Array.isArray(tests) || tests.length === 0) { res.status(400).json({ error: "tests array is required" }); return; }
    const userId = (req as any).user?.id;
    const branchId = visit.rows[0].branch_id;
    const inserted = [];
    for (const t of tests) {
      const estimatedCost = parseFloat(t.estimated_cost) || 0;
      const r = await pool.query(
        `INSERT INTO opd_investigation_orders (visit_id, test_name, test_type, urgency, notes, ordered_by, branch_id, estimated_cost, payment_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'unpaid') RETURNING *`,
        [visitId, t.test_name, t.test_type || "laboratory", t.urgency || "routine", t.notes || null, userId, branchId, estimatedCost]
      );
      inserted.push(r.rows[0]);
      if (estimatedCost > 0) {
        await pool.query(
          `INSERT INTO opd_billing_items (visit_id, item_type, item_name, quantity, unit_price, net_amount, status, created_by)
           VALUES ($1, 'investigation', $2, 1, $3, $3, 'pending', $4)`,
          [visitId, t.test_name, estimatedCost, userId]
        );
      }
    }
    if (inserted.some((inv: any) => parseFloat(inv.estimated_cost) > 0)) {
      await recalcVisitBilling(pool, visitId);
    }
    if (vs === "consultation_complete") {
      await pool.query("UPDATE opd_visits SET visit_status = 'investigations_pending', updated_at = NOW() WHERE id = $1", [visitId]);
    }
    res.status(201).json(inserted);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.patch("/opd/visits/:id/investigations/:invId", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const invId = (paramId(req.params.invId) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const { status, result_text, result_values, notes } = req.body;
    const validStatuses = ["ordered", "sample_collected", "in_progress", "completed", "cancelled"];
    if (status && !validStatuses.includes(status)) { res.status(400).json({ error: "Invalid status" }); return; }
    if (status && status !== "cancelled") {
      const inv = await pool.query(`SELECT payment_status, estimated_cost FROM opd_investigation_orders WHERE id = $1`, [invId]);
      if (inv.rows.length && parseFloat(inv.rows[0].estimated_cost) > 0 && inv.rows[0].payment_status !== "paid") {
        res.status(402).json({
          error: "Payment required before proceeding with this investigation. Please direct the patient to the Billing counter.",
          payment_status: inv.rows[0].payment_status,
          estimated_cost: inv.rows[0].estimated_cost,
        });
        return;
      }
    }
    const updates: string[] = [];
    const params: any[] = [invId, visitId];
    let pi = 3;
    if (status) { updates.push(`status = $${pi++}`); params.push(status); }
    if (result_text !== undefined) { updates.push(`result_text = $${pi++}`); params.push(result_text); }
    if (result_values !== undefined) { updates.push(`result_values = $${pi++}`); params.push(JSON.stringify(result_values)); }
    if (notes !== undefined) { updates.push(`notes = $${pi++}`); params.push(notes); }
    if (status === "completed") {
      updates.push(`reported_at = NOW()`);
      updates.push(`reported_by = $${pi++}`);
      params.push((req as any).user?.id);
    }
    updates.push("updated_at = NOW()");
    const r = await pool.query(
      `UPDATE opd_investigation_orders SET ${updates.join(", ")} WHERE id = $1 AND visit_id = $2 RETURNING *`,
      params
    );
    if (!r.rows.length) { res.status(404).json({ error: "Investigation not found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

// ── Stage 8: Pharmacy / Prescription Dispensing ──

router.get("/opd/visits/:id/prescriptions", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const rows = await pool.query("SELECT * FROM opd_prescription_items WHERE visit_id = $1 ORDER BY id", [visitId]);
    res.json(rows.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/prescriptions/sync", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id, branch_id FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const consult = await pool.query("SELECT prescriptions FROM opd_consultations WHERE visit_id = $1", [visitId]);
    if (!consult.rows.length) { res.status(404).json({ error: "No consultation found" }); return; }
    const rxItems = consult.rows[0].prescriptions || [];
    if (!Array.isArray(rxItems) || rxItems.length === 0) { res.json([]); return; }
    const existing = await pool.query("SELECT drug_name FROM opd_prescription_items WHERE visit_id = $1", [visitId]);
    const existingNames = new Set(existing.rows.map((r: any) => r.drug_name.toLowerCase()));
    const branchId = visit.rows[0].branch_id;
    const inserted = [];
    for (const rx of rxItems) {
      if (existingNames.has((rx.drug_name || "").toLowerCase())) continue;
      const r = await pool.query(
        `INSERT INTO opd_prescription_items (visit_id, drug_name, dosage, frequency, duration, route, instructions, branch_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [visitId, rx.drug_name, rx.dosage || null, rx.frequency || null, rx.duration || null, rx.route || "oral", rx.instructions || null, branchId]
      );
      inserted.push(r.rows[0]);
    }
    const all = await pool.query("SELECT * FROM opd_prescription_items WHERE visit_id = $1 ORDER BY id", [visitId]);
    res.json(all.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.patch("/opd/visits/:id/prescriptions/:rxId/dispense", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const rxId = (paramId(req.params.rxId) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id, visit_status FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const { quantity_dispensed } = req.body;
    const userId = (req as any).user?.id;
    const r = await pool.query(
      `UPDATE opd_prescription_items
       SET quantity_dispensed = $3, dispensed_by = $4, dispensed_at = NOW(), status = 'dispensed', updated_at = NOW()
       WHERE id = $1 AND visit_id = $2 RETURNING *`,
      [rxId, visitId, quantity_dispensed || 1, userId]
    );
    if (!r.rows.length) { res.status(404).json({ error: "Prescription item not found" }); return; }
    const pending = await pool.query("SELECT COUNT(*) FROM opd_prescription_items WHERE visit_id = $1 AND status = 'pending'", [visitId]);
    const allDone = parseInt(pending.rows[0].count) === 0;
    if (allDone) {
      const vs = visit.rows[0].visit_status;
      if (["consultation_complete", "investigations_pending", "prescription_collected"].includes(vs) ||
          (vs === "investigations_pending")) {
        const pendingInv = await pool.query("SELECT COUNT(*) FROM opd_investigation_orders WHERE visit_id = $1 AND status NOT IN ('completed','cancelled')", [visitId]);
        if (parseInt(pendingInv.rows[0].count) === 0) {
          await pool.query("UPDATE opd_visits SET visit_status = 'prescription_collected', updated_at = NOW() WHERE id = $1", [visitId]);
        }
      }
    }
    res.json({ ...r.rows[0], all_dispensed: allDone });
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/prescriptions/dispense-all", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id, visit_status FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const userId = (req as any).user?.id;
    await pool.query(
      `UPDATE opd_prescription_items SET quantity_dispensed = quantity_prescribed, dispensed_by = $2, dispensed_at = NOW(), status = 'dispensed', updated_at = NOW() WHERE visit_id = $1 AND status = 'pending'`,
      [visitId, userId]
    );
    const vs = visit.rows[0].visit_status;
    if (["consultation_complete", "investigations_pending"].includes(vs)) {
      const pendingInv = await pool.query("SELECT COUNT(*) FROM opd_investigation_orders WHERE visit_id = $1 AND status NOT IN ('completed','cancelled')", [visitId]);
      if (parseInt(pendingInv.rows[0].count) === 0) {
        await pool.query("UPDATE opd_visits SET visit_status = 'prescription_collected', updated_at = NOW() WHERE id = $1", [visitId]);
      }
    }
    const all = await pool.query("SELECT * FROM opd_prescription_items WHERE visit_id = $1 ORDER BY id", [visitId]);
    res.json(all.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

// ── Stage 9: Visit Completion / Discharge Summary ──

router.get("/opd/visits/:id/discharge-summary", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const r = await pool.query("SELECT * FROM opd_discharge_summaries WHERE visit_id = $1", [visitId]);
    if (!r.rows.length) { res.json(null); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

// AI-assisted draft generation: gathers visit context and asks the AI service
// to produce a structured discharge summary. Does NOT persist; client decides
// whether to save the draft.
router.post("/opd/visits/:id/discharge-summary/ai-generate", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    if (!Number.isFinite(visitId)) { res.status(400).json({ error: "Invalid visit id" }); return; }
    const bf = branchFilter(req, "v", 2);

    const visitQ = await pool.query(
      `SELECT v.id, v.patient_id, v.doctor_id, v.visit_date, v.visit_type, v.visit_status,
              v.chief_complaint, v.notes,
              p.first_name, p.last_name, p.uhid, p.gender, p.date_of_birth, p.allergies
         FROM opd_visits v
         JOIN patients p ON p.id = v.patient_id
        WHERE v.id = $1 AND ${bf.clause}`,
      [visitId, ...bf.params]
    );
    if (!visitQ.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const v = visitQ.rows[0];

    let age: number | null = null;
    if (v.date_of_birth) {
      const d = new Date(v.date_of_birth);
      if (!isNaN(d.getTime())) {
        const diff = Date.now() - d.getTime();
        age = Math.floor(diff / (365.25 * 24 * 3600 * 1000));
      }
    }

    const [clinicalQ, vitalsQ, prescQ, invQ, existingQ] = await Promise.all([
      pool.query(
        `SELECT chief_complaint, history_of_present_illness, allergies_noted,
                subjective, objective, assessment, plan, provisional_diagnosis
           FROM opd_clinical_notes WHERE visit_id = $1 LIMIT 1`,
        [visitId]
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT * FROM patient_vitals WHERE patient_id = $1
          ORDER BY recorded_at DESC LIMIT 5`,
        [v.patient_id]
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT drug_name, dosage AS dose, frequency, duration, route, instructions, status
           FROM opd_prescription_items WHERE visit_id = $1 ORDER BY id`,
        [visitId]
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT test_name, test_type, status,
                COALESCE(result_summary, '') AS result_summary
           FROM opd_investigation_orders WHERE visit_id = $1 ORDER BY ordered_at DESC LIMIT 25`,
        [visitId]
      ).catch(() => ({ rows: [] as any[] })),
      pool.query(
        `SELECT diagnosis_final, summary_text, advice_on_discharge, follow_up_notes
           FROM opd_discharge_summaries WHERE visit_id = $1`,
        [visitId]
      ).catch(() => ({ rows: [] as any[] })),
    ]);

    const cn = clinicalQ.rows[0] || {};

    const payload = {
      patient: {
        name: `${v.first_name || ""} ${v.last_name || ""}`.trim(),
        uhid: v.uhid,
        age,
        gender: v.gender,
        allergies: v.allergies || cn.allergies_noted || null,
      },
      visit: {
        visit_type: v.visit_type,
        visit_date: v.visit_date,
        chief_complaint: cn.chief_complaint || v.chief_complaint || null,
        history_of_present_illness: cn.history_of_present_illness || null,
        provisional_diagnosis: cn.provisional_diagnosis || null,
        notes: v.notes || null,
      },
      clinical_notes: {
        subjective: cn.subjective || null,
        objective: cn.objective || null,
        assessment: cn.assessment || null,
        plan: cn.plan || null,
      },
      vitals: vitalsQ.rows,
      prescriptions: prescQ.rows,
      investigations: invQ.rows,
      existing: existingQ.rows[0] || (req.body?.existing ?? null),
    };

    const AI_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";
    const aiResp = await fetch(`${AI_URL}/ai/discharge/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!aiResp.ok) {
      const errText = await aiResp.text().catch(() => "");
      res.status(502).json({ error: "AI service error", detail: errText.slice(0, 500) });
      return;
    }
    const ai = (await aiResp.json()) as {
      diagnosis_final?: string;
      summary_text?: string;
      advice_on_discharge?: string;
      follow_up_notes?: string;
      follow_up_in_days?: number | null;
    };

    let follow_up_date: string | null = null;
    if (typeof ai.follow_up_in_days === "number" && ai.follow_up_in_days > 0) {
      // Anchor to the visit date so a 7-day follow-up generated for a past visit
      // doesn't drift forward from "today".
      const base = v.visit_date ? new Date(v.visit_date) : new Date();
      if (isNaN(base.getTime())) base.setTime(Date.now());
      base.setDate(base.getDate() + ai.follow_up_in_days);
      follow_up_date = base.toISOString().slice(0, 10);
    }

    res.json({
      diagnosis_final: ai.diagnosis_final || "",
      summary_text: ai.summary_text || "",
      advice_on_discharge: ai.advice_on_discharge || "",
      follow_up_date,
      follow_up_notes: ai.follow_up_notes || "",
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeError(err) });
  }
});

router.post("/opd/visits/:id/discharge-summary", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id, visit_status FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const vs = visit.rows[0].visit_status;
    if (["registered_unpaid", "registered_paid", "nurse_assessed", "in_consultation", "cancelled"].includes(vs)) {
      res.status(400).json({ error: "Cannot create discharge summary in current status" }); return;
    }
    const { diagnosis_final, summary_text, advice_on_discharge, medications_on_discharge, follow_up_date, follow_up_notes } = req.body;
    const userId = (req as any).user?.id;
    const r = await pool.query(
      `INSERT INTO opd_discharge_summaries (visit_id, diagnosis_final, summary_text, advice_on_discharge, medications_on_discharge, follow_up_date, follow_up_notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (visit_id) DO UPDATE SET
         diagnosis_final = EXCLUDED.diagnosis_final, summary_text = EXCLUDED.summary_text,
         advice_on_discharge = EXCLUDED.advice_on_discharge, medications_on_discharge = EXCLUDED.medications_on_discharge,
         follow_up_date = EXCLUDED.follow_up_date, follow_up_notes = EXCLUDED.follow_up_notes, updated_at = NOW()
       RETURNING *`,
      [visitId, diagnosis_final || null, summary_text || null, advice_on_discharge || null,
       JSON.stringify(medications_on_discharge || []), follow_up_date || null, follow_up_notes || null, userId]
    );
    res.status(201).json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/complete", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    const bf = branchFilter(req, "v", 2);
    const visit = await pool.query(`SELECT id, visit_status FROM opd_visits v WHERE v.id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows.length) { res.status(404).json({ error: "Visit not found" }); return; }
    const vs = visit.rows[0].visit_status;
    if (!["consultation_complete", "investigations_pending", "prescription_collected"].includes(vs)) {
      res.status(400).json({ error: `Cannot complete visit from status: ${vs}` }); return;
    }
    const { force } = req.body;
    if (!force) {
      const pendingInv = await pool.query("SELECT COUNT(*) FROM opd_investigation_orders WHERE visit_id = $1 AND status NOT IN ('completed','cancelled')", [visitId]);
      const pendingRx = await pool.query("SELECT COUNT(*) FROM opd_prescription_items WHERE visit_id = $1 AND status = 'pending'", [visitId]);
      const warnings = [];
      if (parseInt(pendingInv.rows[0].count) > 0) warnings.push(`${pendingInv.rows[0].count} investigations pending`);
      if (parseInt(pendingRx.rows[0].count) > 0) warnings.push(`${pendingRx.rows[0].count} prescriptions not dispensed`);
      if (warnings.length > 0) {
        res.status(409).json({ error: "Pending items exist", warnings, requireForce: true }); return;
      }
    }
    await pool.query("UPDATE opd_visits SET visit_status = 'visit_complete', updated_at = NOW() WHERE id = $1", [visitId]);
    const updated = await pool.query("SELECT * FROM opd_visits WHERE id = $1", [visitId]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

// ── Stage 10: OPD Dashboard ──

router.get("/opd/dashboard", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "v", 2);
    const bfNoDate = branchFilter(req, "v", 1);
    const today = new Date().toISOString().slice(0, 10);

    const statusCounts = await pool.query(`
      SELECT visit_status, COUNT(*) as count
      FROM opd_visits v WHERE v.visit_date::date = $1::date AND ${bf.clause}
      GROUP BY visit_status
    `, [today, ...bf.params]);

    const revenue = await pool.query(`
      SELECT COALESCE(SUM(p.amount), 0) as total_collected, COUNT(DISTINCT p.visit_id) as paying_visits
      FROM opd_visit_payments p JOIN opd_visits v ON v.id = p.visit_id
      WHERE v.visit_date::date = $1::date AND ${bf.clause}
    `, [today, ...bf.params]);

    const doctorUtil = await pool.query(`
      SELECT v.doctor_id, MIN(d.full_name) as doctor_name,
        COUNT(*) as total_visits,
        COUNT(*) FILTER (WHERE v.visit_status = 'visit_complete') as completed,
        COUNT(*) FILTER (WHERE v.visit_status IN ('in_consultation','nurse_assessed','registered_paid')) as in_progress
      FROM opd_visits v
      LEFT JOIN (SELECT id, full_name FROM auth_users) d ON d.id = v.doctor_id
      WHERE v.visit_date::date = $1::date AND ${bf.clause}
      GROUP BY v.doctor_id ORDER BY total_visits DESC
    `, [today, ...bf.params]);

    const weekTrend = await pool.query(`
      SELECT v.visit_date::date::text as date, COUNT(*) as visits,
        COALESCE(SUM(vp.day_revenue), 0) as revenue
      FROM opd_visits v
      LEFT JOIN (
        SELECT visit_id, SUM(amount) as day_revenue FROM opd_visit_payments GROUP BY visit_id
      ) vp ON vp.visit_id = v.id
      WHERE v.visit_date::date >= (CURRENT_DATE - INTERVAL '6 days') AND v.visit_date::date <= CURRENT_DATE AND ${bfNoDate.clause}
      GROUP BY v.visit_date::date ORDER BY v.visit_date::date
    `, [...bfNoDate.params]);

    const avgWait = await pool.query(`
      SELECT
        ROUND(AVG(EXTRACT(EPOCH FROM (na.created_at - v.created_at)) / 60)) as avg_registration_to_nurse,
        ROUND(AVG(EXTRACT(EPOCH FROM (c.created_at - na.created_at)) / 60)) as avg_nurse_to_consultation
      FROM opd_visits v
      LEFT JOIN opd_nurse_assessments na ON na.visit_id = v.id
      LEFT JOIN opd_consultations c ON c.visit_id = v.id
      WHERE v.visit_date::date = $1::date AND ${bf.clause}
    `, [today, ...bf.params]);

    const pendingInvestigations = await pool.query(`
      SELECT COUNT(*) as count FROM opd_investigation_orders io
      JOIN opd_visits v ON v.id = io.visit_id
      WHERE v.visit_date::date = $1::date AND io.status NOT IN ('completed','cancelled') AND ${bf.clause}
    `, [today, ...bf.params]);

    const pendingPrescriptions = await pool.query(`
      SELECT COUNT(*) as count FROM opd_prescription_items pi
      JOIN opd_visits v ON v.id = pi.visit_id
      WHERE v.visit_date::date = $1::date AND pi.status = 'pending' AND ${bf.clause}
    `, [today, ...bf.params]);

    const statusMap: Record<string, number> = {};
    for (const row of statusCounts.rows) statusMap[row.visit_status] = parseInt(row.count);

    res.json({
      today: {
        total_visits: Object.values(statusMap).reduce((a, b) => a + b, 0),
        status_breakdown: statusMap,
        total_collected: parseFloat(revenue.rows[0]?.total_collected || "0"),
        paying_visits: parseInt(revenue.rows[0]?.paying_visits || "0"),
        pending_investigations: parseInt(pendingInvestigations.rows[0]?.count || "0"),
        pending_prescriptions: parseInt(pendingPrescriptions.rows[0]?.count || "0"),
      },
      wait_times: {
        avg_registration_to_nurse_min: parseInt(avgWait.rows[0]?.avg_registration_to_nurse || "0"),
        avg_nurse_to_consultation_min: parseInt(avgWait.rows[0]?.avg_nurse_to_consultation || "0"),
      },
      doctor_utilization: doctorUtil.rows,
      week_trend: weekTrend.rows,
    });
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

// Finalize accepted AI/doctor orders and dispatch them to Pharmacy / Pathology / Radiology.
// Each created prescription/order is anchored to the visit's patient + doctor + branch and
// flagged so that the (Phase 2) payment gate can require a paid intent before service.
router.post("/opd/visits/:id/finalize-orders", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    const visitId = (paramId(req.params.id) ?? NaN);
    if (!Number.isFinite(visitId)) { res.status(400).json({ error: "Invalid visit id" }); return; }
    const u = (req as any).user || {};

    const bf = branchFilter(req, "v", 2);
    // Anchor every dispatched artefact to v.branch_id (the BRANCH IN WHICH THE VISIT IS HAPPENING),
    // not p.registration_branch_id. A patient registered in branch A can be consulted in branch B;
    // tagging by registration branch would route the orders to the wrong worklist.
    const visitRes = await client.query(
      `SELECT v.id, v.patient_id, v.doctor_id, v.visit_status, v.branch_id,
              p.org_id, p.entity_id, p.registration_branch_id
         FROM opd_visits v
         JOIN patients p ON p.id = v.patient_id
        WHERE v.id = $1 AND ${bf.clause}`,
      [visitId, ...bf.params]
    );
    const visit = visitRes.rows[0];
    if (!visit) { res.status(404).json({ error: "Visit not found" }); return; }
    if (!["in_consultation", "consultation_complete"].includes(visit.visit_status)) {
      res.status(400).json({ error: `Cannot finalize orders for visit with status: ${visit.visit_status}` });
      return;
    }

    const writeBranchId = visit.branch_id ?? visit.registration_branch_id ?? u.branchId ?? null;
    const writeOrgId    = visit.org_id    ?? u.orgId    ?? null;
    const writeEntityId = visit.entity_id ?? u.entityId ?? null;

    const medications = Array.isArray(req.body?.medications) ? req.body.medications : [];
    const pathologyTests: string[] = Array.isArray(req.body?.pathology_tests)
      ? req.body.pathology_tests.filter((x: any) => typeof x === "string" && x.trim())
      : [];
    const radiologyTests: string[] = Array.isArray(req.body?.radiology_tests)
      ? req.body.radiology_tests.filter((x: any) => typeof x === "string" && x.trim())
      : [];
    const diagnosisCodes: string[] = Array.isArray(req.body?.diagnosis_codes) ? req.body.diagnosis_codes : [];

    if (medications.length === 0 && pathologyTests.length === 0 && radiologyTests.length === 0) {
      res.status(400).json({ error: "Nothing to finalize: provide at least one medication, pathology test or radiology study." });
      return;
    }

    // ─── Master-catalog validation (strict, pre-transaction) ───
    // Every pathology / radiology test name MUST exist in its master. Free-text
    // tests are blocked because there's no rate to bill against, which is exactly
    // how this whole flow used to fail silently (orders created with no bill).
    type PathMaster = { id: number; name: string; price: string };
    type RadMaster  = {
      id: number; name: string; modality: string | null;
      body_region: string | null; contrast_required: boolean | null; price: string;
    };
    let pathMasterMap = new Map<string, PathMaster>();
    let radMasterMap  = new Map<string, RadMaster>();

    if (pathologyTests.length > 0) {
      const m = await client.query<PathMaster>(
        `SELECT id, name, price FROM path_test_master
          WHERE is_active = true AND name = ANY($1::text[])`,
        [pathologyTests]
      );
      pathMasterMap = new Map(m.rows.map(r => [r.name, r]));
      const unknown = pathologyTests.filter(n => !pathMasterMap.has(n));
      if (unknown.length > 0) {
        res.status(400).json({
          error: "Some pathology tests are not in the master catalog and cannot be billed. Add them in Pathology → Test Master, or remove them from the prescription.",
          unknown_pathology_tests: unknown,
        });
        return;
      }
    }

    if (radiologyTests.length > 0) {
      const m = await client.query<RadMaster>(
        `SELECT id, investigation_name AS name, modality, body_region,
                contrast_required, base_price AS price
           FROM investigation_master
          WHERE is_active = true AND org_id = $1
            AND investigation_name = ANY($2::text[])`,
        [writeOrgId, radiologyTests]
      );
      radMasterMap = new Map(m.rows.map(r => [r.name, r]));
      const unknown = radiologyTests.filter(n => !radMasterMap.has(n));
      if (unknown.length > 0) {
        res.status(400).json({
          error: "Some radiology investigations are not in the master catalog and cannot be billed. Add them in Radiology → Investigation Master, or remove them from the prescription.",
          unknown_radiology_tests: unknown,
        });
        return;
      }
    }

    await client.query("BEGIN");

    // Idempotency: lock the visit row, then re-check for any existing prescription.
    // The FOR UPDATE on the visit serialises concurrent finalize calls so two
    // simultaneous requests can't both pass the dup check and double-insert.
    await client.query(`SELECT id FROM opd_visits WHERE id = $1 FOR UPDATE`, [visitId]);
    const dup = await client.query(`SELECT id FROM prescriptions WHERE visit_id = $1 LIMIT 1`, [visitId]);
    if (dup.rows[0]) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Orders for this visit have already been finalized. Edit or cancel the existing orders from the visit screen.", prescription_id: dup.rows[0].id });
      return;
    }

    // 1. Insert a single prescription row holding meds + pathology/radiology test names.
    const rxRow = await client.query(
      `INSERT INTO prescriptions
         (patient_id, doctor_id, visit_id, prescription_type, medications,
          diagnosis, pathology_tests, radiology_tests,
          org_id, entity_id, branch_id)
       VALUES ($1,$2,$3,'digital',$4::jsonb,$5,$6::jsonb,$7::jsonb,$8,$9,$10)
       RETURNING id`,
      [
        visit.patient_id, visit.doctor_id, visitId,
        JSON.stringify(medications),
        diagnosisCodes.join(", ") || null,
        JSON.stringify(pathologyTests),
        JSON.stringify(radiologyTests),
        writeOrgId, writeEntityId, writeBranchId,
      ]
    );
    const prescriptionId = rxRow.rows[0].id;

    // 2. Insert lab_reports rows (one per test) so each shows up in the path/radiology worklists,
    //    tagged payment_status='pending' so the (Phase 2) payment gate can enforce billing.
    const labRowsInserted: { category: string; testName: string }[] = [];
    for (const testName of pathologyTests) {
      await client.query(
        `INSERT INTO lab_reports
           (patient_id, doctor_id, test_name, test_category, org_id, entity_id, branch_id)
         VALUES ($1,$2,$3,'pathology',$4,$5,$6)`,
        [visit.patient_id, visit.doctor_id, testName, writeOrgId, writeEntityId, writeBranchId]
      );
      labRowsInserted.push({ category: "pathology", testName });
    }
    for (const testName of radiologyTests) {
      await client.query(
        `INSERT INTO lab_reports
           (patient_id, doctor_id, test_name, test_category, org_id, entity_id, branch_id)
         VALUES ($1,$2,$3,'radiology',$4,$5,$6)`,
        [visit.patient_id, visit.doctor_id, testName, writeOrgId, writeEntityId, writeBranchId]
      );
      labRowsInserted.push({ category: "radiology", testName });
    }

    // Small helper: allocate the next number from a named sequence, seeding
    // it past any pre-existing rows on first run so we never collide with
    // legacy data. Used for path_order / radiology_order / bill numbers.
    async function nextSeq(seq: string, table: string, column: string): Promise<number> {
      await client.query(`CREATE SEQUENCE IF NOT EXISTS ${seq} START 1`);
      await client.query(
        `SELECT setval('${seq}',
           GREATEST(
             (SELECT COALESCE(MAX(CAST(SUBSTRING(${column} FROM '\\d+$') AS INTEGER)), 0) FROM ${table}),
             (SELECT last_value FROM ${seq})
           ),
           true)`
      );
      const r = await client.query(`SELECT nextval('${seq}') AS n`);
      return Number(r.rows[0].n);
    }

    // 3. PATHOLOGY: create path_order + line items + patient_bill.
    //    Master validation above guarantees every pathology name is matched.
    let pathOrderId: number | null = null;
    let pathOrderNumber: string | null = null;
    let pathBillId: number | null = null;
    let pathBillNumber: string | null = null;
    let pathBillTotal = 0;
    if (pathologyTests.length > 0) {
      const pathN = await nextSeq("path_order_number_seq", "path_orders", "order_number");
      pathOrderNumber = `LO-${String(pathN).padStart(5, "0")}`;
      const created = await client.query(
        `INSERT INTO path_orders (order_number, patient_id, doctor_id, visit_type, priority)
         VALUES ($1,$2,$3,'opd','routine') RETURNING id`,
        [pathOrderNumber, visit.patient_id, visit.doctor_id]
      );
      pathOrderId = created.rows[0].id;
      const pathLineItems: Array<{ test_id: number; name: string; qty: number; rate: number; amount: number }> = [];
      for (const testName of pathologyTests) {
        const m = pathMasterMap.get(testName)!;
        await client.query(`INSERT INTO path_order_tests (order_id, test_id) VALUES ($1,$2)`, [pathOrderId, m.id]);
        const rate = Number(m.price ?? 0);
        pathLineItems.push({ test_id: m.id, name: m.name, qty: 1, rate, amount: rate });
        pathBillTotal += rate;
      }
      const billN = await nextSeq("patient_bill_number_seq", "patient_bills", "bill_number");
      pathBillNumber = `BILL-${String(billN).padStart(6, "0")}`;
      // bill_type='lab' and reference_type='lab_order' so this surfaces in the
      // /billing/lab/pending queue (which joins path_orders on those exact values).
      // payment_status='unpaid' (queue accepts unpaid/pending/partial; using
      // 'unpaid' keeps semantics consistent with the radiology queue which only
      // accepts 'unpaid'/'partial'). balance_due seeded to net_amount so the
      // cashier UI shows the correct outstanding figure.
      const bill = await client.query(
        `INSERT INTO patient_bills
           (org_id, branch_id, entity_id, bill_number, patient_id, visit_id, doctor_id,
            bill_type, items, subtotal, net_amount, gross_amount, balance_due,
            payment_status, payment_deadline, reference_type, reference_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'lab',$8::jsonb,$9,$9,$9,$9,'unpaid',NULL,'lab_order',$10,$11)
         RETURNING id`,
        [
          writeOrgId, writeBranchId, writeEntityId, pathBillNumber,
          visit.patient_id, visitId, visit.doctor_id,
          JSON.stringify(pathLineItems), pathBillTotal,
          String(pathOrderId), u.id ?? null,
        ]
      );
      pathBillId = bill.rows[0].id;
    }

    // 4. RADIOLOGY: create one radiology_order per investigation + one bill
    //    that covers them all, then link bill_id back onto each order.
    let radBillId: number | null = null;
    let radBillNumber: string | null = null;
    let radBillTotal = 0;
    const radOrderRefs: Array<{ id: number; order_number: string; investigation_name: string }> = [];
    if (radiologyTests.length > 0) {
      const radLineItems: Array<{ investigation_id: number; name: string; modality: string | null; qty: number; rate: number; amount: number }> = [];
      for (const testName of radiologyTests) {
        const m = radMasterMap.get(testName)!;
        const radN = await nextSeq("radiology_order_number_seq", "radiology_orders", "order_number");
        const orderNumber = `RAD-${String(radN).padStart(6, "0")}`;
        const created = await client.query(
          `INSERT INTO radiology_orders
             (org_id, branch_id, order_number, patient_id, source, visit_id,
              investigation_id, investigation_name, modality, body_region,
              urgency, contrast_required,
              referring_doctor_type, referring_doctor_id,
              payment_status, status, created_by)
           VALUES ($1,$2,$3,$4,'opd',$5,$6,$7,$8,$9,'routine',$10,'internal',$11,'pending_payment','pending_scheduling',$12)
           RETURNING id`,
          [
            writeOrgId, writeBranchId, orderNumber, visit.patient_id, visitId,
            m.id, m.name, m.modality, m.body_region,
            m.contrast_required ?? false,
            visit.doctor_id, u.id ?? null,
          ]
        );
        const rate = Number(m.price ?? 0);
        radOrderRefs.push({ id: created.rows[0].id, order_number: orderNumber, investigation_name: m.name });
        radLineItems.push({ investigation_id: m.id, name: m.name, modality: m.modality, qty: 1, rate, amount: rate });
        radBillTotal += rate;
      }
      const billN = await nextSeq("patient_bill_number_seq", "patient_bills", "bill_number");
      radBillNumber = `BILL-${String(billN).padStart(6, "0")}`;
      // reference_id is varchar(50). Use the OPD visit id (always single,
      // always short) as the stable scalar reference. The actual per-order
      // breakdown lives in `items` jsonb, and each radiology_order carries
      // bill_id pointing back, so the linkage is bidirectional and complete.
      // payment_status='unpaid' — the radiology queue filters on
      // ('unpaid','partial') only (no 'pending'), so the bill must be 'unpaid'
      // to show up. balance_due seeded to net_amount for correct UI display.
      const bill = await client.query(
        `INSERT INTO patient_bills
           (org_id, branch_id, entity_id, bill_number, patient_id, visit_id, doctor_id,
            bill_type, items, subtotal, net_amount, gross_amount, balance_due,
            payment_status, payment_deadline, reference_type, reference_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'radiology',$8::jsonb,$9,$9,$9,$9,'unpaid',NULL,'opd_visit',$10,$11)
         RETURNING id`,
        [
          writeOrgId, writeBranchId, writeEntityId, radBillNumber,
          visit.patient_id, visitId, visit.doctor_id,
          JSON.stringify(radLineItems), radBillTotal,
          String(visitId), u.id ?? null,
        ]
      );
      radBillId = bill.rows[0].id;
      // Backfill the bill_id link onto every radiology_order we just created.
      await client.query(
        `UPDATE radiology_orders SET bill_id = $1, updated_at = NOW()
          WHERE id = ANY($2::int[])`,
        [radBillId, radOrderRefs.map(r => r.id)]
      );
      // Populate radiology_order_bills — this is the join table the
      // /billing/radiology/pending queue reads from. Without these rows the
      // bill exists but is invisible to the radiology reception cashier.
      // One row per radiology_order, each carrying its own investigation
      // line item from radLineItems for the cashier display.
      for (let i = 0; i < radOrderRefs.length; i++) {
        const ref = radOrderRefs[i];
        const lineItem = radLineItems[i];
        await client.query(
          `INSERT INTO radiology_order_bills
             (bill_id, radiology_order_id, patient_id, prescribed_by,
              investigations, payment_deadline, is_emergency, is_ipd,
              payment_status, amount)
           VALUES ($1,$2,$3,$4,$5::jsonb,NULL,false,false,'unpaid',$6)`,
          [
            radBillId, ref.id, visit.patient_id, visit.doctor_id,
            JSON.stringify([lineItem]), lineItem.amount,
          ]
        );
      }
    }

    await client.query(
      `INSERT INTO activity_log (type, description, patient_name)
       VALUES ('opd_finalize_orders', $1,
         (SELECT first_name || ' ' || last_name FROM patients WHERE id = $2))`,
      [`OPD visit ${visitId}: ${medications.length} Rx, ${pathologyTests.length} pathology (₹${pathBillTotal}), ${radiologyTests.length} radiology (₹${radBillTotal}) dispatched`, visit.patient_id]
    );

    await client.query("COMMIT");

    res.status(201).json({
      prescription_id: prescriptionId,
      pathology: {
        count: pathologyTests.length,
        order_id: pathOrderId,
        order_number: pathOrderNumber,
        bill_id: pathBillId,
        bill_number: pathBillNumber,
        bill_total: pathBillTotal,
        payment_status: "unpaid",
      },
      radiology: {
        count: radiologyTests.length,
        orders: radOrderRefs,
        bill_id: radBillId,
        bill_number: radBillNumber,
        bill_total: radBillTotal,
        payment_status: "unpaid",
      },
      pharmacy:  { count: medications.length, payment_status: "pending" },
      lab_reports_created: labRowsInserted.length,
      message: "Orders dispatched and bills generated. Patient may pay at any time before service.",
    });
  } catch (err: any) {
    try { await client.query("ROLLBACK"); } catch {}
    res.status(500).json({ error: sanitizeError(err) });
  } finally {
    client.release();
  }
});

export default router;
