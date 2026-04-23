import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { resolveRequestBranchScope, branchScopeRawClause, patientInScope, admissionInScope } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router = Router();
router.use("/opd/prescriptions", requireAuth, requirePharmacyAccess("dispensing"));
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const acknowledgeSchema = z.object({
  hmis_prescription_id: z.number().int().positive(),
  acknowledged_by: z.string().optional(),
});

const issueConfirmSchema = z.object({
  admission_id: z.number().int().positive(),
  items: z.array(z.object({
    drug_master_id: z.number().int().positive(),
    batch_no: z.string().min(1),
    quantity: z.number().positive(),
  })).min(1),
  issued_by: z.string().optional(),
});

const dischargeReturnSchema = z.object({
  admission_id: z.number().int().positive(),
});

const billingChargeSchema = z.object({
  patient_id: z.number().int().positive(),
  items: z.array(z.object({
    description: z.string().optional(),
    drug_name: z.string().optional(),
    name: z.string().optional(),
    category: z.string().optional(),
    quantity: z.number().positive().default(1),
    unit_price: z.number().min(0).optional(),
    mrp: z.number().min(0).optional(),
    amount: z.number().min(0).optional(),
  })).min(1),
  bill_type: z.string().optional(),
  notes: z.string().optional(),
});

const stockDeductSchema = z.object({
  drug_master_id: z.number().int().positive(),
  batch_no: z.string().optional(),
  quantity: z.number().positive(),
  reason: z.string().optional(),
  reference_type: z.string().optional(),
  reference_id: z.number().int().optional(),
});

const stockReinstateSchema = z.object({
  drug_master_id: z.number().int().positive(),
  batch_no: z.string().min(1),
  quantity: z.number().positive(),
  reason: z.string().optional(),
  reference_type: z.string().optional(),
  reference_id: z.number().int().optional(),
});

const attendanceSchema = z.object({
  employee_id: z.union([z.number().int().positive(), z.string().min(1)]),
  action: z.enum(["check_in", "check_out"]),
  source: z.string().optional(),
  remarks: z.string().optional(),
});

