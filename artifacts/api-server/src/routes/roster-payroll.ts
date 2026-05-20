import { Router, type Request, type Response } from "express";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";

const router = Router();

router.get("/roster/payroll-feed", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { period_from, period_to, status } = req.query;
    let query = `SELECT pf.*, u.full_name AS staff_name FROM payroll_attendance_feed pf LEFT JOIN auth_users u ON pf.staff_id = u.id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    const bf = branchFilterRaw(req, "pf", idx, "branch_id");
    query += ` AND ${bf.clause}`;
    params.push(...bf.params);
    idx = bf.nextParam;
    if (period_from) { query += ` AND pf.period_from = $${idx}`; params.push(period_from); idx++; }
    if (period_to) { query += ` AND pf.period_to = $${idx}`; params.push(period_to); idx++; }
    if (status) { query += ` AND pf.status = $${idx}`; params.push(status); idx++; }
    query += ` ORDER BY u.full_name`;
    const result = await pool.query(query, params);

    let totalCost = 0;
    for (const r of result.rows as any[]) {
      totalCost += parseFloat(r.net_roster_component || '0');
    }

    res.json({ feeds: result.rows, total: result.rows.length, totalCost });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/payroll-feed/generate", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const { period_from, period_to, branch_id } = req.body;
    if (!period_from || !period_to) { res.status(400).json({ error: "period_from and period_to required" }); return; }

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

    const config = await pool.query(`SELECT * FROM roster_config WHERE branch_id = $1 LIMIT 1`, [branchId]);
    const cfg = (config.rows[0] as any) || {};
    const nightAllowance = parseFloat(cfg.night_shift_allowance || '500');
    const weekendAllowance = parseFloat(cfg.weekend_allowance || '300');
    const holidayAllowance = parseFloat(cfg.holiday_allowance || '1000');
    const otRatePerHour = parseFloat(cfg.ot_rate_per_hour || '200');
    const oncallDayRate = parseFloat(cfg.oncall_allowance_per_day || '500');
    const oncallCalloutRate = parseFloat(cfg.oncall_callout_fee || '1000');
    const lateDeductionPerInstance = parseFloat(cfg.late_deduction || '100');
    const absentDeductionPerDay = parseFloat(cfg.absent_deduction || '500');

    // Only include staff in the chosen branch
    const staffList = await pool.query(
      `SELECT DISTINCT staff_id FROM staff_roster_profile WHERE is_active = TRUE AND branch_id = $1`,
      [branchId]
    );
    const generated: any[] = [];

    for (const s of staffList.rows as any[]) {
      const staffId = s.staff_id;

      const existing = await pool.query(
        `SELECT id FROM payroll_attendance_feed WHERE staff_id = $1 AND period_from = $2 AND period_to = $3`,
        [staffId, period_from, period_to]
      );
      if (existing.rows.length) {
        await pool.query(`DELETE FROM payroll_attendance_feed WHERE id = $1`, [existing.rows[0].id]);
      }

      const assignments = await pool.query(
        `SELECT ra.*, sm.is_night_shift, sm.shift_duration_hours FROM roster_assignments ra LEFT JOIN shift_master sm ON ra.shift_id = sm.id WHERE ra.staff_id = $1 AND ra.assignment_date BETWEEN $2 AND $3`,
        [staffId, period_from, period_to]
      );

      const attendance = await pool.query(
        `SELECT * FROM attendance_records WHERE staff_id = $1 AND attendance_date BETWEEN $2 AND $3`,
        [staffId, period_from, period_to]
      );

      let totalScheduled = 0, totalPresent = 0, totalAbsent = 0, totalHoursWorked = 0;
      let nightShifts = 0, weekendShifts = 0, holidayShifts = 0;
      let otHoursTotal = 0, lateCount = 0;

      for (const a of assignments.rows as any[]) {
        const isWorking = a.assignment_type !== 'off' && a.assignment_type !== 'leave' && a.assignment_type !== 'comp_off';
        if (isWorking) {
          totalScheduled++;
          if (a.is_night_shift) nightShifts++;
          const d = new Date(a.assignment_date);
          if (d.getDay() === 0 || d.getDay() === 6) weekendShifts++;
        }
        if (a.assignment_type === 'holiday') holidayShifts++;
      }

      for (const att of attendance.rows as any[]) {
        if (att.attendance_status === 'present' || att.attendance_status === 'late' || att.attendance_status === 'left_early') {
          totalPresent++;
          totalHoursWorked += parseFloat(att.actual_hours_worked || '0');
          otHoursTotal += parseFloat(att.ot_hours || '0');
        } else if (att.attendance_status === 'absent') {
          totalAbsent++;
        }
        if (att.attendance_status === 'late') lateCount++;
      }

      const oncallRosters = await pool.query(
        `SELECT COUNT(*) AS cnt FROM oncall_rosters WHERE staff_id = $1 AND roster_date BETWEEN $2 AND $3`,
        [staffId, period_from, period_to]
      );
      const oncallDays = parseInt(oncallRosters.rows[0]?.cnt || '0');

      const callouts = await pool.query(
        `SELECT COUNT(*) AS cnt FROM oncall_callouts WHERE oncall_roster_id IN (SELECT id FROM oncall_rosters WHERE staff_id = $1 AND roster_date BETWEEN $2 AND $3)`,
        [staffId, period_from, period_to]
      );
      const calloutCount = parseInt(callouts.rows[0]?.cnt || '0');

      const nightAllowanceTotal = nightShifts * nightAllowance;
      const weekendAllowanceTotal = weekendShifts * weekendAllowance;
      const holidayAllowanceTotal = holidayShifts * holidayAllowance;
      const otAmount = Math.round(otHoursTotal * otRatePerHour * 100) / 100;
      const oncallStandingTotal = oncallDays * oncallDayRate;
      const oncallCalloutTotal = calloutCount * oncallCalloutRate;
      const lateDeduction = lateCount * lateDeductionPerInstance;
      const absentDeduction = totalAbsent * absentDeductionPerDay;

      const compOffEarned = await pool.query(
        `SELECT COUNT(*) AS cnt FROM comp_off_requests WHERE staff_id = $1 AND status = 'approved' AND created_at BETWEEN $2 AND $3`,
        [staffId, period_from, period_to + ' 23:59:59']
      );
      const compOffConsumed = await pool.query(
        `SELECT COUNT(*) AS cnt FROM comp_off_requests WHERE staff_id = $1 AND status = 'approved' AND comp_off_date BETWEEN $2 AND $3`,
        [staffId, period_from, period_to]
      );
      const profile = await pool.query(`SELECT comp_off_balance FROM staff_roster_profile WHERE staff_id = $1`, [staffId]);

      const grossEarnings = nightAllowanceTotal + weekendAllowanceTotal + holidayAllowanceTotal + otAmount + oncallStandingTotal + oncallCalloutTotal;
      const grossDeductions = lateDeduction + absentDeduction;
      const netComponent = Math.round((grossEarnings - grossDeductions) * 100) / 100;

      const result = await pool.query(
        `INSERT INTO payroll_attendance_feed (org_id, branch_id, staff_id, period_from, period_to, total_scheduled_shifts, total_present_shifts, total_absent_days, total_hours_worked, night_shifts_count, night_allowance_total, weekend_shifts_count, weekend_allowance_total, holiday_shifts_count, holiday_allowance_total, ot_hours_total, ot_amount_total, oncall_days_count, oncall_standing_allowance_total, oncall_callout_count, oncall_callout_allowance_total, late_deduction_amount, absent_deduction_amount, comp_off_earned, comp_off_consumed, comp_off_balance, gross_additional_earnings, gross_deductions, net_roster_component) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29) RETURNING id`,
        [1, branchId, staffId, period_from, period_to, totalScheduled, totalPresent, totalAbsent, totalHoursWorked, nightShifts, nightAllowanceTotal, weekendShifts, weekendAllowanceTotal, holidayShifts, holidayAllowanceTotal, otHoursTotal, otAmount, oncallDays, oncallStandingTotal, calloutCount, oncallCalloutTotal, lateDeduction, absentDeduction, parseInt(compOffEarned.rows[0]?.cnt || '0'), parseInt(compOffConsumed.rows[0]?.cnt || '0'), parseFloat((profile.rows[0] as any)?.comp_off_balance || '0'), grossEarnings, grossDeductions, netComponent]
      );
      generated.push({ staffId, id: result.rows[0].id, netComponent });
    }

    res.json({ generated: generated.length, period: { from: period_from, to: period_to }, feeds: generated });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/payroll-feed/:id/finalize", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const existing = await pool.query(`SELECT branch_id FROM payroll_attendance_feed WHERE id = $1`, [req.params.id]);
    if (!existing.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id ?? null, { allowNull: true })) return;

    await pool.query(`UPDATE payroll_attendance_feed SET status = 'finalized' WHERE id = $1`, [req.params.id]);
    const updated = await pool.query(`SELECT * FROM payroll_attendance_feed WHERE id = $1`, [req.params.id]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/payroll-feed/finalize-all", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const { period_from, period_to } = req.body;
    const bf = branchFilterRaw(req, "", 3, "branch_id");
    await pool.query(
      `UPDATE payroll_attendance_feed SET status = 'finalized' WHERE period_from = $1 AND period_to = $2 AND status = 'draft' AND ${bf.clause}`,
      [period_from, period_to, ...bf.params]
    );
    const bf2 = branchFilterRaw(req, "", 3, "branch_id");
    const result = await pool.query(
      `SELECT COUNT(*) AS cnt FROM payroll_attendance_feed WHERE period_from = $1 AND period_to = $2 AND status = 'finalized' AND ${bf2.clause}`,
      [period_from, period_to, ...bf2.params]
    );
    res.json({ finalized: parseInt(result.rows[0]?.cnt || '0') });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/payroll-feed/send", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const { period_from, period_to } = req.body;
    const refNum = `PAY-${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${Date.now().toString(36).toUpperCase()}`;
    const bf = branchFilterRaw(req, "", 4, "branch_id");
    await pool.query(
      `UPDATE payroll_attendance_feed SET status = 'sent', sent_to_payroll = TRUE, sent_at = NOW(), payroll_reference_number = $1 WHERE period_from = $2 AND period_to = $3 AND status = 'finalized' AND ${bf.clause}`,
      [refNum, period_from, period_to, ...bf.params]
    );
    const bf2 = branchFilterRaw(req, "", 3, "branch_id");
    const result = await pool.query(
      `SELECT COUNT(*) AS cnt FROM payroll_attendance_feed WHERE period_from = $1 AND period_to = $2 AND status = 'sent' AND ${bf2.clause}`,
      [period_from, period_to, ...bf2.params]
    );
    res.json({ sent: parseInt(result.rows[0]?.cnt || '0'), referenceNumber: refNum });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/payroll-feed/summary", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { period_from, period_to } = req.query;
    if (!period_from || !period_to) { res.status(400).json({ error: "period required" }); return; }

    const bf1 = branchFilterRaw(req, "", 3, "branch_id");
    const totals = await pool.query(
      `SELECT COUNT(*) AS staff_count, SUM(total_hours_worked) AS total_hours, SUM(ot_hours_total) AS total_ot, SUM(gross_additional_earnings) AS total_earnings, SUM(gross_deductions) AS total_deductions, SUM(net_roster_component) AS net_total FROM payroll_attendance_feed WHERE period_from = $1 AND period_to = $2 AND ${bf1.clause}`,
      [period_from, period_to, ...bf1.params]
    );

    const bf2 = branchFilterRaw(req, "pf", 3, "branch_id");
    const exceptions = await pool.query(
      `SELECT pf.*, u.full_name AS staff_name FROM payroll_attendance_feed pf LEFT JOIN auth_users u ON pf.staff_id = u.id WHERE pf.period_from = $1 AND pf.period_to = $2 AND (pf.ot_hours_total > 20 OR pf.total_absent_days > 3) AND ${bf2.clause} ORDER BY pf.ot_hours_total DESC`,
      [period_from, period_to, ...bf2.params]
    );

    const bf3 = branchFilterRaw(req, "cv", 3, "branch_id");
    const hasViolations = await pool.query(
      `SELECT DISTINCT cv.staff_id, u.full_name AS staff_name, COUNT(*) AS violation_count FROM compliance_violations cv LEFT JOIN auth_users u ON cv.staff_id = u.id WHERE cv.violation_date BETWEEN $1 AND $2 AND cv.status = 'open' AND ${bf3.clause} GROUP BY cv.staff_id, u.full_name`,
      [period_from, period_to, ...bf3.params]
    );

    res.json({
      totals: totals.rows[0],
      exceptions: exceptions.rows,
      staffWithViolations: hasViolations.rows,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/payroll-feed/export", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { period_from, period_to } = req.query;
    if (!period_from || !period_to) { res.status(400).json({ error: "period required" }); return; }

    const bf = branchFilterRaw(req, "pf", 3, "branch_id");
    const result = await pool.query(
      `SELECT pf.*, u.full_name AS staff_name, u.username AS employee_code FROM payroll_attendance_feed pf LEFT JOIN auth_users u ON pf.staff_id = u.id WHERE pf.period_from = $1 AND pf.period_to = $2 AND ${bf.clause} ORDER BY u.full_name`,
      [period_from, period_to, ...bf.params]
    );

    const headers = ['Employee Code', 'Staff Name', 'Period From', 'Period To', 'Scheduled Shifts', 'Present Shifts', 'Absent Days', 'Hours Worked', 'Night Shifts', 'Night Allowance', 'Weekend Shifts', 'Weekend Allowance', 'Holiday Shifts', 'Holiday Allowance', 'OT Hours', 'OT Amount', 'On-Call Days', 'On-Call Allowance', 'Callouts', 'Callout Allowance', 'Late Deduction', 'Absent Deduction', 'Gross Earnings', 'Gross Deductions', 'Net Component', 'Status'];
    const rows = (result.rows as any[]).map(r => [
      r.employee_code, r.staff_name, r.period_from, r.period_to, r.total_scheduled_shifts, r.total_present_shifts, r.total_absent_days, r.total_hours_worked, r.night_shifts_count, r.night_allowance_total, r.weekend_shifts_count, r.weekend_allowance_total, r.holiday_shifts_count, r.holiday_allowance_total, r.ot_hours_total, r.ot_amount_total, r.oncall_days_count, r.oncall_standing_allowance_total, r.oncall_callout_count, r.oncall_callout_allowance_total, r.late_deduction_amount, r.absent_deduction_amount, r.gross_additional_earnings, r.gross_deductions, r.net_roster_component, r.status
    ]);

    // Prepend a UTF-8 BOM (\uFEFF) so Microsoft Excel on Windows auto-detects
    // UTF-8 instead of CP-1252 and renders non-Latin staff names correctly.
    const csv = "\uFEFF" + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=payroll_feed_${period_from}_${period_to}.csv`);
    res.send(csv);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
