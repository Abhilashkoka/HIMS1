import { Router, type Request, type Response } from "express";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requireWriteRole, requirePermission } from "../middleware/auth";

const router = Router();

// ==================== ROSTER CONFIG ====================

router.get("/roster/config", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const branchId = req.user?.branchId || 1;
    const result = await db.execute(sql`SELECT * FROM roster_config WHERE branch_id=${branchId} LIMIT 1`);
    res.json(result.rows[0] || null);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/config", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = req.user?.branchId || 1;
    const existing = await db.execute(sql`SELECT id FROM roster_config WHERE branch_id=${branchId} LIMIT 1`);
    if (existing.rows.length > 0) {
      await db.execute(sql`UPDATE roster_config SET roster_admin_id=${b.roster_admin_id ?? null}, nursing_superintendent_id=${b.nursing_superintendent_id ?? null}, roster_period_type=${b.roster_period_type ?? 'monthly'}, publish_before_days=${b.publish_before_days ?? 7}, minimum_rest_hours=${b.minimum_rest_hours ?? 12}, max_consecutive_night_shifts=${b.max_consecutive_night_shifts ?? 3}, max_consecutive_weekends=${b.max_consecutive_weekends ?? 2}, max_consecutive_working_days=${b.max_consecutive_working_days ?? 7}, grace_period_minutes=${b.grace_period_minutes ?? 15}, absent_alert_after_minutes=${b.absent_alert_after_minutes ?? 30}, late_alert_after_minutes=${b.late_alert_after_minutes ?? 30}, swap_self_approve_hours=${b.swap_self_approve_hours ?? 24}, swap_supervisor_approve_hours=${b.swap_supervisor_approve_hours ?? 4}, preference_submission_days_before=${b.preference_submission_days_before ?? 10}, oncall_acknowledge_target_mins=${b.oncall_acknowledge_target_mins ?? 30}, oncall_arrive_target_mins=${b.oncall_arrive_target_mins ?? 45}, oncall_escalation_mins=${b.oncall_escalation_mins ?? 15}, night_shift_start_time=${b.night_shift_start_time ?? '22:00'}, night_shift_end_time=${b.night_shift_end_time ?? '06:00'}, weekend_days=${b.weekend_days ? JSON.stringify(b.weekend_days) : '[0,6]'}, payroll_feed_enabled=${b.payroll_feed_enabled ?? false}, payroll_feed_day=${b.payroll_feed_day ?? 1}, biometric_integration_enabled=${b.biometric_integration_enabled ?? false}, biometric_device_type=${b.biometric_device_type ?? null}, biometric_api_endpoint=${b.biometric_api_endpoint ?? null}, staff_app_enabled=${b.staff_app_enabled ?? true}, handover_module_enabled=${b.handover_module_enabled ?? true} WHERE id=${existing.rows[0].id}`);
      res.json({ message: "Config updated" });
    } else {
      await db.execute(sql`INSERT INTO roster_config (org_id, branch_id, roster_admin_id, nursing_superintendent_id, roster_period_type, publish_before_days, minimum_rest_hours, max_consecutive_night_shifts, max_consecutive_weekends, max_consecutive_working_days, grace_period_minutes, night_shift_start_time, night_shift_end_time) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.roster_admin_id ?? null}, ${b.nursing_superintendent_id ?? null}, ${b.roster_period_type ?? 'monthly'}, ${b.publish_before_days ?? 7}, ${b.minimum_rest_hours ?? 12}, ${b.max_consecutive_night_shifts ?? 3}, ${b.max_consecutive_weekends ?? 2}, ${b.max_consecutive_working_days ?? 7}, ${b.grace_period_minutes ?? 15}, ${b.night_shift_start_time ?? '22:00'}, ${b.night_shift_end_time ?? '06:00'})`);
      res.json({ message: "Config created" });
    }
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== SHIFT MASTER ====================

router.get("/roster/shifts", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { shift_type, is_active } = req.query;
    let q = `SELECT * FROM shift_master WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (shift_type) { q += ` AND shift_type = $${idx++}`; params.push(shift_type); }
    if (is_active !== undefined) { q += ` AND is_active = $${idx++}`; params.push(is_active === "true"); }
    q += ` ORDER BY display_order, shift_code`;
    const result = await pool.query(q, params);
    res.json({ shifts: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/shifts/:id", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM shift_master WHERE id=${req.params.id}`);
    if (!result.rows.length) { res.status(404).json({ error: "Shift not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/shifts", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO shift_master (org_id, branch_id, shift_code, shift_name, shift_type, start_time, end_time, duration_hours, crosses_midnight, is_night_shift, is_weekend_applicable, is_holiday_applicable, is_working_shift, is_leave_type, is_oncall, night_allowance_amount, weekend_allowance_amount, holiday_allowance_amount, oncall_standing_allowance, extra_duty_rate_per_hour, overtime_multiplier, color_code, display_order) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.shift_code}, ${b.shift_name}, ${b.shift_type}, ${b.start_time ?? null}, ${b.end_time ?? null}, ${b.duration_hours ?? null}, ${b.crosses_midnight ?? false}, ${b.is_night_shift ?? false}, ${b.is_weekend_applicable ?? true}, ${b.is_holiday_applicable ?? true}, ${b.is_working_shift ?? true}, ${b.is_leave_type ?? false}, ${b.is_oncall ?? false}, ${b.night_allowance_amount ?? 0}, ${b.weekend_allowance_amount ?? 0}, ${b.holiday_allowance_amount ?? 0}, ${b.oncall_standing_allowance ?? 0}, ${b.extra_duty_rate_per_hour ?? 0}, ${b.overtime_multiplier ?? 1.5}, ${b.color_code ?? '#3B82F6'}, ${b.display_order ?? 0}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/shifts/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE shift_master SET shift_code=COALESCE(${b.shift_code ?? null}, shift_code), shift_name=COALESCE(${b.shift_name ?? null}, shift_name), shift_type=COALESCE(${b.shift_type ?? null}, shift_type), start_time=COALESCE(${b.start_time ?? null}, start_time), end_time=COALESCE(${b.end_time ?? null}, end_time), duration_hours=COALESCE(${b.duration_hours ?? null}, duration_hours), crosses_midnight=COALESCE(${b.crosses_midnight ?? null}, crosses_midnight), is_night_shift=COALESCE(${b.is_night_shift ?? null}, is_night_shift), is_working_shift=COALESCE(${b.is_working_shift ?? null}, is_working_shift), is_leave_type=COALESCE(${b.is_leave_type ?? null}, is_leave_type), is_oncall=COALESCE(${b.is_oncall ?? null}, is_oncall), night_allowance_amount=COALESCE(${b.night_allowance_amount ?? null}, night_allowance_amount), weekend_allowance_amount=COALESCE(${b.weekend_allowance_amount ?? null}, weekend_allowance_amount), holiday_allowance_amount=COALESCE(${b.holiday_allowance_amount ?? null}, holiday_allowance_amount), oncall_standing_allowance=COALESCE(${b.oncall_standing_allowance ?? null}, oncall_standing_allowance), extra_duty_rate_per_hour=COALESCE(${b.extra_duty_rate_per_hour ?? null}, extra_duty_rate_per_hour), overtime_multiplier=COALESCE(${b.overtime_multiplier ?? null}, overtime_multiplier), color_code=COALESCE(${b.color_code ?? null}, color_code), display_order=COALESCE(${b.display_order ?? null}, display_order), is_active=COALESCE(${b.is_active ?? null}, is_active) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM shift_master WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== DEPARTMENT SHIFT CONFIG ====================

router.get("/roster/dept-config", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { department_id, branch_id } = req.query;
    let q = `SELECT dsc.*, sm.shift_code, sm.shift_name, sm.shift_type, sm.color_code FROM department_shift_config dsc LEFT JOIN shift_master sm ON sm.id = dsc.shift_id WHERE dsc.is_active = true`;
    const params: any[] = [];
    let idx = 1;
    if (department_id) { q += ` AND dsc.department_id = $${idx++}`; params.push(department_id); }
    if (branch_id) { q += ` AND dsc.branch_id = $${idx++}`; params.push(branch_id); }
    q += ` ORDER BY dsc.department_id, sm.display_order`;
    const result = await pool.query(q, params);
    res.json({ configs: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/dept-config", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO department_shift_config (org_id, branch_id, department_id, shift_id, minimum_staff, optimal_staff, maximum_staff, skill_mix_requirements, applies_to_days, applies_to_weekends, applies_to_holidays, never_leave_unstaffed, require_senior_per_shift, senior_grade_minimum) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.department_id}, ${b.shift_id}, ${b.minimum_staff ?? 1}, ${b.optimal_staff ?? 2}, ${b.maximum_staff ?? 5}, ${b.skill_mix_requirements ? JSON.stringify(b.skill_mix_requirements) : '[]'}, ${b.applies_to_days ? JSON.stringify(b.applies_to_days) : '[0,1,2,3,4,5,6]'}, ${b.applies_to_weekends ?? true}, ${b.applies_to_holidays ?? true}, ${b.never_leave_unstaffed ?? false}, ${b.require_senior_per_shift ?? false}, ${b.senior_grade_minimum ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/dept-config/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE department_shift_config SET department_id=COALESCE(${b.department_id ?? null}, department_id), shift_id=COALESCE(${b.shift_id ?? null}, shift_id), minimum_staff=COALESCE(${b.minimum_staff ?? null}, minimum_staff), optimal_staff=COALESCE(${b.optimal_staff ?? null}, optimal_staff), maximum_staff=COALESCE(${b.maximum_staff ?? null}, maximum_staff), skill_mix_requirements=COALESCE(${b.skill_mix_requirements ? JSON.stringify(b.skill_mix_requirements) : null}, skill_mix_requirements), applies_to_days=COALESCE(${b.applies_to_days ? JSON.stringify(b.applies_to_days) : null}, applies_to_days), applies_to_weekends=COALESCE(${b.applies_to_weekends ?? null}, applies_to_weekends), applies_to_holidays=COALESCE(${b.applies_to_holidays ?? null}, applies_to_holidays), never_leave_unstaffed=COALESCE(${b.never_leave_unstaffed ?? null}, never_leave_unstaffed), require_senior_per_shift=COALESCE(${b.require_senior_per_shift ?? null}, require_senior_per_shift), senior_grade_minimum=COALESCE(${b.senior_grade_minimum ?? null}, senior_grade_minimum), is_active=COALESCE(${b.is_active ?? null}, is_active) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM department_shift_config WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== CERTIFICATION MASTER ====================

router.get("/roster/certifications", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM certification_master WHERE is_active = true ORDER BY cert_code`);
    res.json({ certifications: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/certifications", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO certification_master (org_id, cert_code, cert_name, issuing_body, validity_years, department_ids, mandatory_for_roles) VALUES (${b.org_id ?? 1}, ${b.cert_code}, ${b.cert_name}, ${b.issuing_body ?? null}, ${b.validity_years ?? null}, ${b.department_ids ? JSON.stringify(b.department_ids) : '[]'}, ${b.mandatory_for_roles ? JSON.stringify(b.mandatory_for_roles) : '[]'}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/certifications/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE certification_master SET cert_code=COALESCE(${b.cert_code ?? null}, cert_code), cert_name=COALESCE(${b.cert_name ?? null}, cert_name), issuing_body=COALESCE(${b.issuing_body ?? null}, issuing_body), validity_years=COALESCE(${b.validity_years ?? null}, validity_years), department_ids=COALESCE(${b.department_ids ? JSON.stringify(b.department_ids) : null}, department_ids), mandatory_for_roles=COALESCE(${b.mandatory_for_roles ? JSON.stringify(b.mandatory_for_roles) : null}, mandatory_for_roles), is_active=COALESCE(${b.is_active ?? null}, is_active) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM certification_master WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAFF CERTIFICATIONS ====================

router.get("/roster/staff-certifications", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { staff_id, cert_id, status } = req.query;
    let q = `SELECT sc.*, cm.cert_code, cm.cert_name, cm.issuing_body, cm.validity_years, u.username AS staff_name FROM staff_certifications sc LEFT JOIN certification_master cm ON cm.id = sc.cert_id LEFT JOIN auth_users u ON u.id = sc.staff_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (staff_id) { q += ` AND sc.staff_id = $${idx++}`; params.push(staff_id); }
    if (cert_id) { q += ` AND sc.cert_id = $${idx++}`; params.push(cert_id); }
    if (status) { q += ` AND sc.status = $${idx++}`; params.push(status); }
    q += ` ORDER BY sc.expiry_date ASC NULLS LAST`;
    const result = await pool.query(q, params);
    res.json({ staffCertifications: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/staff-certifications/expiring", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const days = req.query.days || 60;
    const result = await db.execute(sql`SELECT sc.*, cm.cert_code, cm.cert_name, u.username AS staff_name FROM staff_certifications sc LEFT JOIN certification_master cm ON cm.id = sc.cert_id LEFT JOIN auth_users u ON u.id = sc.staff_id WHERE sc.status = 'active' AND sc.expiry_date IS NOT NULL AND sc.expiry_date <= CURRENT_DATE + CAST(${days} || ' days' AS INTERVAL) ORDER BY sc.expiry_date ASC`);
    res.json({ expiring: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/staff-certifications", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO staff_certifications (staff_id, cert_id, certificate_number, issued_date, expiry_date, document_url, verified_by, verified_at, status) VALUES (${b.staff_id}, ${b.cert_id}, ${b.certificate_number ?? null}, ${b.issued_date ?? null}, ${b.expiry_date ?? null}, ${b.document_url ?? null}, ${b.verified_by ?? null}, ${b.verified_at ?? null}, ${b.status ?? 'active'}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/staff-certifications/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE staff_certifications SET certificate_number=COALESCE(${b.certificate_number ?? null}, certificate_number), issued_date=COALESCE(${b.issued_date ?? null}, issued_date), expiry_date=COALESCE(${b.expiry_date ?? null}, expiry_date), document_url=COALESCE(${b.document_url ?? null}, document_url), verified_by=COALESCE(${b.verified_by ?? null}, verified_by), verified_at=COALESCE(${b.verified_at ?? null}, verified_at), status=COALESCE(${b.status ?? null}, status) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM staff_certifications WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== HOLIDAY CALENDAR ====================

router.get("/roster/holidays", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { year, branch_id, holiday_type } = req.query;
    let q = `SELECT * FROM holiday_calendar WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (year) { q += ` AND EXTRACT(YEAR FROM holiday_date) = $${idx++}`; params.push(year); }
    if (branch_id) { q += ` AND branch_id = $${idx++}`; params.push(branch_id); }
    if (holiday_type) { q += ` AND holiday_type = $${idx++}`; params.push(holiday_type); }
    q += ` ORDER BY holiday_date`;
    const result = await pool.query(q, params);
    res.json({ holidays: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/holidays", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO holiday_calendar (org_id, branch_id, holiday_date, holiday_name, holiday_type, is_mandatory_off, applicable_departments, created_by) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.holiday_date}, ${b.holiday_name}, ${b.holiday_type ?? 'hospital_declared'}, ${b.is_mandatory_off ?? false}, ${b.applicable_departments ? JSON.stringify(b.applicable_departments) : null}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/holidays/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE holiday_calendar SET holiday_date=COALESCE(${b.holiday_date ?? null}, holiday_date), holiday_name=COALESCE(${b.holiday_name ?? null}, holiday_name), holiday_type=COALESCE(${b.holiday_type ?? null}, holiday_type), is_mandatory_off=COALESCE(${b.is_mandatory_off ?? null}, is_mandatory_off), applicable_departments=COALESCE(${b.applicable_departments ? JSON.stringify(b.applicable_departments) : null}, applicable_departments) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM holiday_calendar WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.delete("/roster/holidays/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`DELETE FROM holiday_calendar WHERE id=${req.params.id}`);
    res.json({ message: "Holiday deleted" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAFF ROSTER PROFILES ====================

router.get("/roster/staff-profiles", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { department_id, role_type, employment_type, is_active, branch_id } = req.query;
    let q = `SELECT srp.*, u.username AS staff_name, u.email AS staff_email FROM staff_roster_profile srp LEFT JOIN auth_users u ON u.id = srp.staff_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (department_id) { q += ` AND srp.department_id = $${idx++}`; params.push(department_id); }
    if (role_type) { q += ` AND srp.role_type = $${idx++}`; params.push(role_type); }
    if (employment_type) { q += ` AND srp.employment_type = $${idx++}`; params.push(employment_type); }
    if (is_active !== undefined) { q += ` AND srp.is_active = $${idx++}`; params.push(is_active === "true"); }
    if (branch_id) { q += ` AND srp.branch_id = $${idx++}`; params.push(branch_id); }
    q += ` ORDER BY srp.role_type, u.username`;
    const result = await pool.query(q, params);
    res.json({ profiles: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/staff-profiles/:id", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT srp.*, u.username AS staff_name, u.email AS staff_email FROM staff_roster_profile srp LEFT JOIN auth_users u ON u.id = srp.staff_id WHERE srp.id=${req.params.id}`);
    if (!result.rows.length) { res.status(404).json({ error: "Profile not found" }); return; }
    const certs = await db.execute(sql`SELECT sc.*, cm.cert_code, cm.cert_name FROM staff_certifications sc LEFT JOIN certification_master cm ON cm.id = sc.cert_id WHERE sc.staff_id = ${(result.rows[0] as any).staff_id}`);
    res.json({ ...result.rows[0], certifications: certs.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/staff-profiles", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO staff_roster_profile (org_id, branch_id, staff_id, department_id, designation, grade, role_type, employment_type, eligible_shift_types, max_shifts_per_week, max_hours_per_week, max_night_shifts_per_month, max_ot_hours_per_month, is_pregnant, expected_delivery_date, pregnancy_declared_at, light_duty_from, night_shift_restricted, night_shift_restriction_reason, can_be_cross_assigned, preferred_shift_type, preferred_off_days) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.staff_id}, ${b.department_id ?? null}, ${b.designation ?? null}, ${b.grade ?? null}, ${b.role_type ?? 'staff_nurse'}, ${b.employment_type ?? 'permanent'}, ${b.eligible_shift_types ? JSON.stringify(b.eligible_shift_types) : '["M","A","N","GD"]'}, ${b.max_shifts_per_week ?? 5}, ${b.max_hours_per_week ?? 48}, ${b.max_night_shifts_per_month ?? 10}, ${b.max_ot_hours_per_month ?? 50}, ${b.is_pregnant ?? false}, ${b.expected_delivery_date ?? null}, ${b.pregnancy_declared_at ?? null}, ${b.light_duty_from ?? null}, ${b.night_shift_restricted ?? false}, ${b.night_shift_restriction_reason ?? null}, ${b.can_be_cross_assigned ?? false}, ${b.preferred_shift_type ?? null}, ${b.preferred_off_days ? JSON.stringify(b.preferred_off_days) : null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/staff-profiles/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE staff_roster_profile SET department_id=COALESCE(${b.department_id ?? null}, department_id), designation=COALESCE(${b.designation ?? null}, designation), grade=COALESCE(${b.grade ?? null}, grade), role_type=COALESCE(${b.role_type ?? null}, role_type), employment_type=COALESCE(${b.employment_type ?? null}, employment_type), eligible_shift_types=COALESCE(${b.eligible_shift_types ? JSON.stringify(b.eligible_shift_types) : null}, eligible_shift_types), max_shifts_per_week=COALESCE(${b.max_shifts_per_week ?? null}, max_shifts_per_week), max_hours_per_week=COALESCE(${b.max_hours_per_week ?? null}, max_hours_per_week), max_night_shifts_per_month=COALESCE(${b.max_night_shifts_per_month ?? null}, max_night_shifts_per_month), max_ot_hours_per_month=COALESCE(${b.max_ot_hours_per_month ?? null}, max_ot_hours_per_month), is_pregnant=COALESCE(${b.is_pregnant ?? null}, is_pregnant), expected_delivery_date=COALESCE(${b.expected_delivery_date ?? null}, expected_delivery_date), pregnancy_declared_at=COALESCE(${b.pregnancy_declared_at ?? null}, pregnancy_declared_at), light_duty_from=COALESCE(${b.light_duty_from ?? null}, light_duty_from), night_shift_restricted=COALESCE(${b.night_shift_restricted ?? null}, night_shift_restricted), night_shift_restriction_reason=COALESCE(${b.night_shift_restriction_reason ?? null}, night_shift_restriction_reason), can_be_cross_assigned=COALESCE(${b.can_be_cross_assigned ?? null}, can_be_cross_assigned), preferred_shift_type=COALESCE(${b.preferred_shift_type ?? null}, preferred_shift_type), preferred_off_days=COALESCE(${b.preferred_off_days ? JSON.stringify(b.preferred_off_days) : null}, preferred_off_days), is_active=COALESCE(${b.is_active ?? null}, is_active) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM staff_roster_profile WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== DASHBOARD ====================

router.get("/roster/dashboard", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const branchId = req.query.branch_id || 1;
    const shifts = await db.execute(sql`SELECT COUNT(*) AS total, shift_type, COUNT(*) FILTER (WHERE is_active = true) AS active FROM shift_master GROUP BY shift_type`);
    const profiles = await db.execute(sql`SELECT COUNT(*) AS total, role_type FROM staff_roster_profile WHERE is_active = true AND branch_id=${branchId} GROUP BY role_type`);
    const certs = await db.execute(sql`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'expired') AS expired, COUNT(*) FILTER (WHERE status = 'active' AND expiry_date IS NOT NULL AND expiry_date <= CURRENT_DATE + INTERVAL '60 days') AS expiring_soon FROM staff_certifications`);
    const holidays = await db.execute(sql`SELECT COUNT(*) AS total FROM holiday_calendar WHERE holiday_date >= CURRENT_DATE AND EXTRACT(YEAR FROM holiday_date) = EXTRACT(YEAR FROM CURRENT_DATE)`);
    const deptConfigs = await db.execute(sql`SELECT COUNT(DISTINCT department_id) AS departments_configured FROM department_shift_config WHERE is_active = true`);
    res.json({
      shiftTypes: shifts.rows,
      staffByRole: profiles.rows,
      certifications: certs.rows[0],
      upcomingHolidays: holidays.rows[0],
      departmentsConfigured: deptConfigs.rows[0]
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== LOOKUP ENDPOINTS (for roster forms) ====================

router.get("/roster/users", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT id, username, full_name, email, role FROM auth_users WHERE is_active = true ORDER BY full_name, username`);
    res.json({ users: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/departments", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT id, name, description FROM departments WHERE is_active = true ORDER BY name`);
    res.json({ departments: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 2: ROSTER PERIODS ====================

router.get("/roster/periods", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { department_id, status } = req.query;
    let q = `SELECT rp.*, d.name AS department_name FROM roster_periods rp LEFT JOIN departments d ON d.id = rp.department_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (department_id) { q += ` AND rp.department_id = $${idx++}`; params.push(department_id); }
    if (status) { q += ` AND rp.status = $${idx++}`; params.push(status); }
    q += ` ORDER BY rp.period_from DESC`;
    const result = await pool.query(q, params);
    res.json({ periods: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/periods/:id", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT rp.*, d.name AS department_name FROM roster_periods rp LEFT JOIN departments d ON d.id = rp.department_id WHERE rp.id=${req.params.id}`);
    if (!result.rows.length) { res.status(404).json({ error: "Period not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/periods", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const branchId = req.user?.branchId || 1;
    const periodCode = `RST/${branchId}/${new Date(b.period_from).toISOString().slice(0,7).replace("-","")}`;
    const result = await db.execute(sql`INSERT INTO roster_periods (org_id, branch_id, period_code, period_name, period_from, period_to, department_id, created_by) VALUES (${b.org_id ?? 1}, ${branchId}, ${periodCode}, ${b.period_name}, ${b.period_from}, ${b.period_to}, ${b.department_id}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/periods/:id/status", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { status, comments } = req.body;
    const id = req.params.id;
    const period = await db.execute(sql`SELECT * FROM roster_periods WHERE id=${id}`);
    if (!period.rows.length) { res.status(404).json({ error: "Period not found" }); return; }
    const p = period.rows[0] as any;
    if (p.is_locked && status !== 'closed') { res.status(400).json({ error: "Period is locked" }); return; }

    const updates: any = { status };
    if (status === 'dept_head_review') { updates.submitted_for_review_at = new Date(); }
    if (status === 'hr_review') { updates.dept_head_reviewed_by = req.user?.userId; updates.dept_head_reviewed_at = new Date(); updates.dept_head_comments = comments ?? null; }
    if (status === 'approved') { updates.hr_reviewed_by = req.user?.userId; updates.hr_reviewed_at = new Date(); updates.hr_comments = comments ?? null; updates.approved_by = req.user?.userId; updates.approved_at = new Date(); }
    if (status === 'published') { updates.published_by = req.user?.userId; updates.published_at = new Date(); updates.is_locked = true; }

    await db.execute(sql`UPDATE roster_periods SET status=${updates.status}, submitted_for_review_at=COALESCE(${updates.submitted_for_review_at ?? null}, submitted_for_review_at), dept_head_reviewed_by=COALESCE(${updates.dept_head_reviewed_by ?? null}, dept_head_reviewed_by), dept_head_reviewed_at=COALESCE(${updates.dept_head_reviewed_at ?? null}, dept_head_reviewed_at), dept_head_comments=COALESCE(${updates.dept_head_comments ?? null}, dept_head_comments), hr_reviewed_by=COALESCE(${updates.hr_reviewed_by ?? null}, hr_reviewed_by), hr_reviewed_at=COALESCE(${updates.hr_reviewed_at ?? null}, hr_reviewed_at), hr_comments=COALESCE(${updates.hr_comments ?? null}, hr_comments), approved_by=COALESCE(${updates.approved_by ?? null}, approved_by), approved_at=COALESCE(${updates.approved_at ?? null}, approved_at), published_by=COALESCE(${updates.published_by ?? null}, published_by), published_at=COALESCE(${updates.published_at ?? null}, published_at), is_locked=COALESCE(${updates.is_locked ?? null}, is_locked) WHERE id=${id}`);
    const updated = await db.execute(sql`SELECT * FROM roster_periods WHERE id=${id}`);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== ROSTER ASSIGNMENTS ====================

router.get("/roster/assignments", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { period_id, staff_id, date_from, date_to } = req.query;
    let q = `SELECT ra.*, sm.shift_code, sm.shift_name, sm.shift_type, sm.color_code, sm.start_time AS shift_start, sm.end_time AS shift_end, sm.duration_hours, sm.is_night_shift, sm.is_leave_type, sm.is_oncall AS shift_is_oncall, u.username AS staff_name, u.full_name AS staff_full_name FROM roster_assignments ra LEFT JOIN shift_master sm ON sm.id = ra.shift_id LEFT JOIN auth_users u ON u.id = ra.staff_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (period_id) { q += ` AND ra.period_id = $${idx++}`; params.push(period_id); }
    if (staff_id) { q += ` AND ra.staff_id = $${idx++}`; params.push(staff_id); }
    if (date_from) { q += ` AND ra.assignment_date >= $${idx++}`; params.push(date_from); }
    if (date_to) { q += ` AND ra.assignment_date <= $${idx++}`; params.push(date_to); }
    q += ` ORDER BY ra.assignment_date, u.username`;
    const result = await pool.query(q, params);
    res.json({ assignments: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/assignments", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const period = await db.execute(sql`SELECT * FROM roster_periods WHERE id=${b.period_id}`);
    if (!period.rows.length) { res.status(404).json({ error: "Period not found" }); return; }
    if ((period.rows[0] as any).is_locked) { res.status(400).json({ error: "Period is locked" }); return; }
    const result = await db.execute(sql`INSERT INTO roster_assignments (org_id, branch_id, period_id, staff_id, department_id, assignment_date, shift_id, assignment_type, is_on_call, oncall_priority, conflict_override, conflict_override_reason, conflict_override_by, created_by) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.period_id}, ${b.staff_id}, ${b.department_id}, ${b.assignment_date}, ${b.shift_id}, ${b.assignment_type ?? 'manually_assigned'}, ${b.is_on_call ?? false}, ${b.oncall_priority ?? null}, ${b.conflict_override ?? false}, ${b.conflict_override_reason ?? null}, ${b.conflict_override_by ?? null}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/assignments/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE roster_assignments SET shift_id=COALESCE(${b.shift_id ?? null}, shift_id), assignment_type=COALESCE(${b.assignment_type ?? null}, assignment_type), is_on_call=COALESCE(${b.is_on_call ?? null}, is_on_call), oncall_priority=COALESCE(${b.oncall_priority ?? null}, oncall_priority), conflict_override=COALESCE(${b.conflict_override ?? null}, conflict_override), conflict_override_reason=COALESCE(${b.conflict_override_reason ?? null}, conflict_override_reason), updated_at=NOW() WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT ra.*, sm.shift_code, sm.shift_name, sm.color_code FROM roster_assignments ra LEFT JOIN shift_master sm ON sm.id = ra.shift_id WHERE ra.id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.delete("/roster/assignments/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`DELETE FROM roster_assignments WHERE id=${req.params.id}`);
    res.json({ message: "Assignment deleted" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== ROSTER CONFLICTS ====================

router.get("/roster/conflicts", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { period_id, severity, status: conflictStatus } = req.query;
    let q = `SELECT rc.*, sm.shift_code, sm.shift_name, u.username AS staff_name FROM roster_conflicts rc LEFT JOIN shift_master sm ON sm.id = rc.shift_id LEFT JOIN auth_users u ON u.id = rc.staff_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (period_id) { q += ` AND rc.period_id = $${idx++}`; params.push(period_id); }
    if (severity) { q += ` AND rc.severity = $${idx++}`; params.push(severity); }
    if (conflictStatus) { q += ` AND rc.status = $${idx++}`; params.push(conflictStatus); }
    q += ` ORDER BY CASE rc.severity WHEN 'red' THEN 0 ELSE 1 END, rc.conflict_date`;
    const result = await pool.query(q, params);
    res.json({ conflicts: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/conflicts/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE roster_conflicts SET status=${b.status}, resolved_by=${b.status === 'resolved' ? req.user?.userId ?? null : null}, resolved_at=${b.status === 'resolved' ? new Date() : null}, resolution_notes=${b.resolution_notes ?? null}, override_reason=${b.override_reason ?? null} WHERE id=${req.params.id}`);
    res.json({ message: "Conflict updated" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAFF PREFERENCES ====================

router.get("/roster/preferences", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { period_id, staff_id } = req.query;
    let q = `SELECT sp.*, u.username AS staff_name FROM staff_preferences sp LEFT JOIN auth_users u ON u.id = sp.staff_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (period_id) { q += ` AND sp.period_id = $${idx++}`; params.push(period_id); }
    if (staff_id) { q += ` AND sp.staff_id = $${idx++}`; params.push(staff_id); }
    q += ` ORDER BY sp.submitted_at DESC`;
    const result = await pool.query(q, params);
    res.json({ preferences: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/preferences", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const staffId = b.staff_id || req.user?.userId;
    const existing = await db.execute(sql`SELECT id FROM staff_preferences WHERE staff_id=${staffId} AND period_id=${b.period_id}`);
    if (existing.rows.length) {
      await db.execute(sql`UPDATE staff_preferences SET preferred_off_dates=${b.preferred_off_dates ? JSON.stringify(b.preferred_off_dates) : null}, preferred_shift_type=${b.preferred_shift_type ?? null}, avoid_shift_type=${b.avoid_shift_type ?? null}, avoid_dates=${b.avoid_dates ? JSON.stringify(b.avoid_dates) : null}, special_request=${b.special_request ?? null}, submitted_at=NOW() WHERE id=${(existing.rows[0] as any).id}`);
      res.json({ message: "Preferences updated" });
    } else {
      const result = await db.execute(sql`INSERT INTO staff_preferences (org_id, staff_id, period_id, preferred_off_dates, preferred_shift_type, avoid_shift_type, avoid_dates, special_request) VALUES (${b.org_id ?? 1}, ${staffId}, ${b.period_id}, ${b.preferred_off_dates ? JSON.stringify(b.preferred_off_dates) : null}, ${b.preferred_shift_type ?? null}, ${b.avoid_shift_type ?? null}, ${b.avoid_dates ? JSON.stringify(b.avoid_dates) : null}, ${b.special_request ?? null}) RETURNING *`);
      res.json(result.rows[0]);
    }
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== AUTO-ROSTER GENERATION ====================

router.post("/roster/generate/:periodId", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const startTime = Date.now();
    const periodId = parseInt(req.params.periodId);
    const period = await db.execute(sql`SELECT * FROM roster_periods WHERE id=${periodId}`);
    if (!period.rows.length) { res.status(404).json({ error: "Period not found" }); return; }
    const p = period.rows[0] as any;
    if (p.is_locked) { res.status(400).json({ error: "Period is locked" }); return; }

    const staffResult = await db.execute(sql`SELECT srp.*, u.username AS staff_name FROM staff_roster_profile srp LEFT JOIN auth_users u ON u.id = srp.staff_id WHERE srp.department_id=${p.department_id} AND srp.is_active=true`);
    const staff = staffResult.rows as any[];
    if (!staff.length) { res.status(400).json({ error: "No staff profiles found for this department" }); return; }

    const client = await pool.connect();
    try {
    await client.query('BEGIN');

    await client.query('DELETE FROM roster_assignments WHERE period_id = $1', [periodId]);
    await client.query('DELETE FROM roster_conflicts WHERE period_id = $1', [periodId]);

    const shiftsResult = await db.execute(sql`SELECT * FROM shift_master WHERE is_active=true ORDER BY display_order`);
    const allShifts = shiftsResult.rows as any[];
    const workingShifts = allShifts.filter((s: any) => s.is_working_shift && !s.is_leave_type);
    const offShift = allShifts.find((s: any) => s.shift_code === 'O') || allShifts.find((s: any) => !s.is_working_shift);

    const deptConfigResult = await db.execute(sql`SELECT dsc.*, sm.shift_code, sm.is_night_shift FROM department_shift_config dsc LEFT JOIN shift_master sm ON sm.id = dsc.shift_id WHERE dsc.department_id=${p.department_id} AND dsc.is_active=true`);
    const deptConfigs = deptConfigResult.rows as any[];

    const configResult = await db.execute(sql`SELECT * FROM roster_config WHERE branch_id=${p.branch_id} LIMIT 1`);
    const config = (configResult.rows[0] as any) || { minimum_rest_hours: 12, max_consecutive_night_shifts: 3, max_consecutive_working_days: 7, max_consecutive_weekends: 2 };

    const holidaysResult = await db.execute(sql`SELECT holiday_date FROM holiday_calendar WHERE holiday_date >= ${p.period_from} AND holiday_date <= ${p.period_to}`);
    const holidays = new Set((holidaysResult.rows as any[]).map((h: any) => h.holiday_date?.toISOString?.()?.slice(0,10) || h.holiday_date));

    const prefsResult = await db.execute(sql`SELECT * FROM staff_preferences WHERE period_id=${periodId}`);
    const preferences = prefsResult.rows as any[];

    const periodFrom = new Date(p.period_from);
    const periodTo = new Date(p.period_to);
    const dates: string[] = [];
    for (let d = new Date(periodFrom); d <= periodTo; d.setDate(d.getDate() + 1)) {
      dates.push(d.toISOString().slice(0, 10));
    }

    const assignments: any[] = [];
    const staffNights: Record<number, number> = {};
    const staffWeekends: Record<number, number> = {};
    const staffConsecutiveDays: Record<number, number> = {};
    const staffLastShift: Record<number, any> = {};
    staff.forEach((s: any) => { staffNights[s.staff_id] = 0; staffWeekends[s.staff_id] = 0; staffConsecutiveDays[s.staff_id] = 0; });

    for (const dateStr of dates) {
      const dayOfWeek = new Date(dateStr).getDay();
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
      const isHoliday = holidays.has(dateStr);

      for (const dc of deptConfigs) {
        const shift = workingShifts.find((s: any) => s.id === dc.shift_id);
        if (!shift) continue;
        const needed = dc.minimum_staff || 1;

        const eligible = staff.filter((s: any) => {
          if (s.night_shift_restricted && shift.is_night_shift) return false;
          if (s.is_pregnant && shift.is_night_shift) return false;
          const lastShift = staffLastShift[s.staff_id];
          if (lastShift && lastShift.date === dateStr) return false;
          if ((staffConsecutiveDays[s.staff_id] || 0) >= (config.max_consecutive_working_days || 7)) return false;
          if (shift.is_night_shift && (staffNights[s.staff_id] || 0) >= (s.max_night_shifts_per_month || 10)) return false;
          const pref = preferences.find((pr: any) => pr.staff_id === s.staff_id);
          if (pref?.preferred_off_dates) {
            const offDates = typeof pref.preferred_off_dates === 'string' ? JSON.parse(pref.preferred_off_dates) : pref.preferred_off_dates;
            if (Array.isArray(offDates) && offDates.includes(dateStr)) return false;
          }
          return true;
        });

        eligible.sort((a: any, b: any) => {
          if (shift.is_night_shift) return (staffNights[a.staff_id] || 0) - (staffNights[b.staff_id] || 0);
          if (isWeekend) return (staffWeekends[a.staff_id] || 0) - (staffWeekends[b.staff_id] || 0);
          return (staffConsecutiveDays[a.staff_id] || 0) - (staffConsecutiveDays[b.staff_id] || 0);
        });

        const assigned = eligible.slice(0, needed);
        for (const s of assigned) {
          assignments.push({ period_id: periodId, staff_id: s.staff_id, department_id: p.department_id, assignment_date: dateStr, shift_id: shift.id, org_id: p.org_id, branch_id: p.branch_id });
          if (shift.is_night_shift) staffNights[s.staff_id] = (staffNights[s.staff_id] || 0) + 1;
          if (isWeekend) staffWeekends[s.staff_id] = (staffWeekends[s.staff_id] || 0) + 1;
          staffConsecutiveDays[s.staff_id] = (staffConsecutiveDays[s.staff_id] || 0) + 1;
          staffLastShift[s.staff_id] = { date: dateStr, shift };
        }
      }

      if (offShift) {
        for (const s of staff) {
          const hasAssignment = assignments.some(a => a.staff_id === s.staff_id && a.assignment_date === dateStr);
          if (!hasAssignment) {
            assignments.push({ period_id: periodId, staff_id: s.staff_id, department_id: p.department_id, assignment_date: dateStr, shift_id: offShift.id, org_id: p.org_id, branch_id: p.branch_id });
            staffConsecutiveDays[s.staff_id] = 0;
          }
        }
      }
    }

    for (const a of assignments) {
      await client.query('INSERT INTO roster_assignments (org_id, branch_id, period_id, staff_id, department_id, assignment_date, shift_id, assignment_type, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [a.org_id, a.branch_id, a.period_id, a.staff_id, a.department_id, a.assignment_date, a.shift_id, 'auto_generated', req.user?.userId ?? null]);
    }

    const conflicts: any[] = [];
    for (const dateStr of dates) {
      for (const dc of deptConfigs) {
        const dateAssignments = assignments.filter(a => a.assignment_date === dateStr && a.shift_id === dc.shift_id);
        if (dateAssignments.length < (dc.minimum_staff || 1)) {
          conflicts.push({ period_id: periodId, conflict_type: 'understaffing', severity: 'red', department_id: p.department_id, conflict_date: dateStr, shift_id: dc.shift_id, description: `Only ${dateAssignments.length} staff assigned (min: ${dc.minimum_staff})` });
        }
        if (dateAssignments.length === 1 && dc.never_leave_unstaffed) {
          conflicts.push({ period_id: periodId, conflict_type: 'single_coverage', severity: 'amber', department_id: p.department_id, conflict_date: dateStr, shift_id: dc.shift_id, description: `Single coverage for critical shift` });
        }
      }
    }

    for (const s of staff) {
      const nightCount = staffNights[s.staff_id] || 0;
      const avgNights = Object.values(staffNights).reduce((a, b) => a + b, 0) / staff.length;
      if (Math.abs(nightCount - avgNights) > 3) {
        conflicts.push({ period_id: periodId, conflict_type: 'night_imbalance', severity: 'amber', department_id: p.department_id, staff_id: s.staff_id, description: `Night shift imbalance: ${nightCount} (avg: ${avgNights.toFixed(1)})` });
      }
    }

    let redCount = 0, amberCount = 0;
    for (const c of conflicts) {
      await client.query('INSERT INTO roster_conflicts (period_id, conflict_type, severity, department_id, conflict_date, shift_id, staff_id, description) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [c.period_id, c.conflict_type, c.severity, c.department_id, c.conflict_date ?? null, c.shift_id ?? null, c.staff_id ?? null, c.description]);
      if (c.severity === 'red') redCount++; else amberCount++;
    }

    const genTime = Date.now() - startTime;
    await client.query('INSERT INTO roster_generation_log (period_id, run_by, staff_count, shifts_to_fill, iterations_run, solution_quality_score, red_conflicts_initial, amber_warnings_initial, generation_time_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [periodId, req.user?.userId ?? null, staff.length, assignments.length, 1, conflicts.length === 0 ? 100 : Math.max(0, 100 - conflicts.length * 5), redCount, amberCount, genTime]);

    await client.query('UPDATE roster_periods SET status=$1, generated_at=NOW(), generated_by=$2, total_shifts_planned=$3, total_staff_rostered=$4, red_conflicts_count=$5, amber_warnings_count=$6 WHERE id=$7', ['conflict_review', req.user?.userId ?? null, assignments.length, staff.length, redCount, amberCount, periodId]);

    await client.query('COMMIT');

    res.json({ message: "Roster generated", assignments: assignments.length, staff: staff.length, conflicts: { red: redCount, amber: amberCount }, generationTimeMs: genTime });
    } catch (txErr: any) { await client.query('ROLLBACK'); throw txErr; } finally { client.release(); }
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== STAGE 3: ON-CALL ROSTERS ====================

router.get("/roster/oncall", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { department_id, date_from, date_to } = req.query;
    let q = `SELECT oc.*, d.name AS department_name, u1.username AS first_oncall_name, u2.username AS second_oncall_name, u3.username AS third_oncall_name FROM oncall_rosters oc LEFT JOIN departments d ON d.id = oc.department_id LEFT JOIN auth_users u1 ON u1.id = oc.first_oncall_staff_id LEFT JOIN auth_users u2 ON u2.id = oc.second_oncall_staff_id LEFT JOIN auth_users u3 ON u3.id = oc.third_oncall_staff_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (department_id) { q += ` AND oc.department_id = $${idx++}`; params.push(department_id); }
    if (date_from) { q += ` AND oc.oncall_date >= $${idx++}`; params.push(date_from); }
    if (date_to) { q += ` AND oc.oncall_date <= $${idx++}`; params.push(date_to); }
    q += ` ORDER BY oc.oncall_date`;
    const result = await pool.query(q, params);
    res.json({ rosters: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/oncall", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO oncall_rosters (org_id, branch_id, department_id, oncall_date, oncall_start_time, oncall_end_time, first_oncall_staff_id, second_oncall_staff_id, third_oncall_staff_id, role_required, speciality_required, response_target_mins, arrival_target_mins, first_oncall_allowance, callout_allowance, period_id, created_by) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.department_id}, ${b.oncall_date}, ${b.oncall_start_time ?? '18:00'}, ${b.oncall_end_time ?? '08:00'}, ${b.first_oncall_staff_id}, ${b.second_oncall_staff_id ?? null}, ${b.third_oncall_staff_id ?? null}, ${b.role_required ?? null}, ${b.speciality_required ?? null}, ${b.response_target_mins ?? 30}, ${b.arrival_target_mins ?? 45}, ${b.first_oncall_allowance ?? 0}, ${b.callout_allowance ?? 0}, ${b.period_id ?? null}, ${req.user?.userId ?? null}) RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/oncall/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    await db.execute(sql`UPDATE oncall_rosters SET first_oncall_staff_id=COALESCE(${b.first_oncall_staff_id ?? null}, first_oncall_staff_id), second_oncall_staff_id=COALESCE(${b.second_oncall_staff_id ?? null}, second_oncall_staff_id), third_oncall_staff_id=COALESCE(${b.third_oncall_staff_id ?? null}, third_oncall_staff_id), oncall_start_time=COALESCE(${b.oncall_start_time ?? null}, oncall_start_time), oncall_end_time=COALESCE(${b.oncall_end_time ?? null}, oncall_end_time), role_required=COALESCE(${b.role_required ?? null}, role_required), first_oncall_allowance=COALESCE(${b.first_oncall_allowance ?? null}, first_oncall_allowance), callout_allowance=COALESCE(${b.callout_allowance ?? null}, callout_allowance) WHERE id=${req.params.id}`);
    const result = await db.execute(sql`SELECT * FROM oncall_rosters WHERE id=${req.params.id}`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.delete("/roster/oncall/:id", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`DELETE FROM oncall_rosters WHERE id=${req.params.id}`);
    res.json({ message: "On-call roster deleted" });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/oncall/auto-generate", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { department_id, date_from, date_to, role_required } = req.body;
    if (!department_id || !date_from || !date_to) { res.status(400).json({ error: "department_id, date_from, date_to required" }); return; }
    const branchId = req.user?.branchId || 1;

    const staffResult = await db.execute(sql`SELECT srp.staff_id, u.username AS staff_name FROM staff_roster_profile srp LEFT JOIN auth_users u ON u.id = srp.staff_id WHERE srp.department_id=${department_id} AND srp.is_active=true AND srp.night_shift_restricted=false ORDER BY u.username`);
    const eligibleStaff = staffResult.rows as any[];
    if (eligibleStaff.length < 1) { res.status(400).json({ error: "No eligible staff found" }); return; }

    const dates: string[] = [];
    for (let d = new Date(date_from); d <= new Date(date_to); d.setDate(d.getDate() + 1)) {
      dates.push(d.toISOString().slice(0, 10));
    }

    let created = 0;
    for (let i = 0; i < dates.length; i++) {
      const firstIdx = i % eligibleStaff.length;
      const secondIdx = eligibleStaff.length > 1 ? (i + 1) % eligibleStaff.length : null;
      const thirdIdx = eligibleStaff.length > 2 ? (i + 2) % eligibleStaff.length : null;

      await db.execute(sql`INSERT INTO oncall_rosters (org_id, branch_id, department_id, oncall_date, first_oncall_staff_id, second_oncall_staff_id, third_oncall_staff_id, role_required, created_by) VALUES (1, ${branchId}, ${department_id}, ${dates[i]}, ${eligibleStaff[firstIdx].staff_id}, ${secondIdx !== null ? eligibleStaff[secondIdx].staff_id : null}, ${thirdIdx !== null ? eligibleStaff[thirdIdx].staff_id : null}, ${role_required ?? null}, ${req.user?.userId ?? null})`);
      created++;
    }
    res.json({ message: `Generated ${created} on-call rosters`, created });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== ON-CALL CALLOUTS ====================

router.get("/roster/callouts", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { department_id, status: calloutStatus, date_from, date_to } = req.query;
    let q = `SELECT cc.*, oc.department_id AS dept_id, d.name AS department_name, u1.username AS called_by_name, u2.username AS attended_by_name, oc.first_oncall_staff_id, oc.second_oncall_staff_id, oc.third_oncall_staff_id, u3.username AS first_oncall_name, u4.username AS second_oncall_name FROM oncall_callouts cc LEFT JOIN oncall_rosters oc ON oc.id = cc.oncall_roster_id LEFT JOIN departments d ON d.id = cc.department_id LEFT JOIN auth_users u1 ON u1.id = cc.called_by LEFT JOIN auth_users u2 ON u2.id = cc.finally_attended_by LEFT JOIN auth_users u3 ON u3.id = oc.first_oncall_staff_id LEFT JOIN auth_users u4 ON u4.id = oc.second_oncall_staff_id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    if (department_id) { q += ` AND cc.department_id = $${idx++}`; params.push(department_id); }
    if (calloutStatus) { q += ` AND cc.status = $${idx++}`; params.push(calloutStatus); }
    if (date_from) { q += ` AND cc.callout_time >= $${idx++}`; params.push(date_from); }
    if (date_to) { q += ` AND cc.callout_time <= $${idx++}`; params.push(date_to); }
    q += ` ORDER BY cc.callout_time DESC`;
    const result = await pool.query(q, params);
    res.json({ callouts: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/callouts", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const result = await db.execute(sql`INSERT INTO oncall_callouts (org_id, branch_id, oncall_roster_id, department_id, called_by, callout_reason, patient_id, urgency, first_oncall_notified_at, status) VALUES (${b.org_id ?? 1}, ${b.branch_id ?? 1}, ${b.oncall_roster_id}, ${b.department_id}, ${req.user?.userId ?? b.called_by}, ${b.callout_reason}, ${b.patient_id ?? null}, ${b.urgency ?? 'urgent'}, NOW(), 'initiated') RETURNING *`);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/callouts/:id/acknowledge", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const callout = await db.execute(sql`SELECT cc.*, oc.first_oncall_staff_id, oc.second_oncall_staff_id, oc.third_oncall_staff_id FROM oncall_callouts cc LEFT JOIN oncall_rosters oc ON oc.id = cc.oncall_roster_id WHERE cc.id=${req.params.id}`);
    if (!callout.rows.length) { res.status(404).json({ error: "Callout not found" }); return; }
    const c = callout.rows[0] as any;
    const userId = req.user?.userId;

    if (userId === c.first_oncall_staff_id && !c.first_oncall_acknowledged) {
      await db.execute(sql`UPDATE oncall_callouts SET first_oncall_acknowledged=true, first_oncall_acknowledged_at=NOW(), status='acknowledged' WHERE id=${req.params.id}`);
    } else if (userId === c.second_oncall_staff_id && !c.second_oncall_acknowledged_at) {
      await db.execute(sql`UPDATE oncall_callouts SET second_oncall_acknowledged_at=NOW(), status='acknowledged' WHERE id=${req.params.id}`);
    } else if (userId === c.third_oncall_staff_id && !c.third_oncall_acknowledged_at) {
      await db.execute(sql`UPDATE oncall_callouts SET third_oncall_acknowledged_at=NOW(), status='acknowledged' WHERE id=${req.params.id}`);
    } else {
      res.status(403).json({ error: "Not authorized to acknowledge this callout" }); return;
    }
    const updated = await db.execute(sql`SELECT * FROM oncall_callouts WHERE id=${req.params.id}`);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/callouts/:id/arrive", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const callout = await db.execute(sql`SELECT * FROM oncall_callouts WHERE id=${req.params.id}`);
    if (!callout.rows.length) { res.status(404).json({ error: "Callout not found" }); return; }
    const c = callout.rows[0] as any;
    const arrivalMins = c.callout_time ? ((Date.now() - new Date(c.callout_time).getTime()) / 60000).toFixed(1) : null;
    await db.execute(sql`UPDATE oncall_callouts SET finally_attended_by=${req.user?.userId ?? null}, attendance_time=NOW(), arrival_time_mins=${arrivalMins}, status='attending' WHERE id=${req.params.id}`);
    const updated = await db.execute(sql`SELECT * FROM oncall_callouts WHERE id=${req.params.id}`);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/callouts/:id/complete", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const callout = await db.execute(sql`SELECT cc.*, oc.callout_allowance FROM oncall_callouts cc LEFT JOIN oncall_rosters oc ON oc.id = cc.oncall_roster_id WHERE cc.id=${req.params.id}`);
    if (!callout.rows.length) { res.status(404).json({ error: "Callout not found" }); return; }
    const c = callout.rows[0] as any;
    const responseMins = c.first_oncall_acknowledged_at && c.callout_time ? ((new Date(c.first_oncall_acknowledged_at).getTime() - new Date(c.callout_time).getTime()) / 60000).toFixed(1) : null;
    const arrivalMins = c.attendance_time && c.callout_time ? ((new Date(c.attendance_time).getTime() - new Date(c.callout_time).getTime()) / 60000).toFixed(1) : c.arrival_time_mins;

    await db.execute(sql`UPDATE oncall_callouts SET outcome_notes=${b.outcome_notes ?? null}, status='completed', callout_fee_applicable=true, callout_fee_amount=${c.callout_allowance ?? 0}, response_time_mins=${responseMins}, arrival_time_mins=${arrivalMins}, response_target_met=${responseMins ? parseFloat(responseMins) <= 30 : null}, arrival_target_met=${arrivalMins ? parseFloat(String(arrivalMins)) <= 45 : null} WHERE id=${req.params.id}`);
    const updated = await db.execute(sql`SELECT * FROM oncall_callouts WHERE id=${req.params.id}`);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/callouts/:id/escalate", requireAuth, requireWriteRole("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { level } = req.body;
    if (level === 2) {
      await db.execute(sql`UPDATE oncall_callouts SET escalated_to_second=true, second_oncall_notified_at=NOW() WHERE id=${req.params.id}`);
    } else if (level === 3) {
      await db.execute(sql`UPDATE oncall_callouts SET escalated_to_third=true, third_oncall_notified_at=NOW() WHERE id=${req.params.id}`);
    }
    const updated = await db.execute(sql`SELECT * FROM oncall_callouts WHERE id=${req.params.id}`);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/oncall-report", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { department_id, month, year } = req.query;
    const y = year || new Date().getFullYear();
    const m = month || new Date().getMonth() + 1;
    const dateFrom = `${y}-${String(m).padStart(2, '0')}-01`;
    const dateTo = new Date(Number(y), Number(m), 0).toISOString().slice(0, 10);

    let q = `SELECT u.username AS staff_name, u.id AS staff_id, COUNT(DISTINCT oc.id) AS oncall_days, COUNT(DISTINCT cc.id) AS callout_count, AVG(cc.response_time_mins) AS avg_response_mins, AVG(cc.arrival_time_mins) AS avg_arrival_mins, COUNT(CASE WHEN cc.response_target_met = false THEN 1 END) AS response_breaches, COUNT(CASE WHEN cc.arrival_target_met = false THEN 1 END) AS arrival_breaches, SUM(COALESCE(oc.first_oncall_allowance, 0)) AS total_standing_allowance, SUM(COALESCE(cc.callout_fee_amount, 0)) AS total_callout_fees FROM oncall_rosters oc LEFT JOIN auth_users u ON u.id = oc.first_oncall_staff_id LEFT JOIN oncall_callouts cc ON cc.oncall_roster_id = oc.id WHERE oc.oncall_date >= $1 AND oc.oncall_date <= $2`;
    const params: any[] = [dateFrom, dateTo];
    let idx = 3;
    if (department_id) { q += ` AND oc.department_id = $${idx++}`; params.push(department_id); }
    q += ` GROUP BY u.id, u.username ORDER BY u.username`;
    const result = await pool.query(q, params);
    res.json({ report: result.rows, period: { from: dateFrom, to: dateTo } });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// ==================== ON-CALL TODAY (quick lookup) ====================

router.get("/roster/oncall/today", requireAuth, requirePermission("duty_roster"), async (req: Request, res: Response) => {
  try {
    const { department_id } = req.query;
    const today = new Date().toISOString().slice(0, 10);
    let q = `SELECT oc.*, d.name AS department_name, u1.username AS first_oncall_name, u1.full_name AS first_oncall_full_name, u2.username AS second_oncall_name, u3.username AS third_oncall_name FROM oncall_rosters oc LEFT JOIN departments d ON d.id = oc.department_id LEFT JOIN auth_users u1 ON u1.id = oc.first_oncall_staff_id LEFT JOIN auth_users u2 ON u2.id = oc.second_oncall_staff_id LEFT JOIN auth_users u3 ON u3.id = oc.third_oncall_staff_id WHERE oc.oncall_date = $1`;
    const params: any[] = [today];
    let idx = 2;
    if (department_id) { q += ` AND oc.department_id = $${idx++}`; params.push(department_id); }
    q += ` ORDER BY d.name`;
    const result = await pool.query(q, params);
    res.json({ rosters: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
