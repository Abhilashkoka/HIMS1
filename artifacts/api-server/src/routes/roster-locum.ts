import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { db, pool } from "@workspace/db";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";
import { requireUserOrgId, getUserOrgId } from "../lib/tenant-scope";

const router = Router();

// SCOPE: org-wide (locum_pool_types has no branch_id)
router.get("/roster/locum/pool-types", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const r = await pool.query("SELECT * FROM locum_pool_types WHERE org_id = $1 ORDER BY pool_name", [orgId]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/locum/pool-types", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const { pool_type, pool_name, billing_model, standard_hourly_rate, standard_shift_rate, markup_percent } = req.body;
    const r = await pool.query(
      `INSERT INTO locum_pool_types (org_id, pool_type, pool_name, billing_model, standard_hourly_rate, standard_shift_rate, markup_percent) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [orgId, pool_type, pool_name, billing_model, standard_hourly_rate, standard_shift_rate, markup_percent]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// SCOPE: org-wide (locum_agencies has no branch_id)
router.get("/roster/locum/agencies", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const r = await pool.query("SELECT * FROM locum_agencies WHERE org_id = $1 ORDER BY agency_name", [orgId]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/locum/agencies", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const { agency_name, contact_person, phone, email, address, city, empanelment_date,
      specialities_supplied, sla_response_hours, standard_markup_percent, payment_terms_days } = req.body;
    const r = await pool.query(
      `INSERT INTO locum_agencies (org_id, agency_name, contact_person, phone, email, address, city, empanelment_date, specialities_supplied, sla_response_hours, standard_markup_percent, payment_terms_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [orgId, agency_name, contact_person, phone, email, address, city, empanelment_date,
       JSON.stringify(specialities_supplied || []), sla_response_hours, standard_markup_percent, payment_terms_days]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/locum/agencies/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { agency_name, contact_person, phone, email, address, city, sla_response_hours,
      standard_markup_percent, payment_terms_days, is_active } = req.body;
    const r = await pool.query(
      `UPDATE locum_agencies SET agency_name=COALESCE($2,agency_name), contact_person=COALESCE($3,contact_person),
       phone=COALESCE($4,phone), email=COALESCE($5,email), address=COALESCE($6,address), city=COALESCE($7,city),
       sla_response_hours=COALESCE($8,sla_response_hours), standard_markup_percent=COALESCE($9,standard_markup_percent),
       payment_terms_days=COALESCE($10,payment_terms_days), is_active=COALESCE($11,is_active) WHERE id=$1 RETURNING *`,
      [req.params.id, agency_name, contact_person, phone, email, address, city, sla_response_hours,
       standard_markup_percent, payment_terms_days, is_active]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// SCOPE: org-wide (locum_staff has no branch_id; eligible_branch_ids is JSON list)
router.get("/roster/locum/staff", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const r = await pool.query(
      `SELECT ls.*, lpt.pool_name, la.agency_name FROM locum_staff ls
       LEFT JOIN locum_pool_types lpt ON ls.pool_type_id = lpt.id
       LEFT JOIN locum_agencies la ON ls.agency_id = la.id
       WHERE ls.org_id = $1 ORDER BY ls.first_name`, [orgId]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/locum/staff", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const user = (req as any).user;
    const b = req.body;

    const countR = await pool.query("SELECT COUNT(*) FROM locum_staff WHERE org_id = $1", [orgId]);
    const num = parseInt(countR.rows[0].count) + 1;
    const locum_number = `LOC/${String(user.branchId || 1).padStart(2,'0')}/${String(num).padStart(4,'0')}`; // tenant-leak-guard:allow cosmetic display code; org scoping enforced by orgId

    const r = await pool.query(
      `INSERT INTO locum_staff (org_id, locum_number, pool_type_id, agency_id, first_name, last_name,
        date_of_birth, gender, phone, alternate_phone, email, address, city, state, pincode,
        role_type, grade, speciality, years_experience,
        registration_number, registration_body, registration_valid_upto,
        certification_ids, eligible_department_ids, eligible_branch_ids, eligible_shift_codes,
        availability_type, available_days, notice_required_hours, max_shifts_per_month,
        agreed_hourly_rate, agreed_shift_rate, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33) RETURNING *`,
      [orgId, locum_number, b.pool_type_id, b.agency_id, b.first_name, b.last_name,
       b.date_of_birth, b.gender, b.phone, b.alternate_phone, b.email, b.address, b.city, b.state, b.pincode,
       b.role_type, b.grade, b.speciality, b.years_experience,
       b.registration_number, b.registration_body, b.registration_valid_upto,
       JSON.stringify(b.certification_ids || []), JSON.stringify(b.eligible_department_ids || []),
       JSON.stringify(b.eligible_branch_ids || []), JSON.stringify(b.eligible_shift_codes || []),
       b.availability_type, JSON.stringify(b.available_days || []), b.notice_required_hours, b.max_shifts_per_month,
       b.agreed_hourly_rate, b.agreed_shift_rate, user.id]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/locum/staff/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const r = await pool.query(
      `UPDATE locum_staff SET first_name=COALESCE($2,first_name), last_name=COALESCE($3,last_name),
       phone=COALESCE($4,phone), email=COALESCE($5,email), role_type=COALESCE($6,role_type),
       grade=COALESCE($7,grade), speciality=COALESCE($8,speciality),
       availability_type=COALESCE($9,availability_type), agreed_hourly_rate=COALESCE($10,agreed_hourly_rate),
       agreed_shift_rate=COALESCE($11,agreed_shift_rate), is_active=COALESCE($12,is_active),
       blacklisted=COALESCE($13,blacklisted), blacklist_reason=COALESCE($14,blacklist_reason)
       WHERE id=$1 RETURNING *`,
      [req.params.id, b.first_name, b.last_name, b.phone, b.email, b.role_type,
       b.grade, b.speciality, b.availability_type, b.agreed_hourly_rate, b.agreed_shift_rate,
       b.is_active, b.blacklisted, b.blacklist_reason]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/locum/staff/:id/verify", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const r = await pool.query(
      `UPDATE locum_staff SET credentials_verified = TRUE, credentials_verified_by = $2,
       credentials_verified_at = NOW() WHERE id = $1 RETURNING *`,
      [req.params.id, user.id]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/locum/staff/:id/induction", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const r = await pool.query(
      `UPDATE locum_staff SET induction_completed = TRUE, induction_date = CURRENT_DATE,
       induction_completed_by = $2 WHERE id = $1 RETURNING *`,
      [req.params.id, user.id]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/locum/staff/:id/competency", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { competency_score } = req.body;
    const r = await pool.query(
      `UPDATE locum_staff SET competency_assessed = TRUE, competency_assessment_date = CURRENT_DATE,
       competency_score = $2, competency_assessor = $3 WHERE id = $1 RETURNING *`,
      [req.params.id, competency_score, user.id]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/locum/requests", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { branch_id } = req.query as any;
    const bf = branchFilterRaw(req, "lr", 2);
    const params: any[] = [orgId, ...bf.params];
    let extra = "";
    if (branch_id) {
      const scope = resolveRequestBranchScope(req);
      if (!isBranchAllowed(scope, Number(branch_id))) { res.json([]); return; }
      extra = ` AND lr.branch_id = $${bf.nextParam}`;
      params.push(Number(branch_id));
    }
    const r = await pool.query(
      `SELECT lr.*, d.name AS department_name, ls.first_name AS locum_name, ls.last_name AS locum_last_name,
       la.agency_name FROM locum_requests lr
       LEFT JOIN departments d ON lr.department_id = d.id
       LEFT JOIN locum_staff ls ON lr.assigned_locum_id = ls.id
       LEFT JOIN locum_agencies la ON lr.step2_agency_id = la.id
       WHERE lr.org_id = $1 AND ${bf.clause}${extra} ORDER BY lr.created_at DESC`, params);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/locum/requests", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const user = (req as any).user;
    const b = req.body;
    const scope = resolveRequestBranchScope(req);
    let branchId: number | null = b.branch_id ?? user.branchId ?? null;
    if (branchId == null && Array.isArray(scope) && scope.length) branchId = scope[0];
    if (!assertBranchAllowed(req, res, branchId, { allowNull: false })) return;

    const countR = await pool.query("SELECT COUNT(*) FROM locum_requests WHERE org_id = $1", [orgId]);
    const num = parseInt(countR.rows[0].count) + 1;
    const yr = new Date().getFullYear();
    const request_number = `LRQ/${yr}/${String(branchId || 1).padStart(2,'0')}/${String(num).padStart(4,'0')}`; // tenant-leak-guard:allow cosmetic display code; org scoping enforced by orgId

    const deadline = new Date();
    deadline.setMinutes(deadline.getMinutes() + 30);

    const r = await pool.query(
      `INSERT INTO locum_requests (org_id, branch_id, request_number, trigger_type, absent_staff_id,
       department_id, role_type, grade_minimum, certification_ids_required, shift_id, required_date,
       urgency, status, step1_internal_bank_sent_at, step1_response_deadline, escalation_level, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'sent_to_bank',NOW(),$13,1,$14) RETURNING *`,
      [orgId, branchId, request_number, b.trigger_type, b.absent_staff_id,
       b.department_id, b.role_type, b.grade_minimum,
       JSON.stringify(b.certification_ids_required || []),
       b.shift_id, b.required_date, b.urgency || 'routine', deadline, user.id]);

    if (b.department_id && b.shift_id && b.required_date) {
      await pool.query(
        `INSERT INTO open_shift_board (org_id, branch_id, shift_id, department_id, required_date,
         role_type_required, certification_ids_required, posted_by, expiry_at, broadcast_channels, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'["internal_bank"]','open')`,
        [orgId, branchId, b.shift_id, b.department_id, b.required_date,
         b.role_type, JSON.stringify(b.certification_ids_required || []),
         user.id, deadline]);
    }

    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/locum/requests/:id/assign", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { locum_id, shift_rate } = req.body;

    const reqRow = await pool.query("SELECT branch_id FROM locum_requests WHERE id = $1", [req.params.id]);
    if (!reqRow.rows[0]) return res.status(404).json({ error: "Request not found" });
    if (!assertBranchAllowed(req, res, (reqRow.rows[0] as any).branch_id, { allowNull: true })) return;

    const locum = await pool.query("SELECT * FROM locum_staff WHERE id = $1", [locum_id]);
    if (!locum.rows[0]) return res.status(404).json({ error: "Locum not found" });
    const l = locum.rows[0];

    if (!l.credentials_verified) return res.status(400).json({ error: "Cannot assign: credentials not verified" });
    if (!l.induction_completed) return res.status(400).json({ error: "Cannot assign: induction not completed" });
    if (l.blacklisted) return res.status(400).json({ error: "Cannot assign: locum is blacklisted" });

    if (l.registration_valid_upto) {
      const expiry = new Date(l.registration_valid_upto);
      if (expiry < new Date()) return res.status(400).json({ error: "Cannot assign: registration expired" });
    }

    const r = await pool.query(
      `UPDATE locum_requests SET assigned_locum_id = $2, assigned_at = NOW(), assigned_by = $3,
       shift_rate = $4, status = 'filled' WHERE id = $1 RETURNING *`,
      [req.params.id, locum_id, user.id, shift_rate || l.agreed_shift_rate]);

    await pool.query(
      `UPDATE locum_staff SET total_shifts_completed = total_shifts_completed + 1 WHERE id = $1`, [locum_id]);

    return res.json(r.rows[0]);
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

router.put("/roster/locum/requests/:id/escalate", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const reqRow = await pool.query("SELECT * FROM locum_requests WHERE id = $1", [req.params.id]);
    if (!reqRow.rows[0]) return res.status(404).json({ error: "Request not found" });
    const lr = reqRow.rows[0];
    if (!assertBranchAllowed(req, res, (lr as any).branch_id, { allowNull: true })) return;

    const deadline = new Date();
    deadline.setMinutes(deadline.getMinutes() + 30);

    if (lr.escalation_level === 1) {
      const { agency_id } = req.body;
      const r = await pool.query(
        `UPDATE locum_requests SET step2_agency_sent_at = NOW(), step2_agency_id = $2,
         step2_response_deadline = $3, escalation_level = 2, status = 'sent_to_agency'
         WHERE id = $1 RETURNING *`,
        [req.params.id, agency_id, deadline]);
      return res.json(r.rows[0]);
    } else if (lr.escalation_level === 2) {
      const { agency_id } = req.body;
      const r = await pool.query(
        `UPDATE locum_requests SET step3_alternate_agency_sent_at = NOW(), step3_alternate_agency_id = $2,
         escalation_level = 3, status = 'sent_to_agency'
         WHERE id = $1 RETURNING *`,
        [req.params.id, agency_id]);
      return res.json(r.rows[0]);
    } else {
      return res.status(400).json({ error: "Already at maximum escalation" });
    }
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

router.put("/roster/locum/requests/:id/cancel", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const reqRow = await pool.query("SELECT branch_id FROM locum_requests WHERE id = $1", [req.params.id]);
    if (!reqRow.rows[0]) return res.status(404).json({ error: "Request not found" });
    if (!assertBranchAllowed(req, res, (reqRow.rows[0] as any).branch_id, { allowNull: true })) return;
    const r = await pool.query(
      `UPDATE locum_requests SET status = 'cancelled', unfilled_reason = $2 WHERE id = $1 RETURNING *`,
      [req.params.id, req.body.reason || "Cancelled"]);
    return res.json(r.rows[0]);
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

router.get("/roster/locum/open-shifts", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { branch_id } = req.query as any;
    const bf = branchFilterRaw(req, "osb", 2);
    const params: any[] = [orgId, ...bf.params];
    let extra = "";
    if (branch_id) {
      const scope = resolveRequestBranchScope(req);
      if (!isBranchAllowed(scope, Number(branch_id))) { res.json([]); return; }
      extra = ` AND osb.branch_id = $${bf.nextParam}`;
      params.push(Number(branch_id));
    }
    const r = await pool.query(
      `SELECT osb.*, d.name AS department_name, sm.shift_name
       FROM open_shift_board osb
       LEFT JOIN departments d ON osb.department_id = d.id
       LEFT JOIN shift_master sm ON osb.shift_id = sm.id
       WHERE osb.org_id = $1 AND ${bf.clause}${extra} ORDER BY osb.required_date DESC`, params);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// SCOPE: scoped via parent locum_request branch
router.post("/roster/locum/ratings", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { locum_id, roster_assignment_id, rating, punctuality, clinical_competency, team_communication, comments, would_rebook } = req.body;
    if (roster_assignment_id) {
      const ra = await pool.query("SELECT branch_id FROM roster_assignments WHERE id = $1", [roster_assignment_id]);
      if (ra.rows[0]) {
        if (!assertBranchAllowed(req, res, (ra.rows[0] as any).branch_id, { allowNull: true })) return;
      }
    }
    const r = await pool.query(
      `INSERT INTO locum_shift_ratings (locum_id, roster_assignment_id, rated_by, rating, punctuality,
       clinical_competency, team_communication, comments, would_rebook)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [locum_id, roster_assignment_id, user.id, rating, punctuality, clinical_competency,
       team_communication, comments, would_rebook]);

    const avgR = await pool.query(
      "SELECT AVG(rating) AS avg_rating FROM locum_shift_ratings WHERE locum_id = $1", [locum_id]);
    if (avgR.rows[0]) {
      await pool.query("UPDATE locum_staff SET avg_rating = $2 WHERE id = $1",
        [locum_id, parseFloat(avgR.rows[0].avg_rating).toFixed(1)]);
    }

    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/locum/cost-summary", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { from_date, to_date } = req.query;
    const bf = branchFilterRaw(req, "lr", 2);
    const dp1 = bf.nextParam;
    const dp2 = bf.nextParam + 1;
    const allParams = [orgId, ...bf.params, from_date || null, to_date || null];
    const r = await pool.query(
      `SELECT lr.department_id, d.name AS department_name,
       COUNT(*) AS total_requests,
       COUNT(*) FILTER (WHERE lr.status = 'filled') AS filled_count,
       COUNT(*) FILTER (WHERE lr.status = 'unfilled') AS unfilled_count,
       COALESCE(SUM(lr.shift_rate) FILTER (WHERE lr.status = 'filled'), 0) AS total_cost
       FROM locum_requests lr
       LEFT JOIN departments d ON lr.department_id = d.id
       WHERE lr.org_id = $1 AND ${bf.clause}
       AND lr.required_date BETWEEN COALESCE($${dp1}, CURRENT_DATE - INTERVAL '30 days') AND COALESCE($${dp2}, CURRENT_DATE)
       GROUP BY lr.department_id, d.name
       ORDER BY total_cost DESC`, allParams);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
