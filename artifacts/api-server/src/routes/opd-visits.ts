import { Router, type Request, type Response, type NextFunction } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { pool } from "@workspace/db";

const router = Router();

function branchFilter(req: Request, alias = "", paramOffset = 1): { clause: string; params: any[]; nextParam: number } {
  const u = (req as any).user;
  if (!u || u.role === "org_admin" || u.role === "super_admin") return { clause: "1=1", params: [], nextParam: paramOffset };
  const col = alias ? `${alias}.branch_id` : "branch_id";
  return { clause: `${col} = $${paramOffset}`, params: [u.branchId], nextParam: paramOffset + 1 };
}

function sanitizeError(err: any): string {
  if (err.code === "23505") return "A record with this identifier already exists";
  if (err.code === "23503") return "Referenced record not found";
  return "Internal server error";
}

function getUserBranchId(req: Request, bodyBranchId?: any): number {
  const u = (req as any).user;
  if (u && u.role !== "org_admin" && u.role !== "super_admin" && u.branchId) return u.branchId;
  return bodyBranchId || u?.branchId || 1;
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

router.post("/opd/visits/register", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const { appointment_id, patient_id, doctor_id, department_id, visit_type, chief_complaint, notes } = req.body;
    const branchId = getUserBranchId(req, req.body.branch_id);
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

router.get("/opd/visits", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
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

router.get("/opd/visits/stats", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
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

router.get("/opd/visits/checkin-ready", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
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

router.get("/opd/visits/:id", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id);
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

router.patch("/opd/visits/:id/status", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id);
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
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/billing-items", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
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

router.get("/opd/visits/:id/billing-items", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    const r = await pool.query(
      "SELECT * FROM opd_billing_items WHERE visit_id = $1 ORDER BY created_at", [visitId]
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.delete("/opd/visits/:id/billing-items/:itemId", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
    const itemId = parseInt(req.params.itemId);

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

router.post("/opd/visits/:id/payments", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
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

router.get("/opd/visits/:id/billing-summary", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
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

router.post("/opd/visits/:id/nurse-assessment", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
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

router.get("/opd/visits/:id/nurse-assessment", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    const r = await pool.query("SELECT * FROM opd_nurse_assessments WHERE visit_id = $1", [visitId]);
    if (!r.rows[0]) { res.status(404).json({ error: "No assessment found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/visits/:id/consultation", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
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

router.get("/opd/visits/:id/consultation", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
    const bf = branchFilter(req, "", 2);
    const visit = await pool.query(`SELECT id FROM opd_visits WHERE id = $1 AND ${bf.clause}`, [visitId, ...bf.params]);
    if (!visit.rows[0]) { res.status(404).json({ error: "Visit not found" }); return; }
    const r = await pool.query("SELECT * FROM opd_consultations WHERE visit_id = $1", [visitId]);
    if (!r.rows[0]) { res.status(404).json({ error: "No consultation found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.patch("/opd/visits/:id/consultation/complete", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
  try {
    const visitId = parseInt(req.params.id);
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

router.post("/opd/medasr/summarize", requireAuth, requirePermission("opd"), async (req: Request, res: Response) => {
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

export default router;
