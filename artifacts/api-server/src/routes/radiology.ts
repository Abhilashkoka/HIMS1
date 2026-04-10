import { Router, Request, Response } from "express";
import { eq, desc, sql, and } from "drizzle-orm";
import { db, labReportsTable, patientsTable, doctorsTable } from "@workspace/db";
import { requireAuth } from "../middleware/auth";

const router = Router();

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

router.get("/radiology/tests", async (_req, res): Promise<void> => {
  res.json(radiologyTestCatalog);
});

router.get("/radiology/reports", async (req, res): Promise<void> => {
  const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
  const status = req.query.status as string | undefined;
  let conditions: any[] = [eq(labReportsTable.testCategory, "radiology")];
  if (patientId) conditions.push(eq(labReportsTable.patientId, patientId));
  if (status) conditions.push(eq(labReportsTable.status, status));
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

router.get("/radiology/config", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM radiology_config ORDER BY id LIMIT 1`);
    res.json(result.rows[0] || null);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/config", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.get("/radiology/investigations", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.post("/radiology/investigations", requireAuth, async (req: Request, res: Response): Promise<void> => {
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
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/radiology/investigations/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/radiology/modalities", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM radiology_modalities WHERE is_active = true ORDER BY modality_type, modality_name`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/modalities", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/radiology/modalities/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/radiology/report-templates", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM report_templates WHERE is_active = true ORDER BY modality, template_name`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/report-templates", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/radiology/report-templates/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/radiology/dose-reference-levels", requireAuth, async (_req: Request, res: Response): Promise<void> => {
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

router.post("/radiology/dose-reference-levels", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.get("/radiology/contrast-agents", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM contrast_agents WHERE is_active = true ORDER BY agent_name`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/contrast-agents", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/radiology/contrast-agents/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/radiology/mri-implants", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { search } = req.query;
    const searchFilter = search ? sql`AND (implant_name ILIKE ${'%' + String(search) + '%'} OR manufacturer ILIKE ${'%' + String(search) + '%'})` : sql``;
    const result = await db.execute(sql`SELECT * FROM mri_implant_database WHERE 1=1 ${searchFilter} ORDER BY implant_name LIMIT 100`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/mri-implants", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.get("/radiology/referral-sources", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.post("/radiology/referral-sources", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/radiology/referral-sources/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/radiology/corporate-accounts", requireAuth, async (_req: Request, res: Response): Promise<void> => {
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

router.post("/radiology/corporate-accounts", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/radiology/corporate-accounts/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/radiology/corporate-employees", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.post("/radiology/corporate-employees", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.get("/radiology/critical-findings", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM critical_findings_master WHERE is_active = true ORDER BY modality, finding_name`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/radiology/critical-findings", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/radiology/critical-findings/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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
router.get("/radiology/walkin/patient-search", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { q } = req.query;
    if (!q || String(q).length < 2) { res.json([]); return; }
    const search = `%${String(q)}%`;
    const result = await db.execute(sql`
      SELECT p.*, 
        wp.total_walkin_visits, wp.last_walkin_date, wp.preferred_report_delivery,
        (SELECT COUNT(*)::int FROM walkin_registrations wr WHERE wr.patient_id = p.id) as walkin_count
      FROM patients p
      LEFT JOIN walkin_patients wp ON wp.patient_id = p.id
      WHERE p.phone ILIKE ${search}
        OR (p.first_name || ' ' || p.last_name) ILIKE ${search}
        OR p.mrn ILIKE ${search}
        OR (p.aadhaar_number IS NOT NULL AND RIGHT(p.aadhaar_number, 4) = ${String(q)})
      ORDER BY p.created_at DESC LIMIT 20
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get walkin patient history
router.get("/radiology/walkin/patient-history/:patientId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const patientId = parseInt(req.params.patientId);
    if (isNaN(patientId)) { res.status(400).json({ error: "Invalid ID" }); return; }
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
router.post("/radiology/walkin/quick-register", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

    const result = await db.execute(sql`
      INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, email, address, allergies, medical_history, emergency_contact, emergency_phone)
      VALUES (${mrn}, ${first_name}, ${last_name}, ${dob}, ${gender}, ${phone}, ${email || null}, ${fullAddress || null}, ${allergies || null}, ${medical_history || null}, ${emergency_contact || null}, ${emergency_phone || null})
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
router.get("/radiology/walkin/registrations", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { status, date, registration_type } = req.query;
    let conditions = sql`1=1`;
    if (status && status !== "all") conditions = sql`${conditions} AND wr.status = ${String(status)}`;
    if (date) conditions = sql`${conditions} AND wr.registration_date = ${String(date)}`;
    if (registration_type && registration_type !== "all") conditions = sql`${conditions} AND wr.registration_type = ${String(registration_type)}`;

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
router.get("/radiology/walkin/registrations/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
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
router.post("/radiology/walkin/registrations", requireAuth, async (req: Request, res: Response): Promise<void> => {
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
router.post("/radiology/walkin/registrations/:id/approve", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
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
router.get("/radiology/walkin/available-investigations", requireAuth, async (req: Request, res: Response): Promise<void> => {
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
router.get("/radiology/walkin/pending-approvals", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT wr.*, p.first_name, p.last_name, p.phone, p.gender, p.date_of_birth, p.mrn
      FROM walkin_registrations wr
      LEFT JOIN patients p ON p.id = wr.patient_id
      WHERE wr.status = 'awaiting_approval'
      ORDER BY wr.created_at ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
