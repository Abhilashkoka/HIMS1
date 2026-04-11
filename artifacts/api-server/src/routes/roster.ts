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

export default router;
