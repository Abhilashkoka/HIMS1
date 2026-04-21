import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requirePermission, requireWriteRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { ensureFleetTables, seedFleetModule } from "../seed/fleet-seed";
import { resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";
import { requireUserOrgId } from "../lib/tenant-scope";

const router = Router();

function effectiveBranchId(req: Request, requested: any): number | null {
  const scope = resolveRequestBranchScope(req);
  const reqId = requested != null && requested !== "" ? Number(requested) : null;
  if (scope === null) return reqId;
  if (scope.length === 0) return -1;
  if (reqId != null) {
    if (!isBranchAllowed(scope, reqId)) return -1;
    return reqId;
  }
  return scope[0];
}

function assertBranchAllowed(req: Request, requested: any): { ok: boolean; branchId: number | null } {
  const scope = resolveRequestBranchScope(req);
  const reqId = requested != null && requested !== "" ? Number(requested) : null;
  if (scope === null) return { ok: true, branchId: reqId };
  if (scope.length === 0) return { ok: false, branchId: null };
  if (reqId != null) {
    if (!isBranchAllowed(scope, reqId)) return { ok: false, branchId: null };
    return { ok: true, branchId: reqId };
  }
  return { ok: true, branchId: scope[0] };
}

/**
 * Phase 2c fail-closed branch resolver for fleet write handlers.
 * Combines assertBranchAllowed + fallback order (resolved scope → request body)
 * and sends 400 if nothing can be resolved rather than silently defaulting
 * to branch 1. Returns the numeric branchId on success, or null on failure
 * (response already sent).
 */
function resolveWriteBranch(
  req: Request,
  res: Response,
  requested: any,
): number | null {
  const ab = assertBranchAllowed(req, requested);
  if (!ab.ok) {
    res.status(403).json({ error: "Branch not allowed" });
    return null;
  }
  const requestedNum =
    requested != null && requested !== "" ? Number(requested) : null;
  const resolved = ab.branchId ?? requestedNum;
  if (resolved == null || !Number.isFinite(resolved)) {
    res.status(400).json({ error: "branch_id required" });
    return null;
  }
  return resolved;
}

async function assertFleetEntityAllowed(req: Request, res: Response, table: string, id: any): Promise<boolean> {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return true;
  if (scope.length === 0) { res.status(403).json({ error: "No branch access" }); return false; }
  const r = await db.execute(sql.raw(`SELECT branch_id FROM ${table} WHERE id=$1`, [id]));
  if (!r.rows.length) { res.status(404).json({ error: "Not found" }); return false; }
  const bid = (r.rows[0] as any).branch_id;
  if (bid != null && !isBranchAllowed(scope, Number(bid))) { res.status(403).json({ error: "Resource in another branch" }); return false; }
  return true;
}

/**
 * Child-resource scope helper for POSTs whose parent id comes from URL or body.
 * Validates the caller has scope over the parent and returns the parent's
 * branch_id so the child record can inherit it. On failure writes the HTTP
 * response and returns `null` — the caller must `return` immediately.
 *
 * Unlike `assertFleetEntityAllowed`, this returns the parent's branch_id so
 * child INSERTs can derive `branch_id` from the parent (authoritative) rather
 * than from untrusted request body fields.
 */
async function loadFleetParentInScope(
  req: Request,
  res: Response,
  table: string,
  id: any,
): Promise<{ branchId: number | null } | null> {
  if (id === undefined || id === null || id === "") {
    res.status(400).json({ error: "Missing parent id" });
    return null;
  }
  const r = await db.execute(sql.raw(`SELECT branch_id FROM ${table} WHERE id=$1`, [id]));
  if (!r.rows.length) { res.status(404).json({ error: "Not found" }); return null; }
  const bid = (r.rows[0] as any).branch_id;
  const parentBranchId = bid == null ? null : Number(bid);
  const scope = resolveRequestBranchScope(req);
  if (scope !== null) {
    if (scope.length === 0) { res.status(403).json({ error: "No branch access" }); return null; }
    if (parentBranchId != null && !isBranchAllowed(scope, parentBranchId)) {
      res.status(403).json({ error: "Resource in another branch" });
      return null;
    }
  }
  return { branchId: parentBranchId };
}

router.post("/fleet/ensure-tables", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (_req: Request, res: Response) => {
  try {
    await ensureFleetTables();
    await seedFleetModule();
    res.json({ message: "Fleet tables ensured and seed data loaded" });
  } catch (err: any) {
    console.error("[Fleet] ensure-tables error:", err.message, err.cause ? err.cause.message : "");
    res.status(500).json({ error: "Fleet table initialization failed. Check server logs for details." });
  }
});

// ==================== STAGE 1: FLEET CONFIG ====================

router.get("/fleet/config", requireAuth, async (req: Request, res: Response) => {
  try {
    const branchId = effectiveBranchId(req, req.query.branch_id ?? req.user?.branchId);
    if (branchId === -1) { res.status(403).json({ error: "Branch not allowed" }); return; }
    const result = await db.execute(sql`SELECT * FROM fleet_config WHERE branch_id=${branchId ?? null} LIMIT 1`);
    res.json(result.rows[0] || null);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/config", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const existing = await db.execute(sql`SELECT id FROM fleet_config WHERE branch_id=${branchId} LIMIT 1`);
    if (existing.rows.length > 0) {
      await db.execute(sql`UPDATE fleet_config SET fleet_manager_id=${b.fleet_manager_id ?? null}, control_room_phone=${b.control_room_phone ?? null}, emergency_dispatch_target_mins=${b.emergency_dispatch_target_mins ?? 3}, gps_offline_alert_mins=${b.gps_offline_alert_mins ?? 10}, fuel_low_threshold_percent=${b.fuel_low_threshold_percent ?? 25}, maintenance_due_km_alert=${b.maintenance_due_km_alert ?? 500}, maintenance_due_days_alert=${b.maintenance_due_days_alert ?? 30}, inter_branch_sharing_enabled=${b.inter_branch_sharing_enabled ?? false}, admin_booking_requires_approval=${b.admin_booking_requires_approval ?? true}, staff_transport_enabled=${b.staff_transport_enabled ?? false}, driver_app_gps_interval_seconds=${b.driver_app_gps_interval_seconds ?? 30} WHERE id=${existing.rows[0].id}`);
      res.json({ message: "Config updated" });
    } else {
      const orgId = requireUserOrgId(req, res); if (orgId === null) return;
      await db.execute(sql`INSERT INTO fleet_config (org_id, branch_id, fleet_manager_id, control_room_phone, emergency_dispatch_target_mins, inter_branch_sharing_enabled, admin_booking_requires_approval, staff_transport_enabled) VALUES (${orgId}, ${branchId}, ${b.fleet_manager_id ?? null}, ${b.control_room_phone ?? null}, ${b.emergency_dispatch_target_mins ?? 3}, ${b.inter_branch_sharing_enabled ?? false}, ${b.admin_booking_requires_approval ?? true}, ${b.staff_transport_enabled ?? false})`);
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
    const vehScope = resolveRequestBranchScope(req);
    if (vehScope !== null) {
      const eff = branch_id && isBranchAllowed(vehScope, Number(branch_id)) ? Number(branch_id) : vehScope[0];
      q += ` AND (v.branch_id = $${idx} OR v.shared_across_branches = true)`; params.push(eff); idx++;
    } else if (branch_id) {
      q += ` AND (v.branch_id = $${idx} OR v.shared_across_branches = true)`; params.push(branch_id); idx++;
    }
    if (shared === "true") { q += ` AND v.shared_across_branches = true`; }
    q += ` ORDER BY v.created_at DESC`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ vehicles: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/vehicles/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_vehicles", req.params.id)) return;
    const result = await db.execute(sql`SELECT * FROM fleet_vehicles WHERE id=${req.params.id}`);
    if (!result.rows.length) { res.status(404).json({ error: "Vehicle not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/vehicles", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_vehicles WHERE branch_id=${branchId}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const vehicleNumber = `VEH/${branchId}/${num}`;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_vehicles (org_id, branch_id, vehicle_number, registration_number, vehicle_name, fleet_type, vehicle_type, make, model, year, color, chassis_number, engine_number, fuel_type, seating_capacity, stretcher_capacity, owning_branch_id, shared_across_branches, shared_with_branch_ids, equipment_list, insurance_policy_number, insurance_provider, insurance_valid_upto, fitness_certificate_number, fitness_valid_upto, puc_number, puc_valid_upto, permit_type, permit_number, permit_valid_upto, drug_license_number, drug_license_valid_upto, ais125_compliant, state_ems_empanelment, empanelment_108_102, current_odometer_km, service_interval_km, service_interval_days, status, created_by) VALUES (${orgId}, ${branchId}, ${vehicleNumber}, ${b.registration_number ?? null}, ${b.vehicle_name ?? null}, ${b.fleet_type ?? "medical"}, ${b.vehicle_type}, ${b.make ?? null}, ${b.model ?? null}, ${b.year ?? null}, ${b.color ?? null}, ${b.chassis_number ?? null}, ${b.engine_number ?? null}, ${b.fuel_type ?? "diesel"}, ${b.seating_capacity ?? 2}, ${b.stretcher_capacity ?? null}, ${b.owning_branch_id ?? b.branch_id}, ${b.shared_across_branches ?? false}, ${b.shared_with_branch_ids ? JSON.stringify(b.shared_with_branch_ids) : null}, ${b.equipment_list ? JSON.stringify(b.equipment_list) : null}, ${b.insurance_policy_number ?? null}, ${b.insurance_provider ?? null}, ${b.insurance_valid_upto ?? null}, ${b.fitness_certificate_number ?? null}, ${b.fitness_valid_upto ?? null}, ${b.puc_number ?? null}, ${b.puc_valid_upto ?? null}, ${b.permit_type ?? null}, ${b.permit_number ?? null}, ${b.permit_valid_upto ?? null}, ${b.drug_license_number ?? null}, ${b.drug_license_valid_upto ?? null}, ${b.ais125_compliant ?? false}, ${b.state_ems_empanelment ?? false}, ${b.empanelment_108_102 ?? false}, ${b.current_odometer_km ?? 0}, ${b.service_interval_km ?? 5000}, ${b.service_interval_days ?? 90}, ${b.status ?? "available"}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/vehicles/:id", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_vehicles", req.params.id)) return;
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
    const drvScope = resolveRequestBranchScope(req);
    if (drvScope !== null) {
      const eff = branch_id && isBranchAllowed(drvScope, Number(branch_id)) ? Number(branch_id) : drvScope[0];
      q += ` AND (branch_id = $${idx} OR can_cross_branch = true)`; params.push(eff); idx++;
    } else if (branch_id) {
      q += ` AND (branch_id = $${idx} OR can_cross_branch = true)`; params.push(branch_id); idx++;
    }
    q += ` ORDER BY first_name`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ drivers: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/drivers", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_drivers WHERE branch_id=${branchId}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const driverNumber = `DRV/${branchId}/${num}`;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_drivers (org_id, branch_id, driver_number, employee_id, first_name, last_name, date_of_birth, gender, phone, alternate_phone, email, address, city, state, pincode, license_number, license_type, license_valid_upto, blood_group, emt_certified, defensive_driving_trained, emergency_driving_trained, assigned_branch_id, can_drive_vehicle_types, can_cross_branch, status, created_by) VALUES (${orgId}, ${branchId}, ${driverNumber}, ${b.employee_id ?? null}, ${b.first_name}, ${b.last_name}, ${b.date_of_birth ?? null}, ${b.gender ?? null}, ${b.phone}, ${b.alternate_phone ?? null}, ${b.email ?? null}, ${b.address ?? null}, ${b.city ?? null}, ${b.state ?? null}, ${b.pincode ?? null}, ${b.license_number}, ${b.license_type ?? "HMV"}, ${b.license_valid_upto}, ${b.blood_group ?? null}, ${b.emt_certified ?? false}, ${b.defensive_driving_trained ?? false}, ${b.emergency_driving_trained ?? false}, ${b.assigned_branch_id ?? b.branch_id}, ${b.can_drive_vehicle_types ? JSON.stringify(b.can_drive_vehicle_types) : "[]"}, ${b.can_cross_branch ?? false}, 'available', ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/drivers/:id", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_drivers", req.params.id)) return;
    const b = req.body;
    await db.execute(sql`UPDATE fleet_drivers SET first_name=COALESCE(${b.first_name ?? null}, first_name), last_name=COALESCE(${b.last_name ?? null}, last_name), phone=COALESCE(${b.phone ?? null}, phone), license_number=COALESCE(${b.license_number ?? null}, license_number), license_type=COALESCE(${b.license_type ?? null}, license_type), license_valid_upto=COALESCE(${b.license_valid_upto ?? null}, license_valid_upto), blood_group=COALESCE(${b.blood_group ?? null}, blood_group), emt_certified=COALESCE(${b.emt_certified ?? null}, emt_certified), status=COALESCE(${b.status ?? null}, status), inactive_reason=${b.inactive_reason ?? null}, can_cross_branch=COALESCE(${b.can_cross_branch ?? null}, can_cross_branch), medical_fitness_valid_upto=COALESCE(${b.medical_fitness_valid_upto ?? null}, medical_fitness_valid_upto) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM fleet_drivers WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 1: CREW MEMBERS CRUD ====================

router.get("/fleet/crew", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status, crew_type, branch_id } = req.query as any;
    let q = `SELECT * FROM fleet_crew_members WHERE is_active = true`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND status = $${idx++}`; params.push(status); }
    if (crew_type) { q += ` AND crew_type = $${idx++}`; params.push(crew_type); }
    const crewScope = resolveRequestBranchScope(req);
    if (crewScope !== null) {
      const eff = branch_id && isBranchAllowed(crewScope, Number(branch_id)) ? Number(branch_id) : crewScope[0];
      q += ` AND (branch_id = $${idx} OR can_cross_branch = true)`; params.push(eff); idx++;
    } else if (branch_id) {
      q += ` AND (branch_id = $${idx} OR can_cross_branch = true)`; params.push(branch_id); idx++;
    }
    q += ` ORDER BY first_name`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ crew: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/crew", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_crew_members (org_id, branch_id, user_id, first_name, last_name, crew_type, qualification, emt_level, certification_number, certification_valid_upto, assigned_branch_id, can_cross_branch, phone, created_by) VALUES (${orgId}, ${branchId}, ${b.user_id ?? null}, ${b.first_name}, ${b.last_name}, ${b.crew_type}, ${b.qualification ?? null}, ${b.emt_level ?? null}, ${b.certification_number ?? null}, ${b.certification_valid_upto ?? null}, ${b.assigned_branch_id ?? b.branch_id}, ${b.can_cross_branch ?? false}, ${b.phone ?? null}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/crew/:id", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_crew_members", req.params.id)) return;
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

router.post("/fleet/vehicles/:vehicleId/equipment-checks", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const parent = await loadFleetParentInScope(req, res, "fleet_vehicles", req.params.vehicleId);
    if (parent === null) return;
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

router.post("/fleet/vehicles/:vehicleId/drug-kit", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const parent = await loadFleetParentInScope(req, res, "fleet_vehicles", req.params.vehicleId);
    if (parent === null) return;
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO fleet_drug_kit_inventory (vehicle_id, drug_name, generic_name, schedule, quantity_current, quantity_minimum, unit, expiry_date, batch_number, restocked_by, last_restocked_date) VALUES (${req.params.vehicleId}, ${b.drug_name}, ${b.generic_name ?? null}, ${b.schedule ?? "OTC"}, ${b.quantity_current ?? 0}, ${b.quantity_minimum ?? 1}, ${b.unit ?? "units"}, ${b.expiry_date ?? null}, ${b.batch_number ?? null}, ${req.user?.userId ?? null}, CURRENT_DATE) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/drug-kit/:id", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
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
    const callScope = resolveRequestBranchScope(req);
    if (callScope !== null) {
      const eff = branch_id && isBranchAllowed(callScope, Number(branch_id)) ? Number(branch_id) : callScope[0];
      q += ` AND c.branch_id = $${idx++}`; params.push(eff);
    } else if (branch_id) {
      q += ` AND c.branch_id = $${idx++}`; params.push(branch_id);
    }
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
    if (!await assertFleetEntityAllowed(req, res, "fleet_emergency_calls", req.params.id)) return;
    const call = await db.execute(sql`SELECT c.*, v.registration_number, v.vehicle_name, v.vehicle_type, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_emergency_calls c LEFT JOIN fleet_vehicles v ON v.id = c.dispatched_vehicle_id LEFT JOIN fleet_drivers d ON d.id = c.dispatched_driver_id WHERE c.id=${req.params.id}`);
    if (!call.rows.length) { res.status(404).json({ error: "Call not found" }); return; }
    const timeline = await db.execute(sql`SELECT * FROM fleet_call_status_timeline WHERE call_id=${req.params.id} ORDER BY status_time`);
    const vitals = await db.execute(sql`SELECT * FROM fleet_pre_hospital_vitals WHERE call_id=${req.params.id} ORDER BY sequence_number`);
    const interventions = await db.execute(sql`SELECT * FROM fleet_pre_hospital_interventions WHERE call_id=${req.params.id} ORDER BY performed_at`);
    res.json({ ...call.rows[0], timeline: timeline.rows, vitals: vitals.rows, interventions: interventions.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/emergency-calls", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    const yr = new Date().getFullYear();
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

    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_emergency_calls (org_id, branch_id, call_number, call_received_by, caller_name, caller_phone, call_source, patient_name, patient_age, patient_gender, patient_count, pickup_address, pickup_landmark, pickup_city, pickup_lat, pickup_lng, emergency_type, emergency_description, patient_condition, breathing, bleeding, severity, destination_hospital_name, destination_address, status) VALUES (${orgId}, ${branchId}, ${callNumber}, ${req.user?.userId ?? null}, ${b.caller_name ?? null}, ${b.caller_phone ?? null}, ${b.call_source ?? "inbound_phone"}, ${b.patient_name ?? null}, ${b.patient_age ?? null}, ${b.patient_gender ?? null}, ${b.patient_count ?? 1}, ${b.pickup_address}, ${b.pickup_landmark ?? null}, ${b.pickup_city ?? null}, ${b.pickup_lat ?? null}, ${b.pickup_lng ?? null}, ${b.emergency_type ?? "other"}, ${b.emergency_description ?? null}, ${b.patient_condition ?? "unknown"}, ${b.breathing ?? "unknown"}, ${b.bleeding ?? "none"}, ${severity}, ${b.destination_hospital_name ?? null}, ${b.destination_address ?? null}, 'call_received') RETURNING *`);

    await db.execute(sql`INSERT INTO fleet_call_status_timeline (call_id, status, updated_by, source, notes) VALUES (${result.rows[0].id}, 'call_received', ${req.user?.userId ?? null}, 'control_room', 'Call received')`);

    res.json({ ...result.rows[0], suggested_severity: severity });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: DISPATCH ====================

router.post("/fleet/emergency-calls/:id/dispatch", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"create"), async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_emergency_calls", req.params.id)) return;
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

router.put("/fleet/emergency-calls/:id/status", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_emergency_calls", req.params.id)) return;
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

router.post("/fleet/emergency-calls/:callId/vitals", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const parent = await loadFleetParentInScope(req, res, "fleet_emergency_calls", req.params.callId);
    if (parent === null) return;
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

router.post("/fleet/emergency-calls/:callId/interventions", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const parent = await loadFleetParentInScope(req, res, "fleet_emergency_calls", req.params.callId);
    if (parent === null) return;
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
    const avScope = resolveRequestBranchScope(req);
    if (avScope !== null) {
      const eff = branch_id && isBranchAllowed(avScope, Number(branch_id)) ? Number(branch_id) : avScope[0];
      q += ` AND (v.branch_id = $${idx} OR v.shared_across_branches = true)`; params.push(eff); idx++;
    } else if (branch_id) {
      q += ` AND (v.branch_id = $${idx} OR v.shared_across_branches = true)`; params.push(branch_id); idx++;
    }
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
    const trScope = resolveRequestBranchScope(req);
    if (trScope !== null) {
      const eff = branch_id && isBranchAllowed(trScope, Number(branch_id)) ? Number(branch_id) : trScope[0];
      q += ` AND t.branch_id = $${idx++}`; params.push(eff);
    } else if (branch_id) {
      q += ` AND t.branch_id = $${idx++}`; params.push(branch_id);
    }
    q += ` ORDER BY t.created_at DESC LIMIT 100`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ transfers: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/transfers/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_transfer_requests", req.params.id)) return;
    const transfer = await db.execute(sql`SELECT t.*, v.registration_number AS vehicle_reg, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_transfer_requests t LEFT JOIN fleet_vehicles v ON v.id = t.vehicle_id LEFT JOIN fleet_drivers d ON d.id = t.driver_id WHERE t.id=${req.params.id}`);
    if (!transfer.rows.length) { res.status(404).json({ error: "Transfer not found" }); return; }
    const checklist = await db.execute(sql`SELECT * FROM fleet_transfer_checklist_items WHERE transfer_id=${req.params.id} ORDER BY item_category, id`);
    res.json({ ...transfer.rows[0], checklist: checklist.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/transfers", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    const yr = new Date().getFullYear();
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_transfer_requests WHERE branch_id=${branchId} AND EXTRACT(YEAR FROM created_at)=${yr}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const transferNumber = `TRF/${yr}/${branchId}/${num}`;

    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_transfer_requests (org_id, branch_id, transfer_number, transfer_direction, patient_id, patient_name, patient_age, patient_gender, admission_id, referring_hospital_name, referring_doctor_name, referring_doctor_phone, referring_branch_id, receiving_hospital_name, receiving_hospital_address, receiving_doctor_name, receiving_doctor_phone, receiving_branch_id, bed_confirmed, bed_number, diagnosis, clinical_summary, reason_for_transfer, current_condition, ventilator_dependent, iv_lines, foley_catheter, blood_required, blood_units, special_equipment, crew_requirement, status, requested_by) VALUES (${orgId}, ${branchId}, ${transferNumber}, ${b.transfer_direction ?? "outgoing"}, ${b.patient_id ?? null}, ${b.patient_name ?? null}, ${b.patient_age ?? null}, ${b.patient_gender ?? null}, ${b.admission_id ?? null}, ${b.referring_hospital_name ?? null}, ${b.referring_doctor_name ?? null}, ${b.referring_doctor_phone ?? null}, ${b.referring_branch_id ?? null}, ${b.receiving_hospital_name ?? null}, ${b.receiving_hospital_address ?? null}, ${b.receiving_doctor_name ?? null}, ${b.receiving_doctor_phone ?? null}, ${b.receiving_branch_id ?? null}, ${b.bed_confirmed ?? false}, ${b.bed_number ?? null}, ${b.diagnosis ?? null}, ${b.clinical_summary ?? null}, ${b.reason_for_transfer ?? null}, ${b.current_condition ?? "stable"}, ${b.ventilator_dependent ?? false}, ${b.iv_lines ?? false}, ${b.foley_catheter ?? false}, ${b.blood_required ?? false}, ${b.blood_units ?? null}, ${b.special_equipment ? JSON.stringify(b.special_equipment) : null}, ${b.crew_requirement ?? "driver_plus_attendant"}, 'requested', ${req.user?.userId ?? null}) RETURNING *`);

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

router.put("/fleet/transfer-checklist/:itemId", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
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

router.put("/fleet/transfers/:id/status", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_transfer_requests", req.params.id)) return;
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

router.post("/fleet/transfers/:id/assign", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"create"), async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_transfer_requests", req.params.id)) return;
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

// ==================== STAGE 4: TRANSPORT BOOKINGS ====================

router.get("/fleet/transport-bookings", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status, patient_id, trip_date, booking_type, branch_id } = req.query as any;
    let q = `SELECT b.*, v.registration_number, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_transport_bookings b LEFT JOIN fleet_vehicles v ON v.id = b.vehicle_id LEFT JOIN fleet_drivers d ON d.id = b.driver_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND b.status = $${idx++}`; params.push(status); }
    if (patient_id) { q += ` AND b.patient_id = $${idx++}`; params.push(patient_id); }
    if (trip_date) { q += ` AND b.trip_date = $${idx++}`; params.push(trip_date); }
    if (booking_type) { q += ` AND b.booking_type = $${idx++}`; params.push(booking_type); }
    const tbScope = resolveRequestBranchScope(req);
    if (tbScope !== null) {
      const eff = branch_id && isBranchAllowed(tbScope, Number(branch_id)) ? Number(branch_id) : tbScope[0];
      q += ` AND b.branch_id = $${idx++}`; params.push(eff);
    } else if (branch_id) {
      q += ` AND b.branch_id = $${idx++}`; params.push(branch_id);
    }
    q += ` ORDER BY b.trip_date DESC, b.pickup_time DESC LIMIT 200`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ bookings: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/transport-bookings/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_transport_bookings", req.params.id)) return;
    const result = await db.execute(sql`SELECT b.*, v.registration_number, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_transport_bookings b LEFT JOIN fleet_vehicles v ON v.id = b.vehicle_id LEFT JOIN fleet_drivers d ON d.id = b.driver_id WHERE b.id=${req.params.id}`);
    if (!result.rows.length) { res.status(404).json({ error: "Booking not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/transport-bookings", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    const yr = new Date().getFullYear();
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_transport_bookings WHERE branch_id=${branchId} AND EXTRACT(YEAR FROM created_at)=${yr}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const bookingNumber = `PTA/${yr}/${branchId}/${num}`;

    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_transport_bookings (org_id, branch_id, booking_number, booking_type, patient_id, pickup_address, pickup_lat, pickup_lng, destination_address, destination_lat, destination_lng, trip_type, trip_date, pickup_time, return_time, patient_condition, oxygen_required, attendant_required, special_equipment, notes, is_recurring, recurrence_pattern, recurrence_days, recurrence_end_date, billing_type, rate_per_km, flat_rate, estimated_distance_km, estimated_amount, requested_by) VALUES (${orgId}, ${branchId}, ${bookingNumber}, ${b.booking_type ?? "single"}, ${b.patient_id ?? null}, ${b.pickup_address}, ${b.pickup_lat ?? null}, ${b.pickup_lng ?? null}, ${b.destination_address}, ${b.destination_lat ?? null}, ${b.destination_lng ?? null}, ${b.trip_type ?? "one_way"}, ${b.trip_date}, ${b.pickup_time}, ${b.return_time ?? null}, ${b.patient_condition ?? "ambulatory"}, ${b.oxygen_required ?? false}, ${b.attendant_required ?? false}, ${b.special_equipment ?? null}, ${b.notes ?? null}, ${b.is_recurring ?? false}, ${b.recurrence_pattern ?? null}, ${b.recurrence_days ? JSON.stringify(b.recurrence_days) : null}, ${b.recurrence_end_date ?? null}, ${b.billing_type ?? "walkin"}, ${b.rate_per_km ?? null}, ${b.flat_rate ?? null}, ${b.estimated_distance_km ?? null}, ${b.estimated_amount ?? null}, ${req.user?.userId ?? null}) RETURNING *`);

    if (b.is_recurring && b.recurrence_end_date) {
      await db.execute(sql`INSERT INTO fleet_recurring_booking_series (parent_booking_id, series_start_date, series_end_date, total_trips_planned) VALUES (${(result.rows[0] as any).id}, ${b.trip_date}, ${b.recurrence_end_date}, 0)`);
    }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/transport-bookings/:id/status", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await assertFleetEntityAllowed(req, res, "fleet_transport_bookings", req.params.id)) return;
    const b = req.body;
    const validStatuses = ["booked", "confirmed", "driver_assigned", "en_route_pickup", "arrived_pickup", "patient_boarded", "en_route_destination", "arrived_destination", "completed", "cancelled", "no_show"];
    if (!validStatuses.includes(b.status)) { res.status(400).json({ error: "Invalid status" }); return; }
    await db.execute(sql`UPDATE fleet_transport_bookings SET status=${b.status}, vehicle_id=COALESCE(${b.vehicle_id ?? null}, vehicle_id), driver_id=COALESCE(${b.driver_id ?? null}, driver_id), actual_distance_km=COALESCE(${b.actual_distance_km ?? null}, actual_distance_km), actual_amount=COALESCE(${b.actual_amount ?? null}, actual_amount), cancellation_reason=${b.cancellation_reason ?? null} WHERE id=${req.params.id}`);
    res.json({ message: `Booking status updated to ${b.status}` });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/transport/calculate-rate", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const rate = await db.execute(sql`SELECT * FROM fleet_rate_master WHERE service_type=${b.service_type ?? "patient_transport_oneway"} AND (vehicle_type=${b.vehicle_type ?? null} OR vehicle_type IS NULL) AND patient_category=${b.patient_category ?? "general"} AND is_active=true ORDER BY vehicle_type DESC NULLS LAST LIMIT 1`);
    if (!rate.rows.length) { res.json({ base_charge: 0, km_charges: 0, surcharges: 0, gst: 0, total: 0, message: "No rate configured" }); return; }
    const r = rate.rows[0] as any;
    const distance = b.distance_km ?? 0;
    let kmCharges = 0;
    const freeKm = r.free_km ?? 0;
    const chargeableKm = Math.max(0, distance - freeKm);
    if (r.billing_model === "per_km" || r.billing_model === "base_plus_per_km") {
      kmCharges = chargeableKm * (r.per_km_rate ?? 0);
    }
    const baseCharge = parseFloat(r.base_charge) || 0;
    const subtotal = baseCharge + kmCharges;
    const gst = r.is_gst_applicable ? subtotal * (parseFloat(r.gst_rate) / 100) : 0;
    res.json({ base_charge: baseCharge, km_charges: kmCharges, surcharges: 0, gst: Math.round(gst * 100) / 100, total: Math.round((subtotal + gst) * 100) / 100, rate_details: r });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 5: MORTUARY TRANSPORT ====================

router.get("/fleet/mortuary-transport", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    let q = `SELECT m.*, v.registration_number, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_mortuary_transport m LEFT JOIN fleet_vehicles v ON v.id = m.vehicle_id LEFT JOIN fleet_drivers d ON d.id = m.driver_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND m.status = $${idx++}`; params.push(status); }
    q += ` ORDER BY m.created_at DESC LIMIT 100`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ requests: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/mortuary-transport", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    const yr = new Date().getFullYear();
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_mortuary_transport WHERE branch_id=${branchId} AND EXTRACT(YEAR FROM created_at)=${yr}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const reqNumber = `DBV/${yr}/${branchId}/${num}`;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_mortuary_transport (org_id, branch_id, request_number, request_type, patient_id, deceased_name, deceased_age, deceased_gender, death_time, death_date, death_certificate_number, is_mlc, mlc_number, next_of_kin_name, next_of_kin_relation, next_of_kin_phone, next_of_kin_id_proof_type, next_of_kin_id_number, destination_type, destination_address, destination_city, destination_state, estimated_distance_km, is_inter_state, embalming_required, requested_by) VALUES (${orgId}, ${branchId}, ${reqNumber}, ${b.request_type ?? "hospital_to_destination"}, ${b.patient_id ?? null}, ${b.deceased_name}, ${b.deceased_age ?? null}, ${b.deceased_gender ?? null}, ${b.death_time ?? null}, ${b.death_date ?? null}, ${b.death_certificate_number ?? null}, ${b.is_mlc ?? false}, ${b.mlc_number ?? null}, ${b.next_of_kin_name ?? null}, ${b.next_of_kin_relation ?? null}, ${b.next_of_kin_phone ?? null}, ${b.next_of_kin_id_proof_type ?? null}, ${b.next_of_kin_id_number ?? null}, ${b.destination_type ?? "home"}, ${b.destination_address ?? null}, ${b.destination_city ?? null}, ${b.destination_state ?? null}, ${b.estimated_distance_km ?? null}, ${b.is_inter_state ?? false}, ${b.embalming_required ?? false}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/mortuary-transport/:id/clearance", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const id = req.params.id;
    const check = await db.execute(sql`SELECT * FROM fleet_mortuary_transport WHERE id=${id}`);
    if (!check.rows.length) { res.status(404).json({ error: "Request not found" }); return; }

    await db.execute(sql`UPDATE fleet_mortuary_transport SET death_certificate_url=COALESCE(${b.death_certificate_url ?? null}, death_certificate_url), hospital_clearance_obtained=COALESCE(${b.hospital_clearance_obtained ?? null}, hospital_clearance_obtained), hospital_clearance_by=CASE WHEN ${b.hospital_clearance_obtained ?? false} THEN ${req.user?.userId ?? null} ELSE hospital_clearance_by END, no_dues_cleared=COALESCE(${b.no_dues_cleared ?? null}, no_dues_cleared), police_noc_obtained=COALESCE(${b.police_noc_obtained ?? null}, police_noc_obtained), inter_state_permit_obtained=COALESCE(${b.inter_state_permit_obtained ?? null}, inter_state_permit_obtained), embalming_done=COALESCE(${b.embalming_done ?? null}, embalming_done), embalming_done_at=CASE WHEN ${b.embalming_done ?? null}::boolean IS TRUE THEN NOW() ELSE embalming_done_at END WHERE id=${id}`);

    const updated = await db.execute(sql`SELECT * FROM fleet_mortuary_transport WHERE id=${id}`);
    const m = updated.rows[0] as any;
    const isMlc = m.is_mlc;
    const isInterState = m.is_inter_state;
    const embReq = m.embalming_required;

    let allClear = m.hospital_clearance_obtained && m.no_dues_cleared;
    if (isMlc) allClear = allClear && m.police_noc_obtained;
    if (isInterState) allClear = allClear && m.inter_state_permit_obtained;
    if (embReq) allClear = allClear && m.embalming_done;

    if (allClear) {
      await db.execute(sql`UPDATE fleet_mortuary_transport SET all_clearances_obtained=true, clearance_approved_by=${req.user?.userId ?? null}, clearance_approved_at=NOW(), status='clearance_approved' WHERE id=${id}`);
    }

    res.json({ all_clearances_obtained: allClear, message: allClear ? "All clearances obtained - dispatch enabled" : "Some clearances still pending" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/mortuary-transport/:id/dispatch", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const id = req.params.id;
    const check = await db.execute(sql`SELECT all_clearances_obtained FROM fleet_mortuary_transport WHERE id=${id}`);
    if (!check.rows.length) { res.status(404).json({ error: "Request not found" }); return; }
    if (!(check.rows[0] as any).all_clearances_obtained) { res.status(400).json({ error: "Cannot dispatch - not all clearances obtained (hard block)" }); return; }

    await db.execute(sql`UPDATE fleet_mortuary_transport SET vehicle_id=${b.vehicle_id ?? null}, driver_id=${b.driver_id ?? null}, attendant_ids=${b.attendant_ids ? JSON.stringify(b.attendant_ids) : null}, dispatch_time=NOW(), status='dispatched', transport_charges=${b.transport_charges ?? null}, embalming_charges=${b.embalming_charges ?? null}, coffin_charges=${b.coffin_charges ?? null}, total_charges=${b.total_charges ?? null} WHERE id=${id}`);
    if (b.vehicle_id) { await db.execute(sql`UPDATE fleet_vehicles SET status='on_trip' WHERE id=${b.vehicle_id}`); }
    res.json({ message: "Mortuary transport dispatched" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/mortuary-transport/:id/status", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const validStatuses = ["requested", "documentation_pending", "in_transit", "delivered", "completed"];
    if (!validStatuses.includes(b.status)) { res.status(400).json({ error: "Invalid status. Use /clearance or /dispatch endpoints for clearance_approved and dispatched." }); return; }
    await db.execute(sql`UPDATE fleet_mortuary_transport SET status=${b.status}, actual_arrival=CASE WHEN ${b.status === "delivered"} THEN NOW() ELSE actual_arrival END WHERE id=${req.params.id}`);
    const m = await db.execute(sql`SELECT vehicle_id FROM fleet_mortuary_transport WHERE id=${req.params.id}`);
    if ((b.status === "completed" || b.status === "delivered") && (m.rows[0] as any)?.vehicle_id) {
      await db.execute(sql`UPDATE fleet_vehicles SET status='available' WHERE id=${(m.rows[0] as any).vehicle_id}`);
    }
    res.json({ message: `Status updated to ${b.status}` });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 6: ADMIN VEHICLE BOOKINGS ====================

router.get("/fleet/admin-bookings", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status, trip_date, purpose_type } = req.query;
    let q = `SELECT b.*, v.registration_number, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_admin_bookings b LEFT JOIN fleet_vehicles v ON v.id = b.vehicle_id LEFT JOIN fleet_drivers d ON d.id = b.driver_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND b.status = $${idx++}`; params.push(status); }
    if (trip_date) { q += ` AND b.trip_date = $${idx++}`; params.push(trip_date); }
    if (purpose_type) { q += ` AND b.purpose_type = $${idx++}`; params.push(purpose_type); }
    q += ` ORDER BY b.trip_date DESC, b.departure_time DESC LIMIT 200`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ bookings: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/admin-bookings", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    const yr = new Date().getFullYear();
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_admin_bookings WHERE branch_id=${branchId} AND EXTRACT(YEAR FROM created_at)=${yr}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(4, "0");
    const bookingNumber = `AVB/${yr}/${branchId}/${num}`;

    const configRes = await db.execute(sql`SELECT admin_booking_requires_approval FROM fleet_config WHERE branch_id=${branchId} LIMIT 1`);
    const needsApproval = (configRes.rows[0] as any)?.admin_booking_requires_approval ?? true;
    const initialStatus = needsApproval ? "pending_approval" : "approved";

    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_admin_bookings (org_id, branch_id, booking_number, requested_by, requester_department, requester_designation, purpose_type, purpose_description, trip_date, departure_time, estimated_return_time, stops, passenger_count, passenger_list, preferred_vehicle_type, is_cross_branch, destination_branch_id, requires_approval, cost_center_department, cost_center_code, status) VALUES (${orgId}, ${branchId}, ${bookingNumber}, ${req.user?.userId ?? null}, ${b.requester_department ?? null}, ${b.requester_designation ?? null}, ${b.purpose_type}, ${b.purpose_description ?? null}, ${b.trip_date}, ${b.departure_time}, ${b.estimated_return_time ?? null}, ${b.stops ? JSON.stringify(b.stops) : "[]"}, ${b.passenger_count ?? 1}, ${b.passenger_list ? JSON.stringify(b.passenger_list) : null}, ${b.preferred_vehicle_type ?? null}, ${b.is_cross_branch ?? false}, ${b.destination_branch_id ?? null}, ${needsApproval}, ${b.cost_center_department ?? null}, ${b.cost_center_code ?? null}, ${initialStatus}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/admin-bookings/:id/approve", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (b.approved) {
      await db.execute(sql`UPDATE fleet_admin_bookings SET status='approved', approved_by=${req.user?.userId ?? null}, approved_at=NOW(), approval_notes=${b.notes ?? null} WHERE id=${req.params.id}`);
    } else {
      await db.execute(sql`UPDATE fleet_admin_bookings SET status='rejected', rejected_by=${req.user?.userId ?? null}, rejection_reason=${b.reason ?? null} WHERE id=${req.params.id}`);
    }
    res.json({ message: b.approved ? "Booking approved" : "Booking rejected" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/admin-bookings/:id/assign", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE fleet_admin_bookings SET vehicle_id=${b.vehicle_id ?? null}, driver_id=${b.driver_id ?? null}, assigned_by=${req.user?.userId ?? null}, assigned_at=NOW(), status='driver_assigned' WHERE id=${req.params.id}`);
    res.json({ message: "Vehicle and driver assigned" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/admin-bookings/:id/complete", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const actualKm = b.trip_end_odometer && b.trip_start_odometer ? b.trip_end_odometer - b.trip_start_odometer : null;
    const totalExpenses = (parseFloat(b.fuel_amount) || 0) + (parseFloat(b.toll_charges) || 0) + (parseFloat(b.parking_charges) || 0) + (parseFloat(b.other_expenses) || 0);
    await db.execute(sql`UPDATE fleet_admin_bookings SET status='completed', trip_start_odometer=${b.trip_start_odometer ?? null}, trip_end_odometer=${b.trip_end_odometer ?? null}, actual_km=${actualKm}, actual_departure_time=${b.actual_departure_time ?? null}, actual_return_time=${b.actual_return_time ?? null}, fuel_filled=${b.fuel_filled ?? false}, fuel_litres=${b.fuel_litres ?? null}, fuel_amount=${b.fuel_amount ?? null}, toll_charges=${b.toll_charges ?? null}, parking_charges=${b.parking_charges ?? null}, other_expenses=${b.other_expenses ?? null}, total_expenses=${totalExpenses || null} WHERE id=${req.params.id}`);
    res.json({ message: "Trip completed", actual_km: actualKm, total_expenses: totalExpenses });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 6: STAFF TRANSPORT ROUTES ====================

router.get("/fleet/staff-routes", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT r.*, v.registration_number, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_staff_transport_routes r LEFT JOIN fleet_vehicles v ON v.id = r.vehicle_id LEFT JOIN fleet_drivers d ON d.id = r.driver_id WHERE r.is_active=true ORDER BY r.shift_type, r.departure_time`);
    res.json({ routes: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/staff-routes", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_staff_transport_routes WHERE branch_id=${branchId}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(3, "0");
    const routeCode = `RT-${b.shift_type?.substring(0, 3).toUpperCase() || "MOR"}-${num}`;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_staff_transport_routes (org_id, branch_id, route_name, route_code, shift_type, departure_time, stops, total_distance_km, estimated_duration_mins, vehicle_id, driver_id, created_by) VALUES (${orgId}, ${branchId}, ${b.route_name}, ${routeCode}, ${b.shift_type ?? "morning"}, ${b.departure_time}, ${b.stops ? JSON.stringify(b.stops) : "[]"}, ${b.total_distance_km ?? null}, ${b.estimated_duration_mins ?? null}, ${b.vehicle_id ?? null}, ${b.driver_id ?? null}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/staff-trips", requireAuth, async (req: Request, res: Response) => {
  try {
    const { trip_date, status } = req.query;
    let q = `SELECT t.*, r.route_name, r.route_code, v.registration_number, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_staff_transport_trips t JOIN fleet_staff_transport_routes r ON r.id = t.route_id LEFT JOIN fleet_vehicles v ON v.id = t.vehicle_id LEFT JOIN fleet_drivers d ON d.id = t.driver_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (trip_date) { q += ` AND t.trip_date = $${idx++}`; params.push(trip_date); }
    if (status) { q += ` AND t.status = $${idx++}`; params.push(status); }
    q += ` ORDER BY t.trip_date DESC LIMIT 100`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ trips: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/staff-trips", requireAuth, requireRbac("ambulance","ambulance_dispatch",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO fleet_staff_transport_trips (route_id, trip_date, shift_type, vehicle_id, driver_id, total_staff_expected, created_by) VALUES (${b.route_id}, ${b.trip_date}, ${b.shift_type ?? "morning"}, ${b.vehicle_id ?? null}, ${b.driver_id ?? null}, ${b.total_staff_expected ?? 0}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 7: FUEL MANAGEMENT ====================

router.get("/fleet/fuel-logs", requireAuth, async (req: Request, res: Response) => {
  try {
    const { vehicle_id, is_anomalous, date_from, date_to } = req.query;
    let q = `SELECT f.*, v.registration_number, v.vehicle_name, d.first_name AS driver_first_name, d.last_name AS driver_last_name FROM fleet_fuel_logs f LEFT JOIN fleet_vehicles v ON v.id = f.vehicle_id LEFT JOIN fleet_drivers d ON d.id = f.driver_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (vehicle_id) { q += ` AND f.vehicle_id = $${idx++}`; params.push(vehicle_id); }
    if (is_anomalous === "true") { q += ` AND f.is_anomalous = true`; }
    if (date_from) { q += ` AND f.log_date >= $${idx++}`; params.push(date_from); }
    if (date_to) { q += ` AND f.log_date <= $${idx++}`; params.push(date_to); }
    q += ` ORDER BY f.log_date DESC, f.log_time DESC LIMIT 200`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ logs: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/fuel-logs", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    // Phase 2c: derive branch from the parent vehicle (authoritative), not
    // from untrusted body field. Fails 403 if caller lacks scope over vehicle.
    const parent = await loadFleetParentInScope(req, res, "fleet_vehicles", b.vehicle_id);
    if (parent === null) return;
    const branchId = parent.branchId ?? resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const lastFill = await db.execute(sql`SELECT odometer_at_fill FROM fleet_fuel_logs WHERE vehicle_id=${b.vehicle_id} ORDER BY log_date DESC, log_time DESC LIMIT 1`);
    let kmSinceLastFill: number | null = null;
    let mileageKmpl: number | null = null;
    let mileageVariance: number | null = null;
    let isAnomalous = false;
    let anomalyType: string | null = null;

    if (lastFill.rows.length) {
      const lastOdo = parseFloat((lastFill.rows[0] as any).odometer_at_fill);
      kmSinceLastFill = parseFloat(b.odometer_at_fill) - lastOdo;
      if (kmSinceLastFill <= 0) { isAnomalous = true; if (!anomalyType) anomalyType = "fill_without_trip"; }
      if (b.quantity_litres && b.quantity_litres > 0 && kmSinceLastFill > 0) {
        mileageKmpl = parseFloat((kmSinceLastFill / b.quantity_litres).toFixed(2));
        if (b.expected_mileage_kmpl && b.expected_mileage_kmpl > 0) {
          mileageVariance = parseFloat((((mileageKmpl - b.expected_mileage_kmpl) / b.expected_mileage_kmpl) * 100).toFixed(2));
          if (mileageVariance < -30) { isAnomalous = true; if (!anomalyType) anomalyType = "unusually_high_consumption"; }
        }
      }
    }

    const sameDayFill = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_fuel_logs WHERE vehicle_id=${b.vehicle_id} AND log_date=CURRENT_DATE`);
    if (parseInt((sameDayFill.rows[0] as any).cnt) > 0) { isAnomalous = true; if (!anomalyType) anomalyType = "multiple_fills_same_day"; }

    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_fuel_logs (org_id, branch_id, vehicle_id, driver_id, fill_type, fuel_type, quantity_litres, kwh_charged, rate_per_litre, amount, odometer_at_fill, km_since_last_fill, mileage_kmpl, expected_mileage_kmpl, mileage_variance_percent, fill_station_name, fill_station_city, payment_mode, bill_number, fuel_card_number, is_anomalous, anomaly_type) VALUES (${orgId}, ${branchId}, ${b.vehicle_id}, ${b.driver_id ?? null}, ${b.fill_type ?? "full_tank"}, ${b.fuel_type ?? "diesel"}, ${b.quantity_litres ?? null}, ${b.kwh_charged ?? null}, ${b.rate_per_litre ?? null}, ${b.amount}, ${b.odometer_at_fill}, ${kmSinceLastFill}, ${mileageKmpl}, ${b.expected_mileage_kmpl ?? null}, ${mileageVariance}, ${b.fill_station_name ?? null}, ${b.fill_station_city ?? null}, ${b.payment_mode ?? "cash"}, ${b.bill_number ?? null}, ${b.fuel_card_number ?? null}, ${isAnomalous}, ${anomalyType}) RETURNING *`);

    if (kmSinceLastFill === null || kmSinceLastFill > 0) {
      await db.execute(sql`UPDATE fleet_vehicles SET current_odometer_km=${b.odometer_at_fill} WHERE id=${b.vehicle_id}`);
    }

    res.json({ ...result.rows[0], mileage_kmpl: mileageKmpl, km_since_last_fill: kmSinceLastFill, is_anomalous: isAnomalous, anomaly_type: anomalyType });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/fuel-logs/:id/review", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE fleet_fuel_logs SET anomaly_reviewed=true, anomaly_notes=${b.notes ?? null}, reviewed_by=${req.user?.userId ?? null} WHERE id=${req.params.id}`);
    res.json({ message: "Anomaly reviewed" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/fuel-dashboard", requireAuth, async (req: Request, res: Response) => {
  try {
    const summary = await db.execute(sql`SELECT COUNT(*) AS total_logs, SUM(amount) AS total_cost, SUM(quantity_litres) AS total_litres, ROUND(AVG(mileage_kmpl)::numeric, 2) AS avg_mileage, COUNT(*) FILTER (WHERE is_anomalous=true AND anomaly_reviewed=false) AS pending_anomalies FROM fleet_fuel_logs WHERE EXTRACT(MONTH FROM log_date)=EXTRACT(MONTH FROM CURRENT_DATE) AND EXTRACT(YEAR FROM log_date)=EXTRACT(YEAR FROM CURRENT_DATE)`);
    const byVehicle = await db.execute(sql`SELECT f.vehicle_id, v.registration_number, v.vehicle_name, COUNT(*) AS fills, SUM(f.amount) AS total_cost, SUM(f.quantity_litres) AS total_litres, ROUND(AVG(f.mileage_kmpl)::numeric, 2) AS avg_mileage FROM fleet_fuel_logs f JOIN fleet_vehicles v ON v.id = f.vehicle_id WHERE EXTRACT(MONTH FROM f.log_date)=EXTRACT(MONTH FROM CURRENT_DATE) GROUP BY f.vehicle_id, v.registration_number, v.vehicle_name ORDER BY total_cost DESC`);
    res.json({ summary: summary.rows[0], by_vehicle: byVehicle.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 8: MAINTENANCE ====================

router.get("/fleet/maintenance", requireAuth, async (req: Request, res: Response) => {
  try {
    const { vehicle_id, record_type } = req.query;
    let q = `SELECT m.*, v.registration_number, v.vehicle_name FROM fleet_maintenance_records m JOIN fleet_vehicles v ON v.id = m.vehicle_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (vehicle_id) { q += ` AND m.vehicle_id = $${idx++}`; params.push(vehicle_id); }
    if (record_type) { q += ` AND m.record_type = $${idx++}`; params.push(record_type); }
    q += ` ORDER BY m.actual_date DESC LIMIT 200`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ records: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/maintenance", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const parent = await loadFleetParentInScope(req, res, "fleet_vehicles", b.vehicle_id);
    if (parent === null) return;
    const branchId = parent.branchId ?? resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_maintenance_records (org_id, branch_id, vehicle_id, record_type, scheduled_date, scheduled_km, actual_date, vendor_garage_name, vendor_address, work_description, parts_replaced, labour_cost, total_cost, invoice_number, odometer_at_service, next_service_km, next_service_date, vehicle_down_from, vehicle_available_from, downtime_days, recorded_by) VALUES (${orgId}, ${branchId}, ${b.vehicle_id}, ${b.record_type ?? "preventive"}, ${b.scheduled_date ?? null}, ${b.scheduled_km ?? null}, ${b.actual_date ?? null}, ${b.vendor_garage_name ?? null}, ${b.vendor_address ?? null}, ${b.work_description ?? null}, ${b.parts_replaced ? JSON.stringify(b.parts_replaced) : null}, ${b.labour_cost ?? 0}, ${b.total_cost ?? 0}, ${b.invoice_number ?? null}, ${b.odometer_at_service ?? null}, ${b.next_service_km ?? null}, ${b.next_service_date ?? null}, ${b.vehicle_down_from ?? null}, ${b.vehicle_available_from ?? null}, ${b.downtime_days ?? null}, ${req.user?.userId ?? null}) RETURNING *`);

    if (b.next_service_date || b.next_service_km) {
      await db.execute(sql`UPDATE fleet_vehicles SET last_service_date=${b.actual_date ?? null}, next_service_due_date=${b.next_service_date ?? null}, next_service_due_km=${b.next_service_km ?? null}, current_odometer_km=COALESCE(${b.odometer_at_service ?? null}, current_odometer_km) WHERE id=${b.vehicle_id}`);
    }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/breakdowns", requireAuth, async (req: Request, res: Response) => {
  try {
    const { status, vehicle_id } = req.query;
    let q = `SELECT b.*, v.registration_number, v.vehicle_name FROM fleet_breakdown_reports b JOIN fleet_vehicles v ON v.id = b.vehicle_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (status) { q += ` AND b.status = $${idx++}`; params.push(status); }
    if (vehicle_id) { q += ` AND b.vehicle_id = $${idx++}`; params.push(vehicle_id); }
    q += ` ORDER BY b.breakdown_date DESC LIMIT 100`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ reports: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/breakdowns", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const parent = await loadFleetParentInScope(req, res, "fleet_vehicles", b.vehicle_id);
    if (parent === null) return;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_breakdown_reports (org_id, vehicle_id, call_id, trip_id, breakdown_location, breakdown_lat, breakdown_lng, reported_by, breakdown_type, description) VALUES (${orgId}, ${b.vehicle_id}, ${b.call_id ?? null}, ${b.trip_id ?? null}, ${b.breakdown_location ?? null}, ${b.breakdown_lat ?? null}, ${b.breakdown_lng ?? null}, ${req.user?.userId ?? null}, ${b.breakdown_type ?? "other"}, ${b.description ?? null}) RETURNING *`);
    await db.execute(sql`UPDATE fleet_vehicles SET status='maintenance', grounded_reason='Breakdown reported' WHERE id=${b.vehicle_id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/breakdowns/:id/resolve", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE fleet_breakdown_reports SET status='resolved', resolution=${b.resolution ?? null}, resolved_at=NOW(), maintenance_record_id=${b.maintenance_record_id ?? null}, relief_vehicle_dispatched=${b.relief_vehicle_dispatched ?? false}, relief_vehicle_id=${b.relief_vehicle_id ?? null} WHERE id=${req.params.id}`);
    const report = await db.execute(sql`SELECT vehicle_id FROM fleet_breakdown_reports WHERE id=${req.params.id}`);
    if (report.rows.length && b.restore_vehicle) {
      await db.execute(sql`UPDATE fleet_vehicles SET status='available', grounded_reason=NULL WHERE id=${(report.rows[0] as any).vehicle_id}`);
    }
    res.json({ message: "Breakdown resolved" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/document-compliance", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT id, vehicle_number, registration_number, vehicle_name, fleet_type, vehicle_type, status, insurance_valid_upto, fitness_valid_upto, puc_valid_upto, permit_valid_upto, drug_license_valid_upto FROM fleet_vehicles WHERE is_active=true ORDER BY LEAST(COALESCE(insurance_valid_upto, '2099-12-31'), COALESCE(fitness_valid_upto, '2099-12-31'), COALESCE(puc_valid_upto, '2099-12-31'), COALESCE(permit_valid_upto, '2099-12-31'))`);
    res.json({ vehicles: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 9: RATE MASTER & INVOICES ====================

router.get("/fleet/rate-master", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM fleet_rate_master WHERE is_active=true ORDER BY service_type, vehicle_type, patient_category`);
    res.json({ rates: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/rate-master", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_rate_master (org_id, branch_id, service_type, vehicle_type, patient_category, billing_model, base_charge, per_km_rate, minimum_km, free_km, after_hours_surcharge_percent, after_hours_from, after_hours_to, is_gst_applicable, gst_rate) VALUES (${orgId}, ${branchId}, ${b.service_type}, ${b.vehicle_type ?? null}, ${b.patient_category ?? "general"}, ${b.billing_model ?? "flat_rate"}, ${b.base_charge ?? 0}, ${b.per_km_rate ?? null}, ${b.minimum_km ?? null}, ${b.free_km ?? null}, ${b.after_hours_surcharge_percent ?? 0}, ${b.after_hours_from ?? "22:00"}, ${b.after_hours_to ?? "06:00"}, ${b.is_gst_applicable ?? true}, ${b.gst_rate ?? 18}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/fleet/rate-master/:id", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE fleet_rate_master SET service_type=COALESCE(${b.service_type ?? null}, service_type), vehicle_type=COALESCE(${b.vehicle_type ?? null}, vehicle_type), patient_category=COALESCE(${b.patient_category ?? null}, patient_category), billing_model=COALESCE(${b.billing_model ?? null}, billing_model), base_charge=COALESCE(${b.base_charge ?? null}, base_charge), per_km_rate=${b.per_km_rate ?? null}, minimum_km=${b.minimum_km ?? null}, free_km=${b.free_km ?? null}, after_hours_surcharge_percent=COALESCE(${b.after_hours_surcharge_percent ?? null}, after_hours_surcharge_percent), is_gst_applicable=COALESCE(${b.is_gst_applicable ?? null}, is_gst_applicable), gst_rate=COALESCE(${b.gst_rate ?? null}, gst_rate), is_active=COALESCE(${b.is_active ?? null}, is_active) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM fleet_rate_master WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/invoices", requireAuth, async (req: Request, res: Response) => {
  try {
    const { payment_status, invoice_type } = req.query;
    let q = `SELECT * FROM fleet_invoices WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (payment_status) { q += ` AND payment_status = $${idx++}`; params.push(payment_status); }
    if (invoice_type) { q += ` AND invoice_type = $${idx++}`; params.push(invoice_type); }
    q += ` ORDER BY created_at DESC LIMIT 200`;
    const result = await db.execute(sql.raw(q, params));
    res.json({ invoices: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/fleet/invoices", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = resolveWriteBranch(req, res, b.branch_id);
    if (branchId === null) return;
    b.branch_id = branchId;
    const yr = new Date().getFullYear();
    const countRes = await db.execute(sql`SELECT COUNT(*) AS cnt FROM fleet_invoices WHERE branch_id=${branchId} AND EXTRACT(YEAR FROM created_at)=${yr}`);
    const num = (parseInt(countRes.rows[0].cnt as string) + 1).toString().padStart(6, "0");
    const invoiceNumber = `FINV/${yr}/${branchId}/${num}`;
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`INSERT INTO fleet_invoices (org_id, branch_id, invoice_number, invoice_type, patient_id, corporate_account_id, tpa_id, call_id, booking_id, transfer_id, service_description, distance_km, base_charge, km_charges, surcharges, gst_amount, total_amount, billing_posted_to, payment_status) VALUES (${orgId}, ${branchId}, ${invoiceNumber}, ${b.invoice_type ?? "patient"}, ${b.patient_id ?? null}, ${b.corporate_account_id ?? null}, ${b.tpa_id ?? null}, ${b.call_id ?? null}, ${b.booking_id ?? null}, ${b.transfer_id ?? null}, ${b.service_description ?? null}, ${b.distance_km ?? null}, ${b.base_charge ?? 0}, ${b.km_charges ?? 0}, ${b.surcharges ?? 0}, ${b.gst_amount ?? 0}, ${b.total_amount}, ${b.billing_posted_to ?? "direct_payment"}, 'pending') RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 10: ANALYTICS ====================

router.get("/fleet/analytics/emergency-response", requireAuth, async (req: Request, res: Response) => {
  try {
    const { date_from, date_to } = req.query;
    const from = date_from || new Date(new Date().setDate(new Date().getDate() - 30)).toISOString().split("T")[0];
    const to = date_to || new Date().toISOString().split("T")[0];
    const result = await db.execute(sql`SELECT DATE(call_received_at) AS date, COUNT(*) AS total_calls, COUNT(*) FILTER (WHERE severity='P1_critical') AS p1, COUNT(*) FILTER (WHERE severity='P2_urgent') AS p2, COUNT(*) FILTER (WHERE severity='P3_non_urgent') AS p3, COUNT(*) FILTER (WHERE status='completed') AS completed, ROUND(AVG(dispatch_delay_mins)::numeric, 1) AS avg_response_mins, COUNT(*) FILTER (WHERE dispatch_target_met=false) AS breaches FROM fleet_emergency_calls WHERE DATE(call_received_at) BETWEEN ${from} AND ${to} GROUP BY DATE(call_received_at) ORDER BY date`);
    res.json({ data: result.rows, from, to });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/analytics/utilization", requireAuth, async (req: Request, res: Response) => {
  try {
    const vehicles = await db.execute(sql`SELECT * FROM (SELECT v.id, v.vehicle_number, v.registration_number, v.vehicle_name, v.vehicle_type, v.fleet_type, (SELECT COUNT(*) FROM fleet_emergency_calls WHERE dispatched_vehicle_id=v.id) AS emergency_trips, (SELECT COUNT(*) FROM fleet_transport_bookings WHERE vehicle_id=v.id AND status='completed') AS transport_trips, (SELECT COUNT(*) FROM fleet_admin_bookings WHERE vehicle_id=v.id AND status='completed') AS admin_trips, v.current_odometer_km, (SELECT SUM(total_cost) FROM fleet_maintenance_records WHERE vehicle_id=v.id) AS maintenance_cost, (SELECT SUM(amount) FROM fleet_fuel_logs WHERE vehicle_id=v.id) AS fuel_cost FROM fleet_vehicles v WHERE v.is_active=true) sub ORDER BY (emergency_trips::int + transport_trips::int + admin_trips::int) DESC`);
    res.json({ vehicles: vehicles.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/analytics/driver-performance", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT d.id, d.driver_number, d.first_name, d.last_name, d.total_trips, d.total_km_driven, d.total_emergency_trips, d.status, (SELECT ROUND(AVG(f.mileage_kmpl)::numeric, 2) FROM fleet_fuel_logs f WHERE f.driver_id=d.id) AS avg_fuel_efficiency, (SELECT COUNT(*) FROM fleet_breakdown_reports b WHERE b.reported_by=d.id) AS breakdowns_reported FROM fleet_drivers d WHERE d.is_active=true ORDER BY d.total_trips DESC`);
    res.json({ drivers: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/analytics/maintenance-cost", requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT v.id, v.registration_number, v.vehicle_name, v.vehicle_type, COUNT(m.id) AS service_count, SUM(m.total_cost) AS total_cost, SUM(m.labour_cost) AS total_labour, SUM(m.downtime_days) AS total_downtime, ROUND(SUM(m.total_cost) / NULLIF(v.current_odometer_km, 0) * 1000, 2) AS cost_per_1000km FROM fleet_vehicles v LEFT JOIN fleet_maintenance_records m ON m.vehicle_id = v.id WHERE v.is_active=true GROUP BY v.id ORDER BY total_cost DESC NULLS LAST`);
    res.json({ vehicles: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/fleet/analytics/fuel", requireAuth, async (req: Request, res: Response) => {
  try {
    const monthly = await db.execute(sql`SELECT TO_CHAR(log_date, 'YYYY-MM') AS month, SUM(amount) AS total_cost, SUM(quantity_litres) AS total_litres, ROUND(AVG(mileage_kmpl)::numeric, 2) AS avg_mileage, COUNT(*) FILTER (WHERE is_anomalous=true) AS anomalies FROM fleet_fuel_logs GROUP BY TO_CHAR(log_date, 'YYYY-MM') ORDER BY month DESC LIMIT 12`);
    res.json({ monthly: monthly.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 10: GPS ====================

router.post("/fleet/gps/update", requireAuth, requireRbac("ambulance","ambulance_fleet",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`INSERT INTO fleet_vehicle_location_log (vehicle_id, lat, lng, speed, heading, trip_id) VALUES (${b.vehicle_id}, ${b.lat}, ${b.lng}, ${b.speed ?? null}, ${b.heading ?? null}, ${b.trip_id ?? null})`);
    await db.execute(sql`UPDATE fleet_vehicles SET current_location_lat=${b.lat}, current_location_lng=${b.lng}, last_gps_update=NOW() WHERE id=${b.vehicle_id}`);
    res.json({ message: "Location updated" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