router.get("/opd/prescriptions/new", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const scopeClause = branchScopeRawClause(scope, "pt.registration_branch_id");
    const rows = await db.execute(sql`
      SELECT p.id, p.patient_id, p.doctor_id, p.visit_id, p.medications, p.instructions,
        p.diagnosis, p.prescription_type, p.created_at,
        pt.first_name || ' ' || pt.last_name AS patient_name, pt.mrn,
        pt.phone AS patient_phone, pt.allergies AS patient_allergies,
        d.first_name || ' ' || d.last_name AS doctor_name, d.specialization,
        d.license_number AS doctor_reg_number,
        ov.chief_complaint, ov.status AS visit_status
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.id
      LEFT JOIN doctors d ON p.doctor_id = d.id
      LEFT JOIN opd_visits ov ON p.visit_id = ov.id
      WHERE NOT EXISTS (
        SELECT 1 FROM pharm_prescriptions pp WHERE pp.hmis_prescription_id = p.id
      )
        AND (pt.registration_branch_id IS NULL OR ${sql.raw(scopeClause)})
      ORDER BY p.created_at DESC
      LIMIT 50
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/prescription/acknowledge", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = acknowledgeSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const { hmis_prescription_id } = parsed.data;
  try {
    const existing = await db.execute(sql`SELECT id FROM pharm_prescriptions WHERE hmis_prescription_id = ${hmis_prescription_id}`);
    if (existing.rows.length > 0) { res.json({ message: "Already acknowledged", prescription_id: (existing.rows[0] as any).id }); return; }

    const rx = await db.execute(sql`
      SELECT p.*, pt.first_name || ' ' || pt.last_name AS patient_name,
        d.first_name || ' ' || d.last_name AS doctor_name, d.license_number AS doctor_reg_number
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.id
      LEFT JOIN doctors d ON p.doctor_id = d.id
      WHERE p.id = ${hmis_prescription_id}
    `);
    if (rx.rows.length === 0) { res.status(404).json({ error: "Clinical prescription not found" }); return; }

    const r = rx.rows[0] as any;
    if (!(await patientInScope(req, res, r.patient_id))) return;
    const user = (req as any).user?.username || parsed.data.acknowledged_by || 'system';
    let meds: any[] = [];
    try { meds = typeof r.medications === 'string' ? JSON.parse(r.medications) : (r.medications || []); } catch { meds = []; }

    const seqResult = await db.execute(sql`SELECT COALESCE(MAX(id), 0) + 1 as next FROM pharm_prescriptions`);
    const rxNumber = `RX-${String((seqResult.rows[0] as any).next).padStart(6, '0')}`;

    const inserted = await db.execute(sql`
      INSERT INTO pharm_prescriptions (prescription_number, patient_id, hmis_prescription_id, visit_type, doctor_name, doctor_reg_number, doctor_id, prescription_date, prescription_source, status, created_by)
      VALUES (${rxNumber}, ${r.patient_id}, ${hmis_prescription_id}, 'OPD', ${r.doctor_name}, ${r.doctor_reg_number || null}, ${r.doctor_id}, ${r.created_at}, 'digital', 'received', ${user})
      RETURNING id, prescription_number
    `);

    const pharmRxId = (inserted.rows[0] as any).id;

    for (const med of meds) {
      const drugName = med.name || med.drug_name || '';
      if (!drugName) continue;
      const drugMatch = await db.execute(sql`
        SELECT id, brand_name, generic_name, strength, dosage_form FROM drug_master
        WHERE brand_name ILIKE ${drugName} OR generic_name ILIKE ${drugName}
        LIMIT 1
      `);
      const drug = drugMatch.rows[0] as any;
      const durDays = parseInt(med.duration) || null;
      const totalQty = durDays || 1;
      await db.execute(sql`
        INSERT INTO pharm_prescription_items (prescription_id, drug_master_id, brand_name, generic_name, strength, dosage_form, dose_quantity, frequency, duration_days, total_qty_prescribed, route, instructions, qty_dispensed, qty_pending, status)
        VALUES (${pharmRxId}, ${drug?.id || null}, ${drug?.brand_name || drugName}, ${drug?.generic_name || null}, ${drug?.strength || med.dosage || null}, ${drug?.dosage_form || null},
          ${med.dosage || null}, ${med.frequency || null}, ${durDays}, ${totalQty},
          ${med.route || null}, ${med.instructions || null}, 0, ${totalQty}, 'pending')
      `);
    }

    res.status(201).json({ message: "Prescription acknowledged and imported", pharmacy_prescription_id: pharmRxId, prescription_number: rxNumber, items_imported: meds.length });
  } catch (err) { dbError(res, err); }
});

router.get("/ipd/admissions/:id/active_medications", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const admId = (paramId(req.params.id) ?? NaN);
  if (isNaN(admId)) { res.status(400).json({ error: "Invalid admission ID" }); return; }
  if (!(await admissionInScope(req, res, admId))) return;
  try {
    const adm = await db.execute(sql`
      SELECT a.*, pt.first_name || ' ' || pt.last_name AS patient_name, pt.mrn, pt.allergies,
        d.first_name || ' ' || d.last_name AS doctor_name,
        b.bed_number, w.name AS ward_name
      FROM ipd_admissions a
      JOIN patients pt ON a.patient_id = pt.id
      LEFT JOIN doctors d ON a.doctor_id = d.id
      LEFT JOIN beds b ON a.bed_id = b.id
      LEFT JOIN wards w ON b.ward_id = w.id
      WHERE a.id = ${admId}
    `);
    if (adm.rows.length === 0) { res.status(404).json({ error: "Admission not found" }); return; }

    const admission = adm.rows[0] as any;

    const rxs = await db.execute(sql`
      SELECT p.id, p.medications, p.created_at, p.diagnosis
      FROM prescriptions p
      WHERE p.patient_id = ${admission.patient_id}
        AND p.created_at >= ${admission.admission_date}
        AND (${admission.discharge_date}::timestamp IS NULL OR p.created_at <= ${admission.discharge_date})
      ORDER BY p.created_at DESC
    `);

    const activeMeds: any[] = [];
    for (const rx of rxs.rows as any[]) {
      let meds: any[] = [];
      try { meds = typeof rx.medications === 'string' ? JSON.parse(rx.medications) : (rx.medications || []); } catch { meds = []; }
      meds.forEach((m: any) => {
        activeMeds.push({
          prescription_id: rx.id,
          prescribed_at: rx.created_at,
          drug_name: m.name || m.drug_name,
          dosage: m.dosage,
          frequency: m.frequency,
          duration: m.duration,
          route: m.route,
          instructions: m.instructions,
          category: m.category,
        });
      });
    }

    const pharmItems = await db.execute(sql`
      SELECT ppi.*, pp.prescription_number
      FROM pharm_prescription_items ppi
      JOIN pharm_prescriptions pp ON ppi.prescription_id = pp.id
      WHERE pp.patient_id = ${admission.patient_id}
        AND pp.created_at >= ${admission.admission_date}
        AND ppi.status != 'cancelled'
      ORDER BY ppi.created_at DESC
    `);

    res.json({
      admission,
      active_medications: activeMeds,
      pharmacy_items: pharmItems.rows,
    });
  } catch (err) { dbError(res, err); }
});

router.post("/ipd/medications/issue_confirmation", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = issueConfirmSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const { admission_id, items } = parsed.data;
  if (!(await admissionInScope(req, res, admission_id))) return;
  try {
    const adm = await db.execute(sql`SELECT id, patient_id FROM ipd_admissions WHERE id = ${admission_id} AND status = 'admitted'`);
    if (adm.rows.length === 0) { res.status(404).json({ error: "Active admission not found" }); return; }
    const user = (req as any).user?.username || parsed.data.issued_by || 'system';

    const results: any[] = [];
    for (const item of items) {
      const stockUpd = await db.execute(sql`
        UPDATE pharmacy_stock SET qty_available = qty_available - ${item.quantity}, last_movement_date = now(), updated_at = now()
        WHERE drug_master_id = ${item.drug_master_id} AND batch_no = ${item.batch_no} AND qty_available >= ${item.quantity}
        RETURNING id, qty_available
      `);
      if (stockUpd.rows.length === 0) {
        results.push({ drug_master_id: item.drug_master_id, batch_no: item.batch_no, status: "insufficient_stock" });
        continue;
      }

      await db.execute(sql`
        INSERT INTO ipd_medication_issues (admission_id, drug_master_id, batch_no, quantity, issued_by, issued_at)
        VALUES (${admission_id}, ${item.drug_master_id}, ${item.batch_no}, ${item.quantity}, ${user}, now())
      `);
      results.push({ drug_master_id: item.drug_master_id, batch_no: item.batch_no, status: "issued", qty_remaining: (stockUpd.rows[0] as any).qty_available });
    }

    res.json({ message: "Issue confirmation processed", results });
  } catch (err) { dbError(res, err); }
});

router.post("/ipd/discharge/return_list", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = dischargeReturnSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const { admission_id } = parsed.data;
  if (!(await admissionInScope(req, res, admission_id))) return;
  try {
    const adm = await db.execute(sql`SELECT id, patient_id, status FROM ipd_admissions WHERE id = ${admission_id}`);
    if (adm.rows.length === 0) { res.status(404).json({ error: "Admission not found" }); return; }
    const a = adm.rows[0] as any;

    const issued = await db.execute(sql`
      SELECT mi.*, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form
      FROM ipd_medication_issues mi
      JOIN drug_master dm ON mi.drug_master_id = dm.id
      WHERE mi.admission_id = ${admission_id}
      ORDER BY mi.issued_at DESC
    `);

    const dispensed = await db.execute(sql`
      SELECT ppi.drug_master_id, ppi.brand_name, ppi.generic_name, ppi.qty_dispensed, ppi.total_qty_prescribed,
        (ppi.total_qty_prescribed - ppi.qty_dispensed) AS remaining_qty
      FROM pharm_prescription_items ppi
      JOIN pharm_prescriptions pp ON ppi.prescription_id = pp.id
      WHERE pp.patient_id = ${a.patient_id}
        AND ppi.qty_dispensed < ppi.total_qty_prescribed
    `);

    res.json({
      admission_id,
      patient_id: a.patient_id,
      status: a.status,
      issued_medications: issued.rows,
      returnable_items: dispensed.rows,
      message: "Review items for discharge return processing",
    });
  } catch (err) { dbError(res, err); }
});

router.post("/billing/charges/add", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = billingChargeSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const { patient_id, items, bill_type, notes } = parsed.data;
  if (!(await patientInScope(req, res, patient_id))) return;
  try {
    const subtotal = items.reduce((sum: number, i: any) => sum + (Number(i.amount) || Number(i.unit_price || 0) * Number(i.quantity || 1)), 0);
    const tax = Math.round(subtotal * 0.05 * 100) / 100;
    const total = subtotal + tax;

    const billItems = items.map((i: any) => ({
      description: i.description || i.drug_name || i.name,
      category: i.category || "pharmacy",
      quantity: i.quantity || 1,
      unit_price: i.unit_price || i.mrp || 0,
      amount: i.amount || (Number(i.unit_price || i.mrp || 0) * Number(i.quantity || 1)),
    }));

    const result = await db.execute(sql`
      INSERT INTO bills (patient_id, bill_number, bill_type, items, subtotal, discount, tax, total_amount, paid_amount, payment_mode, payment_status, notes)
      VALUES (${patient_id},
        'BILL-' || LPAD((COALESCE((SELECT MAX(id) FROM bills), 0) + 1)::text, 5, '0'),
        ${bill_type || 'pharmacy'}, ${JSON.stringify(billItems)}::jsonb, ${subtotal}, 0, ${tax}, ${total}, 0, 'pending', 'pending', ${notes || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/billing/patient/:id/pharmacy_credit", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const patientId = (paramId(req.params.id) ?? NaN);
  if (isNaN(patientId)) { res.status(400).json({ error: "Invalid patient ID" }); return; }
  if (!(await patientInScope(req, res, patientId))) return;
  try {
    const patient = await db.execute(sql`
      SELECT id, first_name || ' ' || last_name AS name, insurance_provider, insurance_id
      FROM patients WHERE id = ${patientId}
    `);
    if (patient.rows.length === 0) { res.status(404).json({ error: "Patient not found" }); return; }
    const p = patient.rows[0] as any;

    let tpa_coverage = null;
    if (p.insurance_provider) {
      const tpa = await db.execute(sql`
        SELECT id, tpa_name, coverage_type, max_coverage_amount, copay_percent
        FROM tpa_insurance_master WHERE tpa_name ILIKE ${'%' + p.insurance_provider + '%'} AND is_active = true LIMIT 1
      `);
      if (tpa.rows.length > 0) tpa_coverage = tpa.rows[0];
    }

    const credits = await db.execute(sql`
      SELECT id, account_name, account_type, credit_limit, current_outstanding, (credit_limit - current_outstanding) AS available_credit
      FROM credit_accounts WHERE is_active = true
      ORDER BY account_name LIMIT 10
    `);

    const pendingBills = await db.execute(sql`
      SELECT id, bill_number, total_amount, paid_amount, (total_amount - paid_amount) AS balance, payment_status
      FROM bills WHERE patient_id = ${patientId} AND payment_status != 'paid'
      ORDER BY created_at DESC
    `);

    const pharmBills = await db.execute(sql`
      SELECT id, bill_number, net_amount, gst_amount, payment_status, bill_type
      FROM pharmacy_bills WHERE patient_id = ${patientId} AND payment_status != 'cancelled'
      ORDER BY created_at DESC LIMIT 10
    `);

    res.json({
      patient: p,
      insurance: { provider: p.insurance_provider, id: p.insurance_id, tpa_coverage },
      credit_accounts: credits.rows,
      pending_bills: pendingBills.rows,
      pharmacy_bills: pharmBills.rows,
      has_insurance: !!p.insurance_provider,
      has_tpa_coverage: !!tpa_coverage,
    });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/stock/deduct", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = stockDeductSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const { drug_master_id, batch_no, quantity, reason, reference_type, reference_id } = parsed.data;
  try {
    const scope = resolveRequestBranchScope(req);
    let cond = sql`drug_master_id = ${drug_master_id} AND qty_available >= ${quantity}`;
    if (batch_no) cond = sql`${cond} AND batch_no = ${batch_no}`;
    if (scope !== null) {
      const sc = branchScopeRawClause(scope, "pb.branch_id");
      cond = sql`${cond} AND pharmacy_branch_id IN (SELECT pb.id FROM pharmacy_branches pb WHERE ${sql.raw(sc)})`;
    }

    const upd = await db.execute(sql`
      UPDATE pharmacy_stock SET qty_available = qty_available - ${quantity}, last_movement_date = now(), updated_at = now()
      WHERE ${cond}
      RETURNING id, batch_no, qty_available, mrp
    `);

    if (upd.rows.length === 0) {
      res.status(400).json({ error: "Insufficient stock or batch not found" }); return;
    }

    const stock = upd.rows[0] as any;
    const user = (req as any).user?.username || 'system';

    await db.execute(sql`
      INSERT INTO stock_movement_log (drug_master_id, batch_no, movement_type, quantity, reference_type, reference_id, reason, performed_by, created_at)
      VALUES (${drug_master_id}, ${stock.batch_no}, 'deduct', ${quantity}, ${reference_type || 'dispense'}, ${reference_id || null}, ${reason || 'Pharmacy dispense'}, ${user}, now())
    `);

    res.json({ message: "Stock deducted", batch_no: stock.batch_no, remaining: stock.qty_available, mrp: stock.mrp });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/stock/reinstate", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = stockReinstateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const { drug_master_id, batch_no, quantity, reason, reference_type, reference_id } = parsed.data;
  try {
    const scope = resolveRequestBranchScope(req);
    let cond = sql`drug_master_id = ${drug_master_id} AND batch_no = ${batch_no}`;
    if (scope !== null) {
      const sc = branchScopeRawClause(scope, "pb.branch_id");
      cond = sql`${cond} AND pharmacy_branch_id IN (SELECT pb.id FROM pharmacy_branches pb WHERE ${sql.raw(sc)})`;
    }
    const upd = await db.execute(sql`
      UPDATE pharmacy_stock SET qty_available = qty_available + ${quantity}, last_movement_date = now(), updated_at = now()
      WHERE ${cond}
      RETURNING id, qty_available
    `);

    if (upd.rows.length === 0) {
      res.status(404).json({ error: "Stock record not found for this drug/batch" }); return;
    }

    const user = (req as any).user?.username || 'system';
    await db.execute(sql`
      INSERT INTO stock_movement_log (drug_master_id, batch_no, movement_type, quantity, reference_type, reference_id, reason, performed_by, created_at)
      VALUES (${drug_master_id}, ${batch_no}, 'reinstate', ${quantity}, ${reference_type || 'return'}, ${reference_id || null}, ${reason || 'Stock reinstatement'}, ${user}, now())
    `);

    res.json({ message: "Stock reinstated", new_qty: (upd.rows[0] as any).qty_available });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/stock/drug/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const drugId = (paramId(req.params.id) ?? NaN);
  if (isNaN(drugId)) { res.status(400).json({ error: "Invalid drug ID" }); return; }
  try {
    const drug = await db.execute(sql`
      SELECT id, brand_name, generic_name, strength, dosage_form, schedule_type, is_formulary
      FROM drug_master WHERE id = ${drugId}
    `);
    if (drug.rows.length === 0) { res.status(404).json({ error: "Drug not found" }); return; }

    const scope = resolveRequestBranchScope(req);
    const scopeClause = branchScopeRawClause(scope, "pb.branch_id");
    const batches = await db.execute(sql`
      SELECT ps.id, ps.batch_no, ps.expiry_date, ps.qty_available, ps.qty_reserved, ps.qty_quarantined,
        ps.unit_cost, ps.mrp, ps.is_cold_chain, ps.last_movement_date,
        pb.pharmacy_name, rl.rack_code
      FROM pharmacy_stock ps
      LEFT JOIN pharmacy_branches pb ON ps.pharmacy_branch_id = pb.id
      LEFT JOIN rack_locations rl ON ps.rack_location_id = rl.id
      WHERE ps.drug_master_id = ${drugId} AND ps.qty_available > 0
        AND (pb.id IS NULL OR ${sql.raw(scopeClause)})
      ORDER BY ps.expiry_date ASC
    `);

    const totalAvailable = (batches.rows as any[]).reduce((s, b) => s + Number(b.qty_available), 0);

    res.json({
      drug: drug.rows[0],
      batches: batches.rows,
      total_available: totalAvailable,
      batch_count: batches.rows.length,
    });
  } catch (err) { dbError(res, err); }
});

// SCOPE: org-wide (hr_employees has no branch_id surface here)
router.get("/hr/staff/pharmacists", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const pharmacists = await db.execute(sql`
      SELECT e.id, e.employee_code, e.first_name || ' ' || e.last_name AS full_name,
        e.phone, e.email, e.specialization, e.date_of_joining,
        d.name AS department_name, des.title AS designation,
        u.id AS user_id, u.username, u.role
      FROM hr_employees e
      LEFT JOIN departments d ON e.department_id = d.id
      LEFT JOIN hr_designations des ON e.designation_id = des.id
      LEFT JOIN auth_users u ON u.employee_id = e.employee_code
      WHERE (e.specialization ILIKE '%pharm%' OR d.name ILIKE '%pharm%' OR des.title ILIKE '%pharm%'
        OR u.role IN ('pharmacist'))
        AND e.date_of_leaving IS NULL
      ORDER BY e.first_name
    `);
    res.json(pharmacists.rows);
  } catch (err) { dbError(res, err); }
});

// SCOPE: org-wide (hr_attendance keyed by employee, not branch)
router.post("/hr/attendance/log", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = attendanceSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const { employee_id, action, source, remarks } = parsed.data;
  try {
    const empId = typeof employee_id === 'number' ? employee_id : null;
    const empCode = String(employee_id);
    const emp = empId
      ? await db.execute(sql`SELECT id, employee_code FROM hr_employees WHERE id = ${empId}`)
      : await db.execute(sql`SELECT id, employee_code FROM hr_employees WHERE employee_code = ${empCode}`);
    if (emp.rows.length === 0) { res.status(404).json({ error: "Employee not found" }); return; }
    const e = emp.rows[0] as any;

    const today = new Date().toISOString().split('T')[0];

    if (action === 'check_in') {
      const existing = await db.execute(sql`SELECT id FROM hr_attendance WHERE employee_id = ${e.id} AND date = ${today}::date`);
      if (existing.rows.length > 0) {
        await db.execute(sql`
          UPDATE hr_attendance SET check_in = now(), status = 'present', source = ${source || 'pharmacy_counter'}, remarks = ${remarks || null}
          WHERE id = ${(existing.rows[0] as any).id}
        `);
        res.json({ message: "Check-in updated", attendance_id: (existing.rows[0] as any).id });
      } else {
        const ins = await db.execute(sql`
          INSERT INTO hr_attendance (employee_id, date, check_in, status, source, remarks)
          VALUES (${e.id}, ${today}::date, now(), 'present', ${source || 'pharmacy_counter'}, ${remarks || null})
          RETURNING id
        `);
        res.status(201).json({ message: "Check-in recorded", attendance_id: (ins.rows[0] as any).id });
      }
    } else {
      const att = await db.execute(sql`SELECT id FROM hr_attendance WHERE employee_id = ${e.id} AND date = ${today}::date`);
      if (att.rows.length === 0) { res.status(404).json({ error: "No check-in found for today" }); return; }
      await db.execute(sql`
        UPDATE hr_attendance SET check_out = now(), remarks = COALESCE(remarks, '') || ' ' || ${remarks || ''}
        WHERE id = ${(att.rows[0] as any).id}
      `);
      res.json({ message: "Check-out recorded" });
    }
  } catch (err) { dbError(res, err); }
});

router.get("/patients/:id/allergies", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const patientId = (paramId(req.params.id) ?? NaN);
  if (isNaN(patientId)) { res.status(400).json({ error: "Invalid patient ID" }); return; }
  if (!(await patientInScope(req, res, patientId))) return;
  try {
    const patient = await db.execute(sql`
      SELECT id, first_name || ' ' || last_name AS name, allergies, medical_history
      FROM patients WHERE id = ${patientId}
    `);
    if (patient.rows.length === 0) { res.status(404).json({ error: "Patient not found" }); return; }
    const p = patient.rows[0] as any;

    const pharmAllergies = await db.execute(sql`
      SELECT pa.id, pa.allergen_name, pa.allergen_type, pa.severity, pa.reaction_description
      FROM pharm_patient_allergies pa
      WHERE pa.patient_id = ${patientId}
    `);

    const allergyText = p.allergies || "";
    const parsed2 = allergyText ? allergyText.split(",").map((a: string) => a.trim()).filter(Boolean) : [];

    res.json({
      patient_id: patientId,
      patient_name: p.name,
      clinical_allergies: parsed2,
      clinical_allergies_raw: allergyText,
      pharmacy_allergies: pharmAllergies.rows,
      has_allergies: parsed2.length > 0 || pharmAllergies.rows.length > 0,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/patients/:id/current_medications", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const patientId = (paramId(req.params.id) ?? NaN);
  if (isNaN(patientId)) { res.status(400).json({ error: "Invalid patient ID" }); return; }
  if (!(await patientInScope(req, res, patientId))) return;
  try {
    const recentRx = await db.execute(sql`
      SELECT p.id, p.medications, p.diagnosis, p.created_at,
        d.first_name || ' ' || d.last_name AS doctor_name
      FROM prescriptions p
      LEFT JOIN doctors d ON p.doctor_id = d.id
      WHERE p.patient_id = ${patientId}
      ORDER BY p.created_at DESC LIMIT 5
    `);

    const medications: any[] = [];
    for (const rx of recentRx.rows as any[]) {
      let meds: any[] = [];
      try { meds = typeof rx.medications === 'string' ? JSON.parse(rx.medications) : (rx.medications || []); } catch { meds = []; }
      meds.forEach((m: any) => {
        medications.push({
          prescription_id: rx.id,
          prescribed_at: rx.created_at,
          doctor: rx.doctor_name,
          drug_name: m.name || m.drug_name,
          dosage: m.dosage,
          frequency: m.frequency,
          duration: m.duration,
          route: m.route,
          category: m.category,
        });
      });
    }

    const pharmDispensed = await db.execute(sql`
      SELECT ppi.brand_name, ppi.generic_name, ppi.strength, ppi.dosage_form,
        ppi.frequency, ppi.duration_days, ppi.qty_dispensed, ppi.route, ppi.status,
        pp.prescription_date, pp.doctor_name
      FROM pharm_prescription_items ppi
      JOIN pharm_prescriptions pp ON ppi.prescription_id = pp.id
      WHERE pp.patient_id = ${patientId} AND ppi.status IN ('dispensed', 'partially_dispensed')
      ORDER BY pp.prescription_date DESC LIMIT 20
    `);

    res.json({
      patient_id: patientId,
      recent_prescriptions: medications,
      dispensed_medications: pharmDispensed.rows,
      total_active: medications.length,
    });
  } catch (err) { dbError(res, err); }
});

// SCOPE: org-wide (doctor profile master)
router.get("/doctors/:id/profile", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const doctorId = (paramId(req.params.id) ?? NaN);
  if (isNaN(doctorId)) { res.status(400).json({ error: "Invalid doctor ID" }); return; }
  try {
    const doc = await db.execute(sql`
      SELECT d.id, d.first_name, d.last_name, d.first_name || ' ' || d.last_name AS full_name,
        d.specialization, d.department_id, d.phone, d.email, d.license_number,
        d.is_available, d.created_at,
        dep.name AS department_name
      FROM doctors d
      LEFT JOIN departments dep ON d.department_id = dep.id
      WHERE d.id = ${doctorId}
    `);
    if (doc.rows.length === 0) { res.status(404).json({ error: "Doctor not found" }); return; }

    const rxCount = await db.execute(sql`SELECT count(*) AS total FROM prescriptions WHERE doctor_id = ${doctorId}`);

    res.json({
      ...doc.rows[0] as any,
      prescription_count: Number((rxCount.rows[0] as any).total),
      can_prescribe: true,
      registration_verified: !!(doc.rows[0] as any).license_number,
    });
  } catch (err) { dbError(res, err); }
});

export default router;
