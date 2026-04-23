// SCOPE: org-wide — blood-bank tables (donors, units, requests) have no branch_id
// column and apply across the organization. Access is gated by RBAC only.
import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { paramId } from "../lib/query";

const router = Router();

// ─── BLOOD BANK CONFIG ─────────────────────────────────────────────────

router.get("/blood-bank/config", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM blood_bank_config ORDER BY id LIMIT 1`);
    res.json(result.rows[0] || null);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/config", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      blood_bank_name, dcgi_license_number, license_valid_upto,
      nhvp_enrollment_number, eraktkosh_facility_id, eraktkosh_api_key_encrypted,
      blood_bank_officer_id, quality_officer_id, medical_officer_id,
      address, phone, email,
      has_component_facility, has_apheresis, has_nat_testing,
      license_document_url
    } = req.body;

    const existing = await db.execute(sql`SELECT id FROM blood_bank_config LIMIT 1`);
    if (existing.rows.length > 0) {
      const id = (existing.rows[0] as any).id;
      await db.execute(sql`
        UPDATE blood_bank_config SET
          blood_bank_name = ${blood_bank_name || ''},
          dcgi_license_number = ${dcgi_license_number || null},
          license_valid_upto = ${license_valid_upto || null},
          nhvp_enrollment_number = ${nhvp_enrollment_number || null},
          eraktkosh_facility_id = ${eraktkosh_facility_id || null},
          eraktkosh_api_key_encrypted = ${eraktkosh_api_key_encrypted || null},
          blood_bank_officer_id = ${blood_bank_officer_id || null},
          quality_officer_id = ${quality_officer_id || null},
          medical_officer_id = ${medical_officer_id || null},
          address = ${address || null},
          phone = ${phone || null},
          email = ${email || null},
          has_component_facility = ${has_component_facility || false},
          has_apheresis = ${has_apheresis || false},
          has_nat_testing = ${has_nat_testing || false},
          license_document_url = ${license_document_url || null},
          updated_at = NOW()
        WHERE id = ${id}
      `);
      const updated = await db.execute(sql`SELECT * FROM blood_bank_config WHERE id = ${id}`);
      res.json(updated.rows[0]);
    } else {
      const result = await db.execute(sql`
        INSERT INTO blood_bank_config (
          blood_bank_name, dcgi_license_number, license_valid_upto,
          nhvp_enrollment_number, eraktkosh_facility_id, eraktkosh_api_key_encrypted,
          blood_bank_officer_id, quality_officer_id, medical_officer_id,
          address, phone, email,
          has_component_facility, has_apheresis, has_nat_testing,
          license_document_url
        ) VALUES (
          ${blood_bank_name || ''}, ${dcgi_license_number || null}, ${license_valid_upto || null},
          ${nhvp_enrollment_number || null}, ${eraktkosh_facility_id || null}, ${eraktkosh_api_key_encrypted || null},
          ${blood_bank_officer_id || null}, ${quality_officer_id || null}, ${medical_officer_id || null},
          ${address || null}, ${phone || null}, ${email || null},
          ${has_component_facility || false}, ${has_apheresis || false}, ${has_nat_testing || false},
          ${license_document_url || null}
        ) RETURNING *
      `);
      res.json(result.rows[0]);
    }
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── BLOOD COMPONENTS ──────────────────────────────────────────────────

router.get("/blood-bank/components", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM blood_components ORDER BY component_code`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/components", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { component_code, component_name, component_type, storage_temp_min_celsius, storage_temp_max_celsius, storage_equipment_type, shelf_life_days, volume_ml_min, volume_ml_max, requires_agitation, component_code_suffix } = req.body;
    if (!component_code || !component_name || !component_type) {
      res.status(400).json({ error: "component_code, component_name, component_type required" }); return;
    }
    const result = await db.execute(sql`
      INSERT INTO blood_components (component_code, component_name, component_type, storage_temp_min_celsius, storage_temp_max_celsius, storage_equipment_type, shelf_life_days, volume_ml_min, volume_ml_max, requires_agitation, component_code_suffix)
      VALUES (${component_code}, ${component_name}, ${component_type}, ${storage_temp_min_celsius || null}, ${storage_temp_max_celsius || null}, ${storage_equipment_type || 'refrigerator'}, ${shelf_life_days || 35}, ${volume_ml_min || null}, ${volume_ml_max || null}, ${requires_agitation || false}, ${component_code_suffix || null})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/components/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { component_name, storage_temp_min_celsius, storage_temp_max_celsius, storage_equipment_type, shelf_life_days, volume_ml_min, volume_ml_max, requires_agitation, component_code_suffix, is_active } = req.body;
    await db.execute(sql`
      UPDATE blood_components SET
        component_name = COALESCE(${component_name}, component_name),
        storage_temp_min_celsius = COALESCE(${storage_temp_min_celsius}, storage_temp_min_celsius),
        storage_temp_max_celsius = COALESCE(${storage_temp_max_celsius}, storage_temp_max_celsius),
        storage_equipment_type = COALESCE(${storage_equipment_type}, storage_equipment_type),
        shelf_life_days = COALESCE(${shelf_life_days}, shelf_life_days),
        volume_ml_min = COALESCE(${volume_ml_min}, volume_ml_min),
        volume_ml_max = COALESCE(${volume_ml_max}, volume_ml_max),
        requires_agitation = COALESCE(${requires_agitation}, requires_agitation),
        component_code_suffix = COALESCE(${component_code_suffix}, component_code_suffix),
        is_active = COALESCE(${is_active}, is_active)
      WHERE id = ${id}
    `);
    const result = await db.execute(sql`SELECT * FROM blood_components WHERE id = ${id}`);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── BLOOD GROUPS ──────────────────────────────────────────────────────

router.get("/blood-bank/blood-groups", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM blood_groups ORDER BY id`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/blood-groups/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { minimum_stock_alert, critical_stock_alert } = req.body;
    await db.execute(sql`
      UPDATE blood_groups SET
        minimum_stock_alert = COALESCE(${minimum_stock_alert}, minimum_stock_alert),
        critical_stock_alert = COALESCE(${critical_stock_alert}, critical_stock_alert)
      WHERE id = ${id}
    `);
    const result = await db.execute(sql`SELECT * FROM blood_groups WHERE id = ${id}`);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── TTI TESTS ─────────────────────────────────────────────────────────

router.get("/blood-bank/tti-tests", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM tti_tests ORDER BY is_mandatory DESC, test_code`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/tti-tests", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { test_code, test_name, test_type, is_mandatory, kit_name, manufacturer, lot_number, interpretation_reactive, interpretation_non_reactive, result_type } = req.body;
    if (!test_code || !test_name || !test_type) {
      res.status(400).json({ error: "test_code, test_name, test_type required" }); return;
    }
    const result = await db.execute(sql`
      INSERT INTO tti_tests (test_code, test_name, test_type, is_mandatory, kit_name, manufacturer, lot_number, interpretation_reactive, interpretation_non_reactive, result_type)
      VALUES (${test_code}, ${test_name}, ${test_type}, ${is_mandatory || false}, ${kit_name || null}, ${manufacturer || null}, ${lot_number || null}, ${interpretation_reactive || null}, ${interpretation_non_reactive || null}, ${result_type || 'reactive_non_reactive'})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/tti-tests/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { test_name, kit_name, manufacturer, lot_number, interpretation_reactive, interpretation_non_reactive, is_active } = req.body;
    await db.execute(sql`
      UPDATE tti_tests SET
        test_name = COALESCE(${test_name}, test_name),
        kit_name = COALESCE(${kit_name}, kit_name),
        manufacturer = COALESCE(${manufacturer}, manufacturer),
        lot_number = COALESCE(${lot_number}, lot_number),
        interpretation_reactive = COALESCE(${interpretation_reactive}, interpretation_reactive),
        interpretation_non_reactive = COALESCE(${interpretation_non_reactive}, interpretation_non_reactive),
        is_active = COALESCE(${is_active}, is_active),
        updated_at = NOW()
      WHERE id = ${id}
    `);
    const result = await db.execute(sql`SELECT * FROM tti_tests WHERE id = ${id}`);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── STORAGE EQUIPMENT ─────────────────────────────────────────────────

router.get("/blood-bank/storage-equipment", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT se.*, tc.monitoring_type, tc.manual_log_frequency_hours, tc.sensor_device_id, tc.alert_delay_minutes
      FROM bb_storage_equipment se
      LEFT JOIN temp_monitoring_config tc ON tc.equipment_id = se.id
      ORDER BY se.equipment_name
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/storage-equipment", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { equipment_name, equipment_type, location_description, temp_min_celsius, temp_max_celsius, capacity_units, last_calibration_date, calibration_due_date, amc_vendor, amc_valid_upto, monitoring_type, manual_log_frequency_hours, sensor_device_id, alert_delay_minutes } = req.body;
    if (!equipment_name || !equipment_type) {
      res.status(400).json({ error: "equipment_name and equipment_type required" }); return;
    }
    const codeResult = await db.execute(sql`SELECT COUNT(*)::int AS cnt FROM bb_storage_equipment`);
    const cnt = (codeResult.rows[0] as any).cnt + 1;
    const eqCode = "EQ" + String(cnt).padStart(4, "0");

    const result = await db.execute(sql`
      INSERT INTO bb_storage_equipment (equipment_code, equipment_name, equipment_type, location_description, temp_min_celsius, temp_max_celsius, capacity_units, last_calibration_date, calibration_due_date, amc_vendor, amc_valid_upto)
      VALUES (${eqCode}, ${equipment_name}, ${equipment_type}, ${location_description || null}, ${temp_min_celsius || null}, ${temp_max_celsius || null}, ${capacity_units || 0}, ${last_calibration_date || null}, ${calibration_due_date || null}, ${amc_vendor || null}, ${amc_valid_upto || null})
      RETURNING *
    `);
    const equipId = (result.rows[0] as any).id;

    await db.execute(sql`
      INSERT INTO temp_monitoring_config (equipment_id, monitoring_type, manual_log_frequency_hours, sensor_device_id, alert_delay_minutes)
      VALUES (${equipId}, ${monitoring_type || 'manual'}, ${manual_log_frequency_hours || 4}, ${sensor_device_id || null}, ${alert_delay_minutes || 30})
    `);

    const full = await db.execute(sql`
      SELECT se.*, tc.monitoring_type, tc.manual_log_frequency_hours, tc.sensor_device_id, tc.alert_delay_minutes
      FROM bb_storage_equipment se
      LEFT JOIN temp_monitoring_config tc ON tc.equipment_id = se.id
      WHERE se.id = ${equipId}
    `);
    res.json(full.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/storage-equipment/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { equipment_name, location_description, temp_min_celsius, temp_max_celsius, capacity_units, last_calibration_date, calibration_due_date, amc_vendor, amc_valid_upto, is_active } = req.body;
    await db.execute(sql`
      UPDATE bb_storage_equipment SET
        equipment_name = COALESCE(${equipment_name}, equipment_name),
        location_description = COALESCE(${location_description}, location_description),
        temp_min_celsius = COALESCE(${temp_min_celsius}, temp_min_celsius),
        temp_max_celsius = COALESCE(${temp_max_celsius}, temp_max_celsius),
        capacity_units = COALESCE(${capacity_units}, capacity_units),
        last_calibration_date = COALESCE(${last_calibration_date}, last_calibration_date),
        calibration_due_date = COALESCE(${calibration_due_date}, calibration_due_date),
        amc_vendor = COALESCE(${amc_vendor}, amc_vendor),
        amc_valid_upto = COALESCE(${amc_valid_upto}, amc_valid_upto),
        is_active = COALESCE(${is_active}, is_active),
        updated_at = NOW()
      WHERE id = ${id}
    `);
    const result = await db.execute(sql`
      SELECT se.*, tc.monitoring_type, tc.manual_log_frequency_hours, tc.sensor_device_id, tc.alert_delay_minutes
      FROM bb_storage_equipment se
      LEFT JOIN temp_monitoring_config tc ON tc.equipment_id = se.id
      WHERE se.id = ${id}
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DEFERRAL MASTER ───────────────────────────────────────────────────

router.get("/blood-bank/deferrals", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const search = req.query.search as string;
    let result;
    if (search) {
      const pattern = "%" + search + "%";
      result = await db.execute(sql`
        SELECT * FROM deferral_master
        WHERE deferral_reason ILIKE ${pattern} OR category ILIKE ${pattern} OR deferral_code ILIKE ${pattern}
        ORDER BY deferral_type, deferral_code
      `);
    } else {
      result = await db.execute(sql`SELECT * FROM deferral_master ORDER BY deferral_type, deferral_code`);
    }
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/deferrals", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { deferral_type, deferral_reason, category, deferral_period_days, applicable_gender, description, regulatory_reference } = req.body;
    if (!deferral_reason || !category) {
      res.status(400).json({ error: "deferral_reason and category required" }); return;
    }
    const cntResult = await db.execute(sql`SELECT COUNT(*)::int AS cnt FROM deferral_master`);
    const cnt = (cntResult.rows[0] as any).cnt + 1;
    const code = "DEF" + String(cnt).padStart(3, "0");

    const result = await db.execute(sql`
      INSERT INTO deferral_master (deferral_code, deferral_type, deferral_reason, category, deferral_period_days, applicable_gender, description, regulatory_reference)
      VALUES (${code}, ${deferral_type || 'temporary'}, ${deferral_reason}, ${category}, ${deferral_period_days || null}, ${applicable_gender || 'all'}, ${description || null}, ${regulatory_reference || null})
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/deferrals/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { deferral_reason, category, deferral_period_days, applicable_gender, description, regulatory_reference, is_active } = req.body;
    await db.execute(sql`
      UPDATE deferral_master SET
        deferral_reason = COALESCE(${deferral_reason}, deferral_reason),
        category = COALESCE(${category}, category),
        deferral_period_days = COALESCE(${deferral_period_days}, deferral_period_days),
        applicable_gender = COALESCE(${applicable_gender}, applicable_gender),
        description = COALESCE(${description}, description),
        regulatory_reference = COALESCE(${regulatory_reference}, regulatory_reference),
        is_active = COALESCE(${is_active}, is_active)
      WHERE id = ${id}
    `);
    const result = await db.execute(sql`SELECT * FROM deferral_master WHERE id = ${id}`);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── COMPATIBILITY MATRIX ──────────────────────────────────────────────

router.get("/blood-bank/compatibility-matrix", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const componentType = (req.query.component_type as string) || "PRBC";
    const result = await db.execute(sql`
      SELECT cm.*, 
        pg.full_label AS patient_group, 
        dg.full_label AS donor_group
      FROM compatibility_matrix cm
      JOIN blood_groups pg ON pg.id = cm.patient_blood_group_id
      JOIN blood_groups dg ON dg.id = cm.donor_component_blood_group_id
      WHERE cm.component_type = ${componentType}
      ORDER BY pg.id, dg.id
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── ALERTS (LICENSE EXPIRY, CALIBRATION DUE) ──────────────────────────

router.get("/blood-bank/alerts", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const alerts: any[] = [];

    const licenseResult = await db.execute(sql`
      SELECT blood_bank_name, dcgi_license_number, license_valid_upto
      FROM blood_bank_config
      WHERE license_valid_upto IS NOT NULL
      LIMIT 1
    `);
    if (licenseResult.rows.length > 0) {
      const config = licenseResult.rows[0] as any;
      if (config.license_valid_upto) {
        const daysUntil = Math.ceil((new Date(config.license_valid_upto).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
        if (daysUntil <= 90) {
          alerts.push({
            type: "license_expiry",
            severity: daysUntil <= 30 ? "critical" : daysUntil <= 60 ? "warning" : "info",
            message: "DCGI License " + config.dcgi_license_number + " expires in " + daysUntil + " days",
            days_remaining: daysUntil,
          });
        }
      }
    }

    const calibResult = await db.execute(sql`
      SELECT equipment_code, equipment_name, calibration_due_date
      FROM bb_storage_equipment
      WHERE is_active = true AND calibration_due_date IS NOT NULL
        AND calibration_due_date <= CURRENT_DATE + INTERVAL '30 days'
      ORDER BY calibration_due_date
    `);
    for (const eq of calibResult.rows as any[]) {
      const daysUntil = Math.ceil((new Date(eq.calibration_due_date).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
      alerts.push({
        type: "calibration_due",
        severity: daysUntil <= 0 ? "critical" : daysUntil <= 7 ? "warning" : "info",
        message: eq.equipment_name + " (" + eq.equipment_code + ") calibration " + (daysUntil <= 0 ? "OVERDUE" : "due in " + daysUntil + " days"),
        equipment_code: eq.equipment_code,
        days_remaining: daysUntil,
      });
    }

    res.json(alerts);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── STOCK SUMMARY (for dashboard) ─────────────────────────────────────

router.get("/blood-bank/stock-summary", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT bg.id, bg.full_label, bg.abo_group, bg.rh_factor,
        bg.minimum_stock_alert, bg.critical_stock_alert,
        0 AS available_units
      FROM blood_groups bg
      ORDER BY bg.id
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 2: DONOR MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════

// ─── DONOR REGISTRATION & LISTING ────────────────────────────────────

router.get("/blood-bank/donors", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { search, donor_type, donor_category, blood_group_id, status, page, limit: lim } = req.query;
    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(lim as string) || 20));
    const offset = (pageNum - 1) * pageSize;

    const whereClauses: SQL[] = [];
    if (search) {
      const term = `%${String(search)}%`;
      whereClauses.push(sql`(d.first_name ILIKE ${term} OR d.last_name ILIKE ${term} OR d.donor_id ILIKE ${term} OR d.phone ILIKE ${term})`);
    }
    if (donor_type && donor_type !== "all") {
      whereClauses.push(sql`d.donor_type = ${String(donor_type)}`);
    }
    if (donor_category && donor_category !== "all") {
      whereClauses.push(sql`d.donor_category = ${String(donor_category)}`);
    }
    if (blood_group_id && blood_group_id !== "all") {
      const bgId = parseInt(blood_group_id as string);
      if (!isNaN(bgId)) whereClauses.push(sql`d.blood_group_id = ${bgId}`);
    }
    if (status === "active") whereClauses.push(sql`d.is_active = true`);
    if (status === "inactive") whereClauses.push(sql`d.is_active = false`);
    if (status === "deferred") {
      whereClauses.push(sql`EXISTS (SELECT 1 FROM bb_donor_deferrals dd WHERE dd.donor_id = d.id AND dd.is_active = true)`);
    }

    const whereSQL = whereClauses.length > 0
      ? sql`WHERE ${sql.join(whereClauses, sql` AND `)}`
      : sql``;

    const countResult = await db.execute(sql`
      SELECT COUNT(*) AS total FROM bb_donors d ${whereSQL}
    `);
    const total = parseInt((countResult.rows[0] as any).total);

    const result = await db.execute(sql`
      SELECT d.*, bg.full_label AS blood_group_label
      FROM bb_donors d
      LEFT JOIN blood_groups bg ON bg.id = d.blood_group_id
      ${whereSQL}
      ORDER BY d.created_at DESC
      LIMIT ${pageSize} OFFSET ${offset}
    `);

    res.json({ donors: result.rows, total, page: pageNum, pageSize });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/donors/next-id", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors`);
    const count = parseInt((result.rows[0] as any).cnt) + 1;
    const nextId = "DON-" + String(count).padStart(6, "0");
    res.json({ donor_id: nextId });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/donors/stats", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const total = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors WHERE is_active = true`);
    const deferred = await db.execute(sql`SELECT COUNT(DISTINCT donor_id) AS cnt FROM bb_donor_deferrals WHERE is_active = true`);
    const thisMonth = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors WHERE created_at >= date_trunc('month', CURRENT_DATE)`);
    const byType = await db.execute(sql`SELECT donor_type, COUNT(*) AS cnt FROM bb_donors WHERE is_active = true GROUP BY donor_type`);
    const byCategory = await db.execute(sql`SELECT donor_category, COUNT(*) AS cnt FROM bb_donors WHERE is_active = true GROUP BY donor_category`);
    const eligible = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors WHERE is_active = true AND (next_eligible_date IS NULL OR next_eligible_date <= CURRENT_DATE)`);

    res.json({
      total_active: parseInt((total.rows[0] as any).cnt),
      total_deferred: parseInt((deferred.rows[0] as any).cnt),
      registered_this_month: parseInt((thisMonth.rows[0] as any).cnt),
      eligible_now: parseInt((eligible.rows[0] as any).cnt),
      by_type: byType.rows,
      by_category: byCategory.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/donors/:id", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid donor ID" }); return; }

    const result = await db.execute(sql`
      SELECT d.*, bg.full_label AS blood_group_label
      FROM bb_donors d
      LEFT JOIN blood_groups bg ON bg.id = d.blood_group_id
      WHERE d.id = ${id}
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Donor not found" }); return; }

    const screenings = await db.execute(sql`
      SELECT s.*, dm.deferral_reason AS deferral_reason_text
      FROM bb_donor_screenings s
      LEFT JOIN deferral_master dm ON dm.id = s.deferral_reason_id
      WHERE s.donor_id = ${id}
      ORDER BY s.screening_date DESC
      LIMIT 10
    `);

    const deferrals = await db.execute(sql`
      SELECT dd.*, dm.deferral_reason AS deferral_reason_text
      FROM bb_donor_deferrals dd
      LEFT JOIN deferral_master dm ON dm.id = dd.deferral_reason_id
      WHERE dd.donor_id = ${id}
      ORDER BY dd.created_at DESC
    `);

    const appointments = await db.execute(sql`
      SELECT * FROM bb_donor_appointments
      WHERE donor_id = ${id}
      ORDER BY appointment_date DESC
      LIMIT 10
    `);

    res.json({
      ...(result.rows[0] as any),
      screenings: screenings.rows,
      deferrals: deferrals.rows,
      appointments: appointments.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/donors", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      first_name, last_name, date_of_birth, gender, blood_group_id,
      phone, alt_phone, email, address_line1, address_line2, city, state, pincode,
      id_type, id_number, donor_type, weight_kg, height_cm,
      linked_patient_mrn
    } = req.body;

    if (!first_name || !last_name || !date_of_birth || !gender || !phone) {
      res.status(400).json({ error: "first_name, last_name, date_of_birth, gender, and phone are required" });
      return;
    }

    const validGenders = ["male", "female", "other"];
    if (!validGenders.includes(gender)) {
      res.status(400).json({ error: "gender must be male, female, or other" });
      return;
    }

    const dob = new Date(date_of_birth);
    const age = (Date.now() - dob.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
    if (age < 18 || age > 65) {
      res.status(400).json({ error: "Donor must be between 18 and 65 years old" });
      return;
    }

    const countResult = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors`);
    const nextNum = parseInt((countResult.rows[0] as any).cnt) + 1;
    const donorId = "DON-" + String(nextNum).padStart(6, "0");

    const validDonorTypes = ["voluntary", "replacement", "autologous", "directed", "apheresis"];
    const finalDonorType = validDonorTypes.includes(donor_type) ? donor_type : "voluntary";

    const result = await db.execute(sql`
      INSERT INTO bb_donors (
        donor_id, first_name, last_name, date_of_birth, gender, blood_group_id,
        phone, alt_phone, email, address_line1, address_line2, city, state, pincode,
        id_type, id_number, donor_type, weight_kg, height_cm,
        linked_patient_mrn, registered_by
      ) VALUES (
        ${donorId}, ${first_name}, ${last_name}, ${date_of_birth}, ${gender}, ${blood_group_id || null},
        ${phone}, ${alt_phone || null}, ${email || null}, ${address_line1 || null}, ${address_line2 || null},
        ${city || null}, ${state || null}, ${pincode || null},
        ${id_type || null}, ${id_number || null}, ${finalDonorType},
        ${weight_kg || null}, ${height_cm || null},
        ${linked_patient_mrn || null}, ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    if (err.message && err.message.includes("duplicate")) {
      res.status(409).json({ error: "Donor with this information already exists" });
    } else {
      res.status(500).json({ error: err.message });
    }
  }
});

router.put("/blood-bank/donors/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid donor ID" }); return; }

    const {
      first_name, last_name, date_of_birth, gender, blood_group_id,
      phone, alt_phone, email, address_line1, address_line2, city, state, pincode,
      id_type, id_number, donor_type, donor_category, weight_kg, height_cm,
      linked_patient_mrn, is_active
    } = req.body;

    const result = await db.execute(sql`
      UPDATE bb_donors SET
        first_name = COALESCE(${first_name || null}, first_name),
        last_name = COALESCE(${last_name || null}, last_name),
        date_of_birth = COALESCE(${date_of_birth || null}, date_of_birth),
        gender = COALESCE(${gender || null}, gender),
        blood_group_id = COALESCE(${blood_group_id || null}, blood_group_id),
        phone = COALESCE(${phone || null}, phone),
        alt_phone = ${alt_phone !== undefined ? alt_phone : null},
        email = ${email !== undefined ? email : null},
        address_line1 = ${address_line1 !== undefined ? address_line1 : null},
        address_line2 = ${address_line2 !== undefined ? address_line2 : null},
        city = ${city !== undefined ? city : null},
        state = ${state !== undefined ? state : null},
        pincode = ${pincode !== undefined ? pincode : null},
        id_type = ${id_type !== undefined ? id_type : null},
        id_number = ${id_number !== undefined ? id_number : null},
        donor_type = COALESCE(${donor_type || null}, donor_type),
        donor_category = COALESCE(${donor_category || null}, donor_category),
        weight_kg = ${weight_kg !== undefined ? weight_kg : null},
        height_cm = ${height_cm !== undefined ? height_cm : null},
        linked_patient_mrn = ${linked_patient_mrn !== undefined ? linked_patient_mrn : null},
        is_active = COALESCE(${is_active !== undefined ? is_active : null}, is_active),
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);

    if (result.rows.length === 0) { res.status(404).json({ error: "Donor not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DONOR SCREENING ─────────────────────────────────────────────────

router.post("/blood-bank/donors/:id/screening", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const donorId = (paramId(req.params.id) ?? NaN);
    if (isNaN(donorId)) { res.status(400).json({ error: "Invalid donor ID" }); return; }

    const donor = await db.execute(sql`SELECT id, is_active FROM bb_donors WHERE id = ${donorId}`);
    if (donor.rows.length === 0) { res.status(404).json({ error: "Donor not found" }); return; }
    if (!(donor.rows[0] as any).is_active) { res.status(409).json({ error: "Donor is inactive and cannot be screened" }); return; }

    const activeDeferral = await db.execute(sql`
      SELECT dd.*, dm.deferral_reason AS deferral_reason_text
      FROM bb_donor_deferrals dd
      LEFT JOIN deferral_master dm ON dm.id = dd.deferral_reason_id
      WHERE dd.donor_id = ${donorId} AND dd.is_active = true
        AND (dd.end_date IS NULL OR dd.end_date > CURRENT_DATE)
      LIMIT 1
    `);
    if (activeDeferral.rows.length > 0) {
      const def = activeDeferral.rows[0] as any;
      res.status(409).json({
        error: "Donor has active deferral: " + (def.deferral_reason_text || def.custom_reason || "Unknown reason"),
        deferral: def,
      });
      return;
    }

    const {
      weight_kg, hemoglobin_gm_dl, bp_systolic, bp_diastolic, pulse_rate,
      temperature_celsius, questionnaire_responses, physical_exam_notes,
      vein_assessment, screening_result, deferral_reason_id, deferral_custom_reason,
      deferral_end_date, consent_given
    } = req.body;

    const validResults = ["pending", "fit", "temporarily_deferred", "permanently_deferred", "medically_unfit"];
    const finalResult = validResults.includes(screening_result) ? screening_result : "pending";

    const result = await db.execute(sql`
      INSERT INTO bb_donor_screenings (
        donor_id, weight_kg, hemoglobin_gm_dl, bp_systolic, bp_diastolic,
        pulse_rate, temperature_celsius, questionnaire_responses, physical_exam_notes,
        vein_assessment, screening_result, deferral_reason_id, deferral_custom_reason,
        deferral_end_date, consent_given, consent_timestamp,
        screened_by, medical_officer_id
      ) VALUES (
        ${donorId}, ${weight_kg || null}, ${hemoglobin_gm_dl || null},
        ${bp_systolic || null}, ${bp_diastolic || null}, ${pulse_rate || null},
        ${temperature_celsius || null}, ${JSON.stringify(questionnaire_responses || {})}::jsonb,
        ${physical_exam_notes || null}, ${vein_assessment || null},
        ${finalResult}, ${deferral_reason_id || null}, ${deferral_custom_reason || null},
        ${deferral_end_date || null}, ${consent_given || false},
        ${consent_given ? new Date().toISOString() : null},
        ${(req as any).user?.id || null}, ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    const screeningId = (result.rows[0] as any).id;

    if (finalResult === "temporarily_deferred" || finalResult === "permanently_deferred") {
      const defType = finalResult === "permanently_deferred" ? "permanent" : "temporary";
      await db.execute(sql`
        INSERT INTO bb_donor_deferrals (
          donor_id, screening_id, deferral_type, deferral_reason_id,
          custom_reason, end_date, created_by
        ) VALUES (
          ${donorId}, ${screeningId}, ${defType}, ${deferral_reason_id || null},
          ${deferral_custom_reason || null}, ${deferral_end_date || null},
          ${(req as any).user?.id || null}
        )
      `);

      if (defType === "temporary" && deferral_end_date) {
        await db.execute(sql`
          UPDATE bb_donors SET next_eligible_date = ${deferral_end_date}, updated_at = NOW()
          WHERE id = ${donorId}
        `);
      }
    }

    if (weight_kg || hemoglobin_gm_dl || bp_systolic) {
      await db.execute(sql`
        UPDATE bb_donors SET
          weight_kg = COALESCE(${weight_kg || null}, weight_kg),
          hemoglobin_gm_dl = COALESCE(${hemoglobin_gm_dl || null}, hemoglobin_gm_dl),
          blood_pressure_systolic = COALESCE(${bp_systolic || null}, blood_pressure_systolic),
          blood_pressure_diastolic = COALESCE(${bp_diastolic || null}, blood_pressure_diastolic),
          pulse_rate = COALESCE(${pulse_rate || null}, pulse_rate),
          temperature_celsius = COALESCE(${temperature_celsius || null}, temperature_celsius),
          updated_at = NOW()
        WHERE id = ${donorId}
      `);
    }

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/donors/:id/screenings", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const donorId = (paramId(req.params.id) ?? NaN);
    if (isNaN(donorId)) { res.status(400).json({ error: "Invalid donor ID" }); return; }

    const result = await db.execute(sql`
      SELECT s.*, dm.deferral_reason AS deferral_reason_text
      FROM bb_donor_screenings s
      LEFT JOIN deferral_master dm ON dm.id = s.deferral_reason_id
      WHERE s.donor_id = ${donorId}
      ORDER BY s.screening_date DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DONOR DEFERRALS ──────────────────────────────────────────────────

router.get("/blood-bank/donor-deferrals/active", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT dd.*, d.donor_id AS donor_code, d.first_name, d.last_name,
        dm.deferral_reason AS deferral_reason_text, dm.deferral_type AS master_deferral_type
      FROM bb_donor_deferrals dd
      JOIN bb_donors d ON d.id = dd.donor_id
      LEFT JOIN deferral_master dm ON dm.id = dd.deferral_reason_id
      WHERE dd.is_active = true
      ORDER BY dd.created_at DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/donor-deferrals/:id/reinstate", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid deferral ID" }); return; }

    const result = await db.execute(sql`
      UPDATE bb_donor_deferrals SET
        is_active = false,
        reinstated_date = CURRENT_DATE,
        reinstated_by = ${(req as any).user?.id || null},
        notes = COALESCE(notes || E'\n', '') || ${req.body.notes || "Reinstated"}
      WHERE id = ${id}
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Deferral not found" }); return; }

    const deferral = result.rows[0] as any;
    const remaining = await db.execute(sql`
      SELECT COUNT(*) AS cnt FROM bb_donor_deferrals
      WHERE donor_id = ${deferral.donor_id} AND is_active = true AND id != ${id}
    `);
    if (parseInt((remaining.rows[0] as any).cnt) === 0) {
      await db.execute(sql`
        UPDATE bb_donors SET next_eligible_date = CURRENT_DATE, updated_at = NOW()
        WHERE id = ${deferral.donor_id}
      `);
    }

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DONATION CAMPS ───────────────────────────────────────────────────

router.get("/blood-bank/camps", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status } = req.query;
    const statusFilter = status && status !== "all" ? String(status) : null;
    const result = await db.execute(
      statusFilter
        ? sql`SELECT * FROM bb_donation_camps WHERE status = ${statusFilter} ORDER BY camp_date DESC`
        : sql`SELECT * FROM bb_donation_camps ORDER BY camp_date DESC`
    );
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/camps", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      camp_name, organizer, venue, city, camp_date,
      start_time, end_time, target_units,
      coordinator_name, coordinator_phone, notes
    } = req.body;

    if (!camp_name || !camp_date) {
      res.status(400).json({ error: "camp_name and camp_date are required" });
      return;
    }

    const countResult = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donation_camps`);
    const nextNum = parseInt((countResult.rows[0] as any).cnt) + 1;
    const campCode = "CAMP-" + String(nextNum).padStart(4, "0");

    const result = await db.execute(sql`
      INSERT INTO bb_donation_camps (
        camp_code, camp_name, organizer, venue, city, camp_date,
        start_time, end_time, target_units,
        coordinator_name, coordinator_phone, notes, created_by
      ) VALUES (
        ${campCode}, ${camp_name}, ${organizer || null}, ${venue || null},
        ${city || null}, ${camp_date}, ${start_time || null}, ${end_time || null},
        ${target_units || 0}, ${coordinator_name || null}, ${coordinator_phone || null},
        ${notes || null}, ${(req as any).user?.id || null}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/camps/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid camp ID" }); return; }

    const {
      camp_name, organizer, venue, city, camp_date,
      start_time, end_time, target_units, collected_units,
      registered_donors, status, coordinator_name, coordinator_phone, notes
    } = req.body;

    const result = await db.execute(sql`
      UPDATE bb_donation_camps SET
        camp_name = COALESCE(${camp_name || null}, camp_name),
        organizer = ${organizer !== undefined ? organizer : null},
        venue = ${venue !== undefined ? venue : null},
        city = ${city !== undefined ? city : null},
        camp_date = COALESCE(${camp_date || null}, camp_date),
        start_time = ${start_time !== undefined ? start_time : null},
        end_time = ${end_time !== undefined ? end_time : null},
        target_units = COALESCE(${target_units !== undefined ? target_units : null}, target_units),
        collected_units = COALESCE(${collected_units !== undefined ? collected_units : null}, collected_units),
        registered_donors = COALESCE(${registered_donors !== undefined ? registered_donors : null}, registered_donors),
        status = COALESCE(${status || null}, status),
        coordinator_name = ${coordinator_name !== undefined ? coordinator_name : null},
        coordinator_phone = ${coordinator_phone !== undefined ? coordinator_phone : null},
        notes = ${notes !== undefined ? notes : null},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);

    if (result.rows.length === 0) { res.status(404).json({ error: "Camp not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DONOR APPOINTMENTS ───────────────────────────────────────────────

router.get("/blood-bank/appointments", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { date, status } = req.query;
    const dateCondition = date ? sql` AND a.appointment_date = ${String(date)}` : sql``;
    const statusCondition = (status && status !== "all") ? sql` AND a.status = ${String(status)}` : sql``;

    const result = await db.execute(sql`
      SELECT a.*, d.donor_id AS donor_code, d.first_name, d.last_name, bg.full_label AS blood_group_label
      FROM bb_donor_appointments a
      LEFT JOIN bb_donors d ON d.id = a.donor_id
      LEFT JOIN blood_groups bg ON bg.id = d.blood_group_id
      WHERE 1=1 ${dateCondition} ${statusCondition}
      ORDER BY a.appointment_date DESC, a.appointment_time
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/appointments", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      donor_id, walk_in_name, walk_in_phone,
      appointment_date, appointment_time, appointment_type, camp_id, notes
    } = req.body;

    if (!appointment_date) {
      res.status(400).json({ error: "appointment_date is required" });
      return;
    }
    if (!donor_id && !walk_in_name) {
      res.status(400).json({ error: "Either donor_id or walk_in_name is required" });
      return;
    }

    const validTypes = ["walk_in", "scheduled", "camp", "recall"];
    const finalType = validTypes.includes(appointment_type) ? appointment_type : "walk_in";

    const result = await db.execute(sql`
      INSERT INTO bb_donor_appointments (
        donor_id, walk_in_name, walk_in_phone,
        appointment_date, appointment_time, appointment_type, camp_id, notes
      ) VALUES (
        ${donor_id || null}, ${walk_in_name || null}, ${walk_in_phone || null},
        ${appointment_date}, ${appointment_time || null}, ${finalType},
        ${camp_id || null}, ${notes || null}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/appointments/:id/status", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid appointment ID" }); return; }

    const { status } = req.body;
    const validStatuses = ["scheduled", "checked_in", "screening", "donating", "completed", "no_show", "cancelled"];
    if (!validStatuses.includes(status)) {
      res.status(400).json({ error: "Invalid status. Must be one of: " + validStatuses.join(", ") });
      return;
    }

    const result = await db.execute(sql`
      UPDATE bb_donor_appointments SET status = ${status}, updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Appointment not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DONOR ELIGIBILITY CHECK ──────────────────────────────────────────

router.get("/blood-bank/donors/:id/eligibility", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const donorId = (paramId(req.params.id) ?? NaN);
    if (isNaN(donorId)) { res.status(400).json({ error: "Invalid donor ID" }); return; }

    const donor = await db.execute(sql`SELECT * FROM bb_donors WHERE id = ${donorId}`);
    if (donor.rows.length === 0) { res.status(404).json({ error: "Donor not found" }); return; }

    const d = donor.rows[0] as any;
    const issues: string[] = [];
    let eligible = true;

    if (!d.is_active) { issues.push("Donor is inactive"); eligible = false; }

    const dob = new Date(d.date_of_birth);
    const age = (Date.now() - dob.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
    if (age < 18) { issues.push("Under 18 years old"); eligible = false; }
    if (age > 65) { issues.push("Over 65 years old"); eligible = false; }

    if (d.weight_kg && d.weight_kg < 45) { issues.push("Weight below 45 kg"); eligible = false; }
    if (d.hemoglobin_gm_dl && d.hemoglobin_gm_dl < 12.5) { issues.push("Hemoglobin below 12.5 g/dL"); eligible = false; }

    if (d.next_eligible_date && new Date(d.next_eligible_date) > new Date()) {
      issues.push("Not eligible until " + d.next_eligible_date);
      eligible = false;
    }

    const activeDeferral = await db.execute(sql`
      SELECT dd.*, dm.deferral_reason AS deferral_reason_text
      FROM bb_donor_deferrals dd
      LEFT JOIN deferral_master dm ON dm.id = dd.deferral_reason_id
      WHERE dd.donor_id = ${donorId} AND dd.is_active = true
        AND (dd.end_date IS NULL OR dd.end_date > CURRENT_DATE)
      LIMIT 1
    `);
    if (activeDeferral.rows.length > 0) {
      const def = activeDeferral.rows[0] as any;
      issues.push("Active deferral: " + (def.deferral_reason_text || def.custom_reason || "Unknown"));
      eligible = false;
    }

    if (d.last_donation_date) {
      const daysSince = Math.floor((Date.now() - new Date(d.last_donation_date).getTime()) / (1000 * 60 * 60 * 24));
      if (daysSince < 90) {
        issues.push("Last donation was " + daysSince + " days ago (minimum 90 days)");
        eligible = false;
      }
    }

    res.json({
      eligible,
      issues,
      donor_id: d.donor_id,
      name: d.first_name + " " + d.last_name,
      last_donation_date: d.last_donation_date,
      next_eligible_date: d.next_eligible_date,
      total_donations: d.total_donations,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 3: COLLECTION & DONATION RECORDING
// ═══════════════════════════════════════════════════════════════════════

// ─── DONATIONS LISTING ────────────────────────────────────────────────

router.get("/blood-bank/donations", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status, date_from, date_to, donor_id, camp_id, page, limit: lim } = req.query;
    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(lim as string) || 20));
    const offset = (pageNum - 1) * pageSize;

    const conditions: SQL[] = [];
    if (status && status !== "all") conditions.push(sql`dn.status = ${String(status)}`);
    if (date_from) conditions.push(sql`dn.donation_date >= ${String(date_from)}`);
    if (date_to) conditions.push(sql`dn.donation_date <= ${String(date_to) + "T23:59:59"}`);
    if (donor_id) { const id = parseInt(donor_id as string); if (!isNaN(id)) conditions.push(sql`dn.donor_id = ${id}`); }
    if (camp_id) { const id = parseInt(camp_id as string); if (!isNaN(id)) conditions.push(sql`dn.camp_id = ${id}`); }

    const whereClause = conditions.length > 0
      ? sql`WHERE ${sql.join(conditions, sql` AND `)}`
      : sql``;

    const countResult = await db.execute(sql`
      SELECT COUNT(*) AS total FROM bb_donations dn ${whereClause}
    `);
    const total = parseInt((countResult.rows[0] as any).total);

    const result = await db.execute(sql`
      SELECT dn.*, d.donor_id AS donor_code, d.first_name, d.last_name,
      bg.full_label AS blood_group_label, c.camp_name
      FROM bb_donations dn
      JOIN bb_donors d ON d.id = dn.donor_id
      LEFT JOIN blood_groups bg ON bg.id = d.blood_group_id
      LEFT JOIN bb_donation_camps c ON c.id = dn.camp_id
      ${whereClause} ORDER BY dn.donation_date DESC LIMIT ${pageSize} OFFSET ${offset}
    `);

    res.json({ donations: result.rows, total, page: pageNum, pageSize });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/donations/stats", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const today = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donations WHERE donation_date::date = CURRENT_DATE`);
    const thisMonth = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donations WHERE donation_date >= date_trunc('month', CURRENT_DATE)`);
    const completed = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donations WHERE status = 'completed'`);
    const aborted = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donations WHERE status = 'aborted'`);
    const reactions = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donations WHERE adverse_reaction = true`);
    const avgVolume = await db.execute(sql`SELECT COALESCE(AVG(volume_collected_ml), 0) AS avg FROM bb_donations WHERE status = 'completed'`);

    res.json({
      today: parseInt((today.rows[0] as any).cnt),
      this_month: parseInt((thisMonth.rows[0] as any).cnt),
      completed: parseInt((completed.rows[0] as any).cnt),
      aborted: parseInt((aborted.rows[0] as any).cnt),
      adverse_reactions: parseInt((reactions.rows[0] as any).cnt),
      avg_volume_ml: Math.round(parseFloat((avgVolume.rows[0] as any).avg)),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/donations/:id", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid donation ID" }); return; }

    const result = await db.execute(sql`
      SELECT dn.*, d.donor_id AS donor_code, d.first_name, d.last_name,
        bg.full_label AS blood_group_label, c.camp_name
      FROM bb_donations dn
      JOIN bb_donors d ON d.id = dn.donor_id
      LEFT JOIN blood_groups bg ON bg.id = d.blood_group_id
      LEFT JOIN bb_donation_camps c ON c.id = dn.camp_id
      WHERE dn.id = ${id}
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Donation not found" }); return; }

    const bags = await db.execute(sql`
      SELECT b.*, bc.component_name, bg.full_label AS blood_group_label
      FROM bb_blood_bags b
      LEFT JOIN blood_components bc ON bc.id = b.component_id
      LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
      WHERE b.donation_id = ${id}
      ORDER BY b.bag_type
    `);

    const reactions = await db.execute(sql`
      SELECT * FROM bb_adverse_reactions WHERE donation_id = ${id} ORDER BY reaction_time
    `);

    const postTracking = await db.execute(sql`
      SELECT * FROM bb_post_donation_tracking WHERE donation_id = ${id} LIMIT 1
    `);

    res.json({
      ...(result.rows[0] as any),
      bags: bags.rows,
      reactions: reactions.rows,
      post_donation: postTracking.rows[0] || null,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── START DONATION ───────────────────────────────────────────────────

router.post("/blood-bank/donations", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      donor_id, screening_id, camp_id, donation_type,
      bag_type, bag_manufacturer, bag_lot_number, bag_expiry_date, primary_bag_id,
      arm_used, needle_gauge, volume_collected_ml,
      pre_donation_bp_systolic, pre_donation_bp_diastolic,
      pre_donation_pulse, pre_donation_temp, pre_donation_hb,
      collection_site
    } = req.body;

    if (!donor_id) { res.status(400).json({ error: "donor_id is required" }); return; }
    if (!primary_bag_id) { res.status(400).json({ error: "primary_bag_id is required" }); return; }

    const donorCheck = await db.execute(sql`SELECT id, is_active, blood_group_id FROM bb_donors WHERE id = ${donor_id}`);
    if (donorCheck.rows.length === 0) { res.status(404).json({ error: "Donor not found" }); return; }
    if (!(donorCheck.rows[0] as any).is_active) { res.status(409).json({ error: "Donor is inactive" }); return; }

    const activeDef = await db.execute(sql`
      SELECT id FROM bb_donor_deferrals
      WHERE donor_id = ${donor_id} AND is_active = true AND (end_date IS NULL OR end_date > CURRENT_DATE)
      LIMIT 1
    `);
    if (activeDef.rows.length > 0) { res.status(409).json({ error: "Donor has active deferral" }); return; }

    const countResult = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donations`);
    const nextNum = parseInt((countResult.rows[0] as any).cnt) + 1;
    const donationNumber = "BLD-" + String(nextNum).padStart(6, "0");

    const validTypes = ["whole_blood", "single_donor_platelet", "single_donor_plasma", "double_red_cell", "granulocyte_apheresis"];
    const finalType = validTypes.includes(donation_type) ? donation_type : "whole_blood";
    const validBagTypes = ["single", "double", "triple", "quadruple", "penta", "apheresis_kit"];
    const finalBagType = validBagTypes.includes(bag_type) ? bag_type : "triple";
    const validSites = ["blood_bank", "camp", "mobile_unit"];
    const finalSite = validSites.includes(collection_site) ? collection_site : "blood_bank";

    const result = await db.execute(sql`
      INSERT INTO bb_donations (
        donation_number, donor_id, screening_id, camp_id, donation_type,
        bag_type, bag_manufacturer, bag_lot_number, bag_expiry_date, primary_bag_id,
        arm_used, needle_gauge, volume_collected_ml,
        pre_donation_bp_systolic, pre_donation_bp_diastolic,
        pre_donation_pulse, pre_donation_temp, pre_donation_hb,
        collection_site, collection_start_time, status, created_by
      ) VALUES (
        ${donationNumber}, ${donor_id}, ${screening_id || null}, ${camp_id || null}, ${finalType},
        ${finalBagType}, ${bag_manufacturer || null}, ${bag_lot_number || null}, ${bag_expiry_date || null}, ${primary_bag_id},
        ${arm_used || null}, ${needle_gauge || 16}, ${volume_collected_ml || 450},
        ${pre_donation_bp_systolic || null}, ${pre_donation_bp_diastolic || null},
        ${pre_donation_pulse || null}, ${pre_donation_temp || null}, ${pre_donation_hb || null},
        ${finalSite}, NOW(), 'in_progress', ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    const donation = result.rows[0] as any;
    const donorBgId = (donorCheck.rows[0] as any).blood_group_id;

    await db.execute(sql`
      INSERT INTO bb_blood_bags (
        bag_number, donation_id, component_id, blood_group_id,
        bag_type, volume_ml, collection_date, processing_status
      ) VALUES (
        ${primary_bag_id}, ${donation.id}, NULL, ${donorBgId || null},
        'primary', ${volume_collected_ml || 450}, NOW(), 'unprocessed'
      )
    `);

    res.status(201).json(donation);
  } catch (err: any) {
    if (err.message && err.message.includes("duplicate")) {
      res.status(409).json({ error: "Duplicate bag ID or donation number" });
    } else {
      res.status(500).json({ error: err.message });
    }
  }
});

// ─── COMPLETE / ABORT DONATION ────────────────────────────────────────

router.put("/blood-bank/donations/:id/complete", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid donation ID" }); return; }

    const {
      volume_collected_ml, collection_duration_min,
      post_donation_bp_systolic, post_donation_bp_diastolic, post_donation_pulse,
      adverse_reaction, reaction_type, reaction_details
    } = req.body;

    const result = await db.execute(sql`
      UPDATE bb_donations SET
        status = 'completed',
        collection_end_time = NOW(),
        volume_collected_ml = COALESCE(${volume_collected_ml || null}, volume_collected_ml),
        collection_duration_min = ${collection_duration_min || null},
        post_donation_bp_systolic = ${post_donation_bp_systolic || null},
        post_donation_bp_diastolic = ${post_donation_bp_diastolic || null},
        post_donation_pulse = ${post_donation_pulse || null},
        adverse_reaction = ${adverse_reaction || false},
        reaction_type = ${reaction_type || null},
        reaction_details = ${reaction_details || null},
        verified_by = ${(req as any).user?.id || null},
        updated_at = NOW()
      WHERE id = ${id} AND status = 'in_progress'
      RETURNING *
    `);

    if (result.rows.length === 0) { res.status(404).json({ error: "Donation not found or not in progress" }); return; }

    const donation = result.rows[0] as any;

    await db.execute(sql`
      UPDATE bb_donors SET
        total_donations = total_donations + 1,
        last_donation_date = CURRENT_DATE,
        next_eligible_date = CURRENT_DATE + INTERVAL '90 days',
        donor_category = CASE
          WHEN total_donations >= 5 THEN 'regular'
          WHEN total_donations >= 1 THEN 'repeat'
          ELSE 'new'
        END,
        updated_at = NOW()
      WHERE id = ${donation.donor_id}
    `);

    if (adverse_reaction && reaction_type) {
      await db.execute(sql`
        INSERT INTO bb_adverse_reactions (
          donation_id, donor_id, reaction_category, reaction_severity, reaction_type,
          symptoms, managed_by, reported_by
        ) VALUES (
          ${id}, ${donation.donor_id}, 'immediate',
          ${reaction_type.includes("severe") ? "severe" : "mild"},
          ${reaction_type}, ${reaction_details || null},
          ${(req as any).user?.id || null}, ${(req as any).user?.id || null}
        )
      `);
    }

    if (donation.camp_id) {
      await db.execute(sql`
        UPDATE bb_donation_camps SET
          collected_units = collected_units + 1,
          updated_at = NOW()
        WHERE id = ${donation.camp_id}
      `);
    }

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/donations/:id/abort", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid donation ID" }); return; }

    const { discard_reason, volume_collected_ml } = req.body;
    if (!discard_reason) { res.status(400).json({ error: "discard_reason is required" }); return; }

    const result = await db.execute(sql`
      UPDATE bb_donations SET
        status = 'aborted',
        collection_end_time = NOW(),
        discard_reason = ${discard_reason},
        volume_collected_ml = COALESCE(${volume_collected_ml || null}, volume_collected_ml),
        updated_at = NOW()
      WHERE id = ${id} AND status = 'in_progress'
      RETURNING *
    `);

    if (result.rows.length === 0) { res.status(404).json({ error: "Donation not found or not in progress" }); return; }

    const donation = result.rows[0] as any;
    await db.execute(sql`
      UPDATE bb_blood_bags SET
        processing_status = 'discarded',
        discard_reason = ${discard_reason},
        discarded_date = NOW(),
        discarded_by = ${(req as any).user?.id || null}
      WHERE donation_id = ${id}
    `);

    res.json(donation);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── BLOOD BAGS ───────────────────────────────────────────────────────

router.get("/blood-bank/bags", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status, blood_group_id, component_id, tti_status, page, limit: lim } = req.query;
    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(lim as string) || 20));
    const offset = (pageNum - 1) * pageSize;

    const whereParts: SQL[] = [sql`1=1`];
    if (status && status !== "all") whereParts.push(sql`b.processing_status = ${String(status)}`);
    if (blood_group_id && blood_group_id !== "all") {
      const bgId = parseInt(blood_group_id as string);
      if (!isNaN(bgId)) whereParts.push(sql`b.blood_group_id = ${bgId}`);
    }
    if (component_id && component_id !== "all") {
      const cId = parseInt(component_id as string);
      if (!isNaN(cId)) whereParts.push(sql`b.component_id = ${cId}`);
    }
    if (tti_status && tti_status !== "all") whereParts.push(sql`b.tti_status = ${String(tti_status)}`);

    const whereClause = sql.join(whereParts, sql` AND `);

    const countResult = await db.execute(sql`
      SELECT COUNT(*) AS total FROM bb_blood_bags b WHERE ${whereClause}
    `);
    const total = parseInt((countResult.rows[0] as any).total);

    const result = await db.execute(sql`
      SELECT b.*, bc.component_name, bc.component_code AS component_code,
        bg.full_label AS blood_group_label, dn.donation_number,
        d.first_name AS donor_first_name, d.last_name AS donor_last_name
      FROM bb_blood_bags b
      LEFT JOIN blood_components bc ON bc.id = b.component_id
      LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
      LEFT JOIN bb_donations dn ON dn.id = b.donation_id
      LEFT JOIN bb_donors d ON d.id = dn.donor_id
      WHERE ${whereClause}
      ORDER BY b.created_at DESC
      LIMIT ${pageSize} OFFSET ${offset}
    `);

    res.json({ bags: result.rows, total, page: pageNum, pageSize });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/bags/:id/status", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid bag ID" }); return; }

    const { processing_status, discard_reason } = req.body;
    const validStatuses = ["unprocessed", "processing", "processed", "quarantine", "released", "discarded", "expired"];
    if (!validStatuses.includes(processing_status)) {
      res.status(400).json({ error: "Invalid status" });
      return;
    }

    if (processing_status === "discarded" && !discard_reason) {
      res.status(400).json({ error: "discard_reason required for discarded status" });
      return;
    }

    const result = await db.execute(sql`
      UPDATE bb_blood_bags SET
        processing_status = ${processing_status},
        discard_reason = ${discard_reason || null},
        discarded_date = ${processing_status === "discarded" ? new Date().toISOString() : null},
        discarded_by = ${processing_status === "discarded" ? ((req as any).user?.id || null) : null},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);

    if (result.rows.length === 0) { res.status(404).json({ error: "Bag not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST-DONATION TRACKING ──────────────────────────────────────────

router.post("/blood-bank/donations/:id/post-tracking", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const donationId = (paramId(req.params.id) ?? NaN);
    if (isNaN(donationId)) { res.status(400).json({ error: "Invalid donation ID" }); return; }

    const donation = await db.execute(sql`SELECT id, donor_id FROM bb_donations WHERE id = ${donationId}`);
    if (donation.rows.length === 0) { res.status(404).json({ error: "Donation not found" }); return; }

    const {
      refreshment_given, refreshment_type, post_vitals_ok,
      post_bp_systolic, post_bp_diastolic, post_pulse,
      any_complaint, discharge_instructions_given, donor_card_issued
    } = req.body;

    const donorId = (donation.rows[0] as any).donor_id;

    const result = await db.execute(sql`
      INSERT INTO bb_post_donation_tracking (
        donation_id, donor_id, rest_start_time,
        refreshment_given, refreshment_type, post_vitals_ok,
        post_bp_systolic, post_bp_diastolic, post_pulse,
        any_complaint, discharge_instructions_given, donor_card_issued,
        discharged_by, discharge_time, next_eligible_date
      ) VALUES (
        ${donationId}, ${donorId}, NOW(),
        ${refreshment_given || false}, ${refreshment_type || null}, ${post_vitals_ok !== false},
        ${post_bp_systolic || null}, ${post_bp_diastolic || null}, ${post_pulse || null},
        ${any_complaint || null}, ${discharge_instructions_given || false}, ${donor_card_issued || false},
        ${(req as any).user?.id || null}, NOW(), CURRENT_DATE + INTERVAL '90 days'
      ) RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── ADVERSE REACTIONS ────────────────────────────────────────────────

router.get("/blood-bank/adverse-reactions", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT ar.*, d.donor_id AS donor_code, d.first_name, d.last_name,
        dn.donation_number
      FROM bb_adverse_reactions ar
      JOIN bb_donors d ON d.id = ar.donor_id
      JOIN bb_donations dn ON dn.id = ar.donation_id
      ORDER BY ar.reaction_time DESC
      LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/adverse-reactions", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      donation_id, donor_id, reaction_category, reaction_severity,
      reaction_type, symptoms, vitals_at_reaction, intervention, outcome,
      follow_up_date, follow_up_notes
    } = req.body;

    if (!donation_id || !donor_id || !reaction_type) {
      res.status(400).json({ error: "donation_id, donor_id, and reaction_type are required" });
      return;
    }

    const validCategories = ["immediate", "delayed"];
    const validSeverities = ["mild", "moderate", "severe", "life_threatening"];
    const finalCategory = validCategories.includes(reaction_category) ? reaction_category : "immediate";
    const finalSeverity = validSeverities.includes(reaction_severity) ? reaction_severity : "mild";

    const result = await db.execute(sql`
      INSERT INTO bb_adverse_reactions (
        donation_id, donor_id, reaction_category, reaction_severity,
        reaction_type, symptoms, vitals_at_reaction, intervention, outcome,
        follow_up_date, follow_up_notes, managed_by, reported_by
      ) VALUES (
        ${donation_id}, ${donor_id}, ${finalCategory}, ${finalSeverity},
        ${reaction_type}, ${symptoms || null}, ${vitals_at_reaction || null},
        ${intervention || null}, ${outcome || null},
        ${follow_up_date || null}, ${follow_up_notes || null},
        ${(req as any).user?.id || null}, ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    await db.execute(sql`
      UPDATE bb_donations SET adverse_reaction = true, updated_at = NOW()
      WHERE id = ${donation_id}
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 4: COMPONENT SEPARATION & PROCESSING
// ═══════════════════════════════════════════════════════════════════════

router.post("/blood-bank/component-separation", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      donation_id, source_bag_id, separation_method, centrifuge_type,
      centrifuge_speed_rpm, centrifuge_duration_min, centrifuge_temperature, notes
    } = req.body;

    if (!donation_id || !source_bag_id) {
      res.status(400).json({ error: "donation_id and source_bag_id are required" });
      return;
    }

    const bag = await db.execute(sql`SELECT id, processing_status FROM bb_blood_bags WHERE id = ${source_bag_id}`);
    if (bag.rows.length === 0) { res.status(404).json({ error: "Source bag not found" }); return; }

    const validMethods = ["centrifugation", "apheresis", "filtration", "irradiation", "pathogen_reduction"];
    const method = validMethods.includes(separation_method) ? separation_method : "centrifugation";

    const result = await db.execute(sql`
      INSERT INTO bb_component_separation (
        donation_id, source_bag_id, separation_method, centrifuge_type,
        centrifuge_speed_rpm, centrifuge_duration_min, centrifuge_temperature,
        notes, performed_by, separation_status
      ) VALUES (
        ${donation_id}, ${source_bag_id}, ${method}, ${centrifuge_type || null},
        ${centrifuge_speed_rpm || null}, ${centrifuge_duration_min || null},
        ${centrifuge_temperature || null}, ${notes || null},
        ${(req as any).user?.id || null}, 'in_progress'
      ) RETURNING *
    `);

    await db.execute(sql`
      UPDATE bb_blood_bags SET processing_status = 'processing', updated_at = NOW()
      WHERE id = ${source_bag_id}
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/component-separation/:id/complete", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }

    const { produced_bags } = req.body;

    const sep = await db.execute(sql`
      SELECT * FROM bb_component_separation WHERE id = ${id}
    `);
    if (sep.rows.length === 0) { res.status(404).json({ error: "Separation record not found" }); return; }
    const sepRecord = sep.rows[0] as any;

    if (Array.isArray(produced_bags) && produced_bags.length > 0) {
      for (const bag of produced_bags) {
        if (!bag.bag_number || !bag.component_id) continue;
        await db.execute(sql`
          INSERT INTO bb_blood_bags (
            bag_number, donation_id, component_id, blood_group_id,
            bag_type, volume_ml, collection_date, processing_status
          ) VALUES (
            ${bag.bag_number}, ${sepRecord.donation_id}, ${bag.component_id},
            ${bag.blood_group_id || null},
            ${bag.bag_type || "satellite_1"}, ${bag.volume_ml || null},
            NOW(), 'processed'
          )
        `);
      }
    }

    await db.execute(sql`
      UPDATE bb_component_separation SET
        separation_status = 'completed',
        components_produced = ${Array.isArray(produced_bags) ? produced_bags.length : 0},
        verified_by = ${(req as any).user?.id || null},
        updated_at = NOW()
      WHERE id = ${id}
    `);

    await db.execute(sql`
      UPDATE bb_blood_bags SET processing_status = 'processed', updated_at = NOW()
      WHERE id = ${sepRecord.source_bag_id}
    `);

    res.json({ message: "Separation completed", components_produced: Array.isArray(produced_bags) ? produced_bags.length : 0 });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/component-separation", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status } = req.query;
    const baseQuery = sql`SELECT cs.*, dn.donation_number, b.bag_number AS source_bag_number,
      d.first_name, d.last_name, d.donor_id AS donor_code
      FROM bb_component_separation cs
      JOIN bb_donations dn ON dn.id = cs.donation_id
      JOIN bb_blood_bags b ON b.id = cs.source_bag_id
      JOIN bb_donors d ON d.id = dn.donor_id`;

    const finalQuery = (status && status !== "all")
      ? sql`${baseQuery} WHERE cs.separation_status = ${String(status)} ORDER BY cs.created_at DESC LIMIT 50`
      : sql`${baseQuery} ORDER BY cs.created_at DESC LIMIT 50`;

    const result = await db.execute(finalQuery);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/component-processing", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { bag_id, processing_type, equipment_used, parameters } = req.body;

    if (!bag_id || !processing_type) {
      res.status(400).json({ error: "bag_id and processing_type are required" });
      return;
    }

    const validTypes = ["leukoreduction", "irradiation", "washing", "volume_reduction", "pathogen_inactivation", "freezing", "thawing", "pooling", "aliquoting"];
    if (!validTypes.includes(processing_type)) {
      res.status(400).json({ error: "Invalid processing_type" });
      return;
    }

    const result = await db.execute(sql`
      INSERT INTO bb_component_processing (
        bag_id, processing_type, equipment_used, parameters,
        processing_status, performed_by
      ) VALUES (
        ${bag_id}, ${processing_type}, ${equipment_used || null},
        ${parameters || null}, 'in_progress', ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/component-processing/:id/complete", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }

    const { result_notes } = req.body;

    const result = await db.execute(sql`
      UPDATE bb_component_processing SET
        processing_status = 'completed',
        result_notes = ${result_notes || null},
        verified_by = ${(req as any).user?.id || null}
      WHERE id = ${id}
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/component-processing", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT cp.*, b.bag_number, bc.component_name
      FROM bb_component_processing cp
      JOIN bb_blood_bags b ON b.id = cp.bag_id
      LEFT JOIN blood_components bc ON bc.id = b.component_id
      ORDER BY cp.created_at DESC
      LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/quality-control", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { bag_id, qc_type, expected_value, observed_value, unit, result: qcResult, remarks } = req.body;

    if (!bag_id || !qc_type) {
      res.status(400).json({ error: "bag_id and qc_type are required" });
      return;
    }

    const validTypes = ["volume", "hemoglobin", "platelet_count", "wbc_count", "rbc_count", "hematocrit", "factor_viii", "fibrinogen", "ph", "swirl_test", "sterility", "visual_inspection"];
    if (!validTypes.includes(qc_type)) {
      res.status(400).json({ error: "Invalid qc_type" });
      return;
    }

    const validResults = ["pending", "pass", "fail", "borderline"];
    const finalResult = validResults.includes(qcResult) ? qcResult : "pending";

    const r = await db.execute(sql`
      INSERT INTO bb_quality_control (
        bag_id, qc_type, expected_value, observed_value, unit, result, remarks, tested_by
      ) VALUES (
        ${bag_id}, ${qc_type}, ${expected_value || null}, ${observed_value || null},
        ${unit || null}, ${finalResult}, ${remarks || null}, ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    if (finalResult === "fail") {
      await db.execute(sql`
        UPDATE bb_blood_bags SET quality_check_passed = false, updated_at = NOW()
        WHERE id = ${bag_id}
      `);
    }

    res.status(201).json(r.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/quality-control/:bagId", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const bagId = (paramId(req.params.bagId) ?? NaN);
    if (isNaN(bagId)) { res.status(400).json({ error: "Invalid bag ID" }); return; }

    const result = await db.execute(sql`
      SELECT * FROM bb_quality_control WHERE bag_id = ${bagId} ORDER BY sample_date DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 5: TTI TESTING & BLOOD GROUPING
// ═══════════════════════════════════════════════════════════════════════

router.post("/blood-bank/tti-results", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      bag_id, donation_id, donor_id, tti_test_id, test_method, sample_id,
      result: ttiResult, optical_density, cutoff_value,
      kit_name, kit_lot_number, kit_expiry_date, remarks
    } = req.body;

    if (!bag_id || !donation_id || !donor_id || !tti_test_id) {
      res.status(400).json({ error: "bag_id, donation_id, donor_id, and tti_test_id are required" });
      return;
    }

    const validResults = ["pending", "non_reactive", "reactive", "indeterminate", "invalid"];
    const finalResult = validResults.includes(ttiResult) ? ttiResult : "pending";
    const validMethods = ["elisa", "rapid", "nat", "clia", "chemiluminescence"];
    const method = validMethods.includes(test_method) ? test_method : null;

    const r = await db.execute(sql`
      INSERT INTO bb_tti_results (
        bag_id, donation_id, donor_id, tti_test_id, test_method, sample_id,
        result, optical_density, cutoff_value,
        kit_name, kit_lot_number, kit_expiry_date, remarks, tested_by
      ) VALUES (
        ${bag_id}, ${donation_id}, ${donor_id}, ${tti_test_id}, ${method},
        ${sample_id || null}, ${finalResult}, ${optical_density || null},
        ${cutoff_value || null}, ${kit_name || null}, ${kit_lot_number || null},
        ${kit_expiry_date || null}, ${remarks || null}, ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    if (finalResult === "reactive") {
      await db.execute(sql`
        UPDATE bb_blood_bags SET tti_status = 'reactive', processing_status = 'quarantine', updated_at = NOW()
        WHERE id = ${bag_id}
      `);
      await db.execute(sql`
        UPDATE bb_blood_bags SET tti_status = 'reactive', processing_status = 'quarantine', updated_at = NOW()
        WHERE donation_id = ${donation_id} AND id != ${bag_id}
      `);
    } else if (finalResult === "non_reactive") {
      const pendingTests = await db.execute(sql`
        SELECT COUNT(*) AS cnt FROM bb_tti_results
        WHERE bag_id = ${bag_id} AND result = 'pending'
      `);
      const reactiveTests = await db.execute(sql`
        SELECT COUNT(*) AS cnt FROM bb_tti_results
        WHERE bag_id = ${bag_id} AND result = 'reactive'
      `);
      const missingMandatory = await db.execute(sql`
        SELECT COUNT(*) AS cnt FROM tti_tests tt
        WHERE tt.is_mandatory = true AND tt.is_active = true
        AND tt.id NOT IN (
          SELECT tr.tti_test_id FROM bb_tti_results tr
          WHERE tr.bag_id = ${bag_id} AND tr.result = 'non_reactive'
        )
      `);
      if (
        parseInt((pendingTests.rows[0] as any).cnt) === 0 &&
        parseInt((reactiveTests.rows[0] as any).cnt) === 0 &&
        parseInt((missingMandatory.rows[0] as any).cnt) === 0
      ) {
        await db.execute(sql`
          UPDATE bb_blood_bags SET tti_status = 'non_reactive', updated_at = NOW()
          WHERE id = ${bag_id}
        `);
      } else {
        await db.execute(sql`
          UPDATE bb_blood_bags SET tti_status = 'in_progress', updated_at = NOW()
          WHERE id = ${bag_id}
        `);
      }
    }

    res.status(201).json(r.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/tti-results/:bagId", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const bagId = (paramId(req.params.bagId) ?? NaN);
    if (isNaN(bagId)) { res.status(400).json({ error: "Invalid bag ID" }); return; }

    const result = await db.execute(sql`
      SELECT tr.*, tt.test_name, tt.test_code, tt.is_mandatory
      FROM bb_tti_results tr
      JOIN tti_tests tt ON tt.id = tr.tti_test_id
      WHERE tr.bag_id = ${bagId}
      ORDER BY tt.is_mandatory DESC, tt.test_name
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/tti-results-summary", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const pending = await db.execute(sql`
      SELECT COUNT(*) AS cnt FROM bb_blood_bags WHERE tti_status = 'pending'
    `);
    const reactive = await db.execute(sql`
      SELECT COUNT(*) AS cnt FROM bb_blood_bags WHERE tti_status = 'reactive'
    `);
    const nonReactive = await db.execute(sql`
      SELECT COUNT(*) AS cnt FROM bb_blood_bags WHERE tti_status = 'non_reactive'
    `);
    const inProgress = await db.execute(sql`
      SELECT COUNT(*) AS cnt FROM bb_blood_bags WHERE tti_status = 'in_progress'
    `);

    res.json({
      pending: parseInt((pending.rows[0] as any).cnt),
      reactive: parseInt((reactive.rows[0] as any).cnt),
      non_reactive: parseInt((nonReactive.rows[0] as any).cnt),
      in_progress: parseInt((inProgress.rows[0] as any).cnt),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/blood-grouping", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      bag_id, donation_id, donor_id,
      forward_anti_a, forward_anti_b, forward_anti_d, forward_anti_ab,
      reverse_a1_cells, reverse_b_cells,
      weak_d_tested, weak_d_result,
      antibody_screen_done, antibody_screen_result, antibody_identified,
      abo_group, rh_factor, determined_blood_group_id,
      grouping_status, discrepancy_notes, test_method
    } = req.body;

    if (!bag_id || !donation_id || !donor_id) {
      res.status(400).json({ error: "bag_id, donation_id, and donor_id are required" });
      return;
    }

    const validStatuses = ["pending", "completed", "discrepancy", "resolved"];
    const finalStatus = validStatuses.includes(grouping_status) ? grouping_status : "pending";

    const r = await db.execute(sql`
      INSERT INTO bb_blood_grouping (
        bag_id, donation_id, donor_id,
        forward_anti_a, forward_anti_b, forward_anti_d, forward_anti_ab,
        reverse_a1_cells, reverse_b_cells,
        weak_d_tested, weak_d_result,
        antibody_screen_done, antibody_screen_result, antibody_identified,
        abo_group, rh_factor, determined_blood_group_id,
        grouping_status, discrepancy_notes, test_method, tested_by
      ) VALUES (
        ${bag_id}, ${donation_id}, ${donor_id},
        ${forward_anti_a || null}, ${forward_anti_b || null}, ${forward_anti_d || null}, ${forward_anti_ab || null},
        ${reverse_a1_cells || null}, ${reverse_b_cells || null},
        ${weak_d_tested || false}, ${weak_d_result || null},
        ${antibody_screen_done || false}, ${antibody_screen_result || null}, ${antibody_identified || null},
        ${abo_group || null}, ${rh_factor || null}, ${determined_blood_group_id || null},
        ${finalStatus}, ${discrepancy_notes || null}, ${test_method || "tube"},
        ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    if (determined_blood_group_id && (finalStatus === "completed" || finalStatus === "resolved")) {
      await db.execute(sql`
        UPDATE bb_blood_bags SET blood_group_id = ${determined_blood_group_id}, updated_at = NOW()
        WHERE id = ${bag_id}
      `);
      await db.execute(sql`
        UPDATE bb_donors SET
          blood_group_id = ${determined_blood_group_id},
          rh_confirmed = true,
          updated_at = NOW()
        WHERE id = ${donor_id} AND (rh_confirmed = false OR blood_group_id IS NULL)
      `);
    }

    res.status(201).json(r.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/blood-grouping/:bagId", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const bagId = (paramId(req.params.bagId) ?? NaN);
    if (isNaN(bagId)) { res.status(400).json({ error: "Invalid bag ID" }); return; }

    const result = await db.execute(sql`
      SELECT bg_r.*, bg.full_label AS determined_group_label
      FROM bb_blood_grouping bg_r
      LEFT JOIN blood_groups bg ON bg.id = bg_r.determined_blood_group_id
      WHERE bg_r.bag_id = ${bagId}
      ORDER BY bg_r.test_date DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/crossmatch", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      bag_id, patient_mrn, patient_name, patient_blood_group_id,
      immediate_spin, incubation_37c, iat_phase,
      crossmatch_result, crossmatch_method, valid_until, remarks
    } = req.body;

    if (!bag_id || !patient_mrn) {
      res.status(400).json({ error: "bag_id and patient_mrn are required" });
      return;
    }

    const validResults = ["pending", "compatible", "incompatible", "cancelled"];
    const finalResult = validResults.includes(crossmatch_result) ? crossmatch_result : "pending";

    const r = await db.execute(sql`
      INSERT INTO bb_crossmatch (
        bag_id, patient_mrn, patient_name, patient_blood_group_id,
        immediate_spin, incubation_37c, iat_phase,
        crossmatch_result, crossmatch_method, valid_until, remarks, tested_by
      ) VALUES (
        ${bag_id}, ${patient_mrn}, ${patient_name || null}, ${patient_blood_group_id || null},
        ${immediate_spin || null}, ${incubation_37c || null}, ${iat_phase || null},
        ${finalResult}, ${crossmatch_method || "tube"},
        ${valid_until || null}, ${remarks || null}, ${(req as any).user?.id || null}
      ) RETURNING *
    `);

    if (finalResult === "compatible" || finalResult === "incompatible") {
      await db.execute(sql`
        UPDATE bb_blood_bags SET crossmatch_status = ${finalResult}, updated_at = NOW()
        WHERE id = ${bag_id}
      `);
    }

    res.status(201).json(r.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/crossmatch", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { bag_id, patient_mrn } = req.query;
    const bagIdNum = bag_id ? parseInt(bag_id as string) : null;
    const patientMrn = patient_mrn ? String(patient_mrn) : null;

    const result = await db.execute(sql`
      SELECT cm.*, b.bag_number, bg.full_label AS patient_blood_group_label
      FROM bb_crossmatch cm
      JOIN bb_blood_bags b ON b.id = cm.bag_id
      LEFT JOIN blood_groups bg ON bg.id = cm.patient_blood_group_id
      WHERE 1=1
      ${bagIdNum !== null && !isNaN(bagIdNum) ? sql`AND cm.bag_id = ${bagIdNum}` : sql``}
      ${patientMrn !== null ? sql`AND cm.patient_mrn = ${patientMrn}` : sql``}
      ORDER BY cm.crossmatch_date DESC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/bags/:id/release", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid bag ID" }); return; }

    const bag = await db.execute(sql`SELECT * FROM bb_blood_bags WHERE id = ${id}`);
    if (bag.rows.length === 0) { res.status(404).json({ error: "Bag not found" }); return; }

    const b = bag.rows[0] as any;
    if (b.tti_status !== "non_reactive") {
      res.status(409).json({ error: "Cannot release: TTI status is " + b.tti_status + " (must be non_reactive)" });
      return;
    }

    const mandatoryTti = await db.execute(sql`
      SELECT tt.id, tt.test_name FROM tti_tests tt
      WHERE tt.is_mandatory = true AND tt.is_active = true
      AND tt.id NOT IN (
        SELECT tr.tti_test_id FROM bb_tti_results tr
        WHERE tr.bag_id = ${id} AND tr.result = 'non_reactive'
      )
    `);
    if (mandatoryTti.rows.length > 0) {
      const missing = (mandatoryTti.rows as any[]).map((t: any) => t.test_name).join(", ");
      res.status(409).json({ error: "Cannot release: mandatory TTI tests incomplete: " + missing });
      return;
    }

    const qcFails = await db.execute(sql`
      SELECT COUNT(*) AS cnt FROM bb_quality_control WHERE bag_id = ${id} AND result = 'fail'
    `);
    if (parseInt((qcFails.rows[0] as any).cnt) > 0) {
      res.status(409).json({ error: "Cannot release: bag has failed QC tests" });
      return;
    }

    const result = await db.execute(sql`
      UPDATE bb_blood_bags SET
        processing_status = 'released',
        quality_check_passed = true,
        quality_check_date = NOW(),
        quality_check_by = ${(req as any).user?.id || null},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 6: INVENTORY & STOCK MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════

router.post("/blood-bank/stock/add-to-inventory", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      bag_id, storage_location_id, shelf_number, slot_position,
      temperature_at_storage, expiry_date, notes
    } = req.body;
    if (!bag_id) { res.status(400).json({ error: "bag_id is required" }); return; }

    const bag = await db.execute(sql`
      SELECT b.*, bc.shelf_life_days, bc.component_name, bg.full_label AS blood_group_label
      FROM bb_blood_bags b
      LEFT JOIN blood_components bc ON bc.id = b.component_id
      LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
      WHERE b.id = ${bag_id}
    `);
    if (bag.rows.length === 0) { res.status(404).json({ error: "Bag not found" }); return; }
    const b = bag.rows[0] as any;

    if (b.processing_status !== "released") {
      res.status(409).json({ error: "Bag must be released before adding to inventory (current: " + b.processing_status + ")" });
      return;
    }

    const existing = await db.execute(sql`SELECT id FROM bb_blood_stock WHERE bag_id = ${bag_id} AND stock_status NOT IN ('discarded','transferred')`);
    if (existing.rows.length > 0) { res.status(409).json({ error: "Bag already in inventory" }); return; }

    const expDate = expiry_date || (b.shelf_life_days ? new Date(Date.now() + b.shelf_life_days * 86400000).toISOString() : new Date(Date.now() + 35 * 86400000).toISOString());

    const result = await db.execute(sql`
      INSERT INTO bb_blood_stock (
        bag_id, component_id, blood_group_id, storage_location_id,
        shelf_number, slot_position, volume_ml, expiry_date,
        stock_status, temperature_at_storage, notes
      ) VALUES (
        ${bag_id}, ${b.component_id || null}, ${b.blood_group_id || null},
        ${storage_location_id || null}, ${shelf_number || null}, ${slot_position || null},
        ${b.volume_ml || null}, ${expDate}, 'available',
        ${temperature_at_storage || null}, ${notes || null}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/stock", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status, blood_group_id, component_id } = req.query;

    const conditions: SQL[] = [sql`1=1`];
    if (status && status !== "all") conditions.push(sql`s.stock_status = ${String(status)}`);
    if (blood_group_id) {
      const bgId = parseInt(blood_group_id as string);
      if (!isNaN(bgId)) conditions.push(sql`s.blood_group_id = ${bgId}`);
    }
    if (component_id) {
      const cId = parseInt(component_id as string);
      if (!isNaN(cId)) conditions.push(sql`s.component_id = ${cId}`);
    }

    const result = await db.execute(sql`
      SELECT s.*, b.bag_number, bc.component_name, bc.component_code, bg.full_label AS blood_group_label,
      se.equipment_name AS storage_name
      FROM bb_blood_stock s
      JOIN bb_blood_bags b ON b.id = s.bag_id
      LEFT JOIN blood_components bc ON bc.id = s.component_id
      LEFT JOIN blood_groups bg ON bg.id = s.blood_group_id
      LEFT JOIN bb_storage_equipment se ON se.id = s.storage_location_id
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY s.expiry_date ASC LIMIT 100
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/stock/summary", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const total = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_blood_stock WHERE stock_status = 'available'`);
    const reserved = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_blood_stock WHERE stock_status = 'reserved'`);
    const expiringSoon = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_blood_stock WHERE stock_status = 'available' AND expiry_date <= NOW() + INTERVAL '7 days'`);
    const expired = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_blood_stock WHERE stock_status = 'available' AND expiry_date <= NOW()`);

    const byGroup = await db.execute(sql`
      SELECT bg.full_label, bg.id AS group_id, COUNT(*) AS cnt
      FROM bb_blood_stock s
      JOIN blood_groups bg ON bg.id = s.blood_group_id
      WHERE s.stock_status = 'available'
      GROUP BY bg.id, bg.full_label
      ORDER BY bg.full_label
    `);

    const byComponent = await db.execute(sql`
      SELECT bc.component_name, bc.id AS comp_id, COUNT(*) AS cnt
      FROM bb_blood_stock s
      JOIN blood_components bc ON bc.id = s.component_id
      WHERE s.stock_status = 'available'
      GROUP BY bc.id, bc.component_name
      ORDER BY bc.component_name
    `);

    res.json({
      total_available: parseInt((total.rows[0] as any).cnt),
      reserved: parseInt((reserved.rows[0] as any).cnt),
      expiring_soon: parseInt((expiringSoon.rows[0] as any).cnt),
      expired: parseInt((expired.rows[0] as any).cnt),
      by_group: byGroup.rows,
      by_component: byComponent.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/stock/transfer", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { stock_id, to_location_id, to_shelf, transfer_reason, notes } = req.body;
    if (!stock_id || !to_location_id) { res.status(400).json({ error: "stock_id and to_location_id required" }); return; }

    const stock = await db.execute(sql`SELECT * FROM bb_blood_stock WHERE id = ${stock_id}`);
    if (stock.rows.length === 0) { res.status(404).json({ error: "Stock not found" }); return; }
    const s = stock.rows[0] as any;

    await db.execute(sql`
      INSERT INTO bb_stock_transfers (
        bag_id, stock_id, from_location_id, to_location_id,
        from_shelf, to_shelf, transfer_reason, transferred_by, notes
      ) VALUES (
        ${s.bag_id}, ${stock_id}, ${s.storage_location_id || null},
        ${to_location_id}, ${s.shelf_number || null}, ${to_shelf || null},
        ${transfer_reason || "reallocation"}, ${(req as any).user?.id || null}, ${notes || null}
      )
    `);

    await db.execute(sql`
      UPDATE bb_blood_stock SET
        storage_location_id = ${to_location_id},
        shelf_number = ${to_shelf || null},
        updated_at = NOW()
      WHERE id = ${stock_id}
    `);

    res.json({ message: "Transfer completed" });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/stock/transfers", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT st.*, b.bag_number,
        fe.equipment_name AS from_location_name,
        te.equipment_name AS to_location_name
      FROM bb_stock_transfers st
      JOIN bb_blood_bags b ON b.id = st.bag_id
      LEFT JOIN bb_storage_equipment fe ON fe.id = st.from_location_id
      LEFT JOIN bb_storage_equipment te ON te.id = st.to_location_id
      ORDER BY st.transfer_date DESC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/stock/discard", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { bag_id, stock_id, discard_reason, discard_method, certificate_number, notes } = req.body;
    if (!bag_id || !discard_reason) { res.status(400).json({ error: "bag_id and discard_reason required" }); return; }

    await db.execute(sql`
      INSERT INTO bb_stock_discards (
        bag_id, stock_id, discard_reason, discard_method,
        certificate_number, authorized_by, notes
      ) VALUES (
        ${bag_id}, ${stock_id || null}, ${discard_reason},
        ${discard_method || null}, ${certificate_number || null},
        ${(req as any).user?.id || null}, ${notes || null}
      )
    `);

    if (stock_id) {
      await db.execute(sql`UPDATE bb_blood_stock SET stock_status = 'discarded', updated_at = NOW() WHERE id = ${stock_id}`);
    }
    await db.execute(sql`UPDATE bb_blood_bags SET processing_status = 'discarded', updated_at = NOW() WHERE id = ${bag_id}`);

    res.json({ message: "Bag discarded" });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/stock/discards", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT sd.*, b.bag_number, bg.full_label AS blood_group_label, bc.component_name
      FROM bb_stock_discards sd
      JOIN bb_blood_bags b ON b.id = sd.bag_id
      LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
      LEFT JOIN blood_components bc ON bc.id = b.component_id
      ORDER BY sd.discard_date DESC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/temperature-log", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { equipment_id, recorded_temperature, min_temperature, max_temperature, deviation_action_taken } = req.body;
    if (!equipment_id || recorded_temperature === undefined) {
      res.status(400).json({ error: "equipment_id and recorded_temperature required" });
      return;
    }

    const equip = await db.execute(sql`SELECT * FROM bb_storage_equipment WHERE id = ${equipment_id}`);
    if (equip.rows.length === 0) { res.status(404).json({ error: "Equipment not found" }); return; }
    const e = equip.rows[0] as any;

    const isWithinRange = recorded_temperature >= (e.min_temperature || -999) && recorded_temperature <= (e.max_temperature || 999);

    const result = await db.execute(sql`
      INSERT INTO bb_temperature_logs (
        equipment_id, recorded_temperature, min_temperature, max_temperature,
        is_within_range, deviation_action_taken, recorded_by
      ) VALUES (
        ${equipment_id}, ${recorded_temperature}, ${min_temperature || null},
        ${max_temperature || null}, ${isWithinRange},
        ${deviation_action_taken || null}, ${(req as any).user?.id || null}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/temperature-log/:equipmentId", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const equipmentId = (paramId(req.params.equipmentId) ?? NaN);
    if (isNaN(equipmentId)) { res.status(400).json({ error: "Invalid equipment ID" }); return; }

    const result = await db.execute(sql`
      SELECT * FROM bb_temperature_logs
      WHERE equipment_id = ${equipmentId}
      ORDER BY recorded_at DESC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 7: REQUISITION & ISSUE
// ═══════════════════════════════════════════════════════════════════════

router.post("/blood-bank/requisitions", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      patient_mrn, patient_name, patient_age, patient_gender,
      patient_blood_group_id, ward, bed_number, requesting_doctor,
      diagnosis, component_id, units_requested, urgency,
      clinical_indication, previous_transfusion_history, previous_reactions, notes
    } = req.body;

    if (!patient_mrn || !patient_name || !units_requested) {
      res.status(400).json({ error: "patient_mrn, patient_name, and units_requested are required" });
      return;
    }

    const reqNum = "REQ-" + Date.now().toString(36).toUpperCase() + "-" + Math.random().toString(36).substring(2, 5).toUpperCase();

    const result = await db.execute(sql`
      INSERT INTO bb_requisitions (
        requisition_number, patient_mrn, patient_name, patient_age, patient_gender,
        patient_blood_group_id, ward, bed_number, requesting_doctor,
        diagnosis, component_id, units_requested, urgency,
        clinical_indication, previous_transfusion_history, previous_reactions, notes
      ) VALUES (
        ${reqNum}, ${patient_mrn}, ${patient_name}, ${patient_age || null}, ${patient_gender || null},
        ${patient_blood_group_id || null}, ${ward || null}, ${bed_number || null}, ${requesting_doctor || null},
        ${diagnosis || null}, ${component_id || null}, ${units_requested}, ${urgency || "routine"},
        ${clinical_indication || null}, ${previous_transfusion_history || null},
        ${previous_reactions || false}, ${notes || null}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/requisitions", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status } = req.query;
    const statusFilter = (status && status !== "all")
      ? sql` AND r.requisition_status = ${String(status)}`
      : sql``;

    const result = await db.execute(sql`
      SELECT r.*, bg.full_label AS patient_blood_group_label, bc.component_name
      FROM bb_requisitions r
      LEFT JOIN blood_groups bg ON bg.id = r.patient_blood_group_id
      LEFT JOIN blood_components bc ON bc.id = r.component_id
      WHERE 1=1 ${statusFilter} ORDER BY r.created_at DESC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/requisitions/:id/approve", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }

    const result = await db.execute(sql`
      UPDATE bb_requisitions SET
        requisition_status = 'approved',
        approved_by = ${(req as any).user?.id || null},
        approved_date = NOW(),
        updated_at = NOW()
      WHERE id = ${id} AND requisition_status = 'pending'
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Requisition not found or not pending" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/requisitions/:id/reject", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { rejection_reason } = req.body;

    const result = await db.execute(sql`
      UPDATE bb_requisitions SET
        requisition_status = 'rejected',
        rejection_reason = ${rejection_reason || null},
        updated_at = NOW()
      WHERE id = ${id} AND requisition_status = 'pending'
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found or not pending" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/issue", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      requisition_id, bag_id, stock_id, crossmatch_id,
      compatibility_verified, issue_type, received_by_name,
      received_by_designation, transport_conditions, notes
    } = req.body;

    if (!requisition_id || !bag_id) {
      res.status(400).json({ error: "requisition_id and bag_id are required" });
      return;
    }

    const reqn = await db.execute(sql`SELECT * FROM bb_requisitions WHERE id = ${requisition_id}`);
    if (reqn.rows.length === 0) { res.status(404).json({ error: "Requisition not found" }); return; }
    const r = reqn.rows[0] as any;

    if (r.requisition_status !== "approved" && r.requisition_status !== "partially_issued") {
      res.status(409).json({ error: "Requisition must be approved before issuing (current: " + r.requisition_status + ")" });
      return;
    }

    if (r.units_issued >= r.units_requested) {
      res.status(409).json({ error: "All requested units already issued" });
      return;
    }

    const bag = await db.execute(sql`SELECT * FROM bb_blood_bags WHERE id = ${bag_id}`);
    if (bag.rows.length === 0) { res.status(404).json({ error: "Bag not found" }); return; }

    const issueNum = "ISS-" + Date.now().toString(36).toUpperCase() + "-" + Math.random().toString(36).substring(2, 5).toUpperCase();

    const issueResult = await db.execute(sql`
      INSERT INTO bb_blood_issues (
        issue_number, requisition_id, bag_id, stock_id, patient_mrn, patient_name,
        crossmatch_id, compatibility_verified, issue_type,
        issued_by, received_by_name, received_by_designation,
        transport_conditions, notes
      ) VALUES (
        ${issueNum}, ${requisition_id}, ${bag_id}, ${stock_id || null},
        ${r.patient_mrn}, ${r.patient_name},
        ${crossmatch_id || null}, ${compatibility_verified || false},
        ${issue_type || "crossmatched"},
        ${(req as any).user?.id || null}, ${received_by_name || null},
        ${received_by_designation || null}, ${transport_conditions || null}, ${notes || null}
      ) RETURNING *
    `);

    const newIssued = (r.units_issued || 0) + 1;
    const newStatus = newIssued >= r.units_requested ? "fully_issued" : "partially_issued";
    await db.execute(sql`
      UPDATE bb_requisitions SET
        units_issued = ${newIssued},
        requisition_status = ${newStatus},
        updated_at = NOW()
      WHERE id = ${requisition_id}
    `);

    if (stock_id) {
      await db.execute(sql`UPDATE bb_blood_stock SET stock_status = 'issued', updated_at = NOW() WHERE id = ${stock_id}`);
    }
    await db.execute(sql`UPDATE bb_blood_bags SET processing_status = 'issued', updated_at = NOW() WHERE id = ${bag_id}`);

    res.status(201).json(issueResult.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/issues", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { requisition_id } = req.query;

    let result;
    if (requisition_id) {
      const reqId = parseInt(requisition_id as string);
      if (isNaN(reqId)) { res.status(400).json({ error: "Invalid requisition_id" }); return; }
      result = await db.execute(sql`
        SELECT i.*, b.bag_number, bg.full_label AS blood_group_label, bc.component_name
        FROM bb_blood_issues i
        JOIN bb_blood_bags b ON b.id = i.bag_id
        LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
        LEFT JOIN blood_components bc ON bc.id = b.component_id
        WHERE i.requisition_id = ${reqId}
        ORDER BY i.issue_date DESC LIMIT 50
      `);
    } else {
      result = await db.execute(sql`
        SELECT i.*, b.bag_number, bg.full_label AS blood_group_label, bc.component_name
        FROM bb_blood_issues i
        JOIN bb_blood_bags b ON b.id = i.bag_id
        LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
        LEFT JOIN blood_components bc ON bc.id = b.component_id
        ORDER BY i.issue_date DESC LIMIT 50
      `);
    }
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/issues/:id/return", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { return_status, return_reason } = req.body;

    const validStatuses = ["returned_unused", "returned_partial", "transfused"];
    if (!validStatuses.includes(return_status)) { res.status(400).json({ error: "Invalid return_status" }); return; }

    const result = await db.execute(sql`
      UPDATE bb_blood_issues SET
        return_status = ${return_status},
        return_date = NOW(),
        return_reason = ${return_reason || null},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Issue not found" }); return; }

    const issue = result.rows[0] as any;
    if (return_status === "returned_unused") {
      if (issue.stock_id) {
        await db.execute(sql`UPDATE bb_blood_stock SET stock_status = 'available', updated_at = NOW() WHERE id = ${issue.stock_id}`);
      }
      await db.execute(sql`UPDATE bb_blood_bags SET processing_status = 'released', updated_at = NOW() WHERE id = ${issue.bag_id}`);
    }

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/transfusions", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      issue_id, bag_id, patient_mrn, patient_name,
      transfusion_start, transfusion_end, volume_transfused_ml,
      pre_vitals_temp, pre_vitals_pulse, pre_vitals_bp_sys, pre_vitals_bp_dia,
      post_vitals_temp, post_vitals_pulse, post_vitals_bp_sys, post_vitals_bp_dia,
      transfusion_reaction, reaction_type, reaction_severity, reaction_details, reaction_management,
      transfusion_outcome, administered_by, supervised_by, notes
    } = req.body;

    if (!issue_id || !bag_id || !patient_mrn) {
      res.status(400).json({ error: "issue_id, bag_id, and patient_mrn are required" });
      return;
    }

    const result = await db.execute(sql`
      INSERT INTO bb_transfusions (
        issue_id, bag_id, patient_mrn, patient_name,
        transfusion_start, transfusion_end, volume_transfused_ml,
        pre_vitals_temp, pre_vitals_pulse, pre_vitals_bp_sys, pre_vitals_bp_dia,
        post_vitals_temp, post_vitals_pulse, post_vitals_bp_sys, post_vitals_bp_dia,
        transfusion_reaction, reaction_type, reaction_severity, reaction_details, reaction_management,
        transfusion_outcome, administered_by, supervised_by, notes
      ) VALUES (
        ${issue_id}, ${bag_id}, ${patient_mrn}, ${patient_name || null},
        ${transfusion_start || null}, ${transfusion_end || null}, ${volume_transfused_ml || null},
        ${pre_vitals_temp || null}, ${pre_vitals_pulse || null}, ${pre_vitals_bp_sys || null}, ${pre_vitals_bp_dia || null},
        ${post_vitals_temp || null}, ${post_vitals_pulse || null}, ${post_vitals_bp_sys || null}, ${post_vitals_bp_dia || null},
        ${transfusion_reaction || false}, ${reaction_type || null}, ${reaction_severity || null},
        ${reaction_details || null}, ${reaction_management || null},
        ${transfusion_outcome || "completed"}, ${administered_by || null}, ${supervised_by || null}, ${notes || null}
      ) RETURNING *
    `);

    await db.execute(sql`
      UPDATE bb_blood_issues SET return_status = 'transfused', updated_at = NOW()
      WHERE id = ${issue_id}
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/transfusions", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { patient_mrn } = req.query;

    const result = await db.execute(sql`
      SELECT t.*, b.bag_number, bg.full_label AS blood_group_label, bc.component_name,
             i.issue_number
      FROM bb_transfusions t
      JOIN bb_blood_bags b ON b.id = t.bag_id
      JOIN bb_blood_issues i ON i.id = t.issue_id
      LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
      LEFT JOIN blood_components bc ON bc.id = b.component_id
      ${patient_mrn ? sql`WHERE t.patient_mrn = ${String(patient_mrn)}` : sql``}
      ORDER BY t.created_at DESC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/requisition-stats", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const pending = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_requisitions WHERE requisition_status = 'pending'`);
    const approved = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_requisitions WHERE requisition_status = 'approved'`);
    const issued = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_requisitions WHERE requisition_status IN ('partially_issued','fully_issued')`);
    const emergency = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_requisitions WHERE urgency IN ('emergency','massive_transfusion') AND requisition_status = 'pending'`);

    res.json({
      pending: parseInt((pending.rows[0] as any).cnt),
      approved: parseInt((approved.rows[0] as any).cnt),
      issued: parseInt((issued.rows[0] as any).cnt),
      emergency_pending: parseInt((emergency.rows[0] as any).cnt),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 8: REPORTS & ANALYTICS
// ═══════════════════════════════════════════════════════════════════════

router.get("/blood-bank/reports/donor-statistics", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const totalDonors = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors`);
    const activeDonors = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors WHERE is_active = true`);
    const repeatDonors = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors WHERE total_donations > 1`);
    const firstTimeDonors = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors WHERE total_donations <= 1`);
    const maleCount = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors WHERE gender = 'male'`);
    const femaleCount = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_donors WHERE gender = 'female'`);

    const byBloodGroup = await db.execute(sql`
      SELECT bg.full_label, COUNT(*) AS cnt
      FROM bb_donors d
      LEFT JOIN blood_groups bg ON bg.id = d.blood_group_id
      WHERE d.is_active = true
      GROUP BY bg.full_label ORDER BY cnt DESC
    `);

    const byCategory = await db.execute(sql`
      SELECT donor_category, COUNT(*) AS cnt
      FROM bb_donors WHERE is_active = true
      GROUP BY donor_category ORDER BY cnt DESC
    `);

    const monthlyRegistrations = await db.execute(sql`
      SELECT TO_CHAR(created_at, 'YYYY-MM') AS month, COUNT(*) AS cnt
      FROM bb_donors
      WHERE created_at >= NOW() - INTERVAL '12 months'
      GROUP BY month ORDER BY month
    `);

    res.json({
      total_donors: parseInt((totalDonors.rows[0] as any).cnt),
      active_donors: parseInt((activeDonors.rows[0] as any).cnt),
      repeat_donors: parseInt((repeatDonors.rows[0] as any).cnt),
      first_time_donors: parseInt((firstTimeDonors.rows[0] as any).cnt),
      male: parseInt((maleCount.rows[0] as any).cnt),
      female: parseInt((femaleCount.rows[0] as any).cnt),
      by_blood_group: byBloodGroup.rows,
      by_category: byCategory.rows,
      monthly_registrations: monthlyRegistrations.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/reports/collection-trends", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const monthlyDonations = await db.execute(sql`
      SELECT TO_CHAR(donation_date, 'YYYY-MM') AS month,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE status = 'completed') AS completed,
        COUNT(*) FILTER (WHERE status = 'aborted') AS aborted
      FROM bb_donations
      WHERE donation_date >= NOW() - INTERVAL '12 months'
      GROUP BY month ORDER BY month
    `);

    const bySource = await db.execute(sql`
      SELECT donation_type, COUNT(*) AS cnt
      FROM bb_donations GROUP BY donation_type ORDER BY cnt DESC
    `);

    const avgVolume = await db.execute(sql`
      SELECT ROUND(AVG(volume_collected_ml)) AS avg_vol
      FROM bb_donations WHERE status = 'completed' AND volume_collected_ml > 0
    `);

    const totalCollected = await db.execute(sql`
      SELECT COUNT(*) AS cnt FROM bb_donations WHERE status = 'completed'
    `);

    const deferralRate = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM bb_donor_deferrals WHERE is_active = true)::float /
        NULLIF((SELECT COUNT(*) FROM bb_donors WHERE is_active = true), 0) * 100 AS rate
    `);

    const adverseReactionRate = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM bb_adverse_reactions)::float /
        NULLIF((SELECT COUNT(*) FROM bb_donations WHERE status = 'completed'), 0) * 100 AS rate
    `);

    res.json({
      monthly_donations: monthlyDonations.rows,
      by_source: bySource.rows,
      avg_volume_ml: parseInt((avgVolume.rows[0] as any)?.avg_vol || "0"),
      total_collected: parseInt((totalCollected.rows[0] as any).cnt),
      deferral_rate_pct: parseFloat((deferralRate.rows[0] as any)?.rate || "0").toFixed(1),
      adverse_reaction_rate_pct: parseFloat((adverseReactionRate.rows[0] as any)?.rate || "0").toFixed(2),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/reports/wastage-analysis", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const totalDiscarded = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_stock_discards`);

    const byReason = await db.execute(sql`
      SELECT discard_reason, COUNT(*) AS cnt
      FROM bb_stock_discards
      GROUP BY discard_reason ORDER BY cnt DESC
    `);

    const monthlyWastage = await db.execute(sql`
      SELECT TO_CHAR(discard_date, 'YYYY-MM') AS month, COUNT(*) AS cnt
      FROM bb_stock_discards
      WHERE discard_date >= NOW() - INTERVAL '12 months'
      GROUP BY month ORDER BY month
    `);

    const byComponent = await db.execute(sql`
      SELECT bc.component_name, COUNT(*) AS cnt
      FROM bb_stock_discards sd
      JOIN bb_blood_bags b ON b.id = sd.bag_id
      LEFT JOIN blood_components bc ON bc.id = b.component_id
      GROUP BY bc.component_name ORDER BY cnt DESC
    `);

    const totalCollectedCount = await db.execute(sql`
      SELECT COUNT(*) AS cnt FROM bb_donations WHERE status = 'completed'
    `);

    const wastageRate = (parseInt((totalDiscarded.rows[0] as any).cnt) / Math.max(parseInt((totalCollectedCount.rows[0] as any).cnt), 1) * 100).toFixed(1);

    res.json({
      total_discarded: parseInt((totalDiscarded.rows[0] as any).cnt),
      wastage_rate_pct: wastageRate,
      by_reason: byReason.rows,
      monthly_wastage: monthlyWastage.rows,
      by_component: byComponent.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/reports/stock-utilization", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const totalIssued = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_blood_issues`);
    const totalTransfused = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_blood_issues WHERE return_status = 'transfused'`);
    const totalReturned = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_blood_issues WHERE return_status IN ('returned_unused','returned_partial')`);

    const issuedByGroup = await db.execute(sql`
      SELECT bg.full_label, COUNT(*) AS cnt
      FROM bb_blood_issues bi
      JOIN bb_blood_bags b ON b.id = bi.bag_id
      LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
      GROUP BY bg.full_label ORDER BY cnt DESC
    `);

    const issuedByComponent = await db.execute(sql`
      SELECT bc.component_name, COUNT(*) AS cnt
      FROM bb_blood_issues bi
      JOIN bb_blood_bags b ON b.id = bi.bag_id
      LEFT JOIN blood_components bc ON bc.id = b.component_id
      GROUP BY bc.component_name ORDER BY cnt DESC
    `);

    const monthlyIssues = await db.execute(sql`
      SELECT TO_CHAR(issue_date, 'YYYY-MM') AS month, COUNT(*) AS cnt
      FROM bb_blood_issues
      WHERE issue_date >= NOW() - INTERVAL '12 months'
      GROUP BY month ORDER BY month
    `);

    const crossmatchToTransfusion = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM bb_crossmatch)::float /
        NULLIF((SELECT COUNT(*) FROM bb_blood_issues WHERE return_status = 'transfused'), 0) AS ratio
    `);

    res.json({
      total_issued: parseInt((totalIssued.rows[0] as any).cnt),
      total_transfused: parseInt((totalTransfused.rows[0] as any).cnt),
      total_returned: parseInt((totalReturned.rows[0] as any).cnt),
      utilization_rate_pct: ((parseInt((totalTransfused.rows[0] as any).cnt) / Math.max(parseInt((totalIssued.rows[0] as any).cnt), 1)) * 100).toFixed(1),
      ct_ratio: parseFloat((crossmatchToTransfusion.rows[0] as any)?.ratio || "0").toFixed(2),
      issued_by_group: issuedByGroup.rows,
      issued_by_component: issuedByComponent.rows,
      monthly_issues: monthlyIssues.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/reports/tti-positivity", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const byTest = await db.execute(sql`
      SELECT tt.test_name, tt.test_code,
        COUNT(*) AS total_tested,
        COUNT(*) FILTER (WHERE tr.result = 'reactive') AS reactive,
        COUNT(*) FILTER (WHERE tr.result = 'non_reactive') AS non_reactive,
        ROUND(COUNT(*) FILTER (WHERE tr.result = 'reactive')::numeric / NULLIF(COUNT(*), 0) * 100, 2) AS positivity_pct
      FROM bb_tti_results tr
      JOIN tti_tests tt ON tt.id = tr.tti_test_id
      GROUP BY tt.test_name, tt.test_code
      ORDER BY positivity_pct DESC NULLS LAST
    `);

    const monthlyPositivity = await db.execute(sql`
      SELECT TO_CHAR(test_date, 'YYYY-MM') AS month,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE result = 'reactive') AS reactive
      FROM bb_tti_results
      WHERE test_date >= NOW() - INTERVAL '12 months'
      GROUP BY month ORDER BY month
    `);

    const overallRate = await db.execute(sql`
      SELECT
        COUNT(*) FILTER (WHERE result = 'reactive')::float /
        NULLIF(COUNT(*), 0) * 100 AS rate
      FROM bb_tti_results
    `);

    res.json({
      by_test: byTest.rows,
      monthly_positivity: monthlyPositivity.rows,
      overall_positivity_pct: parseFloat((overallRate.rows[0] as any)?.rate || "0").toFixed(2),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/reports/component-production", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const byComponent = await db.execute(sql`
      SELECT bc.component_name, bc.component_code, COUNT(*) AS cnt
      FROM bb_blood_bags b
      JOIN blood_components bc ON bc.id = b.component_id
      GROUP BY bc.component_name, bc.component_code
      ORDER BY cnt DESC
    `);

    const monthlySeparation = await db.execute(sql`
      SELECT TO_CHAR(separation_date, 'YYYY-MM') AS month,
        COUNT(*) AS separations,
        SUM(components_produced) AS components
      FROM bb_component_separation
      WHERE separation_date >= NOW() - INTERVAL '12 months'
      GROUP BY month ORDER BY month
    `);

    const processingByType = await db.execute(sql`
      SELECT processing_type, COUNT(*) AS cnt,
        COUNT(*) FILTER (WHERE processing_status = 'completed') AS completed
      FROM bb_component_processing
      GROUP BY processing_type ORDER BY cnt DESC
    `);

    const qcSummary = await db.execute(sql`
      SELECT qc_type,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE result = 'pass') AS passed,
        COUNT(*) FILTER (WHERE result = 'fail') AS failed
      FROM bb_quality_control
      GROUP BY qc_type ORDER BY total DESC
    `);

    res.json({
      by_component: byComponent.rows,
      monthly_separation: monthlySeparation.rows,
      processing_by_type: processingByType.rows,
      qc_summary: qcSummary.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// STAGE 9: HEMOVIGILANCE & REGULATORY
// ═══════════════════════════════════════════════════════════════════════

router.post("/blood-bank/transfusion-reactions", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      transfusion_id, issue_id, bag_id, patient_mrn, patient_name,
      reaction_category, reaction_severity, imputability,
      onset_time, symptoms, clinical_findings, lab_findings,
      management_actions, outcome, reported_by
    } = req.body;

    if (!bag_id || !patient_mrn || !reaction_category || !reaction_severity) {
      res.status(400).json({ error: "bag_id, patient_mrn, reaction_category, and reaction_severity are required" });
      return;
    }

    const result = await db.execute(sql`
      INSERT INTO bb_transfusion_reactions (
        transfusion_id, issue_id, bag_id, patient_mrn, patient_name,
        reaction_category, reaction_severity, imputability,
        onset_time, symptoms, clinical_findings, lab_findings,
        management_actions, outcome, reported_by
      ) VALUES (
        ${transfusion_id || null}, ${issue_id || null}, ${bag_id}, ${patient_mrn}, ${patient_name || null},
        ${reaction_category}, ${reaction_severity}, ${imputability || null},
        ${onset_time || null}, ${symptoms || null}, ${clinical_findings || null},
        ${lab_findings || null}, ${management_actions || null}, ${outcome || null},
        ${reported_by || null}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/transfusion-reactions", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status } = req.query;
    const validStatuses = ["pending", "under_investigation", "completed", "closed"];
    const statusFilter = (status && status !== "all" && validStatuses.includes(String(status)))
      ? sql`AND tr.investigation_status = ${String(status)}`
      : sql``;

    const result = await db.execute(sql`
      SELECT tr.*, b.bag_number, bg.full_label AS blood_group_label
      FROM bb_transfusion_reactions tr
      JOIN bb_blood_bags b ON b.id = tr.bag_id
      LEFT JOIN blood_groups bg ON bg.id = b.blood_group_id
      WHERE 1=1 ${statusFilter}
      ORDER BY tr.reported_date DESC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/transfusion-reactions/:id/investigate", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }

    const {
      investigation_status, investigation_findings, investigated_by,
      corrective_actions, preventive_actions, shot_reported, shot_reference,
      notified_to_authority
    } = req.body;

    const result = await db.execute(sql`
      UPDATE bb_transfusion_reactions SET
        investigation_status = COALESCE(${investigation_status || null}, investigation_status),
        investigation_findings = COALESCE(${investigation_findings || null}, investigation_findings),
        investigated_by = COALESCE(${investigated_by || null}, investigated_by),
        investigation_date = CASE WHEN ${investigation_status} IN ('completed','closed') THEN NOW() ELSE investigation_date END,
        corrective_actions = COALESCE(${corrective_actions || null}, corrective_actions),
        preventive_actions = COALESCE(${preventive_actions || null}, preventive_actions),
        shot_reported = COALESCE(${shot_reported ?? null}, shot_reported),
        shot_reference = COALESCE(${shot_reference || null}, shot_reference),
        notified_to_authority = COALESCE(${notified_to_authority ?? null}, notified_to_authority),
        notification_date = CASE WHEN ${notified_to_authority} = true THEN NOW() ELSE notification_date END,
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/transfusion-reactions/summary", requireAuth, requireRbac("ipd",null,null,"view"), async (_req: Request, res: Response): Promise<void> => {
  try {
    const total = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_transfusion_reactions`);
    const pending = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_transfusion_reactions WHERE investigation_status = 'pending'`);
    const underInvestigation = await db.execute(sql`SELECT COUNT(*) AS cnt FROM bb_transfusion_reactions WHERE investigation_status = 'under_investigation'`);

    const byCategory = await db.execute(sql`
      SELECT reaction_category, COUNT(*) AS cnt
      FROM bb_transfusion_reactions GROUP BY reaction_category ORDER BY cnt DESC
    `);

    const bySeverity = await db.execute(sql`
      SELECT reaction_severity, COUNT(*) AS cnt
      FROM bb_transfusion_reactions GROUP BY reaction_severity ORDER BY cnt DESC
    `);

    res.json({
      total: parseInt((total.rows[0] as any).cnt),
      pending: parseInt((pending.rows[0] as any).cnt),
      under_investigation: parseInt((underInvestigation.rows[0] as any).cnt),
      by_category: byCategory.rows,
      by_severity: bySeverity.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/lookback-traceback", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      case_type, trigger_event, donor_id, patient_mrn,
      bag_ids, affected_components, initiated_by
    } = req.body;

    if (!case_type || !trigger_event) {
      res.status(400).json({ error: "case_type and trigger_event are required" });
      return;
    }

    const refNum = (case_type === "lookback" ? "LB" : "TB") + "-" + Date.now().toString(36).toUpperCase();

    const result = await db.execute(sql`
      INSERT INTO bb_lookback_traceback (
        case_type, reference_number, trigger_event, donor_id, patient_mrn,
        bag_ids, affected_components, initiated_by
      ) VALUES (
        ${case_type}, ${refNum}, ${trigger_event},
        ${donor_id || null}, ${patient_mrn || null},
        ${bag_ids || null}, ${affected_components || null},
        ${initiated_by || null}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/lookback-traceback", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { case_type } = req.query;
    const validTypes = ["lookback", "traceback"];
    const typeFilter = (case_type && case_type !== "all" && validTypes.includes(String(case_type)))
      ? sql`AND lt.case_type = ${String(case_type)}`
      : sql``;

    const result = await db.execute(sql`
      SELECT lt.*, d.first_name, d.last_name, d.donor_id AS donor_code
      FROM bb_lookback_traceback lt
      LEFT JOIN bb_donors d ON d.id = lt.donor_id
      WHERE 1=1 ${typeFilter}
      ORDER BY lt.created_at DESC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/lookback-traceback/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }

    const {
      investigation_status, findings, actions_taken,
      recipients_notified, recipients_tested,
      follow_up_required, follow_up_notes, completed_by
    } = req.body;

    const result = await db.execute(sql`
      UPDATE bb_lookback_traceback SET
        investigation_status = COALESCE(${investigation_status || null}, investigation_status),
        findings = COALESCE(${findings || null}, findings),
        actions_taken = COALESCE(${actions_taken || null}, actions_taken),
        recipients_notified = COALESCE(${recipients_notified ?? null}, recipients_notified),
        recipients_tested = COALESCE(${recipients_tested ?? null}, recipients_tested),
        follow_up_required = COALESCE(${follow_up_required ?? null}, follow_up_required),
        follow_up_notes = COALESCE(${follow_up_notes || null}, follow_up_notes),
        completed_by = COALESCE(${completed_by || null}, completed_by),
        completed_date = CASE WHEN ${investigation_status} IN ('completed','closed') THEN NOW() ELSE completed_date END,
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/regulatory-compliance", requireAuth, requireRbac("ipd",null,null,"create"), async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      compliance_type, title, description, due_date,
      responsible_person, authority_name, reference_number
    } = req.body;

    if (!compliance_type || !title || !due_date) {
      res.status(400).json({ error: "compliance_type, title, and due_date are required" });
      return;
    }

    const result = await db.execute(sql`
      INSERT INTO bb_regulatory_compliance (
        compliance_type, title, description, due_date,
        responsible_person, authority_name, reference_number
      ) VALUES (
        ${compliance_type}, ${title}, ${description || null}, ${due_date},
        ${responsible_person || null}, ${authority_name || null}, ${reference_number || null}
      ) RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/blood-bank/regulatory-compliance", requireAuth, requireRbac("ipd",null,null,"view"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { status } = req.query;
    const validStatuses = ["pending", "in_progress", "completed", "waived"];
    let statusFilter = sql``;

    if (status === "overdue") {
      statusFilter = sql`AND compliance_status NOT IN ('completed', 'waived') AND due_date < NOW()`;
    } else if (status && status !== "all" && validStatuses.includes(String(status))) {
      statusFilter = sql`AND compliance_status = ${String(status)}`;
    }

    const result = await db.execute(sql`
      SELECT * FROM bb_regulatory_compliance
      WHERE 1=1 ${statusFilter}
      ORDER BY due_date ASC LIMIT 50
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/regulatory-compliance/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req: Request, res: Response): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }

    const { compliance_status, completed_date, remarks } = req.body;

    const result = await db.execute(sql`
      UPDATE bb_regulatory_compliance SET
        compliance_status = COALESCE(${compliance_status || null}, compliance_status),
        completed_date = COALESCE(${completed_date || null}, completed_date),
        remarks = COALESCE(${remarks || null}, remarks),
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
