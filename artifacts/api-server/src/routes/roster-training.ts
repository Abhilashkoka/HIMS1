import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { db, pool } from "@workspace/db";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";
import { requireUserOrgId } from "../lib/tenant-scope";

const router = Router();

// SCOPE: org-wide (mandatory_training_master has no branch_id)
router.get("/roster/training/master", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const r = await pool.query("SELECT * FROM mandatory_training_master WHERE org_id = $1 ORDER BY training_name", [orgId]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/training/master", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { training_name, training_code, training_category, applicable_roles,
      applicable_departments, frequency_months, validity_months, is_mandatory, passing_score } = req.body;
    const r = await pool.query(
      `INSERT INTO mandatory_training_master (org_id, training_name, training_code, training_category,
       applicable_roles, applicable_departments, frequency_months, validity_months, is_mandatory, passing_score)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [orgId, training_name, training_code, training_category || 'clinical',
       JSON.stringify(applicable_roles || []), JSON.stringify(applicable_departments || []),
       frequency_months || 12, validity_months || 12, is_mandatory !== false, passing_score]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/training/master/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { training_name, training_category, frequency_months, validity_months, is_active, passing_score } = req.body;
    const r = await pool.query(
      `UPDATE mandatory_training_master SET training_name=COALESCE($2,training_name),
       training_category=COALESCE($3,training_category), frequency_months=COALESCE($4,frequency_months),
       validity_months=COALESCE($5,validity_months), is_active=COALESCE($6,is_active),
       passing_score=COALESCE($7,passing_score) WHERE id=$1 RETURNING *`,
      [req.params.id, training_name, training_category, frequency_months, validity_months, is_active, passing_score]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// SCOPE: training_records has no branch_id; scope via staff_roster_profile.branch_id
router.get("/roster/training/records", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { staff_id, training_id } = req.query;
    const bf = branchFilterRaw(req, "srp", 2);
    let q = `SELECT tr.*, au.username, mt.training_name FROM training_records tr
      LEFT JOIN auth_users au ON tr.staff_id = au.id
      LEFT JOIN mandatory_training_master mt ON tr.training_id = mt.id
      LEFT JOIN staff_roster_profile srp ON srp.staff_id = tr.staff_id
      WHERE tr.org_id = $1 AND ${bf.clause}`;
    const params: any[] = [orgId, ...bf.params];
    let idx = bf.nextParam;
    if (staff_id) { params.push(staff_id); q += ` AND tr.staff_id = $${idx}`; idx++; }
    if (training_id) { params.push(training_id); q += ` AND tr.training_id = $${idx}`; idx++; }
    q += " ORDER BY tr.created_at DESC";
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/training/records", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { staff_id, training_id, training_date, completion_date, score, passed,
      certificate_url, valid_until, trainer_name, training_mode, hours_completed, status } = req.body;
    // Validate that target staff is in caller's branch scope
    const scope = resolveRequestBranchScope(req);
    if (scope !== null && staff_id) {
      const sp = await pool.query("SELECT branch_id FROM staff_roster_profile WHERE staff_id = $1", [staff_id]);
      if (sp.rows[0] && !isBranchAllowed(scope, (sp.rows[0] as any).branch_id)) {
        res.status(403).json({ error: "Staff is in another branch" }); return;
      }
    }
    const r = await pool.query(
      `INSERT INTO training_records (org_id, staff_id, training_id, training_date, completion_date,
       score, passed, certificate_url, valid_until, trainer_name, training_mode, hours_completed, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [orgId, staff_id, training_id, training_date, completion_date, score, passed,
       certificate_url, valid_until, trainer_name, training_mode || 'classroom',
       hours_completed, status || 'enrolled']);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/training/records/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(req);
    if (scope !== null) {
      const sp = await pool.query(
        `SELECT srp.branch_id FROM training_records tr LEFT JOIN staff_roster_profile srp ON srp.staff_id = tr.staff_id WHERE tr.id = $1`,
        [req.params.id]);
      if (!sp.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
      if (!isBranchAllowed(scope, (sp.rows[0] as any).branch_id)) {
        res.status(403).json({ error: "Record is in another branch" }); return;
      }
    }
    const { completion_date, score, passed, status, valid_until } = req.body;
    const r = await pool.query(
      `UPDATE training_records SET completion_date=COALESCE($2,completion_date),
       score=COALESCE($3,score), passed=COALESCE($4,passed), status=COALESCE($5,status),
       valid_until=COALESCE($6,valid_until) WHERE id=$1 RETURNING *`,
      [req.params.id, completion_date, score, passed, status, valid_until]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

// SCOPE: scoped via staff_roster_profile.branch_id
router.get("/roster/training/compliance", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { staff_id } = req.query;
    const bf = branchFilterRaw(req, "srp", 2);
    let q = `SELECT stc.*, au.username, mt.training_name FROM staff_training_compliance stc
      LEFT JOIN auth_users au ON stc.staff_id = au.id
      LEFT JOIN mandatory_training_master mt ON stc.training_id = mt.id
      LEFT JOIN staff_roster_profile srp ON srp.staff_id = stc.staff_id
      WHERE stc.org_id = $1 AND ${bf.clause}`;
    const params: any[] = [orgId, ...bf.params];
    let idx = bf.nextParam;
    if (staff_id) { params.push(staff_id); q += ` AND stc.staff_id = $${idx}`; idx++; }
    q += " ORDER BY stc.days_until_expiry ASC NULLS LAST";
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/training/compliance/refresh", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const bf = branchFilterRaw(req, "", 2);
    const staff = await pool.query(
      `SELECT DISTINCT staff_id FROM staff_roster_profile WHERE org_id = $1 AND is_active = TRUE AND ${bf.clause}`, [orgId, ...bf.params]);
    const trainings = await pool.query(
      "SELECT id, frequency_months FROM mandatory_training_master WHERE org_id = $1 AND is_active = TRUE AND is_mandatory = TRUE", [orgId]);

    let updated = 0;
    for (const s of staff.rows) {
      for (const t of trainings.rows) {
        const lastRecord = await pool.query(
          `SELECT completion_date, valid_until FROM training_records
           WHERE staff_id = $1 AND training_id = $2 AND passed = TRUE
           ORDER BY completion_date DESC LIMIT 1`, [s.staff_id, t.id]);

        let lastDate = null, nextDue = null, isCompliant = false, daysUntil = null;

        if (lastRecord.rows[0]) {
          lastDate = lastRecord.rows[0].completion_date;
          if (lastRecord.rows[0].valid_until) {
            nextDue = lastRecord.rows[0].valid_until;
          } else {
            const next = new Date(lastDate);
            next.setMonth(next.getMonth() + (t.frequency_months || 12));
            nextDue = next.toISOString().split("T")[0];
          }
          daysUntil = Math.ceil((new Date(nextDue).getTime() - Date.now()) / 86400000);
          isCompliant = daysUntil > 0;
        }

        await pool.query(
          `INSERT INTO staff_training_compliance (org_id, staff_id, training_id, last_completed_date,
           next_due_date, is_compliant, days_until_expiry, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
           ON CONFLICT (id) DO UPDATE SET last_completed_date=$4, next_due_date=$5,
           is_compliant=$6, days_until_expiry=$7, updated_at=NOW()`,
          [orgId, s.staff_id, t.id, lastDate, nextDue, isCompliant, daysUntil]);
        updated++;
      }
    }

    res.json({ updated });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/training/induction", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { status, branch_id } = req.query as any;
    const bf = branchFilterRaw(req, "njic", 2);
    let q = `SELECT njic.*, au.username, d.name AS department_name
      FROM new_joiner_induction_checklist njic
      LEFT JOIN auth_users au ON njic.staff_id = au.id
      LEFT JOIN departments d ON njic.department_id = d.id
      WHERE njic.org_id = $1 AND ${bf.clause}`;
    const params: any[] = [orgId, ...bf.params];
    let idx = bf.nextParam;
    if (branch_id) {
      const scope = resolveRequestBranchScope(req);
      if (!isBranchAllowed(scope, Number(branch_id))) { res.json([]); return; }
      q += ` AND njic.branch_id = $${idx}`; params.push(Number(branch_id)); idx++;
    }
    if (status) { params.push(status); q += ` AND njic.overall_status = $${idx}`; idx++; }
    q += " ORDER BY njic.join_date DESC";
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/training/induction", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { staff_id, branch_id, department_id, join_date, buddy_assigned, buddy_name, supernumerary_shifts } = req.body;
    const scope = resolveRequestBranchScope(req);
    let bId: number | null = branch_id ?? (req.user as any)?.branchId ?? null;
    if (bId == null && Array.isArray(scope) && scope.length) bId = scope[0];
    if (!assertBranchAllowed(req, res, bId, { allowNull: false })) return;
    const r = await pool.query(
      `INSERT INTO new_joiner_induction_checklist (org_id, staff_id, branch_id, department_id,
       join_date, buddy_assigned, buddy_name, supernumerary_shifts)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [orgId, staff_id, bId, department_id, join_date, buddy_assigned, buddy_name, supernumerary_shifts || 3]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/training/induction/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const existing = await pool.query("SELECT branch_id FROM new_joiner_induction_checklist WHERE id = $1", [req.params.id]);
    if (!existing.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id, { allowNull: true })) return;
    const fields = req.body;
    const updates: string[] = [];
    const values: any[] = [req.params.id];

    const boolFields = ['orientation_completed', 'system_access_granted', 'uniform_issued',
      'id_card_issued', 'department_tour', 'safety_briefing', 'fire_drill_attended',
      'infection_control_trained', 'ehr_training', 'competency_sign_off'];

    for (const f of boolFields) {
      if (fields[f] !== undefined) {
        values.push(fields[f]);
        updates.push(`${f}=$${values.length}`);
      }
    }

    if (fields.supernumerary_completed !== undefined) {
      values.push(fields.supernumerary_completed);
      updates.push(`supernumerary_completed=$${values.length}`);
    }

    if (fields.competency_sign_off) {
      values.push(user.id);
      updates.push(`competency_sign_off_by=$${values.length}`);
      updates.push(`competency_sign_off_date=CURRENT_DATE`);
    }

    if (fields.orientation_completed) {
      updates.push(`orientation_date=CURRENT_DATE`);
    }

    if (fields.overall_status) {
      values.push(fields.overall_status);
      updates.push(`overall_status=$${values.length}`);
      if (fields.overall_status === 'completed') {
        updates.push(`completed_at=NOW()`);
      }
    }

    if (updates.length === 0) { res.status(400).json({ error: "No fields to update" }); return; }

    const r = await pool.query(
      `UPDATE new_joiner_induction_checklist SET ${updates.join(",")} WHERE id=$1 RETURNING *`, values);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/training/dashboard", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const bfSrp = branchFilterRaw(req, "srp", 2);
    const srpParams = [orgId, ...bfSrp.params];
    const complianceRate = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE stc.is_compliant = TRUE) AS compliant,
       COUNT(*) AS total FROM staff_training_compliance stc
       LEFT JOIN staff_roster_profile srp ON srp.staff_id = stc.staff_id
       WHERE stc.org_id = $1 AND ${bfSrp.clause}`, srpParams);

    const expiringSoon = await pool.query(
      `SELECT stc.*, au.username, mt.training_name FROM staff_training_compliance stc
       LEFT JOIN auth_users au ON stc.staff_id = au.id
       LEFT JOIN mandatory_training_master mt ON stc.training_id = mt.id
       LEFT JOIN staff_roster_profile srp ON srp.staff_id = stc.staff_id
       WHERE stc.org_id = $1 AND ${bfSrp.clause} AND stc.days_until_expiry BETWEEN 0 AND 30
       ORDER BY stc.days_until_expiry ASC LIMIT 20`, srpParams);

    const overdue = await pool.query(
      `SELECT stc.*, au.username, mt.training_name FROM staff_training_compliance stc
       LEFT JOIN auth_users au ON stc.staff_id = au.id
       LEFT JOIN mandatory_training_master mt ON stc.training_id = mt.id
       LEFT JOIN staff_roster_profile srp ON srp.staff_id = stc.staff_id
       WHERE stc.org_id = $1 AND ${bfSrp.clause} AND (stc.is_compliant = FALSE OR stc.days_until_expiry < 0)
       ORDER BY stc.days_until_expiry ASC LIMIT 20`, srpParams);

    const bfNjic = branchFilterRaw(req, "", 2);
    const inductionStats = await pool.query(
      `SELECT overall_status, COUNT(*) FROM new_joiner_induction_checklist
       WHERE org_id = $1 AND ${bfNjic.clause} GROUP BY overall_status`, [orgId, ...bfNjic.params]);

    const byTraining = await pool.query(
      `SELECT mt.training_name,
       COUNT(*) FILTER (WHERE stc.is_compliant = TRUE) AS compliant,
       COUNT(*) AS total
       FROM staff_training_compliance stc
       JOIN mandatory_training_master mt ON stc.training_id = mt.id
       LEFT JOIN staff_roster_profile srp ON srp.staff_id = stc.staff_id
       WHERE stc.org_id = $1 AND ${bfSrp.clause} GROUP BY mt.training_name ORDER BY mt.training_name`, srpParams);

    res.json({
      complianceRate: complianceRate.rows[0],
      expiringSoon: expiringSoon.rows,
      overdue: overdue.rows,
      inductionStats: inductionStats.rows,
      byTraining: byTraining.rows
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
