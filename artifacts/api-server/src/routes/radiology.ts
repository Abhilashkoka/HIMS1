import { Router, Request, Response } from "express";
import { eq, desc, sql, and, SQL } from "drizzle-orm";
import { db, labReportsTable, patientsTable, doctorsTable } from "@workspace/db";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import {
  patientInScope,
  resolveRequestBranchScope,
  isBranchAllowed,
} from "../lib/branch-scope";
import { emitRadiologyResultFinalised } from "../services/public-api/domain-events";
import { paramId } from "../lib/query";
import { mirrorRadInvestigationToSrm } from "../lib/srm-mirror";
import { assertPaidOrOverridden } from "../lib/payment-gate";

const router = Router();

async function radOrderInScope(req: Request, res: Response, orderId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT branch_id, patient_id FROM radiology_orders WHERE id = ${orderId}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Order not found" }); return false; }
  const row = r.rows[0] as { branch_id: number | null; patient_id: number };
  if (row.branch_id != null) {
    if (!isBranchAllowed(resolveRequestBranchScope(req), row.branch_id)) { res.status(403).json({ error: "Forbidden: out of branch scope" }); return false; }
    return true;
  }
  return patientInScope(req, res, row.patient_id);
}

async function walkinRegInScope(req: Request, res: Response, regId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT branch_id, patient_id FROM walkin_registrations WHERE id = ${regId}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Registration not found" }); return false; }
  const row = r.rows[0] as { branch_id: number | null; patient_id: number };
  if (row.branch_id != null) {
    if (!isBranchAllowed(resolveRequestBranchScope(req), row.branch_id)) { res.status(403).json({ error: "Forbidden: out of branch scope" }); return false; }
    return true;
  }
  return patientInScope(req, res, row.patient_id);
}

async function radDeliveryInScope(req: Request, res: Response, deliveryId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT patient_id FROM radiology_report_deliveries WHERE id = ${deliveryId}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Delivery not found" }); return false; }
  return patientInScope(req, res, (r.rows[0] as { patient_id: number }).patient_id);
}

async function radAppointmentInScope(req: Request, res: Response, apptId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT patient_id FROM radiology_appointments WHERE id = ${apptId}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Appointment not found" }); return false; }
  return patientInScope(req, res, (r.rows[0] as { patient_id: number }).patient_id);
}

async function radCheckinInScope(req: Request, res: Response, checkinId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT patient_id FROM radiology_checkins WHERE id = ${checkinId}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Check-in not found" }); return false; }
  return patientInScope(req, res, (r.rows[0] as { patient_id: number }).patient_id);
}

async function radReportInScope(req: Request, res: Response, reportId: number): Promise<boolean> {
  const r = await db.execute(sql`SELECT patient_id FROM radiology_reports WHERE id = ${reportId}`);
  if (!r.rows[0]) {
    const lr = await db.execute(sql`SELECT patient_id FROM lab_reports WHERE id = ${reportId}`);
    if (!lr.rows[0]) { res.status(404).json({ error: "Report not found" }); return false; }
    return patientInScope(req, res, (lr.rows[0] as { patient_id: number }).patient_id);
  }
  return patientInScope(req, res, (r.rows[0] as { patient_id: number }).patient_id);
}

// ── Legacy radiology test catalog (kept for backward compatibility) ──
const radiologyTestCatalog = [
  { id: 1, testName: "Chest X-Ray (PA View)", testCode: "RAD-001", category: "X-Ray", modality: "X-Ray", bodyPart: "Chest", price: 400, preparationInstructions: "Remove metallic objects from chest area" },
  { id: 2, testName: "X-Ray Spine (AP/Lateral)", testCode: "RAD-002", category: "X-Ray", modality: "X-Ray", bodyPart: "Spine", price: 500, preparationInstructions: "No special preparation required" },
  { id: 3, testName: "X-Ray Abdomen (Erect)", testCode: "RAD-003", category: "X-Ray", modality: "X-Ray", bodyPart: "Abdomen", price: 400, preparationInstructions: null },
  { id: 4, testName: "X-Ray Knee Joint (AP/Lateral)", testCode: "RAD-004", category: "X-Ray", modality: "X-Ray", bodyPart: "Knee", price: 400, preparationInstructions: null },
  { id: 5, testName: "USG Abdomen & Pelvis", testCode: "RAD-005", category: "Ultrasound", modality: "Ultrasound", bodyPart: "Abdomen/Pelvis", price: 1200, preparationInstructions: "Full bladder required. Fast for 6-8 hours before exam." },
  { id: 6, testName: "USG Obstetric (Pregnancy)", testCode: "RAD-006", category: "Ultrasound", modality: "Ultrasound", bodyPart: "Pelvis", price: 1500, preparationInstructions: "Full bladder may be required for early pregnancy scans" },
  { id: 7, testName: "USG Thyroid", testCode: "RAD-007", category: "Ultrasound", modality: "Ultrasound", bodyPart: "Neck", price: 800, preparationInstructions: "No special preparation" },
  { id: 8, testName: "USG KUB (Kidney, Ureter, Bladder)", testCode: "RAD-008", category: "Ultrasound", modality: "Ultrasound", bodyPart: "Abdomen", price: 1000, preparationInstructions: "Full bladder required" },
  { id: 9, testName: "CT Scan Brain (Plain)", testCode: "RAD-009", category: "CT Scan", modality: "CT", bodyPart: "Head", price: 3500, preparationInstructions: "Remove hair clips and earrings" },
  { id: 10, testName: "CT Scan Brain (Contrast)", testCode: "RAD-010", category: "CT Scan", modality: "CT", bodyPart: "Head", price: 5000, preparationInstructions: "Fast for 4 hours. Inform about kidney issues or contrast allergy." },
  { id: 11, testName: "CT Scan Chest (HRCT)", testCode: "RAD-011", category: "CT Scan", modality: "CT", bodyPart: "Chest", price: 4500, preparationInstructions: "Remove metallic objects" },
  { id: 12, testName: "CT Scan Abdomen (Contrast)", testCode: "RAD-012", category: "CT Scan", modality: "CT", bodyPart: "Abdomen", price: 5500, preparationInstructions: "Fast for 6 hours. Kidney function test required." },
  { id: 13, testName: "MRI Brain (Plain)", testCode: "RAD-013", category: "MRI", modality: "MRI", bodyPart: "Head", price: 6000, preparationInstructions: "No metallic implants. Remove all metallic items." },
  { id: 14, testName: "MRI Spine (Lumbar)", testCode: "RAD-014", category: "MRI", modality: "MRI", bodyPart: "Spine", price: 7000, preparationInstructions: "No metallic implants allowed in MRI suite" },
  { id: 15, testName: "MRI Knee Joint", testCode: "RAD-015", category: "MRI", modality: "MRI", bodyPart: "Knee", price: 6500, preparationInstructions: "No metallic implants. Inform about any surgical history." },
  { id: 16, testName: "ECG (Electrocardiogram)", testCode: "RAD-016", category: "Cardiac", modality: "ECG", bodyPart: "Heart", price: 300, preparationInstructions: "Relax for 10 minutes before test" },
  { id: 17, testName: "2D Echocardiography", testCode: "RAD-017", category: "Cardiac", modality: "Echo", bodyPart: "Heart", price: 2000, preparationInstructions: "No special preparation" },
  { id: 18, testName: "TMT (Treadmill Test)", testCode: "RAD-018", category: "Cardiac", modality: "Stress Test", bodyPart: "Heart", price: 2500, preparationInstructions: "Wear comfortable clothes and shoes. Avoid heavy meals 2 hours before." },
  { id: 19, testName: "Mammography", testCode: "RAD-019", category: "X-Ray", modality: "Mammography", bodyPart: "Breast", price: 1800, preparationInstructions: "Schedule 1 week after menstrual period. Do not use deodorant or powder." },
  { id: 20, testName: "Bone Densitometry (DEXA Scan)", testCode: "RAD-020", category: "Special", modality: "DEXA", bodyPart: "Full Body", price: 2500, preparationInstructions: "Do not take calcium supplements 24 hours before scan" },
];

router.get("/radiology/tests", requireAuth, requireRbac("radiology",null,null,"view"), async (_req, res): Promise<void> => {
  res.json(radiologyTestCatalog);
});

