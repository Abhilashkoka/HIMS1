import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";

const router = Router();

// ─── BLOOD BANK CONFIG ─────────────────────────────────────────────────

router.get("/blood-bank/config", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM blood_bank_config ORDER BY id LIMIT 1`);
    res.json(result.rows[0] || null);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/config", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.get("/blood-bank/components", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM blood_components ORDER BY component_code`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/components", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/blood-bank/components/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/blood-bank/blood-groups", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM blood_groups ORDER BY id`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/blood-bank/blood-groups/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/blood-bank/tti-tests", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`SELECT * FROM tti_tests ORDER BY is_mandatory DESC, test_code`);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/blood-bank/tti-tests", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/blood-bank/tti-tests/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/blood-bank/storage-equipment", requireAuth, async (_req: Request, res: Response): Promise<void> => {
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

router.post("/blood-bank/storage-equipment", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/blood-bank/storage-equipment/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/blood-bank/deferrals", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.post("/blood-bank/deferrals", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.put("/blood-bank/deferrals/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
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

router.get("/blood-bank/compatibility-matrix", requireAuth, async (req: Request, res: Response): Promise<void> => {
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

router.get("/blood-bank/alerts", requireAuth, async (_req: Request, res: Response): Promise<void> => {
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

router.get("/blood-bank/stock-summary", requireAuth, async (_req: Request, res: Response): Promise<void> => {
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

export default router;
