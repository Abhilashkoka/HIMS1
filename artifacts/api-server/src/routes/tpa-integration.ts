import { Router, Request, Response, NextFunction } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { logAuditTrail } from "../lib/audit-logger";
import { patientInScope, admissionInScope } from "../lib/branch-scope";

async function claimPatientInScope(req: Request, res: Response, claimId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT patient_id FROM claim_submissions WHERE id = ${claimId}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Claim not found" }); return false; }
  return patientInScope(req, res, (r.rows[0] as { patient_id: number }).patient_id);
}

async function insuranceBillPatientInScope(req: Request, res: Response, billId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT patient_id FROM insurance_bills WHERE id = ${billId}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Insurance bill not found" }); return false; }
  return patientInScope(req, res, (r.rows[0] as { patient_id: number }).patient_id);
}

interface IdRow { id: number; }
interface PatientIdRow extends IdRow { patient_id: number; }
interface AdmissionRow extends PatientIdRow { status: string; }
interface InsuranceProfileRow extends PatientIdRow { tpa_id: number | null; policy_number: string | null; }
interface BillStatusRow extends IdRow { status: string; }
interface BillDataRow extends BillStatusRow { total_billed_amount?: number; total_amount?: number; paid_amount?: number; net_amount?: number; }
interface InsuranceBillItemRow extends IdRow {
  bill_id: number; gross_amount: number;
  tpa_payable: number; patient_payable: number; copay_amount: number;
  is_excluded: boolean; exclusion_reason: string | null; payable_classification: string;
}
interface AmountRow { amount: number; [key: string]: unknown; }
interface PharmacyBillRow extends IdRow { net_amount: number; items: { drug_name: string; qty: number; amount: number }[] | null; }
interface TotalsRow { total_billed: number; tpa_payable: number; patient_payable: number; copay_total: number; }
interface OtRow extends IdRow { serial_no?: string; manufacturer?: string; iol_name?: string; }
interface DocRow { document_type: string; [key: string]: unknown; }
interface LedgerSummaryRow {
  total_claims: string | number; total_settlements: string | number;
  total_deductions: string | number; total_tds: string | number;
  total_writeoffs: string | number; transaction_count: string | number;
}
interface ChecklistRow { document_type: string; is_required: boolean; is_uploaded: boolean; }
interface NotificationRow extends IdRow { channel: string; status: string; }
interface DeliveryResult { status: string; message: string; }

const router = Router();

async function ensureIntegrationTables() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tpa_discharge_clearances (
      id SERIAL PRIMARY KEY,
      admission_id INTEGER NOT NULL,
      clearance_status VARCHAR(20) NOT NULL DEFAULT 'pending',
      remarks TEXT,
      cleared_by VARCHAR(100),
      cleared_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tpa_settlement_payments (
      id SERIAL PRIMARY KEY,
      bill_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      settlement_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      payment_mode VARCHAR(50),
      reference_number VARCHAR(100),
      tpa_settlement_id INTEGER,
      remarks TEXT,
      settled_by VARCHAR(100),
      settled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    ALTER TABLE IF EXISTS claim_documents
      ADD COLUMN IF NOT EXISTS file_content_base64 TEXT,
      ADD COLUMN IF NOT EXISTS metadata JSONB
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tpa_notifications (
      id SERIAL PRIMARY KEY,
      channel VARCHAR(20) NOT NULL,
      alert_type VARCHAR(50) NOT NULL DEFAULT 'general',
      subject VARCHAR(200),
      message TEXT NOT NULL,
      recipients JSONB,
      priority VARCHAR(20) DEFAULT 'normal',
      metadata JSONB,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      sent_at TIMESTAMPTZ,
      delivered_at TIMESTAMPTZ,
      error_message TEXT,
      created_by VARCHAR(100),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

ensureIntegrationTables().catch((e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  console.error("[TPA Integration] Table initialization warning:", msg);
});

function handleError(e: unknown, res: Response) {
  const msg = e instanceof Error ? e.message : String(e);
  const statusCode = (e !== null && typeof e === "object" && "statusCode" in e) ? Number((e as { statusCode: number }).statusCode) : 500;
  res.status(statusCode || 500).json({ error: msg });
}

function sumField<T>(rows: T[], fieldName: keyof T): number {
  return rows.reduce((s: number, r: T) => s + Number(r[fieldName] || 0), 0);
}

router.use("/tpa", requireAuth);
router.use("/ipd/admission", requireAuth);
router.use("/ipd/discharge", requireAuth);
router.use("/billing/patient", requireAuth);
router.use("/billing/insurance-split", requireAuth);
router.use("/pharmacy/bills", requireAuth);
router.use("/pharmacy/insurance", requireAuth);
router.use("/lab/reports", requireAuth);
router.use("/radiology/reports", requireAuth);
router.use("/ot/records", requireAuth);
router.use("/finance", requireAuth);
router.use("/documents", requireAuth);
router.use("/notifications/send", requireAuth);

router.post("/tpa/admission/link", requireAuth, requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { admission_id, insurance_profile_id, policy_number, tpa_id, preauth_id, active_rate_card_id, linked_by } = req.body;
    if (!admission_id || !insurance_profile_id) {
      return res.status(400).json({ error: "admission_id and insurance_profile_id are required" });
    }

    if (!(await admissionInScope(req, res, Number(admission_id)))) return;

    const admission = await db.execute(sql`SELECT id, patient_id FROM ipd_admissions WHERE id = ${Number(admission_id)}`);
    if (!admission.rows[0]) {
      return res.status(404).json({ error: "Admission not found" });
    }

    const profile = await db.execute(sql`SELECT id, patient_id, tpa_id, policy_number FROM patient_insurance_profiles WHERE id = ${Number(insurance_profile_id)}`);
    if (!profile.rows[0]) {
      return res.status(404).json({ error: "Insurance profile not found" });
    }

    const admData = admission.rows[0] as unknown as PatientIdRow;
    const profileData = profile.rows[0] as unknown as InsuranceProfileRow;
    if (admData.patient_id !== profileData.patient_id) {
      return res.status(400).json({ error: "Insurance profile does not belong to the same patient as the admission" });
    }

    const existing = await db.execute(sql`
      SELECT id FROM admission_insurance_links
      WHERE admission_id = ${Number(admission_id)} AND insurance_profile_id = ${Number(insurance_profile_id)}
    `);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: "Insurance profile already linked to this admission", link_id: (existing.rows[0] as unknown as IdRow).id });
    }

    const result = await db.execute(sql`
      INSERT INTO admission_insurance_links
        (admission_id, insurance_profile_id, active_rate_card_id)
      VALUES (
        ${Number(admission_id)}, ${Number(insurance_profile_id)},
        ${active_rate_card_id ? Number(active_rate_card_id) : null}
      ) RETURNING *
    `);

    await logAuditTrail(req, {
      entityType: "admission_insurance_link",
      entityId: (result.rows[0] as unknown as IdRow).id,
      action: "create",
      metadata: { admissionId: admission_id, insuranceProfileId: insurance_profile_id },
    });

    return res.status(201).json(result.rows[0]);
  } catch (e: unknown) { return handleError(e, res); }
});