router.get("/radiology/reports", requireAuth, requireRbac("radiology",null,null,"view"), async (req, res): Promise<void> => {
  const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
  const status = req.query.status as string | undefined;
  let conditions: any[] = [eq(labReportsTable.testCategory, "radiology")];
  if (patientId) conditions.push(eq(labReportsTable.patientId, patientId));
  if (status) conditions.push(eq(labReportsTable.status, status));
  const scope = resolveRequestBranchScope(req);
  if (scope !== null && scope.length > 0) {
    conditions.push(sql`${patientsTable.registrationBranchId} = ANY(ARRAY[${sql.join(scope.map(b => sql`${b}`), sql`, `)}]::int[])`);
  }
  const reports = await db
    .select({
      id: labReportsTable.id,
      patientId: labReportsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: labReportsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      testName: labReportsTable.testName,
      testCategory: labReportsTable.testCategory,
      status: labReportsTable.status,
      results: labReportsTable.results,
      normalRange: labReportsTable.normalRange,
      remarks: labReportsTable.remarks,
      orderedAt: labReportsTable.orderedAt,
      completedAt: labReportsTable.completedAt,
      createdAt: labReportsTable.createdAt,
    })
    .from(labReportsTable)
    .leftJoin(patientsTable, eq(labReportsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(labReportsTable.doctorId, doctorsTable.id))
    .where(and(...conditions))
    .orderBy(desc(labReportsTable.orderedAt));
  res.json(reports);
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 1: MASTER SETUP & CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════

router.get("/radiology/config", requireAuth, requireRbac("radiology",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM radiology_config ORDER BY id LIMIT 1`);
    res.json(result.rows[0] || null);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/config", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      department_head_id, aerb_registration_number, aerb_valid_upto,
      radiation_safety_officer_id, rso_aerb_license_number,
      pacs_server_url, pacs_ae_title, pacs_port,
      mwl_server_url, mwl_ae_title, mwl_port,
      dicom_store_ae_title, hl7_enabled, hl7_endpoint,
      report_letterhead_url, digital_signature_enabled,
      peer_review_percentage, critical_result_timeout_mins,
      walkin_self_referral_requires_approval, walkin_portal_enabled,
      walkin_report_delivery_modes, walkin_report_validity_days
    } = req.body;

    const existing = await db.execute(sql`SELECT id FROM radiology_config LIMIT 1`);
    let result;

    if (existing.rows.length > 0) {
      result = await db.execute(sql`
        UPDATE radiology_config SET
          department_head_id = ${department_head_id || null},
          aerb_registration_number = ${aerb_registration_number || null},
          aerb_valid_upto = ${aerb_valid_upto || null},
          radiation_safety_officer_id = ${radiation_safety_officer_id || null},
          rso_aerb_license_number = ${rso_aerb_license_number || null},
          pacs_server_url = ${pacs_server_url || null},
          pacs_ae_title = ${pacs_ae_title || null},
          pacs_port = ${pacs_port || null},
          mwl_server_url = ${mwl_server_url || null},
          mwl_ae_title = ${mwl_ae_title || null},
          mwl_port = ${mwl_port || null},
          dicom_store_ae_title = ${dicom_store_ae_title || null},
          hl7_enabled = COALESCE(${hl7_enabled ?? null}, hl7_enabled),
          hl7_endpoint = ${hl7_endpoint || null},
          report_letterhead_url = ${report_letterhead_url || null},
          digital_signature_enabled = COALESCE(${digital_signature_enabled ?? null}, digital_signature_enabled),
          peer_review_percentage = COALESCE(${peer_review_percentage ?? null}, peer_review_percentage),
          critical_result_timeout_mins = COALESCE(${critical_result_timeout_mins ?? null}, critical_result_timeout_mins),
          walkin_self_referral_requires_approval = COALESCE(${walkin_self_referral_requires_approval ?? null}, walkin_self_referral_requires_approval),
          walkin_portal_enabled = COALESCE(${walkin_portal_enabled ?? null}, walkin_portal_enabled),
          walkin_report_delivery_modes = COALESCE(${walkin_report_delivery_modes ? JSON.stringify(walkin_report_delivery_modes) : null}::jsonb, walkin_report_delivery_modes),
          walkin_report_validity_days = COALESCE(${walkin_report_validity_days ?? null}, walkin_report_validity_days),
          updated_at = NOW()
        WHERE id = ${(existing.rows[0] as any).id}
        RETURNING *
      `);
    } else {
      result = await db.execute(sql`
        INSERT INTO radiology_config (
          department_head_id, aerb_registration_number, aerb_valid_upto,
          radiation_safety_officer_id, rso_aerb_license_number,
          pacs_server_url, pacs_ae_title, pacs_port,
          mwl_server_url, mwl_ae_title, mwl_port,
          dicom_store_ae_title, hl7_enabled, hl7_endpoint,
          report_letterhead_url, digital_signature_enabled,
          peer_review_percentage, critical_result_timeout_mins,
          walkin_self_referral_requires_approval, walkin_portal_enabled,
          walkin_report_delivery_modes, walkin_report_validity_days
        ) VALUES (
          ${department_head_id || null}, ${aerb_registration_number || null}, ${aerb_valid_upto || null},
          ${radiation_safety_officer_id || null}, ${rso_aerb_license_number || null},
          ${pacs_server_url || null}, ${pacs_ae_title || null}, ${pacs_port || null},
          ${mwl_server_url || null}, ${mwl_ae_title || null}, ${mwl_port || null},
          ${dicom_store_ae_title || null}, ${hl7_enabled || false}, ${hl7_endpoint || null},
          ${report_letterhead_url || null}, ${digital_signature_enabled || false},
          ${peer_review_percentage || 10}, ${critical_result_timeout_mins || 15},
          ${walkin_self_referral_requires_approval ?? true}, ${walkin_portal_enabled || false},
          ${walkin_report_delivery_modes ? JSON.stringify(walkin_report_delivery_modes) : '["print"]'}::jsonb,
          ${walkin_report_validity_days || 30}
        ) RETURNING *
      `);
    }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/investigations", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { modality, active_only } = req.query;
    const modalityFilter = modality && modality !== "all" ? sql`AND modality = ${String(modality)}` : sql``;
    const activeFilter = active_only === "true" ? sql`AND is_active = true` : sql``;

    const result = await db.execute(sql`
      SELECT im.*, rt.template_name
      FROM investigation_master im
      LEFT JOIN report_templates rt ON rt.id = im.report_template_id
      WHERE 1=1 ${modalityFilter} ${activeFilter}
      ORDER BY modality, investigation_name
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/investigations", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      investigation_name, modality, body_region, laterality_applicable,
      category, standard_duration_mins, radiation_type,
      contrast_required, contrast_type, contrast_default_volume_ml,
      preparation_instructions, fasting_required, fasting_hours,
      full_bladder_required, sedation_possible, portable_possible,
      walkin_allowed, self_referral_allowed, self_referral_requires_radiologist_approval,
      report_template_id, cpt_code, aerb_dose_category
    } = req.body;

    if (!investigation_name || !modality) {
      res.status(400).json({ error: "investigation_name and modality are required" }); return;
    }

    const cntResult = await db.execute(sql`SELECT COUNT(*)::int AS cnt FROM investigation_master WHERE modality = ${modality}`);
    const cnt = parseInt((cntResult.rows[0] as any).cnt) + 1;
    const deptCode = modality.replace(/[^A-Z]/gi, "").substring(0, 4).toUpperCase();
    const code = `RAD/${deptCode}/${String(cnt).padStart(4, "0")}`;

    const result = await db.execute(sql`
      INSERT INTO investigation_master (
        investigation_code, investigation_name, modality, body_region,
        laterality_applicable, category, standard_duration_mins, radiation_type,
        contrast_required, contrast_type, contrast_default_volume_ml,
        preparation_instructions, fasting_required, fasting_hours,
        full_bladder_required, sedation_possible, portable_possible,
        walkin_allowed, self_referral_allowed, self_referral_requires_radiologist_approval,
        report_template_id, cpt_code, aerb_dose_category
      ) VALUES (
        ${code}, ${investigation_name}, ${modality}, ${body_region || null},
        ${laterality_applicable || false}, ${category || 'plain'}, ${standard_duration_mins || 15},
        ${radiation_type || 'ionising'},
        ${contrast_required || false}, ${contrast_type || 'none'}, ${contrast_default_volume_ml || null},
        ${preparation_instructions || null}, ${fasting_required || false}, ${fasting_hours || null},
        ${full_bladder_required || false}, ${sedation_possible || false}, ${portable_possible || false},
        ${walkin_allowed ?? true}, ${self_referral_allowed ?? true},
        ${self_referral_requires_radiologist_approval || false},
        ${report_template_id || null}, ${cpt_code || null}, ${aerb_dose_category || 'non_ionising'}
      ) RETURNING *
    `);
    const created = result.rows[0] as { id?: number } | undefined;
    if (created?.id) await mirrorRadInvestigationToSrm(created.id);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/radiology/investigations/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }

    const {
      investigation_name, body_region, laterality_applicable,
      category, standard_duration_mins, radiation_type,
      contrast_required, contrast_type, contrast_default_volume_ml,
      preparation_instructions, fasting_required, fasting_hours,
      full_bladder_required, sedation_possible, portable_possible,
      walkin_allowed, self_referral_allowed, self_referral_requires_radiologist_approval,
      report_template_id, cpt_code, aerb_dose_category, is_active
    } = req.body;

    const result = await db.execute(sql`
      UPDATE investigation_master SET
        investigation_name = COALESCE(${investigation_name || null}, investigation_name),
        body_region = COALESCE(${body_region || null}, body_region),
        laterality_applicable = COALESCE(${laterality_applicable ?? null}, laterality_applicable),
        category = COALESCE(${category || null}, category),
        standard_duration_mins = COALESCE(${standard_duration_mins ?? null}, standard_duration_mins),
        radiation_type = COALESCE(${radiation_type || null}, radiation_type),
        contrast_required = COALESCE(${contrast_required ?? null}, contrast_required),
        contrast_type = COALESCE(${contrast_type || null}, contrast_type),
        contrast_default_volume_ml = ${contrast_default_volume_ml ?? null},
        preparation_instructions = ${preparation_instructions ?? null},
        fasting_required = COALESCE(${fasting_required ?? null}, fasting_required),
        fasting_hours = ${fasting_hours ?? null},
        full_bladder_required = COALESCE(${full_bladder_required ?? null}, full_bladder_required),
        sedation_possible = COALESCE(${sedation_possible ?? null}, sedation_possible),
        portable_possible = COALESCE(${portable_possible ?? null}, portable_possible),
        walkin_allowed = COALESCE(${walkin_allowed ?? null}, walkin_allowed),
        self_referral_allowed = COALESCE(${self_referral_allowed ?? null}, self_referral_allowed),
        self_referral_requires_radiologist_approval = COALESCE(${self_referral_requires_radiologist_approval ?? null}, self_referral_requires_radiologist_approval),
        report_template_id = ${report_template_id ?? null},
        cpt_code = ${cpt_code ?? null},
        aerb_dose_category = COALESCE(${aerb_dose_category || null}, aerb_dose_category),
        is_active = COALESCE(${is_active ?? null}, is_active),
        updated_at = NOW()
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    await mirrorRadInvestigationToSrm(id);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/modalities", requireAuth, requireRbac("radiology",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM radiology_modalities WHERE is_active = true ORDER BY modality_type, modality_name`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/modalities", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      modality_name, modality_type, equipment_name, manufacturer,
      model_number, serial_number, aerb_registration_number, aerb_valid_upto,
      dicom_ae_title, dicom_ip, dicom_port, location_room, floor,
      slot_duration_mins, operational_hours_start, operational_hours_end,
      walkin_slots_per_day, scheduled_slots_per_day, emergency_slots_per_day
    } = req.body;

    if (!modality_name || !modality_type) {
      res.status(400).json({ error: "modality_name and modality_type are required" }); return;
    }

    const result = await db.execute(sql`
      INSERT INTO radiology_modalities (
        modality_name, modality_type, equipment_name, manufacturer,
        model_number, serial_number, aerb_registration_number, aerb_valid_upto,
        dicom_ae_title, dicom_ip, dicom_port, location_room, floor,
        slot_duration_mins, operational_hours_start, operational_hours_end,
        walkin_slots_per_day, scheduled_slots_per_day, emergency_slots_per_day
      ) VALUES (
        ${modality_name}, ${modality_type}, ${equipment_name || null}, ${manufacturer || null},
        ${model_number || null}, ${serial_number || null}, ${aerb_registration_number || null},
        ${aerb_valid_upto || null},
        ${dicom_ae_title || null}, ${dicom_ip || null}, ${dicom_port || null},
        ${location_room || null}, ${floor || null},
        ${slot_duration_mins || 15}, ${operational_hours_start || '08:00'}, ${operational_hours_end || '20:00'},
        ${walkin_slots_per_day || 5}, ${scheduled_slots_per_day || 20}, ${emergency_slots_per_day || 3}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/radiology/modalities/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }

    const {
      modality_name, equipment_name, manufacturer, model_number, serial_number,
      aerb_registration_number, aerb_valid_upto,
      dicom_ae_title, dicom_ip, dicom_port, location_room, floor,
      slot_duration_mins, operational_hours_start, operational_hours_end,
      walkin_slots_per_day, scheduled_slots_per_day, emergency_slots_per_day,
      status, downtime_reason, next_preventive_maintenance, amc_vendor, amc_valid_upto,
      is_active
    } = req.body;

    const result = await db.execute(sql`
      UPDATE radiology_modalities SET
        modality_name = COALESCE(${modality_name || null}, modality_name),
        equipment_name = COALESCE(${equipment_name || null}, equipment_name),
        manufacturer = COALESCE(${manufacturer || null}, manufacturer),
        model_number = COALESCE(${model_number || null}, model_number),
        serial_number = COALESCE(${serial_number || null}, serial_number),
        aerb_registration_number = COALESCE(${aerb_registration_number || null}, aerb_registration_number),
        aerb_valid_upto = ${aerb_valid_upto ?? null},
        dicom_ae_title = COALESCE(${dicom_ae_title || null}, dicom_ae_title),
        dicom_ip = COALESCE(${dicom_ip || null}, dicom_ip),
        dicom_port = ${dicom_port ?? null},
        location_room = COALESCE(${location_room || null}, location_room),
        floor = COALESCE(${floor || null}, floor),
        slot_duration_mins = COALESCE(${slot_duration_mins ?? null}, slot_duration_mins),
        operational_hours_start = COALESCE(${operational_hours_start || null}, operational_hours_start),
        operational_hours_end = COALESCE(${operational_hours_end || null}, operational_hours_end),
        walkin_slots_per_day = COALESCE(${walkin_slots_per_day ?? null}, walkin_slots_per_day),
        scheduled_slots_per_day = COALESCE(${scheduled_slots_per_day ?? null}, scheduled_slots_per_day),
        emergency_slots_per_day = COALESCE(${emergency_slots_per_day ?? null}, emergency_slots_per_day),
        status = COALESCE(${status || null}, status),
        downtime_reason = ${downtime_reason ?? null},
        next_preventive_maintenance = ${next_preventive_maintenance ?? null},
        amc_vendor = ${amc_vendor ?? null},
        amc_valid_upto = ${amc_valid_upto ?? null},
        is_active = COALESCE(${is_active ?? null}, is_active),
        updated_at = NOW()
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/report-templates", requireAuth, requireRbac("radiology",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM report_templates WHERE is_active = true ORDER BY modality, template_name`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/report-templates", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { template_name, modality, investigation_id, sections, critical_findings_list, walkin_template, is_default } = req.body;
    if (!template_name) { res.status(400).json({ error: "template_name is required" }); return; }

    const result = await db.execute(sql`
      INSERT INTO report_templates (template_name, modality, investigation_id, sections, critical_findings_list, walkin_template, is_default)
      VALUES (${template_name}, ${modality || null}, ${investigation_id || null},
        ${sections ? JSON.stringify(sections) : '[]'}::jsonb,
        ${critical_findings_list ? JSON.stringify(critical_findings_list) : '[]'}::jsonb,
        ${walkin_template || false}, ${is_default || false})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/radiology/report-templates/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { template_name, modality, sections, critical_findings_list, walkin_template, is_default, is_active } = req.body;

    const result = await db.execute(sql`
      UPDATE report_templates SET
        template_name = COALESCE(${template_name || null}, template_name),
        modality = COALESCE(${modality || null}, modality),
        sections = COALESCE(${sections ? JSON.stringify(sections) : null}::jsonb, sections),
        critical_findings_list = COALESCE(${critical_findings_list ? JSON.stringify(critical_findings_list) : null}::jsonb, critical_findings_list),
        walkin_template = COALESCE(${walkin_template ?? null}, walkin_template),
        is_default = COALESCE(${is_default ?? null}, is_default),
        is_active = COALESCE(${is_active ?? null}, is_active),
        updated_at = NOW()
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/dose-reference-levels", requireAuth, requireRbac("radiology",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT drl.*, im.investigation_name
      FROM dose_reference_levels drl
      LEFT JOIN investigation_master im ON im.id = drl.investigation_id
      ORDER BY drl.modality, drl.body_region
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/dose-reference-levels", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { investigation_id, modality, body_region, adult_ctdi_vol_mgy, adult_dlp_mgy_cm, adult_dap_mgy_cm2, paediatric_ctdi_vol_mgy, reference_source } = req.body;
    const result = await db.execute(sql`
      INSERT INTO dose_reference_levels (investigation_id, modality, body_region, adult_ctdi_vol_mgy, adult_dlp_mgy_cm, adult_dap_mgy_cm2, paediatric_ctdi_vol_mgy, reference_source)
      VALUES (${investigation_id || null}, ${modality || null}, ${body_region || null}, ${adult_ctdi_vol_mgy || null}, ${adult_dlp_mgy_cm || null}, ${adult_dap_mgy_cm2 || null}, ${paediatric_ctdi_vol_mgy || null}, ${reference_source || 'AERB'})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/contrast-agents", requireAuth, requireRbac("radiology",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM contrast_agents WHERE is_active = true ORDER BY agent_name`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/contrast-agents", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { agent_name, manufacturer, agent_type, concentration, osmolality, standard_adult_dose_ml, standard_paediatric_dose_ml_per_kg } = req.body;
    if (!agent_name || !agent_type) { res.status(400).json({ error: "agent_name and agent_type are required" }); return; }

    const result = await db.execute(sql`
      INSERT INTO contrast_agents (agent_name, manufacturer, agent_type, concentration, osmolality, standard_adult_dose_ml, standard_paediatric_dose_ml_per_kg)
      VALUES (${agent_name}, ${manufacturer || null}, ${agent_type}, ${concentration || null}, ${osmolality || 'low'}, ${standard_adult_dose_ml || null}, ${standard_paediatric_dose_ml_per_kg || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/radiology/contrast-agents/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { agent_name, manufacturer, agent_type, concentration, osmolality, standard_adult_dose_ml, standard_paediatric_dose_ml_per_kg, is_active } = req.body;

    const result = await db.execute(sql`
      UPDATE contrast_agents SET
        agent_name = COALESCE(${agent_name || null}, agent_name),
        manufacturer = COALESCE(${manufacturer || null}, manufacturer),
        agent_type = COALESCE(${agent_type || null}, agent_type),
        concentration = COALESCE(${concentration || null}, concentration),
        osmolality = COALESCE(${osmolality || null}, osmolality),
        standard_adult_dose_ml = ${standard_adult_dose_ml ?? null},
        standard_paediatric_dose_ml_per_kg = ${standard_paediatric_dose_ml_per_kg ?? null},
        is_active = COALESCE(${is_active ?? null}, is_active)
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/mri-implants", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { search } = req.query;
    const searchFilter = search ? sql`AND (implant_name ILIKE ${'%' + String(search) + '%'} OR manufacturer ILIKE ${'%' + String(search) + '%'})` : sql``;
    const result = await db.execute(sql`SELECT * FROM mri_implant_database WHERE 1=1 ${searchFilter} ORDER BY implant_name LIMIT 100`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/mri-implants", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { implant_name, manufacturer, model, implant_category, mri_safety_status, conditions, field_strength_limit_tesla } = req.body;
    if (!implant_name || !mri_safety_status) { res.status(400).json({ error: "implant_name and mri_safety_status are required" }); return; }

    const result = await db.execute(sql`
      INSERT INTO mri_implant_database (implant_name, manufacturer, model, implant_category, mri_safety_status, conditions, field_strength_limit_tesla)
      VALUES (${implant_name}, ${manufacturer || null}, ${model || null}, ${implant_category || null}, ${mri_safety_status}, ${conditions || null}, ${field_strength_limit_tesla || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/referral-sources", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { search, source_type } = req.query;
    const searchFilter = search ? sql`AND (doctor_name ILIKE ${'%' + String(search) + '%'} OR clinic_hospital_name ILIKE ${'%' + String(search) + '%'})` : sql``;
    const typeFilter = source_type && source_type !== "all" ? sql`AND source_type = ${String(source_type)}` : sql``;

    const result = await db.execute(sql`
      SELECT * FROM external_referral_sources WHERE is_active = true ${searchFilter} ${typeFilter} ORDER BY total_referrals DESC, doctor_name LIMIT 100
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/referral-sources", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { source_type, doctor_name, qualification, registration_number, clinic_hospital_name, address, city, state, pincode, phone, email } = req.body;
    if (!source_type) { res.status(400).json({ error: "source_type is required" }); return; }

    const result = await db.execute(sql`
      INSERT INTO external_referral_sources (source_type, doctor_name, qualification, registration_number, clinic_hospital_name, address, city, state, pincode, phone, email)
      VALUES (${source_type}, ${doctor_name || null}, ${qualification || null}, ${registration_number || null}, ${clinic_hospital_name || null}, ${address || null}, ${city || null}, ${state || null}, ${pincode || null}, ${phone || null}, ${email || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/radiology/referral-sources/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { doctor_name, qualification, registration_number, clinic_hospital_name, address, city, state, pincode, phone, email, is_active } = req.body;

    const result = await db.execute(sql`
      UPDATE external_referral_sources SET
        doctor_name = COALESCE(${doctor_name || null}, doctor_name),
        qualification = COALESCE(${qualification || null}, qualification),
        registration_number = COALESCE(${registration_number || null}, registration_number),
        clinic_hospital_name = COALESCE(${clinic_hospital_name || null}, clinic_hospital_name),
        address = ${address ?? null}, city = COALESCE(${city || null}, city),
        state = COALESCE(${state || null}, state), pincode = COALESCE(${pincode || null}, pincode),
        phone = COALESCE(${phone || null}, phone), email = ${email ?? null},
        is_active = COALESCE(${is_active ?? null}, is_active)
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/corporate-accounts", requireAuth, requireRbac("radiology",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT ca.*, (SELECT COUNT(*)::int FROM corporate_employees ce WHERE ce.corporate_account_id = ca.id AND ce.is_active = true) AS employee_count
      FROM corporate_accounts ca WHERE ca.is_active = true ORDER BY ca.company_name
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/corporate-accounts", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { company_name, industry, hr_contact_name, hr_phone, hr_email, credit_limit, payment_cycle_days } = req.body;
    if (!company_name) { res.status(400).json({ error: "company_name is required" }); return; }

    const result = await db.execute(sql`
      INSERT INTO corporate_accounts (company_name, industry, hr_contact_name, hr_phone, hr_email, credit_limit, payment_cycle_days)
      VALUES (${company_name}, ${industry || null}, ${hr_contact_name || null}, ${hr_phone || null}, ${hr_email || null}, ${credit_limit || 0}, ${payment_cycle_days || 30})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/radiology/corporate-accounts/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { company_name, industry, hr_contact_name, hr_phone, hr_email, credit_limit, payment_cycle_days, is_active } = req.body;

    const result = await db.execute(sql`
      UPDATE corporate_accounts SET
        company_name = COALESCE(${company_name || null}, company_name),
        industry = COALESCE(${industry || null}, industry),
        hr_contact_name = COALESCE(${hr_contact_name || null}, hr_contact_name),
        hr_phone = COALESCE(${hr_phone || null}, hr_phone),
        hr_email = ${hr_email ?? null},
        credit_limit = COALESCE(${credit_limit ?? null}, credit_limit),
        payment_cycle_days = COALESCE(${payment_cycle_days ?? null}, payment_cycle_days),
        is_active = COALESCE(${is_active ?? null}, is_active),
        updated_at = NOW()
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/corporate-employees", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { account_id } = req.query;
    const accFilter = account_id ? sql`AND ce.corporate_account_id = ${parseInt(String(account_id))}` : sql``;

    const result = await db.execute(sql`
      SELECT ce.*, ca.company_name
      FROM corporate_employees ce
      JOIN corporate_accounts ca ON ca.id = ce.corporate_account_id
      WHERE ce.is_active = true ${accFilter}
      ORDER BY ce.employee_name LIMIT 200
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/corporate-employees", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { corporate_account_id, employee_name, employee_id, date_of_birth, gender, designation, department, phone, email, package_authorized } = req.body;
    if (!corporate_account_id || !employee_name || !employee_id) {
      res.status(400).json({ error: "corporate_account_id, employee_name, and employee_id are required" }); return;
    }

    const result = await db.execute(sql`
      INSERT INTO corporate_employees (corporate_account_id, employee_name, employee_id, date_of_birth, gender, designation, department, phone, email, package_authorized)
      VALUES (${corporate_account_id}, ${employee_name}, ${employee_id}, ${date_of_birth || null}, ${gender || null}, ${designation || null}, ${department || null}, ${phone || null}, ${email || null}, ${package_authorized || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/critical-findings", requireAuth, requireRbac("radiology",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM critical_findings_master WHERE is_active = true ORDER BY modality, finding_name`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/critical-findings", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { finding_name, modality, severity, notification_required, notification_timeout_mins, walkin_escalation_protocol } = req.body;
    if (!finding_name || !severity) { res.status(400).json({ error: "finding_name and severity are required" }); return; }

    const result = await db.execute(sql`
      INSERT INTO critical_findings_master (finding_name, modality, severity, notification_required, notification_timeout_mins, walkin_escalation_protocol)
      VALUES (${finding_name}, ${modality || null}, ${severity}, ${notification_required ?? true}, ${notification_timeout_mins || 15}, ${walkin_escalation_protocol || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/radiology/critical-findings/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { finding_name, modality, severity, notification_required, notification_timeout_mins, walkin_escalation_protocol, is_active } = req.body;

    const result = await db.execute(sql`
      UPDATE critical_findings_master SET
        finding_name = COALESCE(${finding_name || null}, finding_name),
        modality = COALESCE(${modality || null}, modality),
        severity = COALESCE(${severity || null}, severity),
        notification_required = COALESCE(${notification_required ?? null}, notification_required),
        notification_timeout_mins = COALESCE(${notification_timeout_mins ?? null}, notification_timeout_mins),
        walkin_escalation_protocol = ${walkin_escalation_protocol ?? null},
        is_active = COALESCE(${is_active ?? null}, is_active)
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════
// STAGE 2: Walk-in Registration & Patient Management
// ══════════════════════════════════════════════════════════════════

// Generate walk-in number
async function generateWalkinNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const result = await db.execute(sql`
    SELECT COUNT(*)::int as cnt FROM walkin_registrations 
    WHERE EXTRACT(YEAR FROM created_at) = ${year}
  `);
  const seq = (result.rows[0] as any).cnt + 1;
  return `WLK/${year}/HQ/${String(seq).padStart(4, "0")}`;
}

// Search patients for walk-in registration
router.get("/radiology/walkin/patient-search", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { q } = req.query;
    if (!q || String(q).length < 2) { res.json([]); return; }
    const search = `%${String(q)}%`;
    const scopePS = resolveRequestBranchScope(req);
    const branchClause = (scopePS === null)
      ? sql`TRUE`
      : (scopePS.length === 0
          ? sql`FALSE`
          : sql`(p.registration_branch_id IS NULL OR p.registration_branch_id = ANY(ARRAY[${sql.join(scopePS.map(b => sql`${b}`), sql`, `)}]::int[]))`);
    const result = await db.execute(sql`
      SELECT p.*, 
        wp.total_walkin_visits, wp.last_walkin_date, wp.preferred_report_delivery,
        (SELECT COUNT(*)::int FROM walkin_registrations wr WHERE wr.patient_id = p.id) as walkin_count
      FROM patients p
      LEFT JOIN walkin_patients wp ON wp.patient_id = p.id
      WHERE ${branchClause} AND (
        p.phone ILIKE ${search}
        OR (p.first_name || ' ' || p.last_name) ILIKE ${search}
        OR p.mrn ILIKE ${search}
        OR (p.aadhaar_number IS NOT NULL AND RIGHT(p.aadhaar_number, 4) = ${String(q)})
      )
      ORDER BY p.created_at DESC LIMIT 20
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get walkin patient history
router.get("/radiology/walkin/patient-history/:patientId", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const patientId = (paramId(req.params.patientId) ?? NaN);
    if (isNaN(patientId)) { res.status(400).json({ error: "Invalid ID" }); return; }
    if (!(await patientInScope(req, res, patientId))) return;
    const regs = await db.execute(sql`
      SELECT * FROM walkin_registrations 
      WHERE patient_id = ${patientId} 
      ORDER BY created_at DESC LIMIT 10
    `);
    const walkinInfo = await db.execute(sql`
      SELECT * FROM walkin_patients WHERE patient_id = ${patientId} LIMIT 1
    `);
    res.json({
      registrations: regs.rows,
      walkin_info: walkinInfo.rows[0] || null,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Quick patient registration (new walk-in patient)
router.post("/radiology/walkin/quick-register", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      first_name, last_name, date_of_birth, gender, phone,
      email, address, city, pincode, allergies, medical_history,
      id_proof_type, id_proof_number, emergency_contact, emergency_phone,
    } = req.body;
    if (!first_name || !last_name || !gender || !phone) {
      res.status(400).json({ error: "First name, last name, gender, and phone are required" }); return;
    }

    // Check duplicate phone
    const existing = await db.execute(sql`SELECT id, mrn, first_name, last_name FROM patients WHERE phone = ${phone} LIMIT 1`);
    if (existing.rows.length > 0) {
      res.status(409).json({ error: "Patient with this phone already exists", existing_patient: existing.rows[0] }); return;
    }

    // Generate MRN
    const mrnResult = await db.execute(sql`SELECT COUNT(*)::int as cnt FROM patients`);
    const mrnSeq = (mrnResult.rows[0] as any).cnt + 1;
    const mrn = `MRN${String(mrnSeq).padStart(6, "0")}`;

    const dob = date_of_birth || new Date().toISOString().slice(0, 10);
    const fullAddress = [address, city, pincode].filter(Boolean).join(", ");

    const scopeQR = resolveRequestBranchScope(req);
    const regBranchId: number | null = (scopeQR && scopeQR.length === 1)
      ? scopeQR[0]
      : ((req as any).user?.branchId ?? null);

    const result = await db.execute(sql`
      INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, email, address, allergies, medical_history, emergency_contact, emergency_phone, registration_branch_id)
      VALUES (${mrn}, ${first_name}, ${last_name}, ${dob}, ${gender}, ${phone}, ${email || null}, ${fullAddress || null}, ${allergies || null}, ${medical_history || null}, ${emergency_contact || null}, ${emergency_phone || null}, ${regBranchId})
      RETURNING *
    `);

    const patient = result.rows[0] as any;

    // Create walkin_patients record
    const walkinNum = await generateWalkinNumber();
    await db.execute(sql`
      INSERT INTO walkin_patients (patient_id, walkin_number_first, total_walkin_visits, last_walkin_date)
      VALUES (${patient.id}, ${walkinNum}, 1, CURRENT_DATE)
    `);

    res.json({ ...patient, walkin_number: walkinNum, is_new: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// List walk-in registrations
router.get("/radiology/walkin/registrations", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status, date, registration_type } = req.query;
    let conditions = sql`1=1`;
    if (status && status !== "all") conditions = sql`${conditions} AND wr.status = ${String(status)}`;
    if (date) conditions = sql`${conditions} AND wr.registration_date = ${String(date)}`;
    if (registration_type && registration_type !== "all") conditions = sql`${conditions} AND wr.registration_type = ${String(registration_type)}`;
    const scopeWR = resolveRequestBranchScope(req);
    if (scopeWR !== null && scopeWR.length > 0) conditions = sql`${conditions} AND wr.branch_id = ANY(ARRAY[${sql.join(scopeWR.map(b => sql`${b}`), sql`, `)}]::int[])`;

    const result = await db.execute(sql`
      SELECT wr.*, 
        p.first_name, p.last_name, p.phone, p.gender, p.date_of_birth, p.mrn,
        p.allergies, p.medical_history
      FROM walkin_registrations wr
      LEFT JOIN patients p ON p.id = wr.patient_id
      WHERE ${conditions}
      ORDER BY wr.created_at DESC LIMIT 100
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get single walk-in registration
router.get("/radiology/walkin/registrations/:id", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    if (!(await walkinRegInScope(req, res, id))) return;
    const result = await db.execute(sql`
      SELECT wr.*, 
        p.first_name, p.last_name, p.phone, p.gender, p.date_of_birth, p.mrn,
        p.allergies, p.medical_history, p.email, p.address
      FROM walkin_registrations wr
      LEFT JOIN patients p ON p.id = wr.patient_id
      WHERE wr.id = ${id}
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Create walk-in registration
router.post("/radiology/walkin/registrations", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      patient_id, registration_type, patient_category,
      referral_source_id, referring_doctor_name, referring_doctor_qualification,
      referring_doctor_reg_number, referring_clinic_hospital, referring_doctor_phone,
      referring_doctor_email, prescription_document_url, prescription_date,
      corporate_account_id, corporate_employee_id, corporate_voucher_number, corporate_package_authorized,
      tpa_id, insurance_policy_number, tpa_auth_number, tpa_auth_valid_upto, tpa_authorized_investigations,
      self_referral_reason, radiologist_approval_required,
      camp_reference_number, camp_name,
      clinical_indication, selected_investigations,
    } = req.body;

    if (!patient_id || !registration_type) {
      res.status(400).json({ error: "patient_id and registration_type are required" }); return;
    }
    if (!(await patientInScope(req, res, Number(patient_id)))) return;

    const walkin_number = await generateWalkinNumber();
    const userId = (req as any).user?.id || null;

    // Determine if new patient
    const walkinCheck = await db.execute(sql`SELECT id FROM walkin_registrations WHERE patient_id = ${patient_id} LIMIT 1`);
    const is_new_patient = walkinCheck.rows.length === 0;

    const result = await db.execute(sql`
      INSERT INTO walkin_registrations (
        walkin_number, patient_id, is_new_patient, registration_type, patient_category,
        referral_source_id, referring_doctor_name, referring_doctor_qualification,
        referring_doctor_reg_number, referring_clinic_hospital, referring_doctor_phone,
        referring_doctor_email, prescription_document_url, prescription_date,
        corporate_account_id, corporate_employee_id, corporate_voucher_number, corporate_package_authorized,
        tpa_id, insurance_policy_number, tpa_auth_number, tpa_auth_valid_upto, tpa_authorized_investigations,
        self_referral_reason, radiologist_approval_required,
        camp_reference_number, camp_name,
        clinical_indication, selected_investigations, registered_by, status
      ) VALUES (
        ${walkin_number}, ${patient_id}, ${is_new_patient}, ${registration_type}, ${patient_category || "general"},
        ${referral_source_id || null}, ${referring_doctor_name || null}, ${referring_doctor_qualification || null},
        ${referring_doctor_reg_number || null}, ${referring_clinic_hospital || null}, ${referring_doctor_phone || null},
        ${referring_doctor_email || null}, ${prescription_document_url || null}, ${prescription_date || null},
        ${corporate_account_id || null}, ${corporate_employee_id || null}, ${corporate_voucher_number || null}, ${corporate_package_authorized || null},
        ${tpa_id || null}, ${insurance_policy_number || null}, ${tpa_auth_number || null}, ${tpa_auth_valid_upto || null}, ${tpa_authorized_investigations ? JSON.stringify(tpa_authorized_investigations) : null}::jsonb,
        ${self_referral_reason || null}, ${radiologist_approval_required || false},
        ${camp_reference_number || null}, ${camp_name || null},
        ${clinical_indication || null}, ${selected_investigations ? JSON.stringify(selected_investigations) : "[]"}::jsonb, ${userId}, ${registration_type === "self_referred" && radiologist_approval_required ? "awaiting_approval" : "registered"}
      ) RETURNING *
    `);

    // Update walkin_patients record
    const existingWP = await db.execute(sql`SELECT id FROM walkin_patients WHERE patient_id = ${patient_id} LIMIT 1`);
    if (existingWP.rows.length > 0) {
      await db.execute(sql`
        UPDATE walkin_patients SET total_walkin_visits = total_walkin_visits + 1, last_walkin_date = CURRENT_DATE, updated_at = NOW()
        WHERE patient_id = ${patient_id}
      `);
    } else {
      await db.execute(sql`
        INSERT INTO walkin_patients (patient_id, walkin_number_first, total_walkin_visits, last_walkin_date)
        VALUES (${patient_id}, ${walkin_number}, 1, CURRENT_DATE)
      `);
    }

    // If external referral, increment referral count
    if (registration_type === "external_referral" && referral_source_id) {
      await db.execute(sql`
        UPDATE external_referral_sources SET total_referrals = total_referrals + 1,
        is_frequent_referrer = (total_referrals + 1 >= 10),
        last_referral_date = CURRENT_DATE
        WHERE id = ${referral_source_id}
      `);
    }

    // If corporate, update outstanding
    if (registration_type === "corporate_checkup" && corporate_account_id) {
      // Outstanding will be updated at billing stage
    }

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Radiologist approval for self-referral
router.post("/radiology/walkin/registrations/:id/approve", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    if (!(await walkinRegInScope(req, res, id))) return;
    const { approved, approval_notes } = req.body;
    const userId = (req as any).user?.id || null;

    if (approved) {
      const result = await db.execute(sql`
        UPDATE walkin_registrations SET
          status = 'registered',
          radiologist_approved_by = ${userId},
          radiologist_approval_notes = ${approval_notes || null},
          radiologist_approved_at = NOW(),
          updated_at = NOW()
        WHERE id = ${id} AND status = 'awaiting_approval' RETURNING *
      `);
      if (result.rows.length === 0) { res.status(404).json({ error: "Not found or not awaiting approval" }); return; }
      res.json(result.rows[0]);
    } else {
      const result = await db.execute(sql`
        UPDATE walkin_registrations SET
          status = 'declined',
          radiologist_approved_by = ${userId},
          radiologist_approval_notes = ${approval_notes || 'Declined - prescription recommended'},
          radiologist_approved_at = NOW(),
          updated_at = NOW()
        WHERE id = ${id} AND status = 'awaiting_approval' RETURNING *
      `);
      if (result.rows.length === 0) { res.status(404).json({ error: "Not found or not awaiting approval" }); return; }
      res.json(result.rows[0]);
    }
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get investigations available for walk-in (filtered)
router.get("/radiology/walkin/available-investigations", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { self_referral } = req.query;
    let filter = sql`is_active = true AND walkin_allowed = true`;
    if (self_referral === "true") {
      filter = sql`${filter} AND self_referral_allowed = true`;
    }
    const result = await db.execute(sql`
      SELECT * FROM investigation_master WHERE ${filter} ORDER BY modality, investigation_name
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get pending approvals (for radiologist dashboard)
router.get("/radiology/walkin/pending-approvals", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const scope = resolveRequestBranchScope(req);
    const branchClause = (scope !== null && scope.length > 0) ? sql` AND wr.branch_id = ANY(ARRAY[${sql.join(scope.map(b => sql`${b}`), sql`, `)}]::int[])` : sql``;
    const result = await db.execute(sql`
      SELECT wr.*, p.first_name, p.last_name, p.phone, p.gender, p.date_of_birth, p.mrn
      FROM walkin_registrations wr
      LEFT JOIN patients p ON p.id = wr.patient_id
      WHERE wr.status = 'awaiting_approval'${branchClause}
      ORDER BY wr.created_at ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════
// STAGE 3: Radiology Order Management
// ═══════════════════════════════════════════════════════════════

// Helper: generate order/accession numbers
async function generateOrderNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const result = await db.execute(sql`SELECT COUNT(*) as cnt FROM radiology_orders WHERE EXTRACT(YEAR FROM created_at) = ${year}`);
  const count = parseInt(String((result.rows[0] as any)?.cnt ?? "0")) + 1;
  return `RAD/${year}/HQ/${String(count).padStart(6, "0")}`;
}
async function generateAccessionNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const result = await db.execute(sql`SELECT COUNT(*) as cnt FROM radiology_orders WHERE accession_number IS NOT NULL AND EXTRACT(YEAR FROM created_at) = ${year}`);
  const count = parseInt(String((result.rows[0] as any)?.cnt ?? "0")) + 1;
  return `ACC/${year}/HQ/${String(count).padStart(6, "0")}`;
}

// List orders with filters
router.get("/radiology/orders", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status, source, date, patient_id, urgency, page = "1", limit = "50" } = req.query;
    const limitNum = parseInt(limit as string);
    const offset = (parseInt(page as string) - 1) * limitNum;
    const conditions: SQL[] = [];
    if (status && status !== "all") conditions.push(sql`o.status = ${status as string}`);
    if (source && source !== "all") conditions.push(sql`o.source = ${source as string}`);
    if (urgency && urgency !== "all") conditions.push(sql`o.urgency = ${urgency as string}`);
    if (patient_id) conditions.push(sql`o.patient_id = ${parseInt(patient_id as string)}`);
    if (date) conditions.push(sql`o.created_at::date = ${date as string}::date`);
    const scopeOrd = resolveRequestBranchScope(req);
    if (scopeOrd !== null && scopeOrd.length > 0) conditions.push(sql`o.branch_id = ANY(ARRAY[${sql.join(scopeOrd.map(b => sql`${b}`), sql`, `)}]::int[])`);
    const where = conditions.length > 0 ? sql.join(conditions, sql` AND `) : sql`1=1`;
    const result = await db.execute(sql`
      SELECT o.*, p.first_name, p.last_name, p.mrn, p.phone,
             im.investigation_name as inv_name, im.modality as inv_modality,
             m.modality_name as modality_name
      FROM radiology_orders o
      LEFT JOIN patients p ON p.id = o.patient_id
      LEFT JOIN investigation_master im ON im.id = o.investigation_id
      LEFT JOIN radiology_modalities m ON m.id = o.assigned_modality_id
      WHERE ${where}
      ORDER BY o.created_at DESC
      LIMIT ${limitNum} OFFSET ${offset}
    `);
    const countResult = await db.execute(sql`SELECT COUNT(*) as total FROM radiology_orders o WHERE ${where}`);
    res.json({ orders: result.rows, total: parseInt(String((countResult.rows[0] as any)?.total ?? "0")) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Order stats (dashboard counts) - MUST be before /:id route
router.get("/radiology/orders/stats/summary", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const scopeStats = resolveRequestBranchScope(req);
    const branchWhere = (scopeStats === null)
      ? sql`TRUE`
      : (scopeStats.length === 0
          ? sql`FALSE`
          : sql`branch_id = ANY(ARRAY[${sql.join(scopeStats.map(b => sql`${b}`), sql`, `)}]::int[])`);
    const result = await db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE status NOT IN ('cancelled','report_finalized','report_amended')) as active_orders,
        COUNT(*) FILTER (WHERE status = 'payment_pending') as payment_pending,
        COUNT(*) FILTER (WHERE status = 'awaiting_radiologist_approval') as awaiting_approval,
        COUNT(*) FILTER (WHERE status = 'slot_booking') as slot_booking,
        COUNT(*) FILTER (WHERE status = 'scheduled') as scheduled,
        COUNT(*) FILTER (WHERE status = 'checked_in') as checked_in,
        COUNT(*) FILTER (WHERE status = 'in_progress') as in_progress,
        COUNT(*) FILTER (WHERE status = 'images_acquired') as images_acquired,
        COUNT(*) FILTER (WHERE status = 'report_pending') as report_pending,
        COUNT(*) FILTER (WHERE urgency = 'emergency' OR urgency = 'STAT') as emergency,
        COUNT(*) FILTER (WHERE created_at::date = CURRENT_DATE) as today_orders
      FROM radiology_orders
      WHERE ${branchWhere}
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get single order
router.get("/radiology/orders/:id", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radOrderInScope(req, res, parseInt(String(id))))) return;
    const result = await db.execute(sql`
      SELECT o.*, p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth,
             im.investigation_name as inv_name, im.modality as inv_modality, im.base_price,
             m.modality_name as modality_name,
             ca.agent_name as contrast_name
      FROM radiology_orders o
      LEFT JOIN patients p ON p.id = o.patient_id
      LEFT JOIN investigation_master im ON im.id = o.investigation_id
      LEFT JOIN radiology_modalities m ON m.id = o.assigned_modality_id
      LEFT JOIN contrast_agents ca ON ca.id = o.contrast_agent_id
      WHERE o.id = ${parseInt(String(id))}
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Order not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Create order (unified for all sources)
router.post("/radiology/orders", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      patient_id, source, visit_id, admission_id, walkin_registration_id,
      investigation_id, investigation_name, modality, body_region, laterality,
      clinical_indication, icd10_code, urgency, contrast_required, contrast_agent_id,
      portable_required, sedation_required, special_instructions,
      referring_doctor_type, referring_doctor_id, external_referral_source_id,
      external_doctor_name, external_doctor_reg_number,
      report_delivery_modes
    } = req.body;

    if (!patient_id || !source || !investigation_id) {
      res.status(400).json({ error: "patient_id, source, and investigation_id are required" }); return;
    }
    if (!(await patientInScope(req, res, Number(patient_id)))) return;

    const orderNumber = await generateOrderNumber();
    const accessionNumber = await generateAccessionNumber();

    // Determine initial status based on source
    let initialStatus = "prescribed";
    let paymentStatus = "pending";
    let approvalRequired = false;

    if (source === "walkin_self") {
      approvalRequired = true;
      initialStatus = "awaiting_radiologist_approval";
      paymentStatus = "pending";
    } else if (source === "walkin_corporate") {
      initialStatus = "slot_booking";
      paymentStatus = "corporate_credit";
    } else if (source === "walkin_insurance") {
      initialStatus = "payment_pending";
      paymentStatus = "pending";
    } else if (source === "ipd") {
      initialStatus = "slot_booking";
      paymentStatus = "ipd_running_bill";
    } else if (source === "emergency") {
      initialStatus = "slot_booking";
      paymentStatus = "pending";
    } else {
      // OPD, walkin_external, walkin_camp, health_checkup
      initialStatus = "payment_pending";
      paymentStatus = "pending";
    }

    const user = (req as any).user;
    const result = await db.execute(sql`
      INSERT INTO radiology_orders (
        order_number, accession_number, patient_id, source,
        visit_id, admission_id, walkin_registration_id,
        investigation_id, investigation_name, modality, body_region, laterality,
        clinical_indication, icd10_code, urgency,
        contrast_required, contrast_agent_id, portable_required, sedation_required,
        special_instructions,
        referring_doctor_type, referring_doctor_id, external_referral_source_id,
        external_doctor_name, external_doctor_reg_number,
        radiologist_approval_required, payment_status, status,
        report_delivery_modes, created_by
      ) VALUES (
        ${orderNumber}, ${accessionNumber}, ${patient_id}, ${source},
        ${visit_id || null}, ${admission_id || null}, ${walkin_registration_id || null},
        ${investigation_id}, ${investigation_name || null}, ${modality || null},
        ${body_region || null}, ${laterality || "not_applicable"},
        ${clinical_indication || null}, ${icd10_code || null}, ${urgency || "routine"},
        ${contrast_required || false}, ${contrast_agent_id || null},
        ${portable_required || false}, ${sedation_required || false},
        ${special_instructions || null},
        ${referring_doctor_type || "external"}, ${referring_doctor_id || null},
        ${external_referral_source_id || null},
        ${external_doctor_name || null}, ${external_doctor_reg_number || null},
        ${approvalRequired}, ${paymentStatus}, ${initialStatus},
        ${report_delivery_modes ? JSON.stringify(report_delivery_modes) : null},
        ${user?.id || null}
      ) RETURNING *
    `);

    // If walkin registration, update its status
    if (walkin_registration_id) {
      await db.execute(sql`
        UPDATE walkin_registrations SET status = 'order_created', updated_at = NOW()
        WHERE id = ${walkin_registration_id}
      `);
    }

    // Auto-generate a patient_bills row + radiology_order_bills entry so
    // the order surfaces in /api/billing/radiology/pending. We do this
    // for every source that owes a per-order bill at order-creation
    // time:
    //   - walkin_external / walkin_self / walkin_camp / walkin_insurance
    //     / health_checkup / emergency  → all need an explicit bill.
    // Skipped:
    //   - opd → opd-visits finalize-orders already creates the bill
    //     inside its own transaction (the unified picker flow).
    //   - ipd → rolls into the admission's running bill, no
    //     patient_bills row by design.
    //   - walkin_corporate → settled against corporate credit later;
    //     no per-order patient bill.
    // Best-effort: a failure here MUST NOT undo the order insert, so we
    // log and continue — the order-bill-backfill service will catch
    // anything that slipped through.
    const orderRow = result.rows[0] as any;
    const orderId = Number(orderRow.id);
    const needsBill = ["walkin_external","walkin_self","walkin_camp","walkin_insurance","health_checkup","emergency"].includes(String(source));
    if (needsBill && orderId) {
      try {
        await ensureRadiologyBill(orderId, { isEmergency: String(urgency || "").toUpperCase() === "EMERGENCY" || String(urgency || "").toUpperCase() === "STAT" });
      } catch (billErr) {
        console.warn(`[Radiology Order ${orderId}] bill generation failed:`, (billErr as Error).message);
      }
    }

    res.status(201).json(orderRow);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Create the patient_bills + radiology_order_bills pair for an existing
 * radiology_orders row. Idempotent: returns early if bill_id is already
 * set on the order. Runs in its own transaction so a failure is
 * isolated. Uses the same shape (bill_type, reference_type, payment
 * statuses) as the OPD finalize-orders flow so both feed the radiology
 * cashier queue identically.
 */
async function ensureRadiologyBill(orderId: number, opts: { isEmergency: boolean }): Promise<void> {
  const { pool } = await import("@workspace/db");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query(
      `SELECT ro.id, ro.org_id, ro.branch_id, ro.patient_id,
              ro.referring_doctor_id, ro.investigation_id,
              ro.investigation_name, ro.modality, ro.payment_status,
              ro.bill_id, ro.created_at,
              COALESCE(im.base_price, 0)::float AS price,
              im.investigation_name AS canonical_name
         FROM radiology_orders ro
         LEFT JOIN investigation_master im ON im.id = ro.investigation_id
        WHERE ro.id = $1 FOR UPDATE`,
      [orderId]
    );
    if (!lock.rowCount || lock.rows[0].bill_id != null) {
      await client.query("ROLLBACK");
      return;
    }
    const o = lock.rows[0];
    const name = String(o.canonical_name ?? o.investigation_name ?? "Radiology Investigation");
    const rate = Number(o.price);
    const lineItem = {
      investigation_id: Number(o.investigation_id),
      name,
      modality: o.modality ?? null,
      qty: 1,
      rate,
      amount: rate,
    };

    const seqR = await client.query(`SELECT nextval('patient_bill_number_seq') AS n`).catch(async () => {
      const r = await client.query(`SELECT COALESCE(MAX(NULLIF(regexp_replace(bill_number, '\\D', '', 'g'), '')::int), 0) + 1 AS n FROM patient_bills`);
      return r;
    });
    const billNumber = `BILL-${String(Number(seqR.rows[0].n)).padStart(6, "0")}`;

    const billRes = await client.query(
      `INSERT INTO patient_bills
         (org_id, branch_id, bill_number, patient_id, doctor_id,
          bill_type, items, subtotal, net_amount, gross_amount,
          amount_paid, balance_due,
          payment_status, payment_deadline, reference_type, reference_id,
          created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,'radiology',$6::jsonb,$7,$7,$7,0,$7,
               'unpaid',NULL,'radiology_order',$8,NULL,NOW())
       RETURNING id`,
      [
        o.org_id ?? null,
        o.branch_id ?? null,
        billNumber,
        o.patient_id,
        o.referring_doctor_id ?? null,
        JSON.stringify([lineItem]),
        rate,
        String(orderId),
      ]
    );
    const billId = Number(billRes.rows[0].id);

    await client.query(`UPDATE radiology_orders SET bill_id = $1, updated_at = NOW() WHERE id = $2`, [billId, orderId]);
    await client.query(
      `INSERT INTO radiology_order_bills
         (bill_id, radiology_order_id, patient_id, prescribed_by,
          investigations, payment_deadline, is_emergency, is_ipd,
          payment_status, amount)
       VALUES ($1,$2,$3,$4,$5::jsonb,NULL,$6,false,'unpaid',$7)`,
      [
        billId, orderId, o.patient_id, o.referring_doctor_id ?? null,
        JSON.stringify([lineItem]), opts.isEmergency, rate,
      ]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Update order status
router.patch("/radiology/orders/:id/status", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const orderId = parseInt(String(id));
    if (!(await radOrderInScope(req, res, orderId))) return;
    const { status, cancelled_reason } = req.body;

    // Phase 2 payment gate (HARD): block the transition into 'in_progress'
    // until the radiology_order is paid or a billing override is on file.
    // Other transitions (cancellation, completion bookkeeping) are NOT gated.
    if (status === "in_progress") {
      const gate = await assertPaidOrOverridden(req, res, {
        module: "radiology",
        referenceType: "radiology_order",
        referenceId: orderId,
        mode: "hard",
        orgId: (req as any).user?.orgId ?? null,
      });
      if (!gate.ok) return;
    }

    const user = (req as any).user;
    const result = await db.execute(
      status === "cancelled" && cancelled_reason
        ? sql`UPDATE radiology_orders SET status = ${status}, cancelled_reason = ${cancelled_reason}, cancelled_by = ${user?.id ?? null}, updated_at = NOW() WHERE id = ${orderId} RETURNING *`
        : sql`UPDATE radiology_orders SET status = ${status}, updated_at = NOW() WHERE id = ${orderId} RETURNING *`
    );
    if (result.rows.length === 0) { res.status(404).json({ error: "Order not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Collect payment for walk-in order
router.post("/radiology/orders/:id/collect-payment", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radOrderInScope(req, res, parseInt(String(id))))) return;
    const { amount, payment_mode, payment_reference } = req.body;
    const user = (req as any).user;
    const receiptNum = `RCP/${new Date().getFullYear()}/${Date.now().toString().slice(-6)}`;
    const result = await db.execute(sql`
      UPDATE radiology_orders SET
        payment_status = 'paid',
        receipt_number = ${receiptNum},
        gate_cleared_at = NOW(),
        status = CASE WHEN status = 'payment_pending' THEN 'slot_booking' ELSE status END,
        updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Order not found" }); return; }
    res.json({ ...result.rows[0], receipt_number: receiptNum });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Radiologist approve order (for self-referral)
router.post("/radiology/orders/:id/approve", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radOrderInScope(req, res, parseInt(String(id))))) return;
    const { action, notes } = req.body;
    const user = (req as any).user;
    if (action === "approve") {
      const result = await db.execute(sql`
        UPDATE radiology_orders SET
          radiologist_approved_by = ${user?.id || null},
          radiologist_approved_at = NOW(),
          radiologist_approval_notes = ${notes || null},
          status = 'payment_pending',
          updated_at = NOW()
        WHERE id = ${parseInt(String(id))} AND status = 'awaiting_radiologist_approval' RETURNING *
      `);
      if (result.rows.length === 0) { res.status(404).json({ error: "Order not found or not awaiting approval" }); return; }
      res.json(result.rows[0]);
    } else {
      const result = await db.execute(sql`
        UPDATE radiology_orders SET
          radiologist_approved_by = ${user?.id || null},
          radiologist_approved_at = NOW(),
          radiologist_approval_notes = ${notes || null},
          status = 'cancelled',
          cancelled_reason = ${notes || "Radiologist declined"},
          cancelled_by = ${user?.id || null},
          updated_at = NOW()
        WHERE id = ${parseInt(String(id))} AND status = 'awaiting_radiologist_approval' RETURNING *
      `);
      if (result.rows.length === 0) { res.status(404).json({ error: "Order not found" }); return; }
      res.json(result.rows[0]);
    }
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════
// STAGE 4: Appointment Scheduling
// ═══════════════════════════════════════════════════════════════

// Generate slots for a modality on a given date
router.post("/radiology/slots/generate", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { modality_id, date, start_time, end_time, slot_duration_mins, walkin_count, scheduled_count, emergency_count } = req.body;
    if (!modality_id || !date) { res.status(400).json({ error: "modality_id and date required" }); return; }

    // Check if slots already exist
    const existing = await db.execute(sql`
      SELECT COUNT(*) as cnt FROM radiology_slots WHERE modality_id = ${modality_id} AND slot_date = ${date}
    `);
    if (parseInt(String((existing.rows[0] as any)?.cnt ?? "0")) > 0) {
      res.status(400).json({ error: "Slots already generated for this modality and date" }); return;
    }

    const duration = slot_duration_mins || 15;
    const sTime = start_time || "08:00";
    const eTime = end_time || "18:00";
    const [sH, sM] = sTime.split(":").map(Number);
    const [eH, eM] = eTime.split(":").map(Number);
    const totalMins = (eH * 60 + eM) - (sH * 60 + sM);
    const totalSlots = Math.floor(totalMins / duration);

    const wCount = walkin_count || Math.floor(totalSlots * 0.3);
    const eCount = emergency_count || 2;
    const schCount = scheduled_count || (totalSlots - wCount - eCount);

    const slots: any[] = [];
    let currentMin = sH * 60 + sM;
    let walkinUsed = 0, schedUsed = 0, emUsed = 0;

    for (let i = 0; i < totalSlots; i++) {
      const slotH = Math.floor(currentMin / 60);
      const slotM = currentMin % 60;
      const endMin = currentMin + duration;
      const endH = Math.floor(endMin / 60);
      const endM = endMin % 60;

      let pool = "scheduled";
      if (walkinUsed < wCount) { pool = "walkin"; walkinUsed++; }
      else if (emUsed < eCount) { pool = "emergency"; emUsed++; }
      else if (schedUsed < schCount) { pool = "scheduled"; schedUsed++; }
      else { pool = "flexible"; }

      const startStr = `${String(slotH).padStart(2, "0")}:${String(slotM).padStart(2, "0")}`;
      const endStr = `${String(endH).padStart(2, "0")}:${String(endM).padStart(2, "0")}`;

      await db.execute(sql`
        INSERT INTO radiology_slots (modality_id, slot_date, slot_start_time, slot_end_time, duration_mins, slot_pool, status)
        VALUES (${modality_id}, ${date}, ${startStr}, ${endStr}, ${duration}, ${pool}, 'available')
      `);
      slots.push({ start: startStr, end: endStr, pool });
      currentMin = endMin;
    }

    res.status(201).json({ generated: slots.length, date, modality_id, slots });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get slots for a modality on a date
router.get("/radiology/slots", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { modality_id, date, pool, status } = req.query;
    const conditions: SQL[] = [];
    if (modality_id) conditions.push(sql`s.modality_id = ${parseInt(modality_id as string)}`);
    if (date) conditions.push(sql`s.slot_date = ${date as string}`);
    if (pool && pool !== "all") conditions.push(sql`s.slot_pool = ${pool as string}`);
    if (status && status !== "all") conditions.push(sql`s.status = ${status as string}`);
    const where = conditions.length > 0 ? sql.join(conditions, sql` AND `) : sql`1=1`;
    const result = await db.execute(sql`
      SELECT s.*, m.modality_name as modality_name,
             p.first_name as patient_first, p.last_name as patient_last, p.mrn as patient_mrn
      FROM radiology_slots s
      LEFT JOIN radiology_modalities m ON m.id = s.modality_id
      LEFT JOIN patients p ON p.id = s.patient_id
      WHERE ${where}
      ORDER BY s.slot_start_time ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Slot availability summary for a modality/date
router.get("/radiology/slots/availability", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { modality_id, date } = req.query;
    if (!modality_id || !date) { res.status(400).json({ error: "modality_id and date required" }); return; }
    const result = await db.execute(sql`
      SELECT
        slot_pool,
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status = 'available') as available,
        COUNT(*) FILTER (WHERE status = 'booked') as booked,
        COUNT(*) FILTER (WHERE status = 'blocked') as blocked,
        COUNT(*) FILTER (WHERE status = 'completed') as completed
      FROM radiology_slots
      WHERE modality_id = ${parseInt(modality_id as string)} AND slot_date = ${date}
      GROUP BY slot_pool
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Book a slot
router.post("/radiology/slots/:id/book", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { order_id, patient_id } = req.body;
    const user = (req as any).user;

    // Check slot is available
    const check = await db.execute(sql`SELECT * FROM radiology_slots WHERE id = ${parseInt(String(id))} AND status = 'available'`);
    if (check.rows.length === 0) { res.status(400).json({ error: "Slot not available" }); return; }

    const slot = check.rows[0] as any;
    const result = await db.execute(sql`
      UPDATE radiology_slots SET
        status = 'booked', order_id = ${order_id}, patient_id = ${patient_id},
        booked_by = ${user?.id || null}, booked_at = NOW()
      WHERE id = ${parseInt(String(id))} AND status = 'available' RETURNING *
    `);
    if (result.rows.length === 0) { res.status(400).json({ error: "Slot no longer available" }); return; }

    // Create appointment
    const apptNum = `APT/${new Date().getFullYear()}/${Date.now().toString().slice(-6)}`;
    const apptResult = await db.execute(sql`
      INSERT INTO radiology_appointments (
        order_id, patient_id, modality_id, slot_id,
        appointment_number, appointment_date, appointment_time,
        estimated_duration_mins, status
      ) VALUES (
        ${order_id}, ${patient_id}, ${slot.modality_id}, ${parseInt(String(id))},
        ${apptNum}, ${slot.slot_date}, ${slot.slot_start_time},
        ${slot.duration_mins || 15}, 'scheduled'
      ) RETURNING *
    `);

    // Update order
    await db.execute(sql`
      UPDATE radiology_orders SET
        assigned_modality_id = ${slot.modality_id},
        scheduled_datetime = ${slot.slot_date + " " + slot.slot_start_time},
        status = 'scheduled', updated_at = NOW()
      WHERE id = ${order_id}
    `);

    res.status(201).json({ slot: result.rows[0], appointment: apptResult.rows[0] });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Block/unblock slot
router.patch("/radiology/slots/:id/block", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { block, reason } = req.body;
    const newStatus = block ? "blocked" : "available";
    const result = await db.execute(sql`
      UPDATE radiology_slots SET status = ${newStatus}, block_reason = ${reason || null}
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Slot not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// List appointments
router.get("/radiology/appointments", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { date, modality_id, status, source } = req.query;
    const conditions: SQL[] = [];
    if (date) conditions.push(sql`a.appointment_date = ${date}`);
    if (modality_id) conditions.push(sql`a.modality_id = ${parseInt(modality_id as string)}`);
    if (status && status !== "all") conditions.push(sql`a.status = ${status}`);
    const scopeAppt = resolveRequestBranchScope(req);
    if (scopeAppt !== null && scopeAppt.length > 0) {
      const arr = sql`ARRAY[${sql.join(scopeAppt.map(b => sql`${b}`), sql`, `)}]::int[]`;
      conditions.push(sql`(o.branch_id = ANY(${arr}) OR p.registration_branch_id = ANY(${arr}))`);
    }
    const whereClause = conditions.length > 0
      ? sql`WHERE ${sql.join(conditions, sql` AND `)}`
      : sql``;
    const result = await db.execute(sql`
      SELECT a.*, p.first_name, p.last_name, p.mrn, p.phone,
             m.modality_name as modality_name,
             o.order_number, o.source, o.urgency, o.investigation_name,
             o.accession_number
      FROM radiology_appointments a
      LEFT JOIN patients p ON p.id = a.patient_id
      LEFT JOIN radiology_modalities m ON m.id = a.modality_id
      LEFT JOIN radiology_orders o ON o.id = a.order_id
      ${whereClause}
      ORDER BY a.appointment_time ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get single appointment
router.get("/radiology/appointments/:id", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radAppointmentInScope(req, res, parseInt(String(id))))) return;
    const result = await db.execute(sql`
      SELECT a.*, p.first_name, p.last_name, p.mrn, p.phone,
             m.modality_name as modality_name,
             o.order_number, o.source, o.urgency, o.investigation_name, o.accession_number,
             o.clinical_indication, o.contrast_required, o.special_instructions
      FROM radiology_appointments a
      LEFT JOIN patients p ON p.id = a.patient_id
      LEFT JOIN radiology_modalities m ON m.id = a.modality_id
      LEFT JOIN radiology_orders o ON o.id = a.order_id
      WHERE a.id = ${parseInt(String(id))}
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Appointment not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Cancel appointment
router.post("/radiology/appointments/:id/cancel", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radAppointmentInScope(req, res, parseInt(String(id))))) return;
    const { reason } = req.body;

    const appt = await db.execute(sql`SELECT * FROM radiology_appointments WHERE id = ${parseInt(String(id))}`);
    if (appt.rows.length === 0) { res.status(404).json({ error: "Appointment not found" }); return; }
    const a = appt.rows[0] as any;

    // Free the slot
    if (a.slot_id) {
      await db.execute(sql`UPDATE radiology_slots SET status = 'available', order_id = NULL, patient_id = NULL, booked_by = NULL, booked_at = NULL WHERE id = ${a.slot_id}`);
    }
    // Update appointment
    await db.execute(sql`UPDATE radiology_appointments SET status = 'cancelled', cancellation_reason = ${reason || null}, updated_at = NOW() WHERE id = ${parseInt(String(id))}`);
    // Revert order status
    if (a.order_id) {
      await db.execute(sql`UPDATE radiology_orders SET status = 'slot_booking', scheduled_datetime = NULL, assigned_modality_id = NULL, updated_at = NOW() WHERE id = ${a.order_id}`);
    }
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Reschedule appointment
router.post("/radiology/appointments/:id/reschedule", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radAppointmentInScope(req, res, parseInt(String(id))))) return;
    const { new_slot_id } = req.body;

    const appt = await db.execute(sql`SELECT * FROM radiology_appointments WHERE id = ${parseInt(String(id))}`);
    if (appt.rows.length === 0) { res.status(404).json({ error: "Appointment not found" }); return; }
    const a = appt.rows[0] as any;

    // Check new slot
    const newSlot = await db.execute(sql`SELECT * FROM radiology_slots WHERE id = ${new_slot_id} AND status = 'available'`);
    if (newSlot.rows.length === 0) { res.status(400).json({ error: "New slot not available" }); return; }
    const ns = newSlot.rows[0] as any;

    // Free old slot
    if (a.slot_id) {
      await db.execute(sql`UPDATE radiology_slots SET status = 'available', order_id = NULL, patient_id = NULL, booked_by = NULL, booked_at = NULL WHERE id = ${a.slot_id}`);
    }
    // Book new slot
    const user = (req as any).user;
    await db.execute(sql`UPDATE radiology_slots SET status = 'booked', order_id = ${a.order_id}, patient_id = ${a.patient_id}, booked_by = ${user?.id || null}, booked_at = NOW() WHERE id = ${new_slot_id}`);

    // Mark old appointment as rescheduled
    await db.execute(sql`UPDATE radiology_appointments SET status = 'rescheduled', updated_at = NOW() WHERE id = ${parseInt(String(id))}`);

    // Create new appointment
    const apptNum = `APT/${new Date().getFullYear()}/${Date.now().toString().slice(-6)}`;
    const newAppt = await db.execute(sql`
      INSERT INTO radiology_appointments (
        order_id, patient_id, modality_id, slot_id,
        appointment_number, appointment_date, appointment_time,
        estimated_duration_mins, rescheduled_from, status
      ) VALUES (
        ${a.order_id}, ${a.patient_id}, ${ns.modality_id}, ${new_slot_id},
        ${apptNum}, ${ns.slot_date}, ${ns.slot_start_time},
        ${ns.duration_mins || 15}, ${parseInt(String(id))}, 'scheduled'
      ) RETURNING *
    `);

    // Update order
    await db.execute(sql`UPDATE radiology_orders SET assigned_modality_id = ${ns.modality_id}, scheduled_datetime = ${ns.slot_date + " " + ns.slot_start_time}, updated_at = NOW() WHERE id = ${a.order_id}`);

    res.json({ old_appointment_id: parseInt(String(id)), new_appointment: newAppt.rows[0] });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Check-in appointment
router.post("/radiology/appointments/:id/checkin", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radAppointmentInScope(req, res, parseInt(String(id))))) return;
    const result = await db.execute(sql`
      UPDATE radiology_appointments SET status = 'checked_in', check_in_time = NOW(), updated_at = NOW()
      WHERE id = ${parseInt(String(id))} AND status = 'scheduled' RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Appointment not found or not in scheduled status" }); return; }
    // Update order too
    const a = result.rows[0] as any;
    await db.execute(sql`UPDATE radiology_orders SET status = 'checked_in', updated_at = NOW() WHERE id = ${a.order_id}`);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Modality list for scheduling (with slot counts for a date)
router.get("/radiology/scheduling/modalities", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { date } = req.query;
    const dateFilter = date || new Date().toISOString().split("T")[0];
    const result = await db.execute(sql`
      SELECT m.*,
        COALESCE(s.total_slots, 0) as total_slots,
        COALESCE(s.available_slots, 0) as available_slots,
        COALESCE(s.walkin_available, 0) as walkin_available,
        COALESCE(s.scheduled_available, 0) as scheduled_available,
        COALESCE(s.emergency_available, 0) as emergency_available
      FROM radiology_modalities m
      LEFT JOIN (
        SELECT modality_id,
          COUNT(*) as total_slots,
          COUNT(*) FILTER (WHERE status = 'available') as available_slots,
          COUNT(*) FILTER (WHERE status = 'available' AND slot_pool = 'walkin') as walkin_available,
          COUNT(*) FILTER (WHERE status = 'available' AND slot_pool = 'scheduled') as scheduled_available,
          COUNT(*) FILTER (WHERE status = 'available' AND slot_pool = 'emergency') as emergency_available
        FROM radiology_slots
        WHERE slot_date = ${dateFilter}
        GROUP BY modality_id
      ) s ON s.modality_id = m.id
      WHERE m.is_active = true
      ORDER BY m.modality_name
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════
// STAGE 5: Patient Arrival, Check-in & Safety Screening
// ═══════════════════════════════════════════════════════════════

// Get orders ready for check-in (scheduled status with appointments)
router.get("/radiology/checkin/queue", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { date, status } = req.query;
    const dateFilter = date || new Date().toISOString().split("T")[0];
    let statusSql: SQL;
    if (status === "checked_in") {
      statusSql = sql`a.status = 'checked_in'`;
    } else if (status === "pending") {
      statusSql = sql`a.status = 'scheduled'`;
    } else {
      statusSql = sql`a.status IN ('scheduled','checked_in')`;
    }
    const scopeQ = resolveRequestBranchScope(req);
    const branchClauseQ = (scopeQ !== null && scopeQ.length > 0)
      ? sql` AND (o.branch_id = ANY(ARRAY[${sql.join(scopeQ.map(b => sql`${b}`), sql`, `)}]::int[]) OR p.registration_branch_id = ANY(ARRAY[${sql.join(scopeQ.map(b => sql`${b}`), sql`, `)}]::int[]))`
      : sql``;
    const result = await db.execute(sql`
      SELECT a.id as appointment_id, a.appointment_number, a.appointment_time, a.status as appt_status, a.check_in_time,
             o.id as order_id, o.order_number, o.accession_number, o.source, o.urgency,
             o.investigation_name, o.modality, o.payment_status, o.status as order_status,
             o.contrast_required, o.radiologist_approval_required, o.radiologist_approved_by,
             o.walkin_registration_id,
             p.id as patient_id, p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth,
             m.modality_name, m.modality_type,
             c.id as checkin_id, c.checkin_status, c.checklist_complete,
             c.identity_verified, c.payment_verified, c.prescription_verified,
             c.radiologist_approval_verified, c.pregnancy_screening_done,
             c.mri_safety_done, c.contrast_consent_done,
             wr.walkin_number, wr.registration_type
      FROM radiology_appointments a
      JOIN radiology_orders o ON o.id = a.order_id
      JOIN patients p ON p.id = a.patient_id
      LEFT JOIN radiology_modalities m ON m.id = a.modality_id
      LEFT JOIN radiology_checkins c ON c.order_id = o.id
      LEFT JOIN walkin_registrations wr ON wr.id = o.walkin_registration_id
      WHERE a.appointment_date = ${dateFilter} AND ${statusSql}${branchClauseQ}
      ORDER BY a.appointment_time ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Initialize check-in for an order
router.post("/radiology/checkin/initialize", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { order_id, appointment_id } = req.body;
    if (!order_id) { res.status(400).json({ error: "order_id required" }); return; }
    if (!(await radOrderInScope(req, res, Number(order_id)))) return;

    // Check if checkin already exists
    const existing = await db.execute(sql`SELECT * FROM radiology_checkins WHERE order_id = ${order_id}`);
    if (existing.rows.length > 0) { res.json(existing.rows[0]); return; }

    // Get order details to determine requirements
    const orderResult = await db.execute(sql`
      SELECT o.*, p.gender, p.date_of_birth, wr.walkin_number, wr.registration_type
      FROM radiology_orders o
      LEFT JOIN patients p ON p.id = o.patient_id
      LEFT JOIN walkin_registrations wr ON wr.id = o.walkin_registration_id
      WHERE o.id = ${order_id}
    `);
    if (orderResult.rows.length === 0) { res.status(404).json({ error: "Order not found" }); return; }
    const order = orderResult.rows[0] as any;

    // Determine safety screening requirements
    const isIonising = ["CT", "X-ray", "fluoroscopy", "nuclear_medicine", "PET_CT", "DEXA", "Mammography", "C_arm", "portable_X-ray"].includes(order.modality || "");
    const isMRI = (order.modality || "").toUpperCase().includes("MRI");
    const isFemale = order.gender === "female" || order.gender === "Female";
    const age = order.date_of_birth ? Math.floor((Date.now() - new Date(order.date_of_birth).getTime()) / (365.25 * 24 * 60 * 60 * 1000)) : 0;
    const pregnancyRequired = isFemale && age >= 12 && age <= 55 && isIonising;
    const mriRequired = isMRI;
    const contrastRequired = order.contrast_required || false;
    const isWalkin = (order.source || "").startsWith("walkin_");

    const result = await db.execute(sql`
      INSERT INTO radiology_checkins (
        order_id, appointment_id, patient_id, source,
        walkin_registration_id, walkin_number,
        payment_status,
        pregnancy_screening_required, mri_safety_required, contrast_consent_required,
        radiologist_approval_verified,
        checkin_status
      ) VALUES (
        ${order_id}, ${appointment_id || null}, ${order.patient_id}, ${order.source},
        ${order.walkin_registration_id || null}, ${(order as any).walkin_number || null},
        ${order.payment_status},
        ${pregnancyRequired}, ${mriRequired}, ${contrastRequired},
        ${!order.radiologist_approval_required || !!order.radiologist_approved_by},
        'in_progress'
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get check-in details
router.get("/radiology/checkin/:id", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radCheckinInScope(req, res, parseInt(String(id))))) return;
    const result = await db.execute(sql`
      SELECT c.*,
             o.order_number, o.accession_number, o.investigation_name, o.modality,
             o.source, o.urgency, o.contrast_required, o.special_instructions,
             o.clinical_indication, o.payment_status as order_payment_status,
             o.external_doctor_name, o.radiologist_approval_required, o.radiologist_approved_by,
             p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth, p.allergies as known_allergies,
             wr.walkin_number, wr.registration_type
      FROM radiology_checkins c
      JOIN radiology_orders o ON o.id = c.order_id
      JOIN patients p ON p.id = c.patient_id
      LEFT JOIN walkin_registrations wr ON wr.id = c.walkin_registration_id
      WHERE c.id = ${parseInt(String(id))}
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Check-in not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Update check-in fields (identity, payment, prescription, safety)
router.patch("/radiology/checkin/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radCheckinInScope(req, res, parseInt(String(id))))) return;
    const updates = req.body;
    const user = (req as any).user;

    const setClauses: string[] = ["updated_at = NOW()"];
    const allowedFields = [
      "identity_verified", "identity_method",
      "payment_verified", "prescription_verified", "prescription_matches_order", "prescription_notes",
      "radiologist_approval_verified",
      "pregnancy_screening_done", "pregnancy_status", "lmp_date",
      "mri_safety_done", "mri_safety_cleared", "mri_implant_details",
      "contrast_consent_done", "contrast_consent_signed",
      "creatinine_value", "creatinine_date", "egfr_value", "allergy_history",
      "notes"
    ];

    for (const field of allowedFields) {
      if (updates[field] !== undefined) {
        const val = updates[field];
        if (typeof val === "boolean") setClauses.push(`${field} = ${val}`);
        else if (val === null) setClauses.push(`${field} = NULL`);
        else if (typeof val === "number") setClauses.push(`${field} = ${val}`);
        else setClauses.push(`${field} = '${String(val).replace(/'/g, "''")}'`);
      }
    }

    if (updates.identity_verified) {
      setClauses.push(`identity_verified_by = ${user?.id || "NULL"}`);
      setClauses.push(`identity_verified_at = NOW()`);
    }

    const result = await db.execute(sql.raw(`
      UPDATE radiology_checkins SET ${setClauses.join(", ")} WHERE id = ${parseInt(String(id))} RETURNING *
    `));
    if (result.rows.length === 0) { res.status(404).json({ error: "Check-in not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Complete check-in (verify all requirements met)
router.post("/radiology/checkin/:id/complete", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (!(await radCheckinInScope(req, res, parseInt(String(id))))) return;
    const user = (req as any).user;

    // Get current checkin state
    const checkin = await db.execute(sql`SELECT * FROM radiology_checkins WHERE id = ${parseInt(String(id))}`);
    if (checkin.rows.length === 0) { res.status(404).json({ error: "Check-in not found" }); return; }
    const c = checkin.rows[0] as any;

    // Validate checklist
    const issues: string[] = [];
    if (!c.identity_verified) issues.push("Identity not verified");
    if (!c.payment_verified && c.payment_status !== "paid" && c.payment_status !== "ipd_running_bill" && c.payment_status !== "corporate_credit" && c.payment_status !== "not_required") issues.push("Payment not verified");
    if (c.pregnancy_screening_required && !c.pregnancy_screening_done) issues.push("Pregnancy screening not completed");
    if (c.mri_safety_required && !c.mri_safety_done) issues.push("MRI safety form not completed");
    if (c.contrast_consent_required && !c.contrast_consent_done) issues.push("Contrast consent not obtained");
    if (!c.radiologist_approval_verified && c.source === "walkin_self") issues.push("Radiologist approval not verified");

    if (issues.length > 0) {
      res.status(400).json({ error: "Checklist incomplete", issues }); return;
    }

    // Complete check-in
    const result = await db.execute(sql`
      UPDATE radiology_checkins SET
        checklist_complete = true, checkin_status = 'completed',
        checkin_completed_at = NOW(), checkin_completed_by = ${user?.id || null},
        updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);

    // Update order status to checked_in
    await db.execute(sql`UPDATE radiology_orders SET status = 'checked_in', updated_at = NOW() WHERE id = ${c.order_id}`);

    // Update appointment status if linked
    if (c.appointment_id) {
      await db.execute(sql`UPDATE radiology_appointments SET status = 'checked_in', check_in_time = NOW(), updated_at = NOW() WHERE id = ${c.appointment_id}`);
    }

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== STAGE 6: IMAGE ACQUISITION ====================

router.get("/radiology/acquisition/worklist", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { date, status, modality } = req.query;
    let query = sql`
      SELECT a.*,
             o.order_number, o.accession_number, o.investigation_name, o.modality as order_modality,
             o.source, o.urgency, o.contrast_required, o.special_instructions, o.clinical_indication,
             p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth, p.allergies,
             wr.walkin_number
      FROM radiology_acquisitions a
      JOIN radiology_orders o ON o.id = a.order_id
      JOIN patients p ON p.id = a.patient_id
      LEFT JOIN walkin_registrations wr ON wr.id = o.walkin_registration_id
      WHERE 1=1
    `;
    if (date) query = sql`${query} AND DATE(a.created_at) = ${date}`;
    if (status) query = sql`${query} AND a.status = ${status}`;
    if (modality) query = sql`${query} AND a.modality = ${modality}`;
    query = sql`${query} ORDER BY CASE a.status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, a.created_at DESC`;
    const result = await db.execute(query);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/acquisition/start", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { order_id } = req.body;
    const user = (req as any).user;

    const orderRes = await db.execute(sql`SELECT * FROM radiology_orders WHERE id = ${order_id}`);
    if (!orderRes.rows[0]) return res.status(404).json({ error: "Order not found" });
    const order: any = orderRes.rows[0];

    // Phase 2 payment gate (HARD): a tech cannot begin an acquisition for an
    // unpaid radiology order. Same escape hatch as the status-PATCH gate above.
    const gate = await assertPaidOrOverridden(req, res, {
      module: "radiology",
      referenceType: "radiology_order",
      referenceId: order_id,
      mode: "hard",
      orgId: (req as any).user?.orgId ?? null,
    });
    if (!gate.ok) return;

    const existingRes = await db.execute(sql`SELECT id FROM radiology_acquisitions WHERE order_id = ${order_id} AND status NOT IN ('cancelled','quality_rejected')`);
    if (existingRes.rows.length > 0) return res.status(400).json({ error: "Acquisition already exists for this order" });

    const checkinRes = await db.execute(sql`SELECT id FROM radiology_checkins WHERE order_id = ${order_id} AND checkin_status = 'completed' ORDER BY id DESC LIMIT 1`);
    const apptRes = await db.execute(sql`SELECT id FROM radiology_appointments WHERE order_id = ${order_id} ORDER BY id DESC LIMIT 1`);

    const result = await db.execute(sql`
      INSERT INTO radiology_acquisitions (order_id, patient_id, checkin_id, appointment_id, technologist_id, technologist_name, modality, investigation_name, status, started_at)
      VALUES (${order_id}, ${order.patient_id}, ${checkinRes.rows[0]?.id || null}, ${apptRes.rows[0]?.id || null},
              ${user?.id || null}, ${user?.full_name || 'Technologist'}, ${order.modality}, ${order.investigation_name},
              'in_progress', NOW())
      RETURNING *
    `);

    await db.execute(sql`UPDATE radiology_orders SET status = 'in_progress', updated_at = NOW() WHERE id = ${order_id}`);
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/acquisition/:id", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const result = await db.execute(sql`
      SELECT a.*,
             o.order_number, o.accession_number, o.investigation_name, o.modality as order_modality,
             o.source, o.urgency, o.contrast_required, o.special_instructions, o.clinical_indication,
             p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth, p.allergies,
             wr.walkin_number
      FROM radiology_acquisitions a
      JOIN radiology_orders o ON o.id = a.order_id
      JOIN patients p ON p.id = a.patient_id
      LEFT JOIN walkin_registrations wr ON wr.id = o.walkin_registration_id
      WHERE a.id = ${parseInt(String(id))}
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Acquisition not found" });
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch("/radiology/acquisition/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const fields = req.body;
    const setClauses: any[] = [];
    const allowedFields = [
      'kvp','ma','exposure_time_ms','ctdi_vol','dlp','dap','effective_dose_msv','fluoroscopy_time_sec',
      'contrast_given','contrast_agent','contrast_volume_ml','contrast_route','contrast_batch_number',
      'contrast_expiry','contrast_reaction','contrast_reaction_details',
      'number_of_images','series_count','image_quality','quality_notes',
      'laterality','patient_position','special_notes','status'
    ];

    let updateSql = sql`UPDATE radiology_acquisitions SET updated_at = NOW()`;
    for (const f of allowedFields) {
      if (fields[f] !== undefined) {
        updateSql = sql`${updateSql}, ${sql.raw(f)} = ${fields[f]}`;
      }
    }
    updateSql = sql`${updateSql} WHERE id = ${parseInt(String(id))} RETURNING *`;
    const result = await db.execute(updateSql);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/acquisition/:id/complete", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const acqRes = await db.execute(sql`SELECT * FROM radiology_acquisitions WHERE id = ${parseInt(String(id))}`);
    if (!acqRes.rows[0]) return res.status(404).json({ error: "Acquisition not found" });
    const acq: any = acqRes.rows[0];

    if (acq.status !== 'in_progress') return res.status(400).json({ error: "Acquisition is not in progress" });

    const result = await db.execute(sql`
      UPDATE radiology_acquisitions SET status = 'completed', completed_at = NOW(), updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);

    await db.execute(sql`UPDATE radiology_orders SET status = 'images_acquired', updated_at = NOW() WHERE id = ${acq.order_id}`);
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== STAGE 7: RADIOLOGIST REPORTING ====================

router.get("/radiology/reporting/worklist", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, modality, urgency } = req.query;
    let query = sql`
      SELECT r.*,
             o.order_number, o.accession_number, o.investigation_name, o.modality as order_modality,
             o.source, o.urgency, o.contrast_required, o.clinical_indication, o.special_instructions,
             o.external_doctor_name,
             p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth, p.allergies,
             a.completed_at as acquisition_completed_at, a.number_of_images, a.image_quality,
             wr.walkin_number
      FROM radiology_reports r
      JOIN radiology_orders o ON o.id = r.order_id
      JOIN patients p ON p.id = r.patient_id
      LEFT JOIN radiology_acquisitions a ON a.id = r.acquisition_id
      LEFT JOIN walkin_registrations wr ON wr.id = o.walkin_registration_id
      WHERE 1=1
    `;
    if (status) query = sql`${query} AND r.status = ${status}`;
    if (modality) query = sql`${query} AND o.modality = ${modality}`;
    if (urgency) query = sql`${query} AND o.urgency = ${urgency}`;
    query = sql`${query} ORDER BY
      CASE o.urgency WHEN 'stat' THEN 0 WHEN 'urgent' THEN 1 WHEN 'routine' THEN 2 ELSE 3 END,
      CASE r.status WHEN 'in_progress' THEN 0 WHEN 'draft' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END,
      r.created_at ASC`;
    const result = await db.execute(query);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/reporting/start", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { order_id } = req.body;
    const user = (req as any).user;

    const orderRes = await db.execute(sql`SELECT * FROM radiology_orders WHERE id = ${order_id}`);
    if (!orderRes.rows[0]) return res.status(404).json({ error: "Order not found" });
    const order: any = orderRes.rows[0];

    const existingRes = await db.execute(sql`SELECT id FROM radiology_reports WHERE order_id = ${order_id} AND status NOT IN ('amended')`);
    if (existingRes.rows.length > 0) return res.status(400).json({ error: "Report already exists for this order", report_id: existingRes.rows[0].id });

    const acqRes = await db.execute(sql`SELECT id FROM radiology_acquisitions WHERE order_id = ${order_id} AND status = 'completed' ORDER BY id DESC LIMIT 1`);

    const templateRes = await db.execute(sql`
      SELECT id, template_name, sections FROM report_templates WHERE modality = ${order.modality} AND is_active = true ORDER BY id LIMIT 1
    `);

    const result = await db.execute(sql`
      INSERT INTO radiology_reports (order_id, patient_id, acquisition_id, radiologist_id, radiologist_name,
        status, template_id, template_name, clinical_indication, started_at)
      VALUES (${order_id}, ${order.patient_id}, ${acqRes.rows[0]?.id || null},
              ${user?.id || null}, ${user?.full_name || 'Radiologist'},
              'in_progress', ${templateRes.rows[0]?.id || null}, ${templateRes.rows[0]?.template_name || null},
              ${order.clinical_indication}, NOW())
      RETURNING *
    `);

    await db.execute(sql`UPDATE radiology_orders SET status = 'reporting', updated_at = NOW() WHERE id = ${order_id}`);
    return res.json({ ...result.rows[0], template_sections: templateRes.rows[0]?.sections || null });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== STAGE 10: REPORTS & ANALYTICS ====================

function radBranchSqlFragment(req: Request, columnExpr: string): SQL {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return sql`TRUE`;
  if (scope.length === 0) return sql`FALSE`;
  return sql`${sql.raw(columnExpr)} = ANY(ARRAY[${sql.join(scope.map(b => sql`${b}`), sql`, `)}]::int[])`;
}

router.get("/radiology/reports/walkin-daily-register", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { date, registration_type, modality } = req.query;
    const filterDate = date || new Date().toISOString().split("T")[0];
    let conditions = sql`DATE(wr.created_at) = ${filterDate} AND ${radBranchSqlFragment(req, "wr.branch_id")}`;
    if (registration_type && registration_type !== "all") conditions = sql`${conditions} AND wr.registration_type = ${registration_type}`;

    let query;
    if (modality && modality !== "all") {
      query = sql`
        SELECT wr.walkin_number, wr.registration_type, wr.payment_mode,
          p.first_name, p.last_name, p.mrn, p.phone,
          o.order_number, o.investigation_name, o.modality, o.status AS order_status,
          rob.amount, rob.payment_status, r.status AS report_status
        FROM walkin_registrations wr
        JOIN patients p ON p.id = wr.patient_id
        LEFT JOIN radiology_orders o ON o.walkin_registration_id = wr.id
        LEFT JOIN radiology_order_bills rob ON rob.radiology_order_id = o.id
        LEFT JOIN radiology_reports r ON r.order_id = o.id
        WHERE ${conditions} AND o.modality = ${modality}
        ORDER BY wr.created_at DESC
      `;
    } else {
      query = sql`
        SELECT wr.walkin_number, wr.registration_type, wr.payment_mode,
          p.first_name, p.last_name, p.mrn, p.phone,
          o.order_number, o.investigation_name, o.modality, o.status AS order_status,
          rob.amount, rob.payment_status, r.status AS report_status
        FROM walkin_registrations wr
        JOIN patients p ON p.id = wr.patient_id
        LEFT JOIN radiology_orders o ON o.walkin_registration_id = wr.id
        LEFT JOIN radiology_order_bills rob ON rob.radiology_order_id = o.id
        LEFT JOIN radiology_reports r ON r.order_id = o.id
        WHERE ${conditions}
        ORDER BY wr.created_at DESC
      `;
    }
    const result = await db.execute(query);
    res.json(result.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/reports/walkin-revenue", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { period, start_date, end_date } = req.query;
    const endD = (end_date as string) || new Date().toISOString().split("T")[0];
    let startD = start_date as string;
    if (!startD) {
      const d = new Date();
      if (period === "weekly") d.setDate(d.getDate() - 7);
      else if (period === "monthly") d.setMonth(d.getMonth() - 1);
      else d.setDate(d.getDate() - 1);
      startD = d.toISOString().split("T")[0];
    }
    const branchWR = radBranchSqlFragment(req, "wr.branch_id");
    const byType = await db.execute(sql`SELECT wr.registration_type, COUNT(*) AS count, COALESCE(SUM(rob.amount),0) AS total_revenue FROM walkin_registrations wr LEFT JOIN radiology_orders o ON o.walkin_registration_id=wr.id LEFT JOIN radiology_order_bills rob ON rob.radiology_order_id=o.id WHERE DATE(wr.created_at) BETWEEN ${startD} AND ${endD} AND ${branchWR} GROUP BY wr.registration_type ORDER BY total_revenue DESC`);
    const byPaymentMode = await db.execute(sql`SELECT rob.payment_mode, COUNT(*) AS count, COALESCE(SUM(rob.amount),0) AS total FROM radiology_order_bills rob JOIN radiology_orders o ON o.id=rob.radiology_order_id JOIN walkin_registrations wr ON wr.id=o.walkin_registration_id WHERE DATE(rob.created_at) BETWEEN ${startD} AND ${endD} AND rob.payment_status='paid' AND ${branchWR} GROUP BY rob.payment_mode ORDER BY total DESC`);
    const dailyTrend = await db.execute(sql`SELECT DATE(wr.created_at) AS date, COUNT(*) AS registrations, COALESCE(SUM(rob.amount),0) AS revenue FROM walkin_registrations wr LEFT JOIN radiology_orders o ON o.walkin_registration_id=wr.id LEFT JOIN radiology_order_bills rob ON rob.radiology_order_id=o.id WHERE DATE(wr.created_at) BETWEEN ${startD} AND ${endD} AND ${branchWR} GROUP BY DATE(wr.created_at) ORDER BY date`);
    res.json({ by_registration_type: byType.rows, by_payment_mode: byPaymentMode.rows, daily_trend: dailyTrend.rows, period: { start: startD, end: endD } });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/reports/referrer-analytics", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { start_date, end_date } = req.query;
    const endD = (end_date as string) || new Date().toISOString().split("T")[0];
    const startD = (start_date as string) || (() => { const d = new Date(); d.setMonth(d.getMonth() - 1); return d.toISOString().split("T")[0]; })();
    const branchWR = radBranchSqlFragment(req, "wr.branch_id");
    const topReferrers = await db.execute(sql`SELECT wr.referring_doctor_name, wr.referring_clinic_name, COUNT(*) AS referral_count, COALESCE(SUM(rob.amount),0) AS total_revenue FROM walkin_registrations wr LEFT JOIN radiology_orders o ON o.walkin_registration_id=wr.id LEFT JOIN radiology_order_bills rob ON rob.radiology_order_id=o.id WHERE wr.registration_type='external_referral' AND DATE(wr.created_at) BETWEEN ${startD} AND ${endD} AND wr.referring_doctor_name IS NOT NULL AND ${branchWR} GROUP BY wr.referring_doctor_name, wr.referring_clinic_name ORDER BY referral_count DESC LIMIT 20`);
    const newReferrers = await db.execute(sql`SELECT DISTINCT wr.referring_doctor_name, wr.referring_clinic_name, MIN(wr.created_at) AS first_referral FROM walkin_registrations wr WHERE wr.registration_type='external_referral' AND wr.referring_doctor_name IS NOT NULL AND DATE_TRUNC('month',wr.created_at)=DATE_TRUNC('month',CURRENT_DATE) AND ${branchWR} GROUP BY wr.referring_doctor_name, wr.referring_clinic_name HAVING MIN(wr.created_at)>=DATE_TRUNC('month',CURRENT_DATE) ORDER BY first_referral DESC`);
    const breakdown = await db.execute(sql`SELECT wr.referring_doctor_name, o.investigation_name, o.modality, COUNT(*) AS count FROM walkin_registrations wr JOIN radiology_orders o ON o.walkin_registration_id=wr.id WHERE wr.registration_type='external_referral' AND DATE(wr.created_at) BETWEEN ${startD} AND ${endD} AND wr.referring_doctor_name IS NOT NULL AND ${branchWR} GROUP BY wr.referring_doctor_name, o.investigation_name, o.modality ORDER BY count DESC LIMIT 50`);
    res.json({ top_referrers: topReferrers.rows, new_referrers_this_month: newReferrers.rows, investigation_breakdown: breakdown.rows, period: { start: startD, end: endD } });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/reports/corporate-checkup", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { start_date, end_date, corporate_name } = req.query;
    const endD = (end_date as string) || new Date().toISOString().split("T")[0];
    const startD = (start_date as string) || (() => { const d = new Date(); d.setMonth(d.getMonth() - 1); return d.toISOString().split("T")[0]; })();
    let corpFilter = sql`wr.registration_type = 'corporate' AND ${radBranchSqlFragment(req, "wr.branch_id")}`;
    if (corporate_name && corporate_name !== "all") corpFilter = sql`${corpFilter} AND wr.corporate_name = ${corporate_name}`;
    const companyWise = await db.execute(sql`SELECT wr.corporate_name, COUNT(DISTINCT wr.id) AS employees_examined, COUNT(DISTINCT CASE WHEN o.status IN ('completed','reported') THEN wr.id END) AS completed, COUNT(DISTINCT CASE WHEN o.status NOT IN ('completed','reported','cancelled') THEN wr.id END) AS pending, COALESCE(SUM(rob.amount),0) AS total_billed FROM walkin_registrations wr LEFT JOIN radiology_orders o ON o.walkin_registration_id=wr.id LEFT JOIN radiology_order_bills rob ON rob.radiology_order_id=o.id WHERE ${corpFilter} AND DATE(wr.created_at) BETWEEN ${startD} AND ${endD} GROUP BY wr.corporate_name ORDER BY employees_examined DESC`);
    const pkgUtil = await db.execute(sql`SELECT wr.corporate_name, o.investigation_name, o.modality, COUNT(*) AS count FROM walkin_registrations wr JOIN radiology_orders o ON o.walkin_registration_id=wr.id WHERE ${corpFilter} AND DATE(wr.created_at) BETWEEN ${startD} AND ${endD} GROUP BY wr.corporate_name, o.investigation_name, o.modality ORDER BY count DESC`);
    res.json({ company_wise: companyWise.rows, package_utilization: pkgUtil.rows, period: { start: startD, end: endD } });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/reports/walkin-delivery-status", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const filterDate = (req.query.date as string) || new Date().toISOString().split("T")[0];
    const branchOrPat = (() => {
      const scope = resolveRequestBranchScope(req);
      if (scope === null) return sql`TRUE`;
      if (scope.length === 0) return sql`FALSE`;
      const arr = sql`ARRAY[${sql.join(scope.map(b => sql`${b}`), sql`, `)}]::int[]`;
      return sql`(o.branch_id = ANY(${arr}) OR p.registration_branch_id = ANY(${arr}))`;
    })();
    const result = await db.execute(sql`SELECT rd.id, rd.report_id, rd.order_id, p.first_name, p.last_name, p.mrn, p.phone, o.order_number, o.investigation_name, o.modality, wr.walkin_number, wr.registration_type, rd.patient_whatsapp_sent, rd.patient_sms_sent, rd.patient_email_sent, rd.patient_portal_link_sent, rd.report_printed, rd.cd_burned, rd.counter_collected, rd.portal_views, rd.portal_link_url, rd.created_at FROM radiology_report_deliveries rd JOIN radiology_orders o ON o.id=rd.order_id JOIN patients p ON p.id=rd.patient_id LEFT JOIN walkin_registrations wr ON wr.id=o.walkin_registration_id WHERE DATE(rd.created_at)=${filterDate} AND ${branchOrPat} ORDER BY rd.created_at DESC`);
    const summary = await db.execute(sql`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE rd.patient_whatsapp_sent OR rd.patient_sms_sent OR rd.patient_email_sent OR rd.patient_portal_link_sent OR rd.counter_collected) AS delivered, COUNT(*) FILTER (WHERE NOT(rd.patient_whatsapp_sent OR rd.patient_sms_sent OR rd.patient_email_sent OR rd.patient_portal_link_sent OR rd.counter_collected)) AS pending, SUM(rd.portal_views) AS total_portal_views FROM radiology_report_deliveries rd JOIN radiology_orders o ON o.id=rd.order_id JOIN patients p ON p.id=rd.patient_id WHERE DATE(rd.created_at)=${filterDate} AND ${branchOrPat}`);
    res.json({ deliveries: result.rows, summary: summary.rows[0], date: filterDate });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/reports/self-referral-audit", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const endD = (req.query.end_date as string) || new Date().toISOString().split("T")[0];
    const startD = (req.query.start_date as string) || (() => { const d = new Date(); d.setMonth(d.getMonth() - 1); return d.toISOString().split("T")[0]; })();
    const branchWR = radBranchSqlFragment(req, "wr.branch_id");
    const branchWRPlain = radBranchSqlFragment(req, "branch_id");
    const result = await db.execute(sql`SELECT wr.walkin_number, wr.self_referral_reason, p.first_name, p.last_name, p.mrn, o.order_number, o.investigation_name, o.modality, o.status AS order_status, wr.radiologist_approval_status, wr.radiologist_approval_notes, wr.created_at FROM walkin_registrations wr JOIN patients p ON p.id=wr.patient_id LEFT JOIN radiology_orders o ON o.walkin_registration_id=wr.id WHERE wr.registration_type='self_referral' AND DATE(wr.created_at) BETWEEN ${startD} AND ${endD} AND ${branchWR} ORDER BY wr.created_at DESC`);
    const summary = await db.execute(sql`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE radiologist_approval_status='approved') AS approved, COUNT(*) FILTER (WHERE radiologist_approval_status='declined') AS declined, COUNT(*) FILTER (WHERE radiologist_approval_status='pending' OR radiologist_approval_status IS NULL) AS pending FROM walkin_registrations WHERE registration_type='self_referral' AND DATE(created_at) BETWEEN ${startD} AND ${endD} AND ${branchWRPlain}`);
    res.json({ records: result.rows, summary: summary.rows[0], period: { start: startD, end: endD } });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/reports/daily-register", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const filterDate = (req.query.date as string) || new Date().toISOString().split("T")[0];
    const branchO = radBranchSqlFragment(req, "o.branch_id");
    const branchOPlain = radBranchSqlFragment(req, "branch_id");
    const result = await db.execute(sql`SELECT o.order_number, o.investigation_name, o.modality, o.source, o.status, o.urgency, p.first_name, p.last_name, p.mrn, p.gender, p.date_of_birth, a.status AS acquisition_status, r.status AS report_status, r.is_critical, rd.patient_whatsapp_sent, rd.patient_sms_sent, rd.counter_collected FROM radiology_orders o JOIN patients p ON p.id=o.patient_id LEFT JOIN radiology_acquisitions a ON a.order_id=o.id LEFT JOIN radiology_reports r ON r.order_id=o.id LEFT JOIN radiology_report_deliveries rd ON rd.order_id=o.id WHERE DATE(o.created_at)=${filterDate} AND ${branchO} ORDER BY o.created_at DESC`);
    const summary = await db.execute(sql`SELECT COUNT(*) AS total_orders, COUNT(*) FILTER (WHERE source='opd') AS opd_count, COUNT(*) FILTER (WHERE source='ipd') AS ipd_count, COUNT(*) FILTER (WHERE source LIKE 'walkin%') AS walkin_count, COUNT(*) FILTER (WHERE urgency='stat') AS emergency_count, COUNT(*) FILTER (WHERE status='completed') AS completed_count FROM radiology_orders WHERE DATE(created_at)=${filterDate} AND ${branchOPlain}`);
    res.json({ orders: result.rows, summary: summary.rows[0], date: filterDate });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/reports/modality-utilization", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const endD = (req.query.end_date as string) || new Date().toISOString().split("T")[0];
    const startD = (req.query.start_date as string) || (() => { const d = new Date(); d.setDate(d.getDate() - 7); return d.toISOString().split("T")[0]; })();
    const branchO = radBranchSqlFragment(req, "o.branch_id");
    const bySourceAndModality = await db.execute(sql`SELECT o.modality, o.source, COUNT(*) AS order_count, COUNT(*) FILTER (WHERE o.status='completed') AS completed, COUNT(*) FILTER (WHERE o.status='cancelled') AS cancelled FROM radiology_orders o WHERE DATE(o.created_at) BETWEEN ${startD} AND ${endD} AND ${branchO} GROUP BY o.modality, o.source ORDER BY order_count DESC`);
    const slotUtil = await db.execute(sql`SELECT rm.modality_name AS modality, rs.slot_pool, COUNT(*) AS total_slots, COUNT(*) FILTER (WHERE rs.status='booked') AS booked, COUNT(*) FILTER (WHERE rs.status='available') AS available, COUNT(*) FILTER (WHERE rs.slot_pool='walkin') AS walkin_pool, COUNT(*) FILTER (WHERE rs.slot_pool='walkin' AND rs.status='booked') AS walkin_booked FROM radiology_slots rs LEFT JOIN radiology_modalities rm ON rm.id=rs.modality_id WHERE rs.slot_date BETWEEN ${startD}::date AND ${endD}::date GROUP BY rm.modality_name, rs.slot_pool ORDER BY total_slots DESC`);
    const dailyByModality = await db.execute(sql`SELECT DATE(o.created_at) AS date, o.modality, COUNT(*) AS count FROM radiology_orders o WHERE DATE(o.created_at) BETWEEN ${startD} AND ${endD} AND ${branchO} GROUP BY DATE(o.created_at), o.modality ORDER BY date, count DESC`);
    res.json({ by_source_and_modality: bySourceAndModality.rows, slot_utilization: slotUtil.rows, daily_by_modality: dailyByModality.rows, period: { start: startD, end: endD } });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/dashboard/walkin-kpis", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const today = new Date().toISOString().split("T")[0];
    const branchWR = radBranchSqlFragment(req, "wr.branch_id");
    const branchWRPlain = radBranchSqlFragment(req, "branch_id");
    const branchO = radBranchSqlFragment(req, "o.branch_id");
    const kpis = await db.execute(sql`SELECT (SELECT COUNT(*) FROM walkin_registrations WHERE DATE(created_at)=${today} AND ${branchWRPlain}) AS today_registrations, (SELECT COALESCE(SUM(rob.amount),0) FROM radiology_order_bills rob JOIN radiology_orders o ON o.id=rob.radiology_order_id JOIN walkin_registrations wr ON wr.id=o.walkin_registration_id WHERE DATE(rob.paid_at)=${today} AND rob.payment_status='paid' AND ${branchWR}) AS today_revenue, (SELECT COUNT(*) FROM radiology_report_deliveries rd JOIN radiology_orders o ON o.id=rd.order_id WHERE o.walkin_registration_id IS NOT NULL AND DATE(rd.created_at)=${today} AND (rd.patient_whatsapp_sent OR rd.patient_sms_sent OR rd.patient_email_sent OR rd.counter_collected) AND ${branchO}) AS delivered_today, (SELECT COUNT(*) FROM radiology_report_deliveries rd JOIN radiology_orders o ON o.id=rd.order_id WHERE o.walkin_registration_id IS NOT NULL AND DATE(rd.created_at)=${today} AND NOT(rd.patient_whatsapp_sent OR rd.patient_sms_sent OR rd.patient_email_sent OR rd.counter_collected) AND ${branchO}) AS pending_delivery_today`);
    const topReferrer = await db.execute(sql`SELECT wr.referring_doctor_name, COUNT(*) AS count FROM walkin_registrations wr WHERE DATE(wr.created_at)=${today} AND wr.registration_type='external_referral' AND wr.referring_doctor_name IS NOT NULL AND ${branchWR} GROUP BY wr.referring_doctor_name ORDER BY count DESC LIMIT 1`);
    res.json({ ...kpis.rows[0], top_referrer_today: topReferrer.rows[0] || null });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/radiology/reports/:id", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radReportInScope(req, res, parseInt(String(id))))) return;
    const result = await db.execute(sql`
      SELECT r.*,
             o.order_number, o.accession_number, o.investigation_name, o.modality as order_modality,
             o.source, o.urgency, o.contrast_required, o.clinical_indication, o.special_instructions,
             o.external_doctor_name,
             p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth, p.allergies,
             a.completed_at as acquisition_completed_at, a.number_of_images, a.image_quality,
             a.effective_dose_msv, a.contrast_given, a.contrast_agent,
             wr.walkin_number
      FROM radiology_reports r
      JOIN radiology_orders o ON o.id = r.order_id
      JOIN patients p ON p.id = r.patient_id
      LEFT JOIN radiology_acquisitions a ON a.id = r.acquisition_id
      LEFT JOIN walkin_registrations wr ON wr.id = o.walkin_registration_id
      WHERE r.id = ${parseInt(String(id))}
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Report not found" });

    const amendments = await db.execute(sql`SELECT * FROM radiology_report_amendments WHERE report_id = ${parseInt(String(id))} ORDER BY amendment_number`);
    const notifications = await db.execute(sql`SELECT * FROM radiology_critical_notifications WHERE report_id = ${parseInt(String(id))} ORDER BY attempted_at`);

    return res.json({ ...result.rows[0], amendments: amendments.rows, critical_notifications: notifications.rows });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch("/radiology/reports/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radReportInScope(req, res, parseInt(String(id))))) return;
    const fields = req.body;

    const reportRes = await db.execute(sql`SELECT status FROM radiology_reports WHERE id = ${parseInt(String(id))}`);
    if (!reportRes.rows[0]) return res.status(404).json({ error: "Report not found" });
    const report: any = reportRes.rows[0];
    if (report.status === 'final') return res.status(400).json({ error: "Finalized reports cannot be edited. Use amendment workflow." });

    const allowedFields = ['technique','comparison','findings','impression','recommendations','status',
      'is_critical','critical_finding_description','is_abnormal','template_id','template_name'];

    let updateSql = sql`UPDATE radiology_reports SET updated_at = NOW()`;
    for (const f of allowedFields) {
      if (fields[f] !== undefined) {
        updateSql = sql`${updateSql}, ${sql.raw(f)} = ${fields[f]}`;
      }
    }
    updateSql = sql`${updateSql} WHERE id = ${parseInt(String(id))} RETURNING *`;
    const result = await db.execute(updateSql);
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/reports/:id/finalize", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radReportInScope(req, res, parseInt(String(id))))) return;
    const user = (req as any).user;

    const reportRes = await db.execute(sql`
      SELECT r.*, o.source FROM radiology_reports r
      JOIN radiology_orders o ON o.id = r.order_id
      WHERE r.id = ${parseInt(String(id))}
    `);
    if (!reportRes.rows[0]) return res.status(404).json({ error: "Report not found" });
    const report: any = reportRes.rows[0];

    if (report.status === 'final') return res.status(400).json({ error: "Report already finalized" });
    if (!report.findings || !report.impression) return res.status(400).json({ error: "Findings and impression are required" });

    if (report.is_critical && !report.critical_notification_completed) {
      return res.status(400).json({ error: "Critical finding notification must be completed before finalization" });
    }

    const startedAt = report.started_at ? new Date(report.started_at) : new Date();
    const tat = Math.round((Date.now() - startedAt.getTime()) / 60000);

    const result = await db.execute(sql`
      UPDATE radiology_reports SET
        status = 'final', finalized_at = NOW(), finalized_by = ${user?.id || null},
        tat_minutes = ${tat}, updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);

    await db.execute(sql`UPDATE radiology_orders SET status = 'reported', updated_at = NOW() WHERE id = ${report.order_id}`);

    const finalised = result.rows[0] as
      | { id: number; finalized_at: string | Date | null }
      | undefined;
    if (finalised) {
      const orderRes = await db.execute(sql`
        SELECT branch_id, patient_id, modality FROM radiology_orders WHERE id = ${report.order_id}
      `);
      const ord = (orderRes.rows[0] as
        | { branch_id: number | null; patient_id: number | null; modality: string | null }
        | undefined) ?? { branch_id: null, patient_id: null, modality: null };
      emitRadiologyResultFinalised({
        orgId: Number((req as any).user?.orgId ?? 0),
        report: {
          id: Number(finalised.id),
          order_id: report.order_id,
          patient_id: ord.patient_id,
          modality: ord.modality,
          branch_id: ord.branch_id,
          is_critical: report.is_critical,
          finalized_at: finalised.finalized_at,
        },
      });
    }

    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/reports/:id/amend", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radReportInScope(req, res, parseInt(String(id))))) return;
    const { reason, new_findings, new_impression, new_recommendations } = req.body;
    const user = (req as any).user;

    if (!reason) return res.status(400).json({ error: "Amendment reason is required" });

    const reportRes = await db.execute(sql`SELECT * FROM radiology_reports WHERE id = ${parseInt(String(id))}`);
    if (!reportRes.rows[0]) return res.status(404).json({ error: "Report not found" });
    const report: any = reportRes.rows[0];

    if (report.status !== 'final' && report.status !== 'amended') {
      return res.status(400).json({ error: "Only finalized reports can be amended" });
    }

    const countRes = await db.execute(sql`SELECT COUNT(*)::int as count FROM radiology_report_amendments WHERE report_id = ${parseInt(String(id))}`);
    const amendNum = (countRes.rows[0] as any).count + 1;

    await db.execute(sql`
      INSERT INTO radiology_report_amendments (report_id, order_id, amendment_number, amended_by, amended_by_name,
        reason, previous_findings, previous_impression, previous_recommendations,
        new_findings, new_impression, new_recommendations, finalized_at)
      VALUES (${parseInt(String(id))}, ${report.order_id}, ${amendNum}, ${user?.id || null}, ${user?.full_name || 'Unknown'},
        ${reason}, ${report.findings}, ${report.impression}, ${report.recommendations},
        ${new_findings || report.findings}, ${new_impression || report.impression},
        ${new_recommendations || report.recommendations}, NOW())
    `);

    const result = await db.execute(sql`
      UPDATE radiology_reports SET
        status = 'amended', version = version + 1,
        findings = ${new_findings || report.findings},
        impression = ${new_impression || report.impression},
        recommendations = ${new_recommendations || report.recommendations},
        updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);

    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/critical-notifications", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { report_id, order_id, patient_id, notification_type, target_name, target_phone, target_email, attempt_number, outcome, notes } = req.body;
    if (patient_id && !(await patientInScope(req, res, Number(patient_id)))) return;
    const user = (req as any).user;

    const result = await db.execute(sql`
      INSERT INTO radiology_critical_notifications (report_id, order_id, patient_id, notification_type,
        target_name, target_phone, target_email, attempt_number, attempted_by, outcome, notes)
      VALUES (${report_id}, ${order_id}, ${patient_id}, ${notification_type},
        ${target_name}, ${target_phone || null}, ${target_email || null},
        ${attempt_number || 1}, ${user?.id || null}, ${outcome}, ${notes || null})
      RETURNING *
    `);

    const allNotifs = await db.execute(sql`SELECT * FROM radiology_critical_notifications WHERE report_id = ${report_id}`);
    const hasPatientNotif = allNotifs.rows.some((n: any) => n.notification_type === 'patient_call');
    const hasDoctorNotif = allNotifs.rows.some((n: any) => n.notification_type === 'doctor_call');

    if (hasPatientNotif || hasDoctorNotif) {
      await db.execute(sql`UPDATE radiology_reports SET critical_notification_completed = true, updated_at = NOW() WHERE id = ${report_id}`);
    }

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/critical-notifications/:orderId", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { orderId } = req.params;
    if (!(await radOrderInScope(req, res, parseInt(String(orderId))))) return;
    const result = await db.execute(sql`SELECT * FROM radiology_critical_notifications WHERE order_id = ${parseInt(String(orderId))} ORDER BY attempted_at`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== STAGE 8: REPORT DELIVERY ====================

router.get("/radiology/deliveries", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, date, source } = req.query;
    let query = sql`
      SELECT d.*,
             r.status as report_status, r.is_critical, r.finalized_at,
             o.order_number, o.accession_number, o.investigation_name, o.modality, o.source,
             p.first_name, p.last_name, p.mrn, p.phone, p.email, p.gender,
             wr.walkin_number
      FROM radiology_report_deliveries d
      JOIN radiology_reports r ON r.id = d.report_id
      JOIN radiology_orders o ON o.id = d.order_id
      JOIN patients p ON p.id = d.patient_id
      LEFT JOIN walkin_registrations wr ON wr.id = d.walkin_registration_id
      WHERE 1=1
    `;
    const scopeDel = resolveRequestBranchScope(req);
    if (scopeDel !== null && scopeDel.length > 0) {
      const arr = sql`ARRAY[${sql.join(scopeDel.map(b => sql`${b}`), sql`, `)}]::int[]`;
      query = sql`${query} AND (o.branch_id = ANY(${arr}) OR p.registration_branch_id = ANY(${arr}))`;
    }
    if (date) query = sql`${query} AND DATE(d.created_at) = ${date}`;
    if (source) query = sql`${query} AND o.source = ${source}`;
    query = sql`${query} ORDER BY d.created_at DESC`;
    const result = await db.execute(query);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/deliveries/initialize", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { report_id } = req.body;
    if (!report_id) return res.status(400).json({ error: "report_id is required" });
    if (!(await radReportInScope(req, res, Number(report_id)))) return;
    const reportRes = await db.execute(sql`
      SELECT r.*, o.walkin_registration_id, o.source
      FROM radiology_reports r
      JOIN radiology_orders o ON o.id = r.order_id
      WHERE r.id = ${report_id}
    `);
    if (!reportRes.rows[0]) return res.status(404).json({ error: "Report not found" });
    const report: any = reportRes.rows[0];

    const existingRes = await db.execute(sql`SELECT id FROM radiology_report_deliveries WHERE report_id = ${report_id}`);
    if (existingRes.rows.length > 0) return res.json(existingRes.rows[0]);

    const portalToken = `RPT${Date.now()}${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    const result = await db.execute(sql`
      INSERT INTO radiology_report_deliveries (report_id, order_id, walkin_registration_id, patient_id,
        portal_link_url, portal_link_expires_at)
      VALUES (${report_id}, ${report.order_id}, ${report.walkin_registration_id || null}, ${report.patient_id},
        ${'/radiology/portal/' + portalToken}, ${expiresAt.toISOString()})
      RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/deliveries/:id", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radDeliveryInScope(req, res, parseInt(String(id))))) return;
    const result = await db.execute(sql`
      SELECT d.*,
             r.status as report_status, r.is_critical, r.finalized_at, r.findings, r.impression, r.recommendations,
             o.order_number, o.accession_number, o.investigation_name, o.modality, o.source, o.external_doctor_name,
             p.first_name, p.last_name, p.mrn, p.phone, p.email, p.gender, p.date_of_birth,
             wr.walkin_number, wr.registration_type
      FROM radiology_report_deliveries d
      JOIN radiology_reports r ON r.id = d.report_id
      JOIN radiology_orders o ON o.id = d.order_id
      JOIN patients p ON p.id = d.patient_id
      LEFT JOIN walkin_registrations wr ON wr.id = d.walkin_registration_id
      WHERE d.id = ${parseInt(String(id))}
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Delivery not found" });

    const accessLogs = await db.execute(sql`SELECT * FROM radiology_report_access_log WHERE delivery_id = ${parseInt(String(id))} ORDER BY accessed_at DESC`);
    return res.json({ ...result.rows[0], access_logs: accessLogs.rows });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch("/radiology/deliveries/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radDeliveryInScope(req, res, parseInt(String(id))))) return;
    const fields = req.body;
    const allowedFields = [
      'patient_whatsapp_sent','patient_whatsapp_sent_at','patient_sms_sent','patient_sms_sent_at',
      'patient_email_sent','patient_email_sent_at','patient_portal_link_sent',
      'doctor_email_sent','doctor_email_sent_at','doctor_whatsapp_sent','doctor_whatsapp_sent_at',
      'report_printed','printed_at','cd_burned','cd_burned_at'
    ];

    let updateSql = sql`UPDATE radiology_report_deliveries SET updated_at = NOW()`;
    for (const f of allowedFields) {
      if (fields[f] !== undefined) {
        updateSql = sql`${updateSql}, ${sql.raw(f)} = ${fields[f]}`;
      }
    }
    if (fields.report_printed) {
      updateSql = sql`${updateSql}, print_count = print_count + 1`;
    }
    updateSql = sql`${updateSql} WHERE id = ${parseInt(String(id))} RETURNING *`;
    const result = await db.execute(updateSql);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/deliveries/:id/counter-collect", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radDeliveryInScope(req, res, parseInt(String(id))))) return;
    const { collected_by_name, collected_by_relation, collector_id_verified } = req.body;

    const result = await db.execute(sql`
      UPDATE radiology_report_deliveries SET
        counter_collected = true, counter_collected_at = NOW(),
        collected_by_name = ${collected_by_name || null},
        collected_by_relation = ${collected_by_relation || null},
        collector_id_verified = ${collector_id_verified || false},
        updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);

    const del: any = result.rows[0];
    if (del) {
      await db.execute(sql`
        INSERT INTO radiology_report_access_log (patient_id, report_id, delivery_id, access_type, notes)
        VALUES (${del.patient_id}, ${del.report_id}, ${parseInt(String(id))}, 'counter',
          ${collected_by_name ? `Collected by ${collected_by_name} (${collected_by_relation || 'self'})` : 'Self collection'})
      `);
    }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/deliveries/:id/send", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radDeliveryInScope(req, res, parseInt(String(id))))) return;
    const { channel } = req.body;

    const delRes = await db.execute(sql`
      SELECT d.*, p.first_name, p.last_name, p.phone, p.email,
             o.investigation_name, o.external_doctor_name,
             wr.walkin_number
      FROM radiology_report_deliveries d
      JOIN patients p ON p.id = d.patient_id
      JOIN radiology_orders o ON o.id = d.order_id
      LEFT JOIN walkin_registrations wr ON wr.id = d.walkin_registration_id
      WHERE d.id = ${parseInt(String(id))}
    `);
    if (!delRes.rows[0]) return res.status(404).json({ error: "Delivery not found" });
    const del: any = delRes.rows[0];

    const now = new Date().toISOString();
    let updateField = "";
    let accessType = channel;

    switch (channel) {
      case "whatsapp":
        updateField = "patient_whatsapp_sent = true, patient_whatsapp_sent_at = NOW()";
        accessType = "whatsapp_link";
        break;
      case "sms":
        updateField = "patient_sms_sent = true, patient_sms_sent_at = NOW()";
        break;
      case "email":
        updateField = "patient_email_sent = true, patient_email_sent_at = NOW()";
        accessType = "email_link";
        break;
      case "doctor_email":
        updateField = "doctor_email_sent = true, doctor_email_sent_at = NOW()";
        accessType = "email_link";
        break;
      case "doctor_whatsapp":
        updateField = "doctor_whatsapp_sent = true, doctor_whatsapp_sent_at = NOW()";
        accessType = "whatsapp_link";
        break;
      case "portal":
        updateField = "patient_portal_link_sent = true";
        accessType = "portal";
        break;
      default:
        return res.status(400).json({ error: "Invalid channel" });
    }

    await db.execute(sql.raw(`UPDATE radiology_report_deliveries SET ${updateField}, updated_at = NOW() WHERE id = ${parseInt(String(id))}`));

    await db.execute(sql`
      INSERT INTO radiology_report_access_log (patient_id, report_id, delivery_id, access_type, notes)
      VALUES (${del.patient_id}, ${del.report_id}, ${parseInt(String(id))}, ${accessType},
        ${`${channel} sent to ${del.first_name} ${del.last_name}`})
    `);

    const updated = await db.execute(sql`SELECT * FROM radiology_report_deliveries WHERE id = ${parseInt(String(id))}`);
    return res.json({ ...updated.rows[0], message: `${channel} delivery logged successfully` });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/deliveries/:id/print", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radDeliveryInScope(req, res, parseInt(String(id))))) return;
    const { is_duplicate } = req.body;

    const result = await db.execute(sql`
      UPDATE radiology_report_deliveries SET
        report_printed = true, printed_at = NOW(), print_count = print_count + 1, updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);
    const del: any = result.rows[0];
    if (del) {
      await db.execute(sql`
        INSERT INTO radiology_report_access_log (patient_id, report_id, delivery_id, access_type, notes)
        VALUES (${del.patient_id}, ${del.report_id}, ${parseInt(String(id))}, 'print',
          ${is_duplicate ? 'DUPLICATE print' : 'Original print'})
      `);
    }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/deliveries/:id/burn-cd", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await radDeliveryInScope(req, res, parseInt(String(id))))) return;
    const result = await db.execute(sql`
      UPDATE radiology_report_deliveries SET cd_burned = true, cd_burned_at = NOW(), updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);
    const del: any = result.rows[0];
    if (del) {
      await db.execute(sql`
        INSERT INTO radiology_report_access_log (patient_id, report_id, delivery_id, access_type, notes)
        VALUES (${del.patient_id}, ${del.report_id}, ${parseInt(String(id))}, 'cd', 'CD/DVD burned')
      `);
    }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== STAGE 9: IPD-SPECIFIC WORKFLOWS ====================

router.get("/radiology/portable/requests", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, ward, priority } = req.query;
    const branchOrPat = (() => {
      const scope = resolveRequestBranchScope(req);
      if (scope === null) return sql`TRUE`;
      if (scope.length === 0) return sql`FALSE`;
      const arr = sql`ARRAY[${sql.join(scope.map(b => sql`${b}`), sql`, `)}]::int[]`;
      return sql`(o.branch_id = ANY(${arr}) OR p.registration_branch_id = ANY(${arr}))`;
    })();
    let query = sql`
      SELECT pr.*,
             o.order_number, o.accession_number, o.investigation_name as order_investigation, o.modality as order_modality,
             p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth
      FROM radiology_portable_requests pr
      JOIN radiology_orders o ON o.id = pr.order_id
      JOIN patients p ON p.id = pr.patient_id
      WHERE ${branchOrPat}
    `;
    if (status) query = sql`${query} AND pr.status = ${status}`;
    if (ward) query = sql`${query} AND pr.ward = ${ward}`;
    if (priority) query = sql`${query} AND pr.request_priority = ${priority}`;
    query = sql`${query} ORDER BY
      CASE pr.request_priority WHEN 'stat' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END,
      CASE pr.status WHEN 'requested' THEN 0 WHEN 'assigned' THEN 1 WHEN 'in_transit' THEN 2 WHEN 'at_bedside' THEN 3 WHEN 'imaging' THEN 4 ELSE 5 END,
      pr.requested_at ASC`;
    const result = await db.execute(query);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/portable/requests", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { order_id, ward, bed_number, room_number, request_priority, special_instructions } = req.body;
    const user = (req as any).user;

    if (!(await radOrderInScope(req, res, parseInt(order_id)))) return;
    const orderRes = await db.execute(sql`SELECT * FROM radiology_orders WHERE id = ${order_id}`);
    if (!orderRes.rows[0]) return res.status(404).json({ error: "Order not found" });
    const order: any = orderRes.rows[0];

    const result = await db.execute(sql`
      INSERT INTO radiology_portable_requests (order_id, patient_id, ward, bed_number, room_number,
        requested_by, requested_by_name, request_priority,
        investigation_name, modality, clinical_indication, special_instructions)
      VALUES (${order_id}, ${order.patient_id}, ${ward}, ${bed_number || null}, ${room_number || null},
        ${user?.id || null}, ${user?.full_name || 'Staff'}, ${request_priority || 'routine'},
        ${order.investigation_name}, ${order.modality}, ${order.clinical_indication || null}, ${special_instructions || null})
      RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch("/radiology/portable/requests/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, assigned_technologist_name, portable_equipment, transport_notes, completion_notes } = req.body;
    const user = (req as any).user;

    const reqRes = await db.execute(sql`SELECT * FROM radiology_portable_requests WHERE id = ${parseInt(String(id))}`);
    if (!reqRes.rows[0]) return res.status(404).json({ error: "Request not found" });
    if (!(await radOrderInScope(req, res, (reqRes.rows[0] as any).order_id))) return;

    let updateSql = sql`UPDATE radiology_portable_requests SET updated_at = NOW()`;
    if (status) {
      updateSql = sql`${updateSql}, status = ${status}`;
      if (status === 'assigned') updateSql = sql`${updateSql}, assigned_at = NOW(), assigned_technologist_id = ${user?.id || null}, assigned_technologist_name = ${assigned_technologist_name || user?.full_name || 'Technologist'}`;
      if (status === 'in_transit') updateSql = sql`${updateSql}, departed_at = NOW()`;
      if (status === 'at_bedside') updateSql = sql`${updateSql}, arrived_at = NOW()`;
      if (status === 'imaging') updateSql = sql`${updateSql}, imaging_started_at = NOW()`;
      if (status === 'completed') updateSql = sql`${updateSql}, completed_at = NOW(), returned_at = NOW()`;
    }
    if (portable_equipment) updateSql = sql`${updateSql}, portable_equipment = ${portable_equipment}`;
    if (transport_notes) updateSql = sql`${updateSql}, transport_notes = ${transport_notes}`;
    if (completion_notes) updateSql = sql`${updateSql}, completion_notes = ${completion_notes}`;
    updateSql = sql`${updateSql} WHERE id = ${parseInt(String(id))} RETURNING *`;

    const result = await db.execute(updateSql);
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/icu/standing-orders", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { ward, active_only } = req.query;
    const branchPat = (() => {
      const scope = resolveRequestBranchScope(req);
      if (scope === null) return sql`TRUE`;
      if (scope.length === 0) return sql`FALSE`;
      const arr = sql`ARRAY[${sql.join(scope.map(b => sql`${b}`), sql`, `)}]::int[]`;
      return sql`p.registration_branch_id = ANY(${arr})`;
    })();
    let query = sql`
      SELECT so.*,
             p.first_name, p.last_name, p.mrn, p.phone, p.gender, p.date_of_birth
      FROM radiology_icu_standing_orders so
      JOIN patients p ON p.id = so.patient_id
      WHERE ${branchPat}
    `;
    if (ward) query = sql`${query} AND so.ward = ${ward}`;
    if (active_only === "true") query = sql`${query} AND so.is_active = true`;
    query = sql`${query} ORDER BY so.next_due_at ASC NULLS LAST, so.created_at DESC`;
    const result = await db.execute(query);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/icu/standing-orders", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { patient_id, ward, bed_number, investigation_name, modality, frequency, custom_schedule, clinical_indication, start_date, end_date } = req.body;
    const user = (req as any).user;

    if (!patient_id || !investigation_name || !frequency || !start_date) {
      return res.status(400).json({ error: "Patient, investigation, frequency and start date are required" });
    }
    if (!(await patientInScope(req, res, parseInt(patient_id)))) return;

    let nextDue = new Date(start_date);
    if (frequency === 'daily') nextDue.setDate(nextDue.getDate());
    else if (frequency === 'alternate_day') nextDue.setDate(nextDue.getDate());
    else if (frequency === 'twice_daily') nextDue.setHours(nextDue.getHours());

    const result = await db.execute(sql`
      INSERT INTO radiology_icu_standing_orders (patient_id, ward, bed_number,
        investigation_name, modality, frequency, custom_schedule,
        ordered_by, ordered_by_name, clinical_indication,
        start_date, end_date, next_due_at)
      VALUES (${patient_id}, ${ward || null}, ${bed_number || null},
        ${investigation_name}, ${modality || null}, ${frequency}, ${custom_schedule || null},
        ${user?.id || null}, ${user?.full_name || 'Doctor'}, ${clinical_indication || null},
        ${start_date}, ${end_date || null}, ${nextDue.toISOString()})
      RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.patch("/radiology/icu/standing-orders/:id", requireAuth, requireRbac("radiology",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { is_active, end_date } = req.body;

    const soR = await db.execute(sql`SELECT patient_id FROM radiology_icu_standing_orders WHERE id = ${parseInt(String(id))}`);
    if (!soR.rows[0]) return res.status(404).json({ error: "Standing order not found" });
    if (!(await patientInScope(req, res, (soR.rows[0] as any).patient_id))) return;

    let updateSql = sql`UPDATE radiology_icu_standing_orders SET updated_at = NOW()`;
    if (is_active !== undefined) updateSql = sql`${updateSql}, is_active = ${is_active}`;
    if (end_date) updateSql = sql`${updateSql}, end_date = ${end_date}`;
    updateSql = sql`${updateSql} WHERE id = ${parseInt(String(id))} RETURNING *`;

    const result = await db.execute(updateSql);
    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/icu/standing-orders/:id/execute", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const soRes = await db.execute(sql`SELECT * FROM radiology_icu_standing_orders WHERE id = ${parseInt(String(id))}`);
    if (!soRes.rows[0]) return res.status(404).json({ error: "Standing order not found" });
    const so: any = soRes.rows[0];
    if (!(await patientInScope(req, res, so.patient_id))) return;

    if (!so.is_active) return res.status(400).json({ error: "Standing order is not active" });

    let nextDue = new Date();
    if (so.frequency === 'daily') nextDue.setDate(nextDue.getDate() + 1);
    else if (so.frequency === 'alternate_day') nextDue.setDate(nextDue.getDate() + 2);
    else if (so.frequency === 'weekly') nextDue.setDate(nextDue.getDate() + 7);
    else if (so.frequency === 'twice_daily') nextDue.setHours(nextDue.getHours() + 12);
    else nextDue.setDate(nextDue.getDate() + 1);

    const result = await db.execute(sql`
      UPDATE radiology_icu_standing_orders SET
        total_executed = total_executed + 1, last_executed_at = NOW(),
        next_due_at = ${nextDue.toISOString()}, updated_at = NOW()
      WHERE id = ${parseInt(String(id))} RETURNING *
    `);

    return res.json(result.rows[0]);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== BILLING GATE ====================

router.get("/radiology/billing/gate/check/:orderId", requireAuth, requireRbac("radiology",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { orderId } = req.params;
    if (!(await radOrderInScope(req, res, parseInt(String(orderId))))) return;
    const orderRes = await db.execute(sql`
      SELECT o.*, p.first_name, p.last_name FROM radiology_orders o
      LEFT JOIN patients p ON p.id = o.patient_id
      WHERE o.id = ${parseInt(String(orderId))}
    `);
    if (!orderRes.rows[0]) return res.status(404).json({ error: "Order not found" });
    const order: any = orderRes.rows[0];

    if (order.source === "ipd") {
      return res.json({ access_granted: true, reason: "IPD - auto-cleared", source: "ipd" });
    }
    if (order.is_emergency) {
      return res.json({ access_granted: true, reason: "Emergency - immediate access", source: "emergency" });
    }

    const billRes = await db.execute(sql`
      SELECT * FROM radiology_order_bills WHERE radiology_order_id = ${parseInt(String(orderId))} AND (payment_status = 'paid' OR payment_status = 'confirmed') LIMIT 1
    `);
    if (billRes.rows[0]) {
      return res.json({ access_granted: true, reason: "Payment confirmed", source: order.source, bill: billRes.rows[0] });
    }

    return res.json({ access_granted: false, reason: order.source === "walkin_external" || order.source === "walkin_self" ? "Please pay at radiology reception counter" : "Payment pending at billing counter", source: order.source });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/billing/walkin/collect-payment", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { order_id, patient_id, amount, payment_mode } = req.body;
    if (!(await radOrderInScope(req, res, parseInt(order_id)))) return;
    const payment_reference = req.body.payment_reference ?? null;
    const walkin_registration_id = req.body.walkin_registration_id ?? null;
    const notesVal = req.body.notes ?? null;
    const cashierId = (req as any).user?.id ?? null;
    const receiptNum = `RCT${Date.now()}${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

    const result = await db.execute(sql`
      INSERT INTO radiology_order_bills (bill_id, radiology_order_id, patient_id, walkin_registration_id, amount, payment_mode, payment_reference, payment_status, counter, receipt_number, cashier_id, notes, paid_at, investigations)
      VALUES (NULL, ${order_id}, ${patient_id}, ${walkin_registration_id}, ${amount}, ${payment_mode}, ${payment_reference}, 'paid', 'radiology_reception', ${receiptNum}, ${cashierId}, ${notesVal}, NOW(), '[]'::jsonb)
      RETURNING *
    `);

    await db.execute(sql`UPDATE radiology_orders SET status = 'scheduled' WHERE id = ${order_id} AND status = 'pending'`);

    res.json({ ...result.rows[0], receipt_number: receiptNum });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/billing/corporate/post-charge", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { corporate_account_id, amount, order_id, patient_id } = req.body;
    if (!(await radOrderInScope(req, res, parseInt(order_id)))) return;
    const employee_id = req.body.employee_id ?? null;
    const notesVal = req.body.notes ?? null;
    const userId = (req as any).user?.id ?? null;
    const receiptNum = `CORP${Date.now()}${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

    const result = await db.execute(sql`
      INSERT INTO radiology_order_bills (bill_id, radiology_order_id, patient_id, amount, payment_mode, payment_status, counter, receipt_number, cashier_id, corporate_account_id, employee_id, notes, paid_at, investigations)
      VALUES (NULL, ${order_id}, ${patient_id}, ${amount}, 'corporate', 'paid', 'radiology_reception', ${receiptNum}, ${userId}, ${corporate_account_id}, ${employee_id}, ${notesVal}, NOW(), '[]'::jsonb)
      RETURNING *
    `);

    await db.execute(sql`UPDATE radiology_orders SET status = 'scheduled' WHERE id = ${order_id} AND status = 'pending'`);

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/tpa/walkin/claim/create", requireAuth, requireRbac("radiology",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { order_id, tpa_id, patient_id } = req.body;
    if (!(await radOrderInScope(req, res, parseInt(order_id)))) return;
    const auth_number = req.body.auth_number ?? null;
    const amount = req.body.amount ?? 0;
    const notesVal = req.body.notes ?? null;
    const userId = (req as any).user?.id ?? null;
    const receiptNum = `TPA${Date.now()}${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

    const result = await db.execute(sql`
      INSERT INTO radiology_order_bills (bill_id, radiology_order_id, patient_id, amount, payment_mode, payment_status, counter, receipt_number, cashier_id, tpa_id, tpa_auth_number, notes, paid_at, investigations)
      VALUES (NULL, ${order_id}, ${patient_id}, ${amount}, 'tpa', 'pending_tpa', 'radiology_reception', ${receiptNum}, ${userId}, ${tpa_id}, ${auth_number}, ${notesVal}, NOW(), '[]'::jsonb)
      RETURNING *
    `);

    await db.execute(sql`UPDATE radiology_orders SET status = 'scheduled' WHERE id = ${order_id} AND status = 'pending'`);

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
