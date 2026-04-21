import { Router, type Request, type Response } from "express";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";

const router = Router();

router.get("/roster/analytics/dashboard", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const today = new Date().toISOString().split('T')[0];

    const bf1 = branchFilterRaw(req, "", 2, "branch_id");
    const attendance = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE attendance_status IN ('present','late')) AS present, COUNT(*) AS total
       FROM attendance_records WHERE attendance_date = $1 AND ${bf1.clause}`,
      [today, ...bf1.params]
    );
    const presentCount = parseInt(attendance.rows[0]?.present || '0');
    const totalCount = parseInt(attendance.rows[0]?.total || '0');
    const attendanceRate = totalCount > 0 ? Math.round(presentCount / totalCount * 100) : 0;

    const bf2 = branchFilterRaw(req, "ar", 2, "branch_id");
    const absentDepts = await pool.query(
      `SELECT DISTINCT srp.department_id, d.name AS department_name
       FROM attendance_records ar
       JOIN staff_roster_profile srp ON ar.staff_id = srp.staff_id
       LEFT JOIN departments d ON srp.department_id = d.id
       WHERE ar.attendance_date = $1 AND ar.attendance_status = 'absent' AND ${bf2.clause}`,
      [today, ...bf2.params]
    );

    const bf3 = branchFilterRaw(req, "", 2, "branch_id");
    const activeReplacements = await pool.query(
      `SELECT COUNT(*) AS cnt FROM absence_replacement_requests
       WHERE absent_date = $1 AND status = 'open' AND ${bf3.clause}`,
      [today, ...bf3.params]
    );

    const bf4 = branchFilterRaw(req, "o", 2, "branch_id");
    const calloutsToday = await pool.query(
      `SELECT COUNT(*) AS cnt FROM oncall_callouts oc
       JOIN oncall_rosters o ON oc.oncall_roster_id = o.id
       WHERE o.oncall_date = $1 AND ${bf4.clause}`,
      [today, ...bf4.params]
    );

    const bf5 = branchFilterRaw(req, "", 2, "branch_id");
    const pendingHandovers = await pool.query(
      `SELECT COUNT(*) AS cnt FROM shift_handovers
       WHERE handover_date = $1 AND status IN ('initiated','in_progress') AND ${bf5.clause}`,
      [today, ...bf5.params]
    );

    const bf6 = branchFilterRaw(req, "", 1, "branch_id");
    const openViolations = await pool.query(
      `SELECT COUNT(*) AS cnt FROM compliance_violations WHERE status = 'open' AND ${bf6.clause}`,
      [...bf6.params]
    );

    res.json({
      date: today,
      kpis: {
        attendanceRate,
        presentCount,
        totalScheduled: totalCount,
        absentDepartments: absentDepts.rows,
        activeReplacements: parseInt(activeReplacements.rows[0]?.cnt || '0'),
        calloutsToday: parseInt(calloutsToday.rows[0]?.cnt || '0'),
        pendingHandovers: parseInt(pendingHandovers.rows[0]?.cnt || '0'),
        openViolations: parseInt(openViolations.rows[0]?.cnt || '0'),
      },
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/ot-trend", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { months } = req.query;
    const numMonths = parseInt(months as string) || 6;
    const results: any[] = [];

    for (let i = numMonths - 1; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      const startDate = new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split('T')[0];
      const endDate = new Date(d.getFullYear(), d.getMonth() + 1, 0).toISOString().split('T')[0];
      const monthLabel = d.toLocaleString('default', { month: 'short', year: 'numeric' });

      const bf = branchFilterRaw(req, "ar", 3, "branch_id");
      const deptOT = await pool.query(
        `SELECT srp.department_id, d.name AS department_name, COALESCE(SUM(ar.ot_hours), 0) AS ot_hours
         FROM attendance_records ar
         JOIN staff_roster_profile srp ON ar.staff_id = srp.staff_id
         LEFT JOIN departments d ON srp.department_id = d.id
         WHERE ar.attendance_date BETWEEN $1 AND $2 AND ${bf.clause}
         GROUP BY srp.department_id, d.name`,
        [startDate, endDate, ...bf.params]
      );
      results.push({ month: monthLabel, startDate, endDate, departments: deptOT.rows });
    }
    res.json({ trend: results });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/absenteeism", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { from_date, to_date, threshold } = req.query;
    const y = new Date().getFullYear();
    const m = new Date().getMonth();
    const startDate = from_date || new Date(y, m, 1).toISOString().split('T')[0];
    const endDate = to_date || new Date(y, m + 1, 0).toISOString().split('T')[0];
    const absThreshold = parseInt(threshold as string) || 3;

    const bf1 = branchFilterRaw(req, "ar", 3, "branch_id");
    const byDept = await pool.query(
      `SELECT srp.department_id, d.name AS department_name,
        COUNT(*) FILTER (WHERE ar.attendance_status = 'absent') AS absent_count,
        COUNT(*) AS total_records,
        ROUND(COUNT(*) FILTER (WHERE ar.attendance_status = 'absent')::decimal / NULLIF(COUNT(*), 0) * 100, 1) AS absenteeism_rate
       FROM attendance_records ar
       JOIN staff_roster_profile srp ON ar.staff_id = srp.staff_id
       LEFT JOIN departments d ON srp.department_id = d.id
       WHERE ar.attendance_date BETWEEN $1 AND $2 AND ${bf1.clause}
       GROUP BY srp.department_id, d.name ORDER BY absenteeism_rate DESC`,
      [startDate, endDate, ...bf1.params]
    );

    const bf2 = branchFilterRaw(req, "ar", 4, "branch_id");
    const habitual = await pool.query(
      `SELECT ar.staff_id, u.full_name AS staff_name, COUNT(*) AS absent_days
       FROM attendance_records ar
       LEFT JOIN auth_users u ON ar.staff_id = u.id
       WHERE ar.attendance_date BETWEEN $1 AND $2 AND ar.attendance_status = 'absent' AND ${bf2.clause}
       GROUP BY ar.staff_id, u.full_name
       HAVING COUNT(*) >= $3
       ORDER BY absent_days DESC`,
      [startDate, endDate, absThreshold, ...bf2.params]
    );

    const bf3 = branchFilterRaw(req, "ar", 3, "branch_id");
    const byDayOfWeek = await pool.query(
      `SELECT EXTRACT(DOW FROM ar.attendance_date) AS dow, COUNT(*) AS absent_count
       FROM attendance_records ar
       WHERE ar.attendance_date BETWEEN $1 AND $2 AND ar.attendance_status = 'absent' AND ${bf3.clause}
       GROUP BY EXTRACT(DOW FROM ar.attendance_date) ORDER BY dow`,
      [startDate, endDate, ...bf3.params]
    );
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dowData = (byDayOfWeek.rows as any[]).map(r => ({ day: dayNames[parseInt(r.dow)], count: parseInt(r.absent_count) }));

    res.json({ period: { from: startDate, to: endDate }, byDepartment: byDept.rows, habitualAbsentees: habitual.rows, byDayOfWeek: dowData });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/night-shift-fairness", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
    const startDate = threeMonthsAgo.toISOString().split('T')[0];
    const endDate = new Date().toISOString().split('T')[0];

    const bf = branchFilterRaw(req, "ra", 3, "branch_id");
    const result = await pool.query(
      `SELECT ra.staff_id, u.full_name AS staff_name, COUNT(*) AS night_shifts
       FROM roster_assignments ra
       JOIN shift_master sm ON ra.shift_id = sm.id
       LEFT JOIN auth_users u ON ra.staff_id = u.id
       WHERE sm.is_night_shift = TRUE AND ra.assignment_date BETWEEN $1 AND $2 AND ${bf.clause}
       GROUP BY ra.staff_id, u.full_name
       ORDER BY night_shifts DESC`,
      [startDate, endDate, ...bf.params]
    );

    const counts = (result.rows as any[]).map(r => parseInt(r.night_shifts));
    const mean = counts.length > 0 ? counts.reduce((a, b) => a + b, 0) / counts.length : 0;
    const variance = counts.length > 0 ? counts.reduce((s, c) => s + Math.pow(c - mean, 2), 0) / counts.length : 0;
    const stdDev = Math.sqrt(variance);

    res.json({
      period: { from: startDate, to: endDate },
      staff: result.rows,
      fairnessMetrics: { mean: Math.round(mean * 10) / 10, stdDeviation: Math.round(stdDev * 10) / 10, totalStaff: counts.length },
      highest: result.rows[0] || null,
      lowest: result.rows[result.rows.length - 1] || null,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/staffing-adequacy", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { from_date, to_date } = req.query;
    const startDate = from_date || new Date().toISOString().split('T')[0];
    const endDate = to_date || new Date().toISOString().split('T')[0];

    const bf = branchFilterRaw(req, "ra", 3, "branch_id");
    const result = await pool.query(
      `SELECT ra.assignment_date, ra.department_id, d.name AS department_name, ra.shift_id, sm.shift_name,
        COUNT(DISTINCT ra.staff_id) AS scheduled_count,
        dsc.minimum_staff, dsc.optimal_staff
       FROM roster_assignments ra
       LEFT JOIN departments d ON ra.department_id = d.id
       LEFT JOIN shift_master sm ON ra.shift_id = sm.id
       LEFT JOIN department_shift_config dsc ON dsc.department_id = ra.department_id AND dsc.shift_id = ra.shift_id
       WHERE ra.assignment_date BETWEEN $1 AND $2 AND ra.assignment_type NOT IN ('off','leave','comp_off','holiday') AND ${bf.clause}
       GROUP BY ra.assignment_date, ra.department_id, d.name, ra.shift_id, sm.shift_name, dsc.minimum_staff, dsc.optimal_staff
       ORDER BY ra.assignment_date, d.name`,
      [startDate, endDate, ...bf.params]
    );

    const understaffed = (result.rows as any[]).filter(r => {
      const min = parseInt(r.minimum_staff || '1');
      return parseInt(r.scheduled_count) < min;
    }).map(r => ({
      date: r.assignment_date,
      department: r.department_name,
      shift: r.shift_name,
      scheduled: parseInt(r.scheduled_count),
      minimum: parseInt(r.minimum_staff || '1'),
      shortfall: parseInt(r.minimum_staff || '1') - parseInt(r.scheduled_count),
    }));

    res.json({ period: { from: startDate, to: endDate }, data: result.rows, understaffed, understaffedCount: understaffed.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/roster-summary", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { period_id, department_id } = req.query;
    if (!period_id) { res.status(400).json({ error: "period_id required" }); return; }

    const period = await pool.query(`SELECT * FROM roster_periods WHERE id = $1`, [period_id]);
    if (!period.rows.length) { res.status(404).json({ error: "Period not found" }); return; }
    const p = period.rows[0] as any;
    if (!assertBranchAllowed(req, res, p.branch_id ?? null, { allowNull: true })) return;

    const bf1 = branchFilterRaw(req, "ra", 2, "branch_id");
    let staffQuery = `SELECT DISTINCT ra.staff_id, u.full_name AS staff_name FROM roster_assignments ra LEFT JOIN auth_users u ON ra.staff_id = u.id WHERE ra.period_id = $1 AND ${bf1.clause}`;
    const params: any[] = [period_id, ...bf1.params];
    if (department_id) { staffQuery += ` AND ra.department_id = $${params.length + 1}`; params.push(department_id); }
    staffQuery += ` ORDER BY u.full_name`;
    const staffList = await pool.query(staffQuery, params);

    const bf2 = branchFilterRaw(req, "ra", 2, "branch_id");
    const assignments = await pool.query(
      `SELECT ra.staff_id, ra.assignment_date, sm.shift_code, sm.color_code
       FROM roster_assignments ra LEFT JOIN shift_master sm ON ra.shift_id = sm.id
       WHERE ra.period_id = $1 AND ${bf2.clause} ORDER BY ra.assignment_date`,
      [period_id, ...bf2.params]
    );

    const assignmentMap: Record<number, Record<string, any>> = {};
    for (const a of assignments.rows as any[]) {
      if (!assignmentMap[a.staff_id]) assignmentMap[a.staff_id] = {};
      assignmentMap[a.staff_id][new Date(a.assignment_date).toISOString().split('T')[0]] = { code: a.shift_code, color: a.color_code };
    }

    const startDate = new Date(p.start_date);
    const endDate = new Date(p.end_date);
    const dates: string[] = [];
    for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
      dates.push(d.toISOString().split('T')[0]);
    }

    const grid = (staffList.rows as any[]).map(s => ({
      staff_id: s.staff_id,
      staff_name: s.staff_name,
      shifts: dates.map(dt => assignmentMap[s.staff_id]?.[dt] || null),
    }));

    res.json({ period: p, dates, grid, staffCount: grid.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/individual-roster/:staffId", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { staffId } = req.params;
    const { month, year } = req.query;
    const y = year || new Date().getFullYear();
    const m = month || (new Date().getMonth() + 1);
    const startDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const endDate = new Date(Number(y), Number(m), 0).toISOString().split('T')[0];

    const staff = await pool.query(`SELECT full_name FROM auth_users WHERE id = $1`, [staffId]);

    const bf = branchFilterRaw(req, "ra", 4, "branch_id");
    const assignments = await pool.query(
      `SELECT ra.*, sm.shift_name, sm.shift_code, sm.start_time, sm.end_time, sm.color_code
       FROM roster_assignments ra LEFT JOIN shift_master sm ON ra.shift_id = sm.id
       WHERE ra.staff_id = $1 AND ra.assignment_date BETWEEN $2 AND $3 AND ${bf.clause} ORDER BY ra.assignment_date`,
      [staffId, startDate, endDate, ...bf.params]
    );

    const totals: Record<string, number> = {};
    for (const a of assignments.rows as any[]) {
      totals[a.shift_code || 'other'] = (totals[a.shift_code || 'other'] || 0) + 1;
    }

    res.json({
      staff_id: staffId,
      staff_name: (staff.rows[0] as any)?.full_name || 'Unknown',
      period: { from: startDate, to: endDate },
      assignments: assignments.rows,
      shiftTotals: totals,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/oncall-performance", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { from_date, to_date } = req.query;
    const startDate = from_date || new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0];
    const endDate = to_date || new Date().toISOString().split('T')[0];

    const bf1 = branchFilterRaw(req, "o", 3, "branch_id");
    const byDept = await pool.query(
      `SELECT o.department_id, d.name AS department_name,
        COUNT(oc.id) AS callout_count,
        AVG(EXTRACT(EPOCH FROM (oc.first_oncall_acknowledged_at - oc.callout_time)) / 60) AS avg_response_mins,
        COUNT(*) FILTER (WHERE oc.first_oncall_acknowledged = TRUE) AS acknowledged_count
       FROM oncall_callouts oc
       JOIN oncall_rosters o ON oc.oncall_roster_id = o.id
       LEFT JOIN departments d ON o.department_id = d.id
       WHERE o.oncall_date BETWEEN $1 AND $2 AND ${bf1.clause}
       GROUP BY o.department_id, d.name`,
      [startDate, endDate, ...bf1.params]
    );

    const bf2 = branchFilterRaw(req, "o", 3, "branch_id");
    const byDoctor = await pool.query(
      `SELECT o.first_oncall_staff_id AS staff_id, u.full_name AS staff_name,
        COUNT(oc.id) AS callout_count,
        AVG(EXTRACT(EPOCH FROM (oc.first_oncall_acknowledged_at - oc.callout_time)) / 60) AS avg_response_mins,
        COUNT(*) FILTER (WHERE oc.escalated_to_second = TRUE) AS escalated_count
       FROM oncall_callouts oc
       JOIN oncall_rosters o ON oc.oncall_roster_id = o.id
       LEFT JOIN auth_users u ON o.first_oncall_staff_id = u.id
       WHERE o.oncall_date BETWEEN $1 AND $2 AND ${bf2.clause}
       GROUP BY o.first_oncall_staff_id, u.full_name ORDER BY avg_response_mins`,
      [startDate, endDate, ...bf2.params]
    );

    res.json({ period: { from: startDate, to: endDate }, byDepartment: byDept.rows, byDoctor: byDoctor.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/preference-fulfillment", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { period_id } = req.query;
    if (!period_id) { res.status(400).json({ error: "period_id required" }); return; }

    const bf = branchFilterRaw(req, "sp", 2, "branch_id");
    const prefs = await pool.query(
      `SELECT sp.staff_id, u.full_name AS staff_name, sp.preference_type, sp.preference_date, sp.preferred_shift_id, sm.shift_name AS preferred_shift,
        CASE WHEN ra.shift_id = sp.preferred_shift_id THEN TRUE ELSE FALSE END AS fulfilled
       FROM staff_preferences sp
       LEFT JOIN auth_users u ON sp.staff_id = u.id
       LEFT JOIN shift_master sm ON sp.preferred_shift_id = sm.id
       LEFT JOIN roster_assignments ra ON ra.staff_id = sp.staff_id AND ra.assignment_date = sp.preference_date AND ra.period_id = $1
       WHERE sp.period_id = $1 AND ${bf.clause} ORDER BY u.full_name, sp.preference_date`,
      [period_id, ...bf.params]
    );

    const totalPrefs = prefs.rows.length;
    const fulfilled = (prefs.rows as any[]).filter(p => p.fulfilled).length;
    const fulfillmentRate = totalPrefs > 0 ? Math.round(fulfilled / totalPrefs * 100) : 0;

    const byStaff: Record<string, { name: string, total: number, fulfilled: number }> = {};
    for (const p of prefs.rows as any[]) {
      if (!byStaff[p.staff_id]) byStaff[p.staff_id] = { name: p.staff_name, total: 0, fulfilled: 0 };
      byStaff[p.staff_id].total++;
      if (p.fulfilled) byStaff[p.staff_id].fulfilled++;
    }

    res.json({
      period_id,
      summary: { totalPreferences: totalPrefs, fulfilled, fulfillmentRate },
      byStaff: Object.entries(byStaff).map(([id, v]) => ({ staff_id: id, ...v, rate: v.total > 0 ? Math.round(v.fulfilled / v.total * 100) : 0 })),
      details: prefs.rows,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/analytics/payroll-summary", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { period_from, period_to } = req.query;
    if (!period_from || !period_to) { res.status(400).json({ error: "period required" }); return; }

    const bf1 = branchFilterRaw(req, "pf", 3, "branch_id");
    const byDept = await pool.query(
      `SELECT srp.department_id, d.name AS department_name,
        COUNT(pf.id) AS staff_count,
        SUM(pf.night_allowance_total) AS night_allowance,
        SUM(pf.weekend_allowance_total) AS weekend_allowance,
        SUM(pf.holiday_allowance_total) AS holiday_allowance,
        SUM(pf.ot_amount_total) AS ot_amount,
        SUM(pf.oncall_standing_allowance_total + pf.oncall_callout_allowance_total) AS oncall_amount,
        SUM(pf.gross_deductions) AS deductions,
        SUM(pf.net_roster_component) AS net_total
       FROM payroll_attendance_feed pf
       JOIN staff_roster_profile srp ON pf.staff_id = srp.staff_id
       LEFT JOIN departments d ON srp.department_id = d.id
       WHERE pf.period_from = $1 AND pf.period_to = $2 AND ${bf1.clause}
       GROUP BY srp.department_id, d.name ORDER BY net_total DESC`,
      [period_from, period_to, ...bf1.params]
    );

    const bf2 = branchFilterRaw(req, "", 3, "branch_id");
    const overall = await pool.query(
      `SELECT SUM(night_allowance_total) AS night, SUM(weekend_allowance_total) AS weekend,
        SUM(holiday_allowance_total) AS holiday, SUM(ot_amount_total) AS ot,
        SUM(oncall_standing_allowance_total + oncall_callout_allowance_total) AS oncall,
        SUM(gross_deductions) AS deductions, SUM(net_roster_component) AS net
       FROM payroll_attendance_feed WHERE period_from = $1 AND period_to = $2 AND ${bf2.clause}`,
      [period_from, period_to, ...bf2.params]
    );

    res.json({ period: { from: period_from, to: period_to }, byDepartment: byDept.rows, overall: overall.rows[0] || {} });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
