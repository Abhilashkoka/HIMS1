import { Router, type Request, type Response } from "express";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";

const router = Router();

router.get("/roster/compliance/violations", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, severity, violation_type, department_id, from_date, to_date } = req.query;
    let query = `SELECT cv.*, u.full_name AS staff_name, ru.full_name AS resolved_by_name
      FROM compliance_violations cv
      LEFT JOIN auth_users u ON cv.staff_id = u.id
      LEFT JOIN auth_users ru ON cv.resolved_by = ru.id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    const bf = branchFilterRaw(req, "cv", idx, "branch_id");
    query += ` AND ${bf.clause}`;
    params.push(...bf.params);
    idx = bf.nextParam;
    if (status) { query += ` AND cv.status = $${idx}`; params.push(status); idx++; }
    if (severity) { query += ` AND cv.severity = $${idx}`; params.push(severity); idx++; }
    if (violation_type) { query += ` AND cv.violation_type = $${idx}`; params.push(violation_type); idx++; }
    if (department_id) { query += ` AND cv.department_id = $${idx}`; params.push(department_id); idx++; }
    if (from_date) { query += ` AND cv.violation_date >= $${idx}`; params.push(from_date); idx++; }
    if (to_date) { query += ` AND cv.violation_date <= $${idx}`; params.push(to_date); idx++; }
    query += ` ORDER BY cv.detected_at DESC LIMIT 200`;
    const result = await pool.query(query, params);
    res.json({ violations: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/compliance/violations/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { action, resolution_notes } = req.body;
    const validActions = ['resolved', 'acknowledged', 'escalated'];
    if (!validActions.includes(action)) { res.status(400).json({ error: "Invalid action" }); return; }

    const existing = await pool.query(`SELECT branch_id FROM compliance_violations WHERE id = $1`, [req.params.id]);
    if (!existing.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id ?? null, { allowNull: true })) return;

    const updates: string[] = [`status = $1`];
    const params: any[] = [action];
    let idx = 2;
    if (action === 'resolved') {
      updates.push(`resolved_by = $${idx}`); params.push(req.user?.userId); idx++;
      updates.push(`resolved_at = NOW()`);
    }
    if (resolution_notes) { updates.push(`resolution_notes = $${idx}`); params.push(resolution_notes); idx++; }
    params.push(req.params.id);
    await pool.query(`UPDATE compliance_violations SET ${updates.join(', ')} WHERE id = $${idx}`, params);
    const updated = await pool.query(`SELECT * FROM compliance_violations WHERE id = $1`, [req.params.id]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/compliance/run-checks", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const { from_date, to_date, department_id, branch_id } = req.body;
    const scope = resolveRequestBranchScope(req);
    let branchId: number;
    if (typeof branch_id === "number") {
      if (!assertBranchAllowed(req, res, branch_id, { allowNull: false })) return;
      branchId = branch_id;
    } else if (scope === null) {
      if (typeof req.user?.branchId !== "number") {
        res.status(400).json({ error: "branch_id is required (admin user has no default branch)" }); return;
      }
      branchId = req.user.branchId;
    } else if (scope.length > 0) {
      branchId = scope[0];
    } else {
      res.status(403).json({ error: "No branch in scope" }); return;
    }
    if (!from_date || !to_date) { res.status(400).json({ error: "from_date and to_date required" }); return; }

    const violations: any[] = [];

    const bfStaff = branchFilterRaw(req, "srp", 1, "branch_id");
    let staffQuery = `SELECT DISTINCT srp.staff_id, srp.department_id, srp.employment_type, srp.night_shift_restricted, u.full_name AS staff_name FROM staff_roster_profile srp LEFT JOIN auth_users u ON srp.staff_id = u.id WHERE srp.is_active = TRUE AND ${bfStaff.clause}`;
    const staffParams: any[] = [...bfStaff.params];
    if (department_id) { staffQuery += ` AND srp.department_id = $${staffParams.length + 1}`; staffParams.push(department_id); }
    const staffList = await pool.query(staffQuery, staffParams);

    for (const staff of staffList.rows as any[]) {
      const assignments = await pool.query(
        `SELECT ra.*, sm.start_time, sm.end_time, sm.shift_duration_hours, sm.is_night_shift FROM roster_assignments ra LEFT JOIN shift_master sm ON ra.shift_id = sm.id WHERE ra.staff_id = $1 AND ra.assignment_date BETWEEN $2 AND $3 ORDER BY ra.assignment_date`,
        [staff.staff_id, from_date, to_date]
      );
      const aRows = assignments.rows as any[];

      let consecutiveWorkDays = 0;
      let maxConsecutive = 0;
      let lastWorkDate: string | null = null;
      const weeklyHours: Record<string, number> = {};

      for (const a of aRows) {
        const dateStr = new Date(a.assignment_date).toISOString().split('T')[0];
        const isWorking = a.assignment_type !== 'off' && a.assignment_type !== 'leave' && a.assignment_type !== 'comp_off' && a.assignment_type !== 'holiday';

        if (isWorking) {
          if (lastWorkDate) {
            const diff = (new Date(dateStr).getTime() - new Date(lastWorkDate).getTime()) / 86400000;
            consecutiveWorkDays = diff === 1 ? consecutiveWorkDays + 1 : 1;
          } else {
            consecutiveWorkDays = 1;
          }
          maxConsecutive = Math.max(maxConsecutive, consecutiveWorkDays);
          lastWorkDate = dateStr;

          const weekStart = getWeekStart(dateStr);
          weeklyHours[weekStart] = (weeklyHours[weekStart] || 0) + (parseFloat(a.shift_duration_hours) || 8);

          if (a.is_night_shift && staff.night_shift_restricted) {
            violations.push({
              staff_id: staff.staff_id, department_id: staff.department_id, violation_date: dateStr,
              violation_type: 'night_shift_restriction_violation', severity: 'critical',
              description: `${staff.staff_name} assigned to night shift despite restriction`
            });
          }
        }
      }

      if (maxConsecutive > 6) {
        violations.push({
          staff_id: staff.staff_id, department_id: staff.department_id, violation_date: from_date,
          violation_type: 'weekly_off_missing', severity: 'major',
          description: `${staff.staff_name} worked ${maxConsecutive} consecutive days without a day off`
        });
      }

      for (const [week, hours] of Object.entries(weeklyHours)) {
        if (hours > 48) {
          violations.push({
            staff_id: staff.staff_id, department_id: staff.department_id, violation_date: week,
            violation_type: 'max_hours_exceeded', severity: 'major',
            description: `${staff.staff_name} worked ${hours} hours in week of ${week} (max 48)`
          });
        }
      }

      for (let i = 1; i < aRows.length; i++) {
        const prev = aRows[i - 1];
        const curr = aRows[i];
        if (prev.end_time && curr.start_time) {
          const prevEnd = new Date(new Date(prev.assignment_date).toISOString().split('T')[0] + 'T' + prev.end_time);
          const currStart = new Date(new Date(curr.assignment_date).toISOString().split('T')[0] + 'T' + curr.start_time);
          if (prev.is_night_shift) prevEnd.setDate(prevEnd.getDate() + 1);
          const gapHours = (currStart.getTime() - prevEnd.getTime()) / 3600000;
          if (gapHours >= 0 && gapHours < 12) {
            violations.push({
              staff_id: staff.staff_id, department_id: staff.department_id, violation_date: new Date(curr.assignment_date).toISOString().split('T')[0],
              violation_type: 'insufficient_rest', severity: 'critical',
              description: `${staff.staff_name} has only ${gapHours.toFixed(1)} hours rest between shifts (minimum 12)`
            });
          }
        }
      }

      const otAssignments = await pool.query(
        `SELECT ra.assignment_date FROM roster_assignments ra WHERE ra.staff_id = $1 AND ra.assignment_date BETWEEN $2 AND $3 AND ra.is_overtime = TRUE AND NOT EXISTS (SELECT 1 FROM extra_duty_requests edr WHERE edr.staff_id = ra.staff_id AND edr.duty_date = ra.assignment_date AND edr.status = 'approved')`,
        [staff.staff_id, from_date, to_date]
      );
      for (const ot of otAssignments.rows as any[]) {
        violations.push({
          staff_id: staff.staff_id, department_id: staff.department_id, violation_date: new Date(ot.assignment_date).toISOString().split('T')[0],
          violation_type: 'ot_without_approval', severity: 'minor',
          description: `${staff.staff_name} has overtime on ${new Date(ot.assignment_date).toISOString().split('T')[0]} without approved extra-duty request`
        });
      }
    }

    let inserted = 0;
    for (const v of violations) {
      const existing = await pool.query(
        `SELECT id FROM compliance_violations WHERE staff_id = $1 AND violation_date = $2 AND violation_type = $3`,
        [v.staff_id, v.violation_date, v.violation_type]
      );
      if (!existing.rows.length) {
        await pool.query(
          `INSERT INTO compliance_violations (org_id, branch_id, staff_id, department_id, violation_date, violation_type, description, severity) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [1, branchId, v.staff_id, v.department_id, v.violation_date, v.violation_type, v.description, v.severity]
        );
        inserted++;
      }
    }

    res.json({ detected: violations.length, newInserted: inserted, violations });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/compliance/report", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { month, year } = req.query;
    const y = year || new Date().getFullYear();
    const m = month || (new Date().getMonth() + 1);
    const startDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const endDate = new Date(Number(y), Number(m), 0).toISOString().split('T')[0];

    const bf1 = branchFilterRaw(req, "", 3, "branch_id");
    const byType = await pool.query(
      `SELECT violation_type, severity, COUNT(*) AS cnt FROM compliance_violations WHERE violation_date BETWEEN $1 AND $2 AND ${bf1.clause} GROUP BY violation_type, severity ORDER BY cnt DESC`,
      [startDate, endDate, ...bf1.params]
    );

    const bf2 = branchFilterRaw(req, "cv", 3, "branch_id");
    const byDept = await pool.query(
      `SELECT cv.department_id, d.name AS department_name, COUNT(*) AS total, COUNT(*) FILTER (WHERE cv.status = 'resolved') AS resolved FROM compliance_violations cv LEFT JOIN departments d ON cv.department_id = d.id WHERE cv.violation_date BETWEEN $1 AND $2 AND ${bf2.clause} GROUP BY cv.department_id, d.name`,
      [startDate, endDate, ...bf2.params]
    );

    const bf3 = branchFilterRaw(req, "", 3, "branch_id");
    const totalViolations = await pool.query(`SELECT COUNT(*) AS cnt FROM compliance_violations WHERE violation_date BETWEEN $1 AND $2 AND ${bf3.clause}`, [startDate, endDate, ...bf3.params]);
    const bf4 = branchFilterRaw(req, "", 3, "branch_id");
    const resolvedViolations = await pool.query(`SELECT COUNT(*) AS cnt FROM compliance_violations WHERE violation_date BETWEEN $1 AND $2 AND status = 'resolved' AND ${bf4.clause}`, [startDate, endDate, ...bf4.params]);
    const bf5 = branchFilterRaw(req, "", 3, "branch_id");
    const criticalCount = await pool.query(`SELECT COUNT(*) AS cnt FROM compliance_violations WHERE violation_date BETWEEN $1 AND $2 AND severity = 'critical' AND ${bf5.clause}`, [startDate, endDate, ...bf5.params]);

    const bf6 = branchFilterRaw(req, "", 3, "branch_id");
    const weeklyOffCompliance = await pool.query(
      `SELECT COUNT(DISTINCT staff_id) AS total_staff, COUNT(DISTINCT staff_id) FILTER (WHERE violation_type = 'weekly_off_missing') AS violating FROM compliance_violations WHERE violation_date BETWEEN $1 AND $2 AND ${bf6.clause}`,
      [startDate, endDate, ...bf6.params]
    );

    const bf7 = branchFilterRaw(req, "", 1, "branch_id");
    const totalStaff = await pool.query(`SELECT COUNT(*) AS cnt FROM staff_roster_profile WHERE is_active = TRUE AND ${bf7.clause}`, [...bf7.params]);
    const totalStaffCount = parseInt(totalStaff.rows[0]?.cnt || '1');
    const weeklyOffViolators = parseInt(weeklyOffCompliance.rows[0]?.violating || '0');

    res.json({
      period: { from: startDate, to: endDate },
      summary: {
        totalViolations: parseInt(totalViolations.rows[0]?.cnt || '0'),
        resolvedViolations: parseInt(resolvedViolations.rows[0]?.cnt || '0'),
        resolutionRate: totalViolations.rows[0]?.cnt > 0 ? Math.round(parseInt(resolvedViolations.rows[0]?.cnt || '0') / parseInt(totalViolations.rows[0]?.cnt || '1') * 100) : 100,
        criticalViolations: parseInt(criticalCount.rows[0]?.cnt || '0'),
        weeklyOffComplianceRate: Math.round((totalStaffCount - weeklyOffViolators) / Math.max(totalStaffCount, 1) * 100),
      },
      byType: byType.rows,
      byDepartment: byDept.rows,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

function getWeekStart(dateStr: string): string {
  const d = new Date(dateStr);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  return d.toISOString().split('T')[0];
}

export default router;
