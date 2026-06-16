import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { db, pool } from "@workspace/db";
import { resolveRequestBranchScope, branchFilterRaw, isBranchAllowed } from "../lib/branch-scope";
import { requireUserOrgId } from "../lib/tenant-scope";

const router = Router();

router.get("/roster/emergency/plans", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const bf = branchFilterRaw(req, "", 2, "branch_id");
    const r = await pool.query(`SELECT * FROM emergency_staffing_plans WHERE org_id = $1 AND ${bf.clause} ORDER BY plan_name`, [orgId, ...bf.params]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/emergency/plans", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const user = (req as any).user;
    const { plan_name, plan_code, branch_id, scenario_type, activation_criteria,
      departments_affected, min_staff_override, callback_priority_rules,
      standby_roster_ids, communication_channels } = req.body;
    const scope = resolveRequestBranchScope(req);
    const effectiveBranchId = branch_id ?? (Array.isArray(scope) && scope.length ? scope[0] : user.branchId);
    if (!assertBranchAllowed(req, res, effectiveBranchId, { allowNull: false })) return;
    const r = await pool.query(
      `INSERT INTO emergency_staffing_plans (org_id, branch_id, plan_name, plan_code, scenario_type,
       activation_criteria, departments_affected, min_staff_override, callback_priority_rules,
       standby_roster_ids, communication_channels, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [orgId, effectiveBranchId, plan_name, plan_code, scenario_type || 'mass_casualty',
       activation_criteria, JSON.stringify(departments_affected || []),
       JSON.stringify(min_staff_override || {}), JSON.stringify(callback_priority_rules || []),
       JSON.stringify(standby_roster_ids || []), JSON.stringify(communication_channels || []),
       user.id]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/emergency/plans/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const existing = await pool.query("SELECT branch_id FROM emergency_staffing_plans WHERE id=$1", [req.params.id]);
    if (!existing.rows[0]) return res.status(404).json({ error: "Plan not found" });
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id, { allowNull: true })) return;
    const { plan_name, scenario_type, activation_criteria, departments_affected,
      min_staff_override, callback_priority_rules, is_active } = req.body;
    const r = await pool.query(
      `UPDATE emergency_staffing_plans SET plan_name=COALESCE($2,plan_name),
       scenario_type=COALESCE($3,scenario_type), activation_criteria=COALESCE($4,activation_criteria),
       departments_affected=COALESCE($5,departments_affected),
       min_staff_override=COALESCE($6,min_staff_override),
       callback_priority_rules=COALESCE($7,callback_priority_rules),
       is_active=COALESCE($8,is_active) WHERE id=$1 RETURNING *`,
      [req.params.id, plan_name, scenario_type, activation_criteria,
       departments_affected ? JSON.stringify(departments_affected) : null,
       min_staff_override ? JSON.stringify(min_staff_override) : null,
       callback_priority_rules ? JSON.stringify(callback_priority_rules) : null,
       is_active]);
    return res.json(r.rows[0]);
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

router.get("/roster/emergency/activations", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const bf = branchFilterRaw(req, "ma", 2, "branch_id");
    const r = await pool.query(
      `SELECT ma.*, esp.plan_name FROM mci_activations ma
       LEFT JOIN emergency_staffing_plans esp ON ma.plan_id = esp.id
       WHERE ma.org_id = $1 AND ${bf.clause} ORDER BY ma.activated_at DESC`, [orgId, ...bf.params]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/emergency/activate", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const user = (req as any).user;
    const { plan_id, branch_id, incident_description, severity_level } = req.body;
    const scope = resolveRequestBranchScope(req);
    const effectiveBranchId = branch_id ?? (Array.isArray(scope) && scope.length ? scope[0] : user.branchId);
    if (!assertBranchAllowed(req, res, effectiveBranchId, { allowNull: false })) return;

    const countR = await pool.query("SELECT COUNT(*) FROM mci_activations WHERE org_id = $1", [orgId]);
    const num = parseInt(countR.rows[0].count) + 1;
    const activation_number = `MCI/${new Date().getFullYear()}/${String(num).padStart(4, '0')}`;

    const staffOnDuty = await pool.query(
      `SELECT DISTINCT staff_id FROM roster_assignments
       WHERE org_id = $1 AND assignment_date = CURRENT_DATE AND status IN ('scheduled','checked_in')
       AND assignment_type = 'regular' AND branch_id = $2`, [orgId, effectiveBranchId]);
    const staffIds = staffOnDuty.rows.map((r: any) => r.staff_id);

    const r = await pool.query(
      `INSERT INTO mci_activations (org_id, branch_id, plan_id, activation_number,
       activated_by, incident_description, severity_level, staff_called_back, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active') RETURNING *`,
      [orgId, effectiveBranchId, plan_id, activation_number, user.id,
       incident_description, severity_level || 'level_2',
       JSON.stringify(staffIds)]);

    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/emergency/activations/:id/respond", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const act = await pool.query("SELECT * FROM mci_activations WHERE id = $1", [req.params.id]);
    if (!act.rows[0]) return res.status(404).json({ error: "Activation not found" });
    if (!assertBranchAllowed(req, res, (act.rows[0] as any).branch_id, { allowNull: true })) return;

    const responded = typeof act.rows[0].staff_responded === 'string'
      ? JSON.parse(act.rows[0].staff_responded) : (act.rows[0].staff_responded || []);
    if (!responded.includes(user.id)) responded.push(user.id);

    const calledBack = typeof act.rows[0].staff_called_back === 'string'
      ? JSON.parse(act.rows[0].staff_called_back) : (act.rows[0].staff_called_back || []);
    const rate = calledBack.length > 0 ? ((responded.length / calledBack.length) * 100).toFixed(1) : "0";

    const r = await pool.query(
      `UPDATE mci_activations SET staff_responded = $2, response_rate_percent = $3 WHERE id = $1 RETURNING *`,
      [req.params.id, JSON.stringify(responded), rate]);
    return res.json(r.rows[0]);
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

router.put("/roster/emergency/activations/:id/deactivate", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const { debrief_notes } = req.body;
    const existing = await pool.query("SELECT branch_id FROM mci_activations WHERE id=$1", [req.params.id]);
    if (!existing.rows[0]) return res.status(404).json({ error: "Activation not found" });
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id, { allowNull: true })) return;
    const r = await pool.query(
      `UPDATE mci_activations SET status = 'deactivated', deactivated_at = NOW(),
       deactivated_by = $2, debrief_notes = $3 WHERE id = $1 RETURNING *`,
      [req.params.id, user.id, debrief_notes]);
    return res.json(r.rows[0]);
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

export default router;
