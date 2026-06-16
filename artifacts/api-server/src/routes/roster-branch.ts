import { Router, type Request, type Response } from "express";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchFilterRaw, isBranchAllowed } from "../lib/branch-scope";

const router = Router();

router.get("/roster/branch/overview", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilterRaw(req, "", 1, "branch_id");
    const branches = await pool.query(
      `SELECT DISTINCT branch_id FROM staff_roster_profile WHERE is_active = TRUE AND ${bf.clause} ORDER BY branch_id`,
      bf.params
    );

    const overview: any[] = [];
    for (const b of branches.rows as any[]) {
      const staffCount = await pool.query(
        `SELECT COUNT(*) AS cnt FROM staff_roster_profile WHERE branch_id = $1 AND is_active = TRUE`, [b.branch_id]
      );
      const periods = await pool.query(
        `SELECT status, COUNT(*) AS cnt FROM roster_periods WHERE branch_id = $1 GROUP BY status`, [b.branch_id]
      );
      const violations = await pool.query(
        `SELECT COUNT(*) AS cnt FROM compliance_violations WHERE branch_id = $1 AND status = 'open'`, [b.branch_id]
      );

      const deptStaffing = await pool.query(
        `SELECT srp.department_id, d.name AS department_name, COUNT(*) AS staff_count
         FROM staff_roster_profile srp
         LEFT JOIN departments d ON srp.department_id = d.id
         WHERE srp.branch_id = $1 AND srp.is_active = TRUE
         GROUP BY srp.department_id, d.name`, [b.branch_id]
      );

      const periodMap: Record<string, number> = {};
      for (const p of periods.rows as any[]) periodMap[p.status] = parseInt(p.cnt);

      overview.push({
        branch_id: b.branch_id,
        staff_count: parseInt(staffCount.rows[0]?.cnt || '0'),
        periods: periodMap,
        open_violations: parseInt(violations.rows[0]?.cnt || '0'),
        departments: deptStaffing.rows,
      });
    }

    res.json({ branches: overview, total: overview.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/branch/:branchId/staffing", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { branchId } = req.params;
    const scope = resolveRequestBranchScope(req);
    if (!isBranchAllowed(scope, Number(branchId))) {
      res.status(403).json({ error: "Access denied to this branch" }); return;
    }
    const { date } = req.query;
    const targetDate = date || new Date().toISOString().split('T')[0];

    const deptStaffing = await pool.query(
      `SELECT srp.department_id, d.name AS department_name,
        COUNT(DISTINCT srp.staff_id) AS total_staff,
        COUNT(DISTINCT ra.staff_id) FILTER (WHERE ra.assignment_date = $2 AND ra.assignment_type NOT IN ('off','leave','comp_off','holiday')) AS on_duty,
        dsc.minimum_staff, dsc.optimal_staff
       FROM staff_roster_profile srp
       LEFT JOIN departments d ON srp.department_id = d.id
       LEFT JOIN roster_assignments ra ON ra.staff_id = srp.staff_id AND ra.assignment_date = $2
       LEFT JOIN department_shift_config dsc ON dsc.department_id = srp.department_id
       WHERE srp.branch_id = $1 AND srp.is_active = TRUE
       GROUP BY srp.department_id, d.name, dsc.minimum_staff, dsc.optimal_staff`,
      [branchId, targetDate]
    );

    const results = (deptStaffing.rows as any[]).map(d => {
      const onDuty = parseInt(d.on_duty || '0');
      const min = parseInt(d.minimum_staff || '1');
      const optimal = parseInt(d.optimal_staff || '2');
      let adequacy = 'green';
      if (onDuty < min) adequacy = 'red';
      else if (onDuty < optimal) adequacy = 'amber';
      return { ...d, on_duty: onDuty, adequacy };
    });

    res.json({ branch_id: branchId, date: targetDate, departments: results });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/branch/cross-branch-staff", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilterRaw(req, "srp", 1, "branch_id");
    const result = await pool.query(
      `SELECT srp.*, u.full_name AS staff_name, d.name AS department_name
       FROM staff_roster_profile srp
       LEFT JOIN auth_users u ON srp.staff_id = u.id
       LEFT JOIN departments d ON srp.department_id = d.id
       WHERE srp.can_cross_branch = TRUE AND srp.is_active = TRUE AND ${bf.clause}
       ORDER BY u.full_name`, bf.params
    );
    res.json({ staff: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/branch/staff/:staffId/cross-branch", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const existing = await pool.query("SELECT branch_id FROM staff_roster_profile WHERE staff_id=$1", [req.params.staffId]);
    if (!existing.rows[0]) return res.status(404).json({ error: "Staff not found" });
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id, { allowNull: true })) return;
    const { can_cross_branch } = req.body;
    await pool.query(
      `UPDATE staff_roster_profile SET can_cross_branch = $1 WHERE staff_id = $2`,
      [can_cross_branch ?? false, req.params.staffId]
    );
    const updated = await pool.query(`SELECT * FROM staff_roster_profile WHERE staff_id = $1`, [req.params.staffId]);
    return res.json(updated.rows[0]);
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

router.post("/roster/branch/cross-assign", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const { staff_id, assignment_date, shift_id, department_id } = req.body;
    let { target_branch_id } = req.body;
    const scope = resolveRequestBranchScope(req);
    if (target_branch_id == null && Array.isArray(scope) && scope.length > 0) {
      target_branch_id = scope[0];
    }
    if (!staff_id || !target_branch_id || !assignment_date || !shift_id) {
      res.status(400).json({ error: "Missing required fields" }); return;
    }
    if (!assertBranchAllowed(req, res, target_branch_id, { allowNull: false })) return;

    const profile = await pool.query(`SELECT * FROM staff_roster_profile WHERE staff_id = $1`, [staff_id]);
    if (!profile.rows.length) { res.status(404).json({ error: "Staff not found" }); return; }
    const p = profile.rows[0] as any;
    if (!p.can_cross_branch) { res.status(400).json({ error: "Staff not eligible for cross-branch assignment" }); return; }

    const result = await pool.query(
      `INSERT INTO roster_assignments (org_id, branch_id, staff_id, department_id, assignment_date, shift_id, assignment_type, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'cross_branch', $7) RETURNING *`,
      [1, target_branch_id, staff_id, department_id ?? null, assignment_date, shift_id, req.user?.userId ?? null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/branch/compliance-summary", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { month, year } = req.query;
    const y = year || new Date().getFullYear();
    const m = month || (new Date().getMonth() + 1);
    const startDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const endDate = new Date(Number(y), Number(m), 0).toISOString().split('T')[0];

    const bf = branchFilterRaw(req, "cv", 3, "branch_id");
    const result = await pool.query(
      `SELECT cv.branch_id, COUNT(*) AS total_violations,
        COUNT(*) FILTER (WHERE cv.status = 'resolved') AS resolved,
        COUNT(*) FILTER (WHERE cv.severity = 'critical') AS critical
       FROM compliance_violations cv
       WHERE cv.violation_date BETWEEN $1 AND $2 AND ${bf.clause}
       GROUP BY cv.branch_id ORDER BY cv.branch_id`,
      [startDate, endDate, ...bf.params]
    );

    const branches = (result.rows as any[]).map(r => ({
      ...r,
      total_violations: parseInt(r.total_violations),
      resolved: parseInt(r.resolved),
      critical: parseInt(r.critical),
      compliance_score: Math.round((1 - parseInt(r.total_violations) / Math.max(parseInt(r.total_violations), 1)) * 100),
      resolution_rate: parseInt(r.total_violations) > 0 ? Math.round(parseInt(r.resolved) / parseInt(r.total_violations) * 100) : 100,
    }));

    res.json({ period: { from: startDate, to: endDate }, branches });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/branch/payroll-summary", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { period_from, period_to } = req.query;
    if (!period_from || !period_to) { res.status(400).json({ error: "period required" }); return; }

    const bf = branchFilterRaw(req, "pf", 3, "branch_id");
    const result = await pool.query(
      `SELECT pf.branch_id,
        COUNT(*) AS staff_count,
        SUM(pf.total_hours_worked) AS total_hours,
        SUM(pf.gross_additional_earnings) AS total_earnings,
        SUM(pf.gross_deductions) AS total_deductions,
        SUM(pf.net_roster_component) AS net_total
       FROM payroll_attendance_feed pf
       WHERE pf.period_from = $1 AND pf.period_to = $2 AND ${bf.clause}
       GROUP BY pf.branch_id ORDER BY pf.branch_id`,
      [period_from, period_to, ...bf.params]
    );
    res.json({ period: { from: period_from, to: period_to }, branches: result.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
