import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";

const router = Router();

// ==================== STAGE 1: FLEET CONFIG ====================

router.get("/fleet/config", requireAuth, async (req: Request, res: Response) => {
  try {
    const branchId = req.query.branch_id || req.user?.branchId || 1;
    const result = await db.execute(sql`SELECT * FROM fleet_config WHERE branch_id=${branchId} LIMIT 1`);
    res.json(result.rows[0] || null);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/config", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const existing = await db.execute(sql`SELECT id FROM fleet_config WHERE branch_id=${b.branch_id ?? 1} LIMIT 1`);
    if (existing.rows.length > 0) {
      await db.execute(sql`UPDATE fleet_config SET fleet_manager_id=${b.fleet_manager_id ?? null}, control_room_phone=${b.control_room_phone ?? null}, emergency_dispatch_target_mins=${b.emergency_dispatch_target_mins ?? 3}, gps_offline_alert_mins=${b.gps_offline_alert_mins ?? 10}, fuel_low_threshold_percent=${b.fuel_low_threshold_percent ?? 25}, maintenance_due_km_alert=${b.maintenance_due_km_alert ?? 500}, maintenance_due_days_alert=${b.maintenance_due_days_alert ?? 30}, inter_branch_sharing_enabled=${b.inter_branch_sharing_enabled ?? false}, admin_booking_requires_approval=${b.admin_booking_requires_approval ?? true}, staff_transport_enabled=${b.staff_transport_enabled ?? false}, driver_app_gps_interval_seconds=${b.driver_app_gps_interval_seconds ?? 30} WHERE id=${existing.rows[0].id}`);
      res.json({ message: "Config updated" });
    } else {
      await db.execute(sql`INSERT INTO fleet_config (org_id, branch_id, fleet_manager_id, control_room_phone, emergency_dispatch_target_mins, inter_branch_sharing_enabled, admin_booking_requires_approval, staff_transport_enabled) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.fleet_manager_id ?? null}, ${b.control_room_phone ?? null}, ${b.emergency_dispatch_target_mins ?? 3}, ${b.inter_branch_sharing_enabled ?? false}, ${b.admin_booking_requires_approval ?? true}, ${b.staff_transport_enabled ?? false})`);
      res.json({ message: "Config created" });
    }
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 1: VEHICLES CRUD ====================

router.get("/fleet/vehicles", requireAuth, async (req: Request, res: Response) => {
  try {
    const { fleet_type, vehicle_type, status, branch_id, shared } = req.query;
    let q = `SELECT v.*, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_vehicles v LEFT JOIN fleet_drivers d ON d.id = v.current_driver_id WHERE v.is_active = true`;
    const params: any[] = [];
    let idx = 1;
    if (fleet_type) { q += ` AND v.fleet_type = $${idx++}`; params.push(fleet_type); }
    if (vehicle_type) { q += ` AND v.vehicle_type = $${idx++}`; params.push(vehicle_type); }
    if (status) { q += ` AND v.status = $${idx++}`; params.push(status); }
    if (branch_id) { q += ` AND (v.branch_id = $${idx} OR v.shared_across_branches = true)`; params.push(branch_id); idx++; }
    if (shared === "true") { q += ` AND v.shared_across_branches = true`; }
    q += ` ORDER BY v.created_at DESC`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ vehicles: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/vehicles/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM fleet_vehicles WHERE id=${req.params.id}`);
    if (!result.rows.length) { res.status(404).json({ error: "Vehicle not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/vehicles", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_vehicles WHERE branch_id=${b.branch_id ?? 1}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const vehicleNumber = `VEH/${b.branch_id ?? 1}/${num}`;
    const result = await db.execute(sql`INSERT INTO fleet_vehicles (org_id, branch_id, vehicle_number, registration_number, vehicle_name, fleet_type, vehicle_type, make, model, year, color, chassis_number, engine_number, fuel_type, seating_capacity, stretcher_capacity, owning_branch_id, shared_across_branches, shared_with_branch_ids, equipment_list, insurance_policy_number, insurance_provider, insurance_valid_upto, fitness_certificate_number, fitness_valid_upto, puc_number, puc_valid_upto, permit_type, permit_number, permit_valid_upto, drug_license_number, drug_license_valid_upto, ais125_compliant, state_ems_empanelment, empanelment_108_102, current_odometer_km, service_interval_km, service_interval_days, status, created_by) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${vehicleNumber}, ${b.registration_number ?? null}, ${b.vehicle_name ?? null}, ${b.fleet_type ?? "medical"}, ${b.vehicle_type}, ${b.make ?? null}, ${b.model ?? null}, ${b.year ?? null}, ${b.color ?? null}, ${b.chassis_number ?? null}, ${b.engine_number ?? null}, ${b.fuel_type ?? "diesel"}, ${b.seating_capacity ?? 2}, ${b.stretcher_capacity ?? null}, ${b.owning_branch_id ?? b.branch_id ?? 1}, ${b.shared_across_branches ?? false}, ${b.shared_with_branch_ids ? JSON.stringify(b.shared_with_branch_ids) : null}, ${b.equipment_list ? JSON.stringify(b.equipment_list) : null}, ${b.insurance_policy_number ?? null}, ${b.insurance_provider ?? null}, ${b.insurance_valid_upto ?? null}, ${b.fitness_certificate_number ?? null}, ${b.fitness_valid_upto ?? null}, ${b.puc_number ?? null}, ${b.puc_valid_upto ?? null}, ${b.permit_type ?? null}, ${b.permit_number ?? null}, ${b.permit_valid_upto ?? null}, ${b.drug_license_number ?? null}, ${b.drug_license_valid_upto ?? null}, ${b.ais125_compliant ?? false}, ${b.state_ems_empanelment ?? false}, ${b.empanelment_108_102 ?? false}, ${b.current_odometer_km ?? 0}, ${b.service_interval_km ?? 5000}, ${b.service_interval_days ?? 90}, ${b.status ?? "available"}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/vehicles/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE fleet_vehicles SET registration_number=COALESCE(${b.registration_number ?? null}, registration_number), vehicle_name=COALESCE(${b.vehicle_name ?? null}, vehicle_name), fleet_type=COALESCE(${b.fleet_type ?? null}, fleet_type), vehicle_type=COALESCE(${b.vehicle_type ?? null}, vehicle_type), make=COALESCE(${b.make ?? null}, make), model=COALESCE(${b.model ?? null}, model), year=COALESCE(${b.year ?? null}, year), color=COALESCE(${b.color ?? null}, color), fuel_type=COALESCE(${b.fuel_type ?? null}, fuel_type), seating_capacity=COALESCE(${b.seating_capacity ?? null}, seating_capacity), stretcher_capacity=${b.stretcher_capacity ?? null}, shared_across_branches=COALESCE(${b.shared_across_branches ?? null}, shared_across_branches), status=COALESCE(${b.status ?? null}, status), grounded_reason=${b.grounded_reason ?? null}, current_odometer_km=COALESCE(${b.current_odometer_km ?? null}, current_odometer_km), insurance_policy_number=COALESCE(${b.insurance_policy_number ?? null}, insurance_policy_number), insurance_valid_upto=COALESCE(${b.insurance_valid_upto ?? null}, insurance_valid_upto), fitness_valid_upto=COALESCE(${b.fitness_valid_upto ?? null}, fitness_valid_upto), puc_valid_upto=COALESCE(${b.puc_valid_upto ?? null}, puc_valid_upto), permit_valid_upto=COALESCE(${b.permit_valid_upto ?? null}, permit_valid_upto), ais125_compliant=COALESCE(${b.ais125_compliant ?? null}, ais125_compliant) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM fleet_vehicles WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 1: DRIVERS CRUD ====================

router.get("/fleet/drivers", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status, branch_id } = req.query;
    let q = `SELECT * FROM fleet_drivers WHERE is_active = true`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND status = $${idx++}`; params.push(status); }
    if (branch_id) { q += ` AND (branch_id = $${idx} OR can_cross_branch = true)`; params.push(branch_id); idx++; }
    q += ` ORDER BY first_name`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ drivers: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/drivers", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_drivers WHERE branch_id=${b.branch_id ?? 1}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const driverNumber = `DRV/${b.branch_id ?? 1}/${num}`;
    const result = await db.execute(sql`INSERT INTO fleet_drivers (org_id, branch_id, driver_number, employee_id, first_name, last_name, date_of_birth, gender, phone, alternate_phone, email, address, city, state, pincode, license_number, license_type, license_valid_upto, blood_group, emt_certified, defensive_driving_trained, emergency_driving_trained, assigned_branch_id, can_drive_vehicle_types, can_cross_branch, status, created_by) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${driverNumber}, ${b.employee_id ?? null}, ${b.first_name}, ${b.last_name}, ${b.date_of_birth ?? null}, ${b.gender ?? null}, ${b.phone}, ${b.alternate_phone ?? null}, ${b.email ?? null}, ${b.address ?? null}, ${b.city ?? null}, ${b.state ?? null}, ${b.pincode ?? null}, ${b.license_number}, ${b.license_type ?? "HMV"}, ${b.license_valid_upto}, ${b.blood_group ?? null}, ${b.emt_certified ?? false}, ${b.defensive_driving_trained ?? false}, ${b.emergency_driving_trained ?? false}, ${b.assigned_branch_id ?? b.branch_id ?? 1}, ${b.can_drive_vehicle_types ? JSON.stringify(b.can_drive_vehicle_types) : "[]"}, ${b.can_cross_branch ?? false}, 'available', ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/drivers/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE fleet_drivers SET first_name=COALESCE(${b.first_name ?? null}, first_name), last_name=COALESCE(${b.last_name ?? null}, last_name), phone=COALESCE(${b.phone ?? null}, phone), license_number=COALESCE(${b.license_number ?? null}, license_number), license_type=COALESCE(${b.license_type ?? null}, license_type), license_valid_upto=COALESCE(${b.license_valid_upto ?? null}, license_valid_upto), blood_group=COALESCE(${b.blood_group ?? null}, blood_group), emt_certified=COALESCE(${b.emt_certified ?? null}, emt_certified), status=COALESCE(${b.status ?? null}, status), inactive_reason=${b.inactive_reason ?? null}, can_cross_branch=COALESCE(${b.can_cross_branch ?? null}, can_cross_branch), medical_fitness_valid_upto=COALESCE(${b.medical_fitness_valid_upto ?? null}, medical_fitness_valid_upto) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM fleet_drivers WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 1: CREW MEMBERS CRUD ====================

router.get("/fleet/crew", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status, crew_type } = req.query;
    let q = `SELECT * FROM fleet_crew_members WHERE is_active = true`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND status = $${idx++}`; params.push(status); }
    if (crew_type) { q += ` AND crew_type = $${idx++}`; params.push(crew_type); }
    q += ` ORDER BY first_name`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ crew: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/crew", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO fleet_crew_members (org_id, branch_id, user_id, first_name, last_name, crew_type, qualification, emt_level, certification_number, certification_valid_upto, assigned_branch_id, can_cross_branch, phone, created_by) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.user_id ?? null}, ${b.first_name}, ${b.last_name}, ${b.crew_type}, ${b.qualification ?? null}, ${b.emt_level ?? null}, ${b.certification_number ?? null}, ${b.certification_valid_upto ?? null}, ${b.assigned_branch_id ?? 1}, ${b.can_cross_branch ?? false}, ${b.phone ?? null}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/crew/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE fleet_crew_members SET first_name=COALESCE(${b.first_name ?? null}, first_name), last_name=COALESCE(${b.last_name ?? null}, last_name), crew_type=COALESCE(${b.crew_type ?? null}, crew_type), qualification=COALESCE(${b.qualification ?? null}, qualification), emt_level=COALESCE(${b.emt_level ?? null}, emt_level), status=COALESCE(${b.status ?? null}, status), phone=COALESCE(${b.phone ?? null}, phone), can_cross_branch=COALESCE(${b.can_cross_branch ?? null}, can_cross_branch) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM fleet_crew_members WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 1: EQUIPMENT CHECKS ====================

router.get("/fleet/vehicles/:vehicleId/equipment-checks", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM fleet_vehicle_equipment_checks WHERE vehicle_id=${req.params.vehicleId} ORDER BY check_date DESC, check_time DESC LIMIT 50`);
    res.json({ checks: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/vehicles/:vehicleId/equipment-checks", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO fleet_vehicle_equipment_checks (vehicle_id, check_type, items, overall_status, defects_noted, action_taken, checked_by) VALUES (${req.params.vehicleId}, ${b.check_type ?? "daily"}, ${JSON.stringify(b.items ?? [])}, ${b.overall_status ?? "ready"}, ${b.defects_noted ?? null}, ${b.action_taken ?? null}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 1: DRUG KIT INVENTORY ====================

router.get("/fleet/vehicles/:vehicleId/drug-kit", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM fleet_drug_kit_inventory WHERE vehicle_id=${req.params.vehicleId} ORDER BY drug_name`);
    res.json({ drugs: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/vehicles/:vehicleId/drug-kit", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO fleet_drug_kit_inventory (vehicle_id, drug_name, generic_name, schedule, quantity_current, quantity_minimum, unit, expiry_date, batch_number, restocked_by, last_restocked_date) VALUES (${req.params.vehicleId}, ${b.drug_name}, ${b.generic_name ?? null}, ${b.schedule ?? "OTC"}, ${b.quantity_current ?? 0}, ${b.quantity_minimum ?? 1}, ${b.unit ?? "units"}, ${b.expiry_date ?? null}, ${b.batch_number ?? null}, ${req.user?.userId ?? null}, CURRENT_DATE) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/drug-kit/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE fleet_drug_kit_inventory SET quantity_current=COALESCE(${b.quantity_current ?? null}, quantity_current), expiry_date=COALESCE(${b.expiry_date ?? null}, expiry_date), batch_number=COALESCE(${b.batch_number ?? null}, batch_number), last_restocked_date=CURRENT_DATE, restocked_by=${req.user?.userId ?? null} WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM fleet_drug_kit_inventory WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: EMERGENCY CALLS CRUD ====================

router.get("/fleet/emergency-calls", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status, severity, branch_id, date } = req.query;
    let q = `SELECT c.*, v.registration_number, v.vehicle_name, v.vehicle_type, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_emergency_calls c LEFT JOIN fleet_vehicles v ON v.id = c.dispatched_vehicle_id LEFT JOIN fleet_drivers d ON d.id = c.dispatched_driver_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND c.status = $${idx++}`; params.push(status); }
    if (severity) { q += ` AND c.severity = $${idx++}`; params.push(severity); }
    if (branch_id) { q += ` AND c.branch_id = $${idx++}`; params.push(branch_id); }
    if (date) { q += ` AND DATE(c.call_received_at) = $${idx++}`; params.push(date); }
    q += ` ORDER BY c.call_received_at DESC LIMIT 200`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ calls: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/emergency-calls/active", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT c.*, v.registration_number, v.vehicle_name, v.vehicle_type, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_emergency_calls c LEFT JOIN fleet_vehicles v ON v.id = c.dispatched_vehicle_id LEFT JOIN fleet_drivers d ON d.id = c.dispatched_driver_id WHERE c.status NOT IN ('completed', 'cancelled') ORDER BY CASE c.severity WHEN 'P1_critical' THEN 1 WHEN 'P2_urgent' THEN 2 ELSE 3 END, c.call_received_at`);
    res.json({ calls: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/emergency-calls/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const call = await db.execute(sql`SELECT c.*, v.registration_number, v.vehicle_name, v.vehicle_type, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_emergency_calls c LEFT JOIN fleet_vehicles v ON v.id = c.dispatched_vehicle_id LEFT JOIN fleet_drivers d ON d.id = c.dispatched_driver_id WHERE c.id=${req.params.id}`);
    if (!call.rows.length) { res.status(404).json({ error: "Call not found" }); return; }
    const timeline = await db.execute(sql`SELECT * FROM fleet_call_status_timeline WHERE call_id=${req.params.id} ORDER BY status_time`);
    const vitals = await db.execute(sql`SELECT * FROM fleet_pre_hospital_vitals WHERE call_id=${req.params.id} ORDER BY sequence_number`);
    const interventions = await db.execute(sql`SELECT * FROM fleet_pre_hospital_interventions WHERE call_id=${req.params.id} ORDER BY performed_at`);
    res.json({ ...call.rows[0], timeline: timeline.rows, vitals: vitals.rows, interventions: interventions.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/emergency-calls", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const yr = new Date().getFullYear();
    const branchId = b.branch_id ?? 1;
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_emergency_calls WHERE branch_id=${branchId} AND EXTRACT(YEAR FROM created_at)=${yr}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(6, "0");
    const callNumber = `CALL/${yr}/${branchId}/${num}`;

    let severity = b.severity ?? "P2_urgent";
    if (!b.severity) {
      const critTypes = ["cardiac", "stroke", "drowning", "burns"];
      if (critTypes.includes(b.emergency_type) && (b.patient_condition === "unconscious" || b.breathing === "no")) {
        severity = "P1_critical";
      } else if (b.emergency_type === "non_emergency_transport") {
        severity = "P3_non_urgent";
      }
    }

    const result = await db.execute(sql`INSERT INTO fleet_emergency_calls (org_id, branch_id, call_number, call_received_by, caller_name, caller_phone, call_source, patient_name, patient_age, patient_gender, patient_count, pickup_address, pickup_landmark, pickup_city, pickup_lat, pickup_lng, emergency_type, emergency_description, patient_condition, breathing, bleeding, severity, destination_hospital_name, destination_address, status) VALUES (${b.org_id ?? 1}, ${branchId}, ${callNumber}, ${req.user?.userId ?? null}, ${b.caller_name ?? null}, ${b.caller_phone ?? null}, ${b.call_source ?? "inbound_phone"}, ${b.patient_name ?? null}, ${b.patient_age ?? null}, ${b.patient_gender ?? null}, ${b.patient_count ?? 1}, ${b.pickup_address}, ${b.pickup_landmark ?? null}, ${b.pickup_city ?? null}, ${b.pickup_lat ?? null}, ${b.pickup_lng ?? null}, ${b.emergency_type ?? "other"}, ${b.emergency_description ?? null}, ${b.patient_condition ?? "unknown"}, ${b.breathing ?? "unknown"}, ${b.bleeding ?? "none"}, ${severity}, ${b.destination_hospital_name ?? null}, ${b.destination_address ?? null}, 'call_received') RETURNING *`);

    await db.execute(sql`INSERT INTO fleet_call_status_timeline (call_id, status, updated_by, source, notes) VALUES (${result.rows[0].id}, 'call_received', ${req.user?.userId ?? null}, 'control_room', 'Call received')`);

    res.json({ ...result.rows[0], suggested_severity: severity });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: DISPATCH ====================

router.post("/fleet/emergency-calls/:id/dispatch", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const callId = req.params.id;

    const callRes = await db.execute(sql`SELECT * FROM fleet_emergency_calls WHERE id=${callId}`);
    if (!callRes.rows.length) { res.status(404).json({ error: "Call not found" }); return; }
    const call = callRes.rows[0] as any;

    if (b.vehicle_id) {
      const veh = await db.execute(sql`SELECT * FROM fleet_vehicles WHERE id=${b.vehicle_id} AND status='available'`);
      if (!veh.rows.length) { res.status(400).json({ error: "Vehicle not available" }); return; }
    }

    if (b.driver_id) {
      const drv = await db.execute(sql`SELECT * FROM fleet_drivers WHERE id=${b.driver_id} AND status='available'`);
      if (!drv.rows.length) { res.status(400).json({ error: "Driver not available or inactive" }); return; }
    }

    const now = new Date();
    const callReceivedAt = new Date(call.call_received_at);
    const delayMins = parseFloat(((now.getTime() - callReceivedAt.getTime()) / 60000).toFixed(2));

    const configRes = await db.execute(sql`SELECT emergency_dispatch_target_mins FROM fleet_config WHERE branch_id=${call.branch_id} LIMIT 1`);
    const targetMins = (configRes.rows[0] as any)?.emergency_dispatch_target_mins ?? 3;
    const targetMet = delayMins <= targetMins;

    await db.execute(sql`UPDATE fleet_emergency_calls SET dispatched_vehicle_id=${b.vehicle_id ?? null}, dispatched_driver_id=${b.driver_id ?? null}, dispatched_crew=${b.crew_ids ? JSON.stringify(b.crew_ids) : null}, dispatched_at=NOW(), dispatch_delay_mins=${delayMins}, dispatch_target_met=${targetMet}, status='dispatched' WHERE id=${callId}`);

    if (b.vehicle_id) {
      await db.execute(sql`UPDATE fleet_vehicles SET status='dispatched', current_driver_id=${b.driver_id ?? null} WHERE id=${b.vehicle_id}`);
    }
    if (b.driver_id) {
      await db.execute(sql`UPDATE fleet_drivers SET status='on_duty', current_vehicle_id=${b.vehicle_id ?? null} WHERE id=${b.driver_id}`);
    }

    await db.execute(sql`INSERT INTO fleet_call_status_timeline (call_id, status, updated_by, source, notes) VALUES (${callId}, 'dispatched', ${req.user?.userId ?? null}, 'control_room', ${`Dispatched. Delay: ${delayMins} mins. Target ${targetMet ? "met" : "BREACHED"}`})`);

    res.json({ message: "Dispatched", dispatch_delay_mins: delayMins, dispatch_target_met: targetMet, target_mins: targetMins });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: STATUS UPDATE ====================

router.put("/fleet/emergency-calls/:id/status", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const callId = req.params.id;
    const newStatus = b.status;

    const validStatuses = ["call_received", "triaged", "dispatched", "en_route_scene", "arrived_scene", "patient_loaded", "en_route_hospital", "arrived_hospital", "completed", "cancelled"];
    if (!validStatuses.includes(newStatus)) { res.status(400).json({ error: "Invalid status" }); return; }

    const callRes = await db.execute(sql`SELECT * FROM fleet_emergency_calls WHERE id=${callId}`);
    if (!callRes.rows.length) { res.status(404).json({ error: "Call not found" }); return; }
    const call = callRes.rows[0] as any;

    const timeField: Record<string, string> = {
      en_route_scene: "vehicle_en_route_at",
      arrived_scene: "vehicle_arrived_scene_at",
      patient_loaded: "patient_loaded_at",
      en_route_hospital: "vehicle_en_route_hospital_at",
      arrived_hospital: "vehicle_arrived_hospital_at",
      completed: "patient_handover_at",
    };

    const tf = timeField[newStatus];
    await db.execute(sql`UPDATE fleet_emergency_calls SET
      status=${newStatus},
      vehicle_en_route_at = CASE WHEN ${tf === "vehicle_en_route_at"} THEN NOW() ELSE vehicle_en_route_at END,
      vehicle_arrived_scene_at = CASE WHEN ${tf === "vehicle_arrived_scene_at"} THEN NOW() ELSE vehicle_arrived_scene_at END,
      patient_loaded_at = CASE WHEN ${tf === "patient_loaded_at"} THEN NOW() ELSE patient_loaded_at END,
      vehicle_en_route_hospital_at = CASE WHEN ${tf === "vehicle_en_route_hospital_at"} THEN NOW() ELSE vehicle_en_route_hospital_at END,
      vehicle_arrived_hospital_at = CASE WHEN ${tf === "vehicle_arrived_hospital_at"} THEN NOW() ELSE vehicle_arrived_hospital_at END,
      patient_handover_at = CASE WHEN ${tf === "patient_handover_at"} THEN NOW() ELSE patient_handover_at END,
      outcome = CASE WHEN ${newStatus === "completed"} THEN COALESCE(${b.outcome ?? null}, outcome) ELSE outcome END,
      handover_notes = CASE WHEN ${newStatus === "completed"} THEN COALESCE(${b.handover_notes ?? null}, handover_notes) ELSE handover_notes END,
      cancellation_reason = CASE WHEN ${newStatus === "cancelled"} THEN ${b.cancellation_reason ?? null} ELSE cancellation_reason END,
      cancelled_by = CASE WHEN ${newStatus === "cancelled"} THEN ${req.user?.userId ?? null} ELSE cancelled_by END,
      pre_alert_sent = CASE WHEN ${newStatus === "patient_loaded"} THEN true ELSE pre_alert_sent END,
      pre_alert_sent_at = CASE WHEN ${newStatus === "patient_loaded"} THEN NOW() ELSE pre_alert_sent_at END,
      patient_id = COALESCE(${b.patient_id ?? null}, patient_id)
      WHERE id=${callId}`);

    await db.execute(sql`INSERT INTO fleet_call_status_timeline (call_id, status, location_lat, location_lng, updated_by, source, notes) VALUES (${callId}, ${newStatus}, ${b.location_lat ?? null}, ${b.location_lng ?? null}, ${req.user?.userId ?? null}, ${b.source ?? "control_room"}, ${b.notes ?? null})`);

    if (newStatus === "completed" || newStatus === "cancelled") {
      if (call.dispatched_vehicle_id) {
        await db.execute(sql`UPDATE fleet_vehicles SET status='available', current_driver_id=NULL WHERE id=${call.dispatched_vehicle_id}`);
      }
      if (call.dispatched_driver_id) {
        await db.execute(sql`UPDATE fleet_drivers SET status='available', current_vehicle_id=NULL, total_trips=total_trips+1, total_emergency_trips=total_emergency_trips+1 WHERE id=${call.dispatched_driver_id}`);
      }
    }

    res.json({ message: `Status updated to ${newStatus}` });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: PRE-HOSPITAL VITALS ====================

router.post("/fleet/emergency-calls/:callId/vitals", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const callId = req.params.callId;
    const seqRes = await db.execute(sql`SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next_seq FROM fleet_pre_hospital_vitals WHERE call_id=${callId}`);
    const seq = (seqRes.rows[0] as any).next_seq;
    const gcsTotal = (b.gcs_eye ?? 0) + (b.gcs_verbal ?? 0) + (b.gcs_motor ?? 0);

    const result = await db.execute(sql`INSERT INTO fleet_pre_hospital_vitals (call_id, patient_id, recorded_by, sequence_number, bp_systolic, bp_diastolic, pulse_rate, pulse_rhythm, spo2, respiratory_rate, gcs_eye, gcs_verbal, gcs_motor, gcs_total, blood_glucose, temperature, pain_score, pupil_right, pupil_left, skin, notes) VALUES (${callId}, ${b.patient_id ?? null}, ${req.user?.userId ?? null}, ${seq}, ${b.bp_systolic ?? null}, ${b.bp_diastolic ?? null}, ${b.pulse_rate ?? null}, ${b.pulse_rhythm ?? null}, ${b.spo2 ?? null}, ${b.respiratory_rate ?? null}, ${b.gcs_eye ?? null}, ${b.gcs_verbal ?? null}, ${b.gcs_motor ?? null}, ${gcsTotal || null}, ${b.blood_glucose ?? null}, ${b.temperature ?? null}, ${b.pain_score ?? null}, ${b.pupil_right ?? null}, ${b.pupil_left ?? null}, ${b.skin ?? null}, ${b.notes ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: PRE-HOSPITAL INTERVENTIONS ====================

router.post("/fleet/emergency-calls/:callId/interventions", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO fleet_pre_hospital_interventions (call_id, intervention_type, details, performed_by, response) VALUES (${req.params.callId}, ${b.intervention_type}, ${b.details ?? null}, ${req.user?.userId ?? null}, ${b.response ?? "not_applicable"}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: DISPATCH KPIs ====================

router.get("/fleet/dispatch/kpis", requireAuth, async (req: Request, res: Response) => {
  try {
    const today = new Date().toISOString().split("T")[0];
    const stats = await db.execute(sql`SELECT COUNT(*) AS total_calls, COUNT(*) FILTER (WHERE severity='P1_critical') AS p1_count, COUNT(*) FILTER (WHERE severity='P2_urgent') AS p2_count, COUNT(*) FILTER (WHERE severity='P3_non_urgent') AS p3_count, COUNT(*) FILTER (WHERE status='completed') AS completed, COUNT(*) FILTER (WHERE status NOT IN ('completed','cancelled')) AS active, ROUND(AVG(dispatch_delay_mins)::numeric, 1) AS avg_dispatch_mins, COUNT(*) FILTER (WHERE dispatch_target_met=false) AS breaches FROM fleet_emergency_calls WHERE DATE(call_received_at)=${today}`);
    const fleet = await db.execute(sql`SELECT COUNT(*) AS total_vehicles, COUNT(*) FILTER (WHERE status='available') AS available, COUNT(*) FILTER (WHERE status='dispatched') AS dispatched, COUNT(*) FILTER (WHERE status='maintenance') AS maintenance, COUNT(*) FILTER (WHERE status='grounded') AS grounded FROM fleet_vehicles WHERE is_active=true`);
    const drivers = await db.execute(sql`SELECT COUNT(*) FILTER (WHERE status='available') AS available, COUNT(*) FILTER (WHERE status='on_duty') AS on_duty FROM fleet_drivers WHERE is_active=true`);
    res.json({ calls: stats.rows[0], fleet: fleet.rows[0], drivers: drivers.rows[0], date: today });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: AVAILABLE VEHICLES FOR DISPATCH ====================

router.get("/fleet/dispatch/available-vehicles", requireAuth, async (req: Request, res: Response) => {
  try {
    const { vehicle_type, branch_id } = req.query;
    let q = `SELECT v.*, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_vehicles v LEFT JOIN fleet_drivers d ON d.id = v.current_driver_id WHERE v.is_active = true AND v.status = 'available' AND v.fleet_type = 'medical'`;
    const params: any[] = [];
    let idx = 1;
    if (vehicle_type) { q += ` AND v.vehicle_type = $${idx++}`; params.push(vehicle_type); }
    if (branch_id) { q += ` AND (v.branch_id = $${idx} OR v.shared_across_branches = true)`; params.push(branch_id); idx++; }
    q += ` ORDER BY v.vehicle_type, v.vehicle_number`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ vehicles: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 3: TRANSFER REQUESTS CRUD ====================

router.get("/fleet/transfers", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status, direction, branch_id } = req.query;
    let q = `SELECT t.*, v.registration_number AS vehicle_reg, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_transfer_requests t LEFT JOIN fleet_vehicles v ON v.id = t.vehicle_id LEFT JOIN fleet_drivers d ON d.id = t.driver_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND t.status = $${idx++}`; params.push(status); }
    if (direction) { q += ` AND t.transfer_direction = $${idx++}`; params.push(direction); }
    if (branch_id) { q += ` AND t.branch_id = $${idx++}`; params.push(branch_id); }
    q += ` ORDER BY t.created_at DESC LIMIT 100`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ transfers: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/transfers/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const transfer = await db.execute(sql`SELECT t.*, v.registration_number AS vehicle_reg, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_transfer_requests t LEFT JOIN fleet_vehicles v ON v.id = t.vehicle_id LEFT JOIN fleet_drivers d ON d.id = t.driver_id WHERE t.id=${req.params.id}`);
    if (!transfer.rows.length) { res.status(404).json({ error: "Transfer not found" }); return; }
    const checklist = await db.execute(sql`SELECT * FROM fleet_transfer_checklist_items WHERE transfer_id=${req.params.id} ORDER BY item_category, id`);
    res.json({ ...transfer.rows[0], checklist: checklist.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/transfers", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const yr = new Date().getFullYear();
    const branchId = b.branch_id ?? 1;
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_transfer_requests WHERE branch_id=${branchId} AND EXTRACT(YEAR FROM created_at)=${yr}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const transferNumber = `TRF/${yr}/${branchId}/${num}`;

    const result = await db.execute(sql`INSERT INTO fleet_transfer_requests (org_id, branch_id, transfer_number, transfer_direction, patient_id, patient_name, patient_age, patient_gender, admission_id, referring_hospital_name, referring_doctor_name, referring_doctor_phone, referring_branch_id, receiving_hospital_name, receiving_hospital_address, receiving_doctor_name, receiving_doctor_phone, receiving_branch_id, bed_confirmed, bed_number, diagnosis, clinical_summary, reason_for_transfer, current_condition, ventilator_dependent, iv_lines, foley_catheter, blood_required, blood_units, special_equipment, crew_requirement, status, requested_by) VALUES (${b.org_id ?? 1}, ${branchId}, ${transferNumber}, ${b.transfer_direction ?? "outgoing"}, ${b.patient_id ?? null}, ${b.patient_name ?? null}, ${b.patient_age ?? null}, ${b.patient_gender ?? null}, ${b.admission_id ?? null}, ${b.referring_hospital_name ?? null}, ${b.referring_doctor_name ?? null}, ${b.referring_doctor_phone ?? null}, ${b.referring_branch_id ?? null}, ${b.receiving_hospital_name ?? null}, ${b.receiving_hospital_address ?? null}, ${b.receiving_doctor_name ?? null}, ${b.receiving_doctor_phone ?? null}, ${b.receiving_branch_id ?? null}, ${b.bed_confirmed ?? false}, ${b.bed_number ?? null}, ${b.diagnosis ?? null}, ${b.clinical_summary ?? null}, ${b.reason_for_transfer ?? null}, ${b.current_condition ?? "stable"}, ${b.ventilator_dependent ?? false}, ${b.iv_lines ?? false}, ${b.foley_catheter ?? false}, ${b.blood_required ?? false}, ${b.blood_units ?? null}, ${b.special_equipment ? JSON.stringify(b.special_equipment) : null}, ${b.crew_requirement ?? "driver_plus_attendant"}, 'requested', ${req.user?.userId ?? null}) RETURNING *`);

    const transferId = (result.rows[0] as any).id;

    const defaultChecklist = [
      { category: "documentation", name: "Informed consent signed by patient/guardian", mandatory: true },
      { category: "documentation", name: "Transfer summary prepared and signed by doctor", mandatory: true },
      { category: "documentation", name: "All investigation reports/images (copies)", mandatory: true },
      { category: "documentation", name: "Current medication list", mandatory: true },
      { category: "documentation", name: "Blood group card", mandatory: true },
      { category: "documentation", name: "Police/MLC documents (if MLC case)", mandatory: false },
      { category: "clinical", name: "Receiving hospital bed confirmed (doctor name)", mandatory: true },
      { category: "clinical", name: "Patient condition documented at departure", mandatory: true },
      { category: "clinical", name: "IV access patent and secured", mandatory: false },
      { category: "clinical", name: "Foley catheter secured (if present)", mandatory: false },
      { category: "clinical", name: "Ventilator settings documented and stable", mandatory: false },
      { category: "clinical", name: "Blood arranged (if required)", mandatory: false },
      { category: "equipment", name: "Oxygen cylinder full (sufficient for journey)", mandatory: true },
      { category: "equipment", name: "Defibrillator charged and working", mandatory: true },
      { category: "equipment", name: "Suction working", mandatory: true },
      { category: "equipment", name: "Monitor connected with alarms active", mandatory: true },
      { category: "equipment", name: "Drug kit complete and checked", mandatory: true },
      { category: "medications", name: "All current IV infusions sufficient for journey", mandatory: true },
      { category: "medications", name: "Emergency drugs present (adrenaline, atropine, amiodarone)", mandatory: true },
      { category: "medications", name: "Patient-specific medications packed", mandatory: true },
    ];

    for (const item of defaultChecklist) {
      await db.execute(sql`INSERT INTO fleet_transfer_checklist_items (transfer_id, item_category, item_name, is_mandatory) VALUES (${transferId}, ${item.category}, ${item.name}, ${item.mandatory})`);
    }

    const checklist = await db.execute(sql`SELECT * FROM fleet_transfer_checklist_items WHERE transfer_id=${transferId} ORDER BY item_category, id`);
    res.json({ ...result.rows[0], checklist: checklist.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 3: CHECKLIST UPDATE ====================

router.put("/fleet/transfer-checklist/:itemId", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const itemCheck = await db.execute(sql`SELECT * FROM fleet_transfer_checklist_items WHERE id=${req.params.itemId}`);
    if (!itemCheck.rows.length) { res.status(404).json({ error: "Checklist item not found" }); return; }
    await db.execute(sql`UPDATE fleet_transfer_checklist_items SET status=${b.status ?? "done"}, done_by=${req.user?.userId ?? null}, done_at=NOW(), notes=${b.notes ?? null} WHERE id=${req.params.itemId}`);
    const item = await db.execute(sql`SELECT * FROM fleet_transfer_checklist_items WHERE id=${req.params.itemId}`);
    const transferId = (item.rows[0] as any)?.transfer_id;
    if (transferId) {
      const pending = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_transfer_checklist_items WHERE transfer_id=${transferId} AND is_mandatory=true AND status='pending'`);
      const allDone = parseInt((pending.rows[0] as any).cnt) === 0;
      if (allDone) {
        await db.execute(sql`UPDATE fleet_transfer_requests SET transfer_checklist_completed=true, checklist_completed_by=${req.user?.userId ?? null}, checklist_completed_at=NOW() WHERE id=${transferId}`);
      }
    }
    res.json(item.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 3: TRANSFER STATUS UPDATE ====================

router.put("/fleet/transfers/:id/status", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const id = req.params.id;
    const newStatus = b.status;

    const transferRes = await db.execute(sql`SELECT * FROM fleet_transfer_requests WHERE id=${id}`);
    if (!transferRes.rows.length) { res.status(404).json({ error: "Transfer not found" }); return; }
    const transfer = transferRes.rows[0] as any;

    if (newStatus === "departed" && !transfer.transfer_checklist_completed) {
      res.status(400).json({ error: "Cannot depart - transfer checklist not completed. All mandatory items must be marked done." });
      return;
    }

    const validTransferStatuses = ["requested", "checklist_pending", "crew_assigned", "departed", "in_transit", "arrived", "completed", "cancelled"];
    if (!validTransferStatuses.includes(newStatus)) { res.status(400).json({ error: "Invalid transfer status" }); return; }

    await db.execute(sql`UPDATE fleet_transfer_requests SET
      status=${newStatus},
      departure_time = CASE WHEN ${newStatus === "departed"} THEN NOW() ELSE departure_time END,
      actual_arrival_time = CASE WHEN ${newStatus === "arrived"} THEN NOW() ELSE actual_arrival_time END,
      transfer_completed = CASE WHEN ${newStatus === "completed"} THEN true ELSE transfer_completed END,
      completion_notes = CASE WHEN ${newStatus === "completed"} THEN ${b.completion_notes ?? null} WHEN ${newStatus === "cancelled"} THEN ${b.cancellation_reason ? `Cancelled: ${b.cancellation_reason}` : null} ELSE completion_notes END,
      vehicle_id = COALESCE(${b.vehicle_id ?? null}, vehicle_id),
      driver_id = COALESCE(${b.driver_id ?? null}, driver_id),
      crew_ids = CASE WHEN ${b.crew_ids != null} THEN ${b.crew_ids ? JSON.stringify(b.crew_ids) : null}::jsonb ELSE crew_ids END
      WHERE id=${id}`);

    if (newStatus === "departed" && b.vehicle_id) {
      await db.execute(sql`UPDATE fleet_vehicles SET status='on_trip' WHERE id=${b.vehicle_id}`);
    }
    if ((newStatus === "completed" || newStatus === "cancelled") && transfer.vehicle_id) {
      await db.execute(sql`UPDATE fleet_vehicles SET status='available' WHERE id=${transfer.vehicle_id}`);
    }

    res.json({ message: `Transfer status updated to ${newStatus}` });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 3: ASSIGN VEHICLE TO TRANSFER ====================

router.post("/fleet/transfers/:id/assign", requireAuth, async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const id = req.params.id;
    await db.execute(sql`UPDATE fleet_transfer_requests SET vehicle_id=${b.vehicle_id ?? null}, driver_id=${b.driver_id ?? null}, crew_ids=${b.crew_ids ? JSON.stringify(b.crew_ids) : null}, estimated_arrival_time=${b.estimated_arrival_time ?? null}, status='crew_assigned' WHERE id=${id}`);
    res.json({ message: "Vehicle and crew assigned" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== FLEET DASHBOARD SUMMARY ====================

router.get("/fleet/dashboard", requireAuth, async (req: Request, res: Response) => {
  try {
    const fleet = await db.execute(sql`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status='available') AS available, COUNT(*) FILTER (WHERE status='dispatched') AS dispatched, COUNT(*) FILTER (WHERE status='on_trip') AS on_trip, COUNT(*) FILTER (WHERE status='maintenance') AS maintenance, COUNT(*) FILTER (WHERE status='grounded') AS grounded, COUNT(*) FILTER (WHERE fleet_type='medical') AS medical, COUNT(*) FILTER (WHERE fleet_type='administrative') AS administrative FROM fleet_vehicles WHERE is_active=true`);
    const drivers = await db.execute(sql`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status='available') AS available, COUNT(*) FILTER (WHERE status='on_duty') AS on_duty, COUNT(*) FILTER (WHERE status='off_duty') AS off_duty FROM fleet_drivers WHERE is_active=true`);
    const activeCalls = await db.execute(sql`SELECT COUNT(*) AS active FROM fleet_emergency_calls WHERE status NOT IN ('completed', 'cancelled')`);
    const activeTransfers = await db.execute(sql`SELECT COUNT(*) AS active FROM fleet_transfer_requests WHERE status NOT IN ('completed', 'cancelled')`);
    const todayCalls = await db.execute(sql`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status='completed') AS completed, ROUND(AVG(dispatch_delay_mins)::numeric, 1) AS avg_response FROM fleet_emergency_calls WHERE DATE(call_received_at)=CURRENT_DATE`);
    res.json({ fleet: fleet.rows[0], drivers: drivers.rows[0], active_calls: (activeCalls.rows[0] as any).active, active_transfers: (activeTransfers.rows[0] as any).active, today_calls: todayCalls.rows[0] });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