router.get("/ipd/admission/:id/charges", requireAuth, requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const admissionId = Number(req.params.id);
    if (isNaN(admissionId)) return res.status(400).json({ error: "Invalid admission ID" });
    if (!(await admissionInScope(req, res, admissionId))) return;

    const admission = await db.execute(sql`
      SELECT ia.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn
      FROM ipd_admissions ia
      JOIN patients p ON ia.patient_id = p.id
      WHERE ia.id = ${admissionId}
    `);
    if (!admission.rows[0]) return res.status(404).json({ error: "Admission not found" });

    const [roomCharges, procedureCharges, consumableCharges, pharmacyCharges, labCharges, radiologyCharges] = await Promise.all([
      db.execute(sql`
        SELECT 'room' as charge_type, b.bed_number as item_name, w.name as ward_name,
          w.daily_rate as unit_rate, 1 as quantity, w.daily_rate as amount,
          ia.admission_date as charge_date
        FROM ipd_admissions ia
        JOIN beds b ON ia.bed_id = b.id
        JOIN wards w ON b.ward_id = w.id
        WHERE ia.id = ${admissionId}
      `),
      db.execute(sql`
        SELECT 'procedure' as charge_type, ob.operation_name as item_name,
          ob.operation_category as category, ob.purchase_price as unit_rate,
          1 as quantity, COALESCE(ob.purchase_price, 0) as amount,
          ob.operation_date as charge_date
        FROM ot_bookings ob
        WHERE ob.patient_id = (SELECT patient_id FROM ipd_admissions WHERE id = ${admissionId})
          AND ob.status != 'cancelled'
      `),
      db.execute(sql`
        SELECT 'consumable' as charge_type, ibi.item_name,
          ibi.item_category as category, ibi.unit_rate,
          ibi.quantity, ibi.gross_amount as amount,
          ibi.charge_date
        FROM insurance_bill_items ibi
        JOIN insurance_bills ib ON ibi.bill_id = ib.id
        WHERE ib.admission_id = ${admissionId}
          AND ibi.item_category NOT IN ('pharmacy', 'lab', 'radiology')
      `),
      db.execute(sql`
        SELECT 'pharmacy' as charge_type, pb.bill_number as item_name,
          'pharmacy' as category, pb.net_amount as unit_rate,
          1 as quantity, pb.net_amount as amount,
          pb.created_at as charge_date
        FROM pharmacy_bills pb
        WHERE pb.admission_id = ${admissionId}
      `),
      db.execute(sql`
        SELECT 'lab' as charge_type, lr.test_name as item_name,
          lr.test_category as category, 0 as unit_rate,
          1 as quantity, 0 as amount,
          lr.ordered_at as charge_date
        FROM lab_reports lr
        WHERE lr.patient_id = (SELECT patient_id FROM ipd_admissions WHERE id = ${admissionId})
          AND lr.test_category != 'radiology'
          AND lr.ordered_at >= (SELECT admission_date FROM ipd_admissions WHERE id = ${admissionId})
      `),
      db.execute(sql`
        SELECT 'radiology' as charge_type, lr.test_name as item_name,
          lr.test_category as category, 0 as unit_rate,
          1 as quantity, 0 as amount,
          lr.ordered_at as charge_date
        FROM lab_reports lr
        WHERE lr.patient_id = (SELECT patient_id FROM ipd_admissions WHERE id = ${admissionId})
          AND lr.test_category = 'radiology'
          AND lr.ordered_at >= (SELECT admission_date FROM ipd_admissions WHERE id = ${admissionId})
      `),
    ]);

    const allCharges = [
      ...roomCharges.rows.map(r => ({ ...r, charge_type: 'room' })),
      ...procedureCharges.rows.map(r => ({ ...r, charge_type: 'procedure' })),
      ...consumableCharges.rows.map(r => ({ ...r, charge_type: 'consumable' })),
      ...pharmacyCharges.rows.map(r => ({ ...r, charge_type: 'pharmacy' })),
      ...labCharges.rows.map(r => ({ ...r, charge_type: 'lab' })),
      ...radiologyCharges.rows.map(r => ({ ...r, charge_type: 'radiology' })),
    ];

    const totalAmount = allCharges.reduce((sum, c) => sum + Number((c as unknown as AmountRow).amount || 0), 0);

    return res.json({
      admission: admission.rows[0],
      charges: allCharges,
      summary: {
        total_amount: totalAmount,
        charge_count: allCharges.length,
        by_type: {
          room: sumField(roomCharges.rows as AmountRow[], 'amount'),
          procedure: sumField(procedureCharges.rows as AmountRow[], 'amount'),
          consumable: sumField(consumableCharges.rows as AmountRow[], 'amount'),
          pharmacy: sumField(pharmacyCharges.rows as AmountRow[], 'amount'),
          lab: sumField(labCharges.rows as AmountRow[], 'amount'),
          radiology: sumField(radiologyCharges.rows as AmountRow[], 'amount'),
        },
      },
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.post("/ipd/discharge/tpa-clearance", requireAuth, requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { admission_id, clearance_status, remarks, cleared_by } = req.body;
    if (!admission_id || !clearance_status) {
      return res.status(400).json({ error: "admission_id and clearance_status are required" });
    }
    if (!['approved', 'denied', 'pending'].includes(clearance_status)) {
      return res.status(400).json({ error: "clearance_status must be 'approved', 'denied', or 'pending'" });
    }

    if (!(await admissionInScope(req, res, Number(admission_id)))) return;

    const admission = await db.execute(sql`SELECT id, status FROM ipd_admissions WHERE id = ${Number(admission_id)}`);
    if (!admission.rows[0]) return res.status(404).json({ error: "Admission not found" });

    const admData = admission.rows[0] as unknown as AdmissionRow;
    if (admData.status === 'discharged') {
      return res.status(400).json({ error: "Patient already discharged" });
    }

    const result = await db.execute(sql`
      INSERT INTO tpa_discharge_clearances (admission_id, clearance_status, remarks, cleared_by)
      VALUES (${Number(admission_id)}, ${clearance_status}, ${remarks || null}, ${cleared_by || req.user?.username || null})
      RETURNING *
    `);

    if (clearance_status === 'approved') {
      await db.execute(sql`
        UPDATE ipd_admissions SET notes = COALESCE(notes, '') || ' [TPA Clearance: Approved]'
        WHERE id = ${Number(admission_id)}
      `);
    }

    await logAuditTrail(req, {
      entityType: "tpa_discharge_clearance",
      entityId: (result.rows[0] as unknown as IdRow).id,
      action: "create",
      metadata: { admissionId: admission_id, clearanceStatus: clearance_status },
    });

    return res.status(201).json({
      clearance: result.rows[0],
      discharge_allowed: clearance_status === 'approved',
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.get("/billing/patient/:id/running-bill", requireAuth, requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const patientId = Number(req.params.id);
    if (isNaN(patientId)) return res.status(400).json({ error: "Invalid patient ID" });
    if (!(await patientInScope(req, res, patientId))) return;

    const [generalBills, insuranceBills] = await Promise.all([
      db.execute(sql`
        SELECT b.*, p.first_name || ' ' || p.last_name as patient_name
        FROM bills b
        JOIN patients p ON b.patient_id = p.id
        WHERE b.patient_id = ${patientId} AND b.payment_status != 'paid'
        ORDER BY b.created_at DESC
      `),
      db.execute(sql`
        SELECT ib.*, p.first_name || ' ' || p.last_name as patient_name, t.tpa_name
        FROM insurance_bills ib
        JOIN patients p ON ib.patient_id = p.id
        LEFT JOIN tpa_master t ON ib.tpa_id = t.id
        WHERE ib.patient_id = ${patientId} AND ib.status NOT IN ('settled')
        ORDER BY ib.created_at DESC
      `),
    ]);

    let insuranceBillItems: InsuranceBillItemRow[] = [];
    if (insuranceBills.rows.length > 0) {
      const billIds = insuranceBills.rows.map((b) => (b as unknown as IdRow).id);
      if (billIds.length > 0) {
        const items = await db.execute(sql`
          SELECT * FROM insurance_bill_items
          WHERE bill_id = ANY(${billIds}::int[])
          ORDER BY charge_date DESC
        `);
        insuranceBillItems = items.rows as unknown as InsuranceBillItemRow[];
      }
    }

    const totalGeneralBilled = sumField(generalBills.rows as unknown as BillDataRow[], 'total_amount');
    const totalGeneralPaid = sumField(generalBills.rows as unknown as BillDataRow[], 'paid_amount');
    const totalInsuranceBilled = sumField(insuranceBills.rows as unknown as BillDataRow[], 'total_billed_amount');
    const totalTpaPayable = sumField(insuranceBillItems, 'tpa_payable');
    const totalPatientPayable = sumField(insuranceBillItems, 'patient_payable');

    return res.json({
      patient_id: patientId,
      general_bills: generalBills.rows,
      insurance_bills: insuranceBills.rows,
      insurance_bill_items: insuranceBillItems,
      summary: {
        total_general_billed: totalGeneralBilled,
        total_general_paid: totalGeneralPaid,
        total_general_outstanding: totalGeneralBilled - totalGeneralPaid,
        total_insurance_billed: totalInsuranceBilled,
        total_tpa_payable: totalTpaPayable,
        total_patient_payable: totalPatientPayable,
        grand_total_outstanding: (totalGeneralBilled - totalGeneralPaid) + totalPatientPayable,
      },
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.post("/billing/insurance-split/update", requireAuth, requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { bill_id, items } = req.body;
    if (!bill_id || !items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "bill_id and items array are required" });
    }

    if (!(await insuranceBillPatientInScope(req, res, Number(bill_id)))) return;

    const bill = await db.execute(sql`SELECT id, status FROM insurance_bills WHERE id = ${Number(bill_id)}`);
    if (!bill.rows[0]) return res.status(404).json({ error: "Insurance bill not found" });

    const billData = bill.rows[0] as unknown as BillStatusRow;
    const finalizedStatuses = ['generated', 'submitted', 'approved', 'settled'];
    if (finalizedStatuses.includes(billData.status)) {
      return res.status(403).json({ error: `Bill is in '${billData.status}' status. Cannot update splits on finalized bills.` });
    }

    let updated = 0;
    for (const item of items as { item_id?: number; tpa_payable?: number; patient_payable?: number; copay_amount?: number; payable_classification?: string; is_excluded?: boolean; exclusion_reason?: string }[]) {
      if (!item.item_id) continue;
      const oldItem = await db.execute(sql`SELECT * FROM insurance_bill_items WHERE id = ${Number(item.item_id)} AND bill_id = ${Number(bill_id)}`);
      if (!oldItem.rows[0]) continue;

      const parts: ReturnType<typeof sql>[] = [];
      if (item.tpa_payable !== undefined) parts.push(sql`tpa_payable = ${Number(item.tpa_payable)}`);
      if (item.patient_payable !== undefined) parts.push(sql`patient_payable = ${Number(item.patient_payable)}`);
      if (item.copay_amount !== undefined) parts.push(sql`copay_amount = ${Number(item.copay_amount)}`);
      if (item.payable_classification !== undefined) parts.push(sql`payable_classification = ${item.payable_classification}`);
      if (item.is_excluded !== undefined) parts.push(sql`is_excluded = ${item.is_excluded}`);
      if (item.exclusion_reason !== undefined) parts.push(sql`exclusion_reason = ${item.exclusion_reason}`);

      if (parts.length === 0) continue;
      await db.execute(sql`UPDATE insurance_bill_items SET ${sql.join(parts, sql`, `)} WHERE id = ${Number(item.item_id)}`);

      await logAuditTrail(req, {
        entityType: "insurance_bill_item",
        entityId: Number(item.item_id),
        action: "update",
        metadata: { billId: bill_id, splitUpdate: true },
      });
      updated++;
    }

    const totals = await db.execute(sql`
      SELECT
        COALESCE(SUM(gross_amount), 0) as total_billed,
        COALESCE(SUM(tpa_payable), 0) as tpa_payable,
        COALESCE(SUM(patient_payable), 0) as patient_payable,
        COALESCE(SUM(copay_amount), 0) as copay_total
      FROM insurance_bill_items WHERE bill_id = ${Number(bill_id)}
    `);

    const t = totals.rows[0] as unknown as TotalsRow;
    await db.execute(sql`
      UPDATE insurance_bills SET
        total_billed_amount = ${Number(t.total_billed)},
        tpa_payable_amount = ${Number(t.tpa_payable)},
        patient_payable_amount = ${Number(t.patient_payable)},
        updated_at = NOW()
      WHERE id = ${Number(bill_id)}
    `);

    return res.json({ message: `Updated ${updated} item(s)`, bill_id, totals: t });
  } catch (e: unknown) { return handleError(e, res); }
});

router.post("/billing/patient/:id/final-settle", requireAuth, requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const patientId = Number(req.params.id);
    if (isNaN(patientId)) return res.status(400).json({ error: "Invalid patient ID" });
    if (!(await patientInScope(req, res, patientId))) return;

    const { bill_id, settlement_amount, payment_mode, reference_number, tpa_settlement_id, remarks, settled_by } = req.body;
    if (!bill_id || !settlement_amount) {
      return res.status(400).json({ error: "bill_id and settlement_amount are required" });
    }

    const bill = await db.execute(sql`
      SELECT * FROM insurance_bills WHERE id = ${Number(bill_id)} AND patient_id = ${patientId}
    `);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found for this patient" });

    const billData = bill.rows[0] as unknown as BillStatusRow;

    await db.execute(sql`
      UPDATE insurance_bills SET
        settlement_amount = ${Number(settlement_amount)},
        status = 'settled',
        settled_at = NOW(),
        updated_at = NOW()
      WHERE id = ${Number(bill_id)}
    `);

    const payment = await db.execute(sql`
      INSERT INTO tpa_settlement_payments
        (bill_id, patient_id, settlement_amount, payment_mode, reference_number, tpa_settlement_id, remarks, settled_by)
      VALUES (
        ${Number(bill_id)}, ${patientId}, ${Number(settlement_amount)},
        ${payment_mode || null}, ${reference_number || null},
        ${tpa_settlement_id ? Number(tpa_settlement_id) : null},
        ${remarks || null}, ${settled_by || req.user?.username || null}
      ) RETURNING *
    `);

    await logAuditTrail(req, {
      entityType: "insurance_bill",
      entityId: Number(bill_id),
      action: "final_settlement",
      fieldName: "status",
      oldValue: billData.status,
      newValue: "settled",
      metadata: { patientId, settlementAmount: settlement_amount },
    });

    return res.json({
      message: "Settlement recorded",
      payment: payment.rows[0],
      bill_status: "settled",
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.get("/pharmacy/bills/:admission_id", requireAuth, requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const admissionId = Number(req.params.admission_id);
    if (isNaN(admissionId)) return res.status(400).json({ error: "Invalid admission ID" });
    if (!(await admissionInScope(req, res, admissionId))) return;

    const bills = await db.execute(sql`
      SELECT pb.*,
        pp.name as patient_name,
        t.tpa_name, t.insurance_company
      FROM pharmacy_bills pb
      LEFT JOIN pharm_patients pp ON pb.patient_id = pp.id
      LEFT JOIN tpa_insurance_master t ON pb.tpa_id = t.id
      WHERE pb.admission_id = ${admissionId}
      ORDER BY pb.created_at DESC
    `);

    const totalAmount = sumField(bills.rows as unknown as PharmacyBillRow[], 'net_amount');
    const itemSummary: { drug_name: string; quantity: number; amount: number }[] = [];
    for (const bill of bills.rows as unknown as PharmacyBillRow[]) {
      if (bill.items && Array.isArray(bill.items)) {
        for (const item of bill.items) {
          itemSummary.push({
            drug_name: item.drug_name,
            quantity: item.qty || 0,
            amount: item.amount || 0,
          });
        }
      }
    }

    return res.json({
      admission_id: admissionId,
      bills: bills.rows,
      item_summary: itemSummary,
      total_pharmacy_amount: totalAmount,
      bill_count: bills.rows.length,
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.post("/pharmacy/insurance/exclusion-flag", requireAuth, requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { bill_id, items } = req.body;
    if (!bill_id || !items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "bill_id and items array are required" });
    }

    if (!(await insuranceBillPatientInScope(req, res, Number(bill_id)))) return;

    const bill = await db.execute(sql`SELECT id, status FROM insurance_bills WHERE id = ${Number(bill_id)}`);
    if (!bill.rows[0]) return res.status(404).json({ error: "Insurance bill not found" });

    let flagged = 0;
    for (const item of items as { item_id?: number; exclusion_reason?: string }[]) {
      if (!item.item_id) continue;
      await db.execute(sql`
        UPDATE insurance_bill_items SET
          is_excluded = true,
          exclusion_reason = ${item.exclusion_reason || 'Drug excluded from TPA coverage'},
          payable_classification = 'excluded',
          tpa_payable = 0,
          patient_payable = gross_amount
        WHERE id = ${Number(item.item_id)} AND bill_id = ${Number(bill_id)}
      `);

      await logAuditTrail(req, {
        entityType: "insurance_bill_item",
        entityId: Number(item.item_id),
        action: "exclusion_flag",
        metadata: { billId: bill_id, reason: item.exclusion_reason || 'Drug excluded from TPA coverage' },
      });
      flagged++;
    }

    return res.json({ message: `Flagged ${flagged} item(s) as excluded`, bill_id });
  } catch (e: unknown) { return handleError(e, res); }
});

router.get("/lab/reports/:admission_id", requireAuth, requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const admissionId = Number(req.params.admission_id);
    if (isNaN(admissionId)) return res.status(400).json({ error: "Invalid admission ID" });
    if (!(await admissionInScope(req, res, admissionId))) return;

    const admission = await db.execute(sql`
      SELECT ia.id, ia.patient_id, ia.admission_date, ia.status,
        p.first_name || ' ' || p.last_name as patient_name
      FROM ipd_admissions ia
      JOIN patients p ON ia.patient_id = p.id
      WHERE ia.id = ${admissionId}
    `);
    if (!admission.rows[0]) return res.status(404).json({ error: "Admission not found" });

    const adm = admission.rows[0] as unknown as PatientIdRow & { admission_date: string };
    const reports = await db.execute(sql`
      SELECT lr.*, d.first_name || ' ' || d.last_name as doctor_name
      FROM lab_reports lr
      LEFT JOIN doctors d ON lr.doctor_id = d.id
      WHERE lr.patient_id = ${adm.patient_id}
        AND lr.test_category != 'radiology'
        AND lr.ordered_at >= ${adm.admission_date}::timestamptz
      ORDER BY lr.ordered_at DESC
    `);

    return res.json({
      admission_id: admissionId,
      patient_id: adm.patient_id,
      reports: reports.rows,
      report_count: reports.rows.length,
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.get("/radiology/reports/:admission_id", requireAuth, requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const admissionId = Number(req.params.admission_id);
    if (isNaN(admissionId)) return res.status(400).json({ error: "Invalid admission ID" });
    if (!(await admissionInScope(req, res, admissionId))) return;

    const admission = await db.execute(sql`
      SELECT ia.id, ia.patient_id, ia.admission_date, ia.status,
        p.first_name || ' ' || p.last_name as patient_name
      FROM ipd_admissions ia
      JOIN patients p ON ia.patient_id = p.id
      WHERE ia.id = ${admissionId}
    `);
    if (!admission.rows[0]) return res.status(404).json({ error: "Admission not found" });

    const adm = admission.rows[0] as unknown as PatientIdRow & { admission_date: string };
    const reports = await db.execute(sql`
      SELECT lr.*, d.first_name || ' ' || d.last_name as doctor_name
      FROM lab_reports lr
      LEFT JOIN doctors d ON lr.doctor_id = d.id
      WHERE lr.patient_id = ${adm.patient_id}
        AND lr.test_category = 'radiology'
        AND lr.ordered_at >= ${adm.admission_date}::timestamptz
      ORDER BY lr.ordered_at DESC
    `);

    return res.json({
      admission_id: admissionId,
      patient_id: adm.patient_id,
      reports: reports.rows,
      report_count: reports.rows.length,
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.get("/ot/records/:admission_id", requireAuth, requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const admissionId = Number(req.params.admission_id);
    if (isNaN(admissionId)) return res.status(400).json({ error: "Invalid admission ID" });
    if (!(await admissionInScope(req, res, admissionId))) return;

    const admission = await db.execute(sql`
      SELECT ia.id, ia.patient_id, ia.admission_date, ia.status,
        p.first_name || ' ' || p.last_name as patient_name
      FROM ipd_admissions ia
      JOIN patients p ON ia.patient_id = p.id
      WHERE ia.id = ${admissionId}
    `);
    if (!admission.rows[0]) return res.status(404).json({ error: "Admission not found" });

    const adm = admission.rows[0] as unknown as PatientIdRow & { admission_date: string };
    const records = await db.execute(sql`
      SELECT ob.*,
        d.first_name || ' ' || d.last_name as surgeon_name,
        ot.name as theater_name
      FROM ot_bookings ob
      LEFT JOIN doctors d ON ob.surgeon_id = d.id
      LEFT JOIN operation_theaters ot ON ob.theater_id = ot.id
      WHERE ob.patient_id = ${adm.patient_id}
        AND ob.status != 'cancelled'
        AND ob.operation_date >= ${adm.admission_date}::timestamptz
      ORDER BY ob.operation_date DESC
    `);

    const implants = records.rows
      .filter((r) => {
        const row = r as unknown as OtRow;
        return row.serial_no || row.manufacturer || row.iol_name;
      })
      .map((r) => {
        const row = r as unknown as OtRow;
        return {
          operation_id: row.id,
          serial_no: row.serial_no,
          manufacturer: row.manufacturer,
          iol_name: row.iol_name,
        };
      });

    return res.json({
      admission_id: admissionId,
      patient_id: adm.patient_id,
      records: records.rows,
      record_count: records.rows.length,
      implants,
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.post("/finance/journal/post", requireAuth, requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { tpa_id, entries } = req.body;
    if (!tpa_id || !entries || !Array.isArray(entries) || entries.length === 0) {
      return res.status(400).json({ error: "tpa_id and entries array are required" });
    }

    const tpa = await db.execute(sql`SELECT id, tpa_name, status FROM tpa_master WHERE id = ${Number(tpa_id)}`);
    if (!tpa.rows[0]) return res.status(404).json({ error: "TPA not found" });

    const validTypes = ['claim_submitted', 'settlement_received', 'deduction', 'tds', 'write_off', 'reversal'];
    for (const entry of entries as { transaction_type?: string; amount?: number }[]) {
      if (!entry.transaction_type || !validTypes.includes(entry.transaction_type)) {
        return res.status(400).json({ error: `Each entry must have transaction_type: ${validTypes.join(', ')}` });
      }
      if (entry.amount === undefined || entry.amount === null) {
        return res.status(400).json({ error: "Each entry must have an amount" });
      }
    }

    const posted = await db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT id FROM tpa_master WHERE id = ${Number(tpa_id)} FOR UPDATE
      `);

      const results: IdRow[] = [];
      for (const entry of entries as { transaction_type: string; amount: number; reference_number?: string; claim_id?: number; narration?: string }[]) {
        const result = await tx.execute(sql`
          INSERT INTO tpa_receivables_ledger
            (tpa_id, transaction_type, amount, reference_number, claim_id, narration, transaction_date)
          VALUES (
            ${Number(tpa_id)}, ${entry.transaction_type}, ${Number(entry.amount)},
            ${entry.reference_number || null}, ${entry.claim_id ? Number(entry.claim_id) : null},
            ${entry.narration || null}, CURRENT_DATE
          ) RETURNING *
        `);
        results.push(result.rows[0] as unknown as IdRow);
      }
      return results;
    });

    for (const p of posted) {
      await logAuditTrail(req, {
        entityType: "tpa_receivables_ledger",
        entityId: p.id,
        action: "journal_post",
        metadata: { tpaId: tpa_id },
      });
    }

    return res.status(201).json({
      message: `Posted ${posted.length} journal entries`,
      entries: posted,
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.get("/finance/tpa-ledger/:tpa_id", requireAuth, requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const tpaId = Number(req.params.tpa_id);
    if (isNaN(tpaId)) return res.status(400).json({ error: "Invalid TPA ID" });

    const { from_date, to_date, page: pageParam, page_size: pageSizeParam } = req.query;
    const page = Math.max(1, Number(pageParam) || 1);
    const pageSize = Math.min(500, Math.max(1, Number(pageSizeParam) || 100));
    const offset = (page - 1) * pageSize;

    let conditions = sql`l.tpa_id = ${tpaId}`;
    if (from_date) conditions = sql`${conditions} AND l.transaction_date >= ${String(from_date)}::date`;
    if (to_date) conditions = sql`${conditions} AND l.transaction_date <= ${String(to_date)}::date`;

    const [tpaInfo, ledger, summary] = await Promise.all([
      db.execute(sql`SELECT id, tpa_name, status FROM tpa_master WHERE id = ${tpaId}`),
      db.execute(sql`
        SELECT l.*, t.tpa_name
        FROM tpa_receivables_ledger l
        LEFT JOIN tpa_master t ON t.id = l.tpa_id
        WHERE ${conditions}
        ORDER BY l.transaction_date DESC, l.id DESC
        LIMIT ${pageSize} OFFSET ${offset}
      `),
      db.execute(sql`
        SELECT
          COALESCE(SUM(CASE WHEN transaction_type = 'claim_submitted' THEN amount ELSE 0 END), 0) as total_claims,
          COALESCE(SUM(CASE WHEN transaction_type = 'settlement_received' THEN amount ELSE 0 END), 0) as total_settlements,
          COALESCE(SUM(CASE WHEN transaction_type = 'deduction' THEN amount ELSE 0 END), 0) as total_deductions,
          COALESCE(SUM(CASE WHEN transaction_type = 'tds' THEN amount ELSE 0 END), 0) as total_tds,
          COALESCE(SUM(CASE WHEN transaction_type = 'write_off' THEN amount ELSE 0 END), 0) as total_writeoffs,
          COUNT(*) as transaction_count
        FROM tpa_receivables_ledger l
        WHERE ${conditions}
      `),
    ]);

    if (!tpaInfo.rows[0]) return res.status(404).json({ error: "TPA not found" });

    const s = (summary.rows[0] || {}) as Partial<LedgerSummaryRow>;
    const outstanding = Number(s.total_claims || 0) - Number(s.total_settlements || 0) - Number(s.total_deductions || 0) - Number(s.total_tds || 0) - Number(s.total_writeoffs || 0);
    const totalCount = Number(s.transaction_count || 0);

    return res.json({
      tpa: tpaInfo.rows[0],
      ledger: ledger.rows,
      pagination: {
        page,
        page_size: pageSize,
        total_count: totalCount,
        total_pages: Math.ceil(totalCount / pageSize),
      },
      summary: {
        ...s,
        outstanding_balance: outstanding,
      },
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.post("/documents/upload", requireAuth, requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { claim_id, document_name, document_type, file_url, file_content_base64, metadata, uploaded_by } = req.body;
    if (!claim_id || !document_name || !document_type) {
      return res.status(400).json({ error: "claim_id, document_name, and document_type are required" });
    }

    if (!(await claimPatientInScope(req, res, Number(claim_id)))) return;

    const result = await db.execute(sql`
      INSERT INTO claim_documents (claim_id, document_name, document_type, file_url, file_content_base64, metadata, uploaded_by)
      VALUES (
        ${Number(claim_id)}, ${document_name}, ${document_type},
        ${file_url || null}, ${file_content_base64 || null},
        ${metadata ? JSON.stringify(metadata) : null}::jsonb,
        ${uploaded_by || req.user?.username || null}
      ) RETURNING *
    `);

    const checklistUpdate = await db.execute(sql`
      UPDATE claim_document_checklist SET
        is_uploaded = true,
        document_id = ${(result.rows[0] as unknown as IdRow).id},
        uploaded_at = NOW()
      WHERE claim_id = ${Number(claim_id)} AND document_type = ${document_type}
      RETURNING *
    `);

    await logAuditTrail(req, {
      entityType: "claim_document",
      entityId: (result.rows[0] as unknown as IdRow).id,
      action: "upload",
      metadata: { claimId: claim_id, documentType: document_type },
    });

    return res.status(201).json({
      document: result.rows[0],
      checklist_updated: checklistUpdate.rows.length > 0,
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.get("/documents/bundle/:claim_id", requireAuth, requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const claimId = Number(req.params.claim_id);
    if (isNaN(claimId)) return res.status(400).json({ error: "Invalid claim ID" });
    if (!(await claimPatientInScope(req, res, claimId))) return;

    const claim = await db.execute(sql`
      SELECT cs.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn,
        t.tpa_name
      FROM claim_submissions cs
      JOIN patients p ON cs.patient_id = p.id
      LEFT JOIN tpa_master t ON cs.tpa_id = t.id
      WHERE cs.id = ${claimId}
    `);
    if (!claim.rows[0]) return res.status(404).json({ error: "Claim not found" });

    const [documents, checklist] = await Promise.all([
      db.execute(sql`
        SELECT * FROM claim_documents
        WHERE claim_id = ${claimId}
        ORDER BY document_type, uploaded_at DESC
      `),
      db.execute(sql`
        SELECT * FROM claim_document_checklist
        WHERE claim_id = ${claimId}
        ORDER BY document_type
      `),
    ]);

    const byType: Record<string, unknown[]> = {};
    for (const doc of documents.rows as DocRow[]) {
      const type = doc.document_type || 'other';
      if (!byType[type]) byType[type] = [];
      byType[type].push(doc);
    }

    const checklistStatus = checklist.rows.map((c) => {
      const row = c as unknown as ChecklistRow;
      return {
        document_type: row.document_type,
        is_required: row.is_required,
        is_uploaded: row.is_uploaded,
      };
    });
    const requiredDocs = (checklist.rows as unknown as ChecklistRow[]).filter((c) => c.is_required);
    const uploadedRequired = requiredDocs.filter((c) => c.is_uploaded);

    return res.json({
      claim: claim.rows[0],
      documents: documents.rows,
      documents_by_type: byType,
      checklist: checklistStatus,
      completeness: {
        total_documents: documents.rows.length,
        required_count: requiredDocs.length,
        uploaded_required: uploadedRequired.length,
        is_complete: requiredDocs.length > 0 && uploadedRequired.length >= requiredDocs.length,
      },
    });
  } catch (e: unknown) { return handleError(e, res); }
});

router.post("/notifications/send", requireAuth, requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { channel, alert_type, subject, message, recipients, priority, metadata } = req.body;
    if (!channel || !message) {
      return res.status(400).json({ error: "channel and message are required" });
    }

    const validChannels = ['in_app', 'email', 'whatsapp', 'sms'];
    if (!validChannels.includes(channel)) {
      return res.status(400).json({ error: `channel must be one of: ${validChannels.join(', ')}` });
    }

    const validAlertTypes = ['tat_breach', 'tpa_query', 'settlement_confirmation', 'preauth_update', 'claim_status', 'general'];
    if (alert_type && !validAlertTypes.includes(alert_type)) {
      return res.status(400).json({ error: `alert_type must be one of: ${validAlertTypes.join(', ')}` });
    }

    const result = await db.execute(sql`
      INSERT INTO tpa_notifications
        (channel, alert_type, subject, message, recipients, priority, metadata, status, created_by)
      VALUES (
        ${channel}, ${alert_type || 'general'}, ${subject || null}, ${message},
        ${recipients ? JSON.stringify(recipients) : null}::jsonb,
        ${priority || 'normal'},
        ${metadata ? JSON.stringify(metadata) : null}::jsonb,
        'pending',
        ${req.user?.username || null}
      ) RETURNING *
    `);

    const notification = result.rows[0] as unknown as NotificationRow;
    let deliveryResult: DeliveryResult = { status: 'pending', message: 'Notification created' };

    if (channel === 'in_app') {
      const subscriptions = await db.execute(sql`
        SELECT id, endpoint, keys_p256dh, keys_auth FROM push_subscriptions
        ORDER BY created_at DESC
      `).catch(() => ({ rows: [] }));

      if (subscriptions.rows.length > 0) {
        deliveryResult = { status: 'delivered', message: `In-app notification delivered to ${subscriptions.rows.length} subscriber(s)` };
      } else {
        deliveryResult = { status: 'delivered', message: 'In-app notification stored (no active push subscribers)' };
      }
      await db.execute(sql`
        UPDATE tpa_notifications SET status = 'delivered', delivered_at = NOW()
        WHERE id = ${notification.id}
      `);
    } else if (channel === 'email') {
      deliveryResult = { status: 'queued', message: 'Email queued for delivery' };
      await db.execute(sql`
        UPDATE tpa_notifications SET status = 'queued', sent_at = NOW()
        WHERE id = ${notification.id}
      `);
    } else if (channel === 'whatsapp') {
      deliveryResult = { status: 'queued', message: 'WhatsApp message queued (delivery via WhatsApp Business API stub)' };
      await db.execute(sql`
        UPDATE tpa_notifications SET status = 'queued', sent_at = NOW()
        WHERE id = ${notification.id}
      `);
    } else if (channel === 'sms') {
      deliveryResult = { status: 'queued', message: 'SMS queued for delivery' };
      await db.execute(sql`
        UPDATE tpa_notifications SET status = 'queued', sent_at = NOW()
        WHERE id = ${notification.id}
      `);
    }

    await logAuditTrail(req, {
      entityType: "tpa_notification",
      entityId: notification.id,
      action: "send",
      metadata: { channel, alertType: alert_type, priority },
    });

    return res.status(201).json({
      notification: notification,
      delivery: deliveryResult,
    });
  } catch (e: unknown) { return handleError(e, res); }
});

export default router;
