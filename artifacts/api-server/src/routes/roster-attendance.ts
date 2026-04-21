import { Router, type Request, type Response } from "express";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, appendBranchScope } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed, branchScopeRawClause } from "../lib/branch-scope";

const router = Router();

router.get("/roster/attendance", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { date, department_id, status } = req.query;
    const targetDate = date || new Date().toISOString().split('T')[0];
    let query = `SELECT ar.*, u.full_name AS staff_name, sm.shift_name, sm.shift_code, sm.start_time, sm.end_time
      FROM attendance_records ar
      LEFT JOIN auth_users u ON ar.staff_id = u.id
      LEFT JOIN shift_master sm ON ar.scheduled_shift_id = sm.id
      WHERE ar.attendance_date = $1`;
    const params: any[] = [targetDate];
    let idx = 2;
    const bf = branchFilterRaw(req, "ar", idx, "branch_id");
    query += ` AND ${bf.clause}`;
    params.push(...bf.params);
    idx = bf.nextParam;
    if (department_id) { query += ` AND ar.staff_id IN (SELECT staff_id FROM staff_roster_profile WHERE department_id = $${idx})`; params.push(department_id); idx++; }
    if (status) { query += ` AND ar.attendance_status = $${idx}`; params.push(status); idx++; }
    query += ` ORDER BY u.full_name`;
    const result = await pool.query(query, params);
    res.json({ records: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/attendance/dashboard", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const bf = branchFilterRaw(req, "", 2, "branch_id");
    const bfA = branchFilterRaw(req, "ar", 2, "branch_id");
    const bClause = ` AND ${bf.clause}`;
    const bClauseA = ` AND ${bfA.clause}`;
    const bParams = bf.params;

    const present = await pool.query(`SELECT COUNT(*) AS cnt FROM attendance_records WHERE attendance_date = $1 AND attendance_status = 'present'${bClause}`, [today, ...bParams]);
    const absent = await pool.query(`SELECT COUNT(*) AS cnt FROM attendance_records WHERE attendance_date = $1 AND attendance_status = 'absent'${bClause}`, [today, ...bParams]);
    const late = await pool.query(`SELECT COUNT(*) AS cnt FROM attendance_records WHERE attendance_date = $1 AND attendance_status = 'late'${bClause}`, [today, ...bParams]);
    const onLeave = await pool.query(`SELECT COUNT(*) AS cnt FROM attendance_records WHERE attendance_date = $1 AND attendance_status = 'on_leave'${bClause}`, [today, ...bParams]);
    const ot = await pool.query(`SELECT COUNT(*) AS cnt FROM attendance_records WHERE attendance_date = $1 AND ot_hours > 0${bClause}`, [today, ...bParams]);
    const scheduled = await pool.query(`SELECT COUNT(*) AS cnt FROM roster_assignments WHERE assignment_date = $1${bClause}`, [today, ...bParams]);

    const lateList = await pool.query(`SELECT ar.*, u.full_name AS staff_name FROM attendance_records ar LEFT JOIN auth_users u ON ar.staff_id = u.id WHERE ar.attendance_date = $1 AND ar.attendance_status = 'late'${bClauseA} ORDER BY ar.late_by_mins DESC LIMIT 20`, [today, ...bParams]);
    const absentList = await pool.query(`SELECT ar.*, u.full_name AS staff_name, arq.status AS replacement_status FROM attendance_records ar LEFT JOIN auth_users u ON ar.staff_id = u.id LEFT JOIN absence_replacement_requests arq ON arq.absent_staff_id = ar.staff_id AND arq.absent_date = ar.attendance_date WHERE ar.attendance_date = $1 AND ar.attendance_status = 'absent'${bClauseA} LIMIT 20`, [today, ...bParams]);
    const otList = await pool.query(`SELECT ar.*, u.full_name AS staff_name FROM attendance_records ar LEFT JOIN auth_users u ON ar.staff_id = u.id WHERE ar.attendance_date = $1 AND ar.ot_hours > 0${bClauseA} ORDER BY ar.ot_hours DESC LIMIT 20`, [today, ...bParams]);

    res.json({
      date: today,
      summary: {
        scheduled: parseInt(scheduled.rows[0]?.cnt || '0'),
        present: parseInt(present.rows[0]?.cnt || '0'),
        absent: parseInt(absent.rows[0]?.cnt || '0'),
        late: parseInt(late.rows[0]?.cnt || '0'),
        onLeave: parseInt(onLeave.rows[0]?.cnt || '0'),
        onOT: parseInt(ot.rows[0]?.cnt || '0'),
      },
      lateList: lateList.rows,
      absentList: absentList.rows,
      otList: otList.rows,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/attendance/biometric-punch", requireAuth, async (req: Request, res: Response) => {
  try {
    const { device_id, biometric_user_id, punch_time, punch_type } = req.body;
    if (!device_id || !biometric_user_id || !punch_time || !punch_type) {
      res.status(400).json({ error: "Missing required fields" }); return;
    }

    const rawLog = await pool.query(
      `INSERT INTO biometric_raw_logs (device_id, biometric_user_id, punch_time, punch_type, device_location) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [device_id, biometric_user_id, punch_time, punch_type, req.body.device_location ?? null]
    );

    const staffLookup = await pool.query(`SELECT id FROM auth_users WHERE id::text = $1 OR username = $1 LIMIT 1`, [biometric_user_id]);
    if (!staffLookup.rows.length) {
      res.json({ raw_log: rawLog.rows[0], matched: false, message: "Staff not found for biometric ID" }); return;
    }
    const staffId = staffLookup.rows[0].id;
    const profileLookup = await pool.query(`SELECT branch_id FROM staff_roster_profile WHERE staff_id = $1 LIMIT 1`, [staffId]);
    const staffBranchId: number | null = profileLookup.rows[0]?.branch_id ?? null;
    if (!assertBranchAllowed(req, res, staffBranchId, { allowNull: true })) return;
    await pool.query(`UPDATE biometric_raw_logs SET staff_id = $1 WHERE id = $2`, [staffId, rawLog.rows[0].id]);

    const punchDate = new Date(punch_time).toISOString().split('T')[0];
    const assignment = await pool.query(
      `SELECT ra.*, sm.start_time, sm.end_time, sm.shift_duration_hours FROM roster_assignments ra LEFT JOIN shift_master sm ON ra.shift_id = sm.id WHERE ra.staff_id = $1 AND ra.assignment_date = $2 LIMIT 1`,
      [staffId, punchDate]
    );

    const config = await pool.query(`SELECT * FROM roster_config LIMIT 1`);
    const gracePeriod = (config.rows[0] as any)?.grace_period_minutes || 15;

    if (punch_type === 'in') {
      const existing = await pool.query(`SELECT id FROM attendance_records WHERE staff_id = $1 AND attendance_date = $2`, [staffId, punchDate]);
      const ra = assignment.rows[0] as any;
      const scheduledCheckin = ra?.start_time || null;
      let lateByMins = 0;
      let status = 'present';
      if (scheduledCheckin) {
        const pTime = new Date(punch_time);
        const schedDate = new Date(punchDate + 'T' + scheduledCheckin);
        const diffMins = Math.round((pTime.getTime() - schedDate.getTime()) / 60000);
        if (diffMins > gracePeriod) { lateByMins = diffMins; status = 'late'; }
      }

      if (existing.rows.length) {
        await pool.query(
          `UPDATE attendance_records SET actual_checkin_time = $1, checkin_method = 'biometric', biometric_device_id = $2, late_by_mins = $3, attendance_status = $4, scheduled_shift_id = $5, scheduled_checkin = $6, roster_assignment_id = $7, updated_at = NOW() WHERE id = $8`,
          [punch_time, device_id, lateByMins, status, ra?.shift_id ?? null, scheduledCheckin, ra?.id ?? null, existing.rows[0].id]
        );
      } else {
        await pool.query(
          `INSERT INTO attendance_records (staff_id, attendance_date, actual_checkin_time, checkin_method, biometric_device_id, late_by_mins, attendance_status, scheduled_shift_id, scheduled_checkin, scheduled_checkout, roster_assignment_id, branch_id) VALUES ($1, $2, $3, 'biometric', $4, $5, $6, $7, $8, $9, $10, $11)`,
          [staffId, punchDate, punch_time, device_id, lateByMins, status, ra?.shift_id ?? null, scheduledCheckin, ra?.end_time ?? null, ra?.id ?? null, ra?.branch_id ?? staffBranchId ?? null]
        );
      }
      await pool.query(`UPDATE biometric_raw_logs SET processed = TRUE, roster_assignment_id = $1 WHERE id = $2`, [ra?.id ?? null, rawLog.rows[0].id]);
      res.json({ matched: true, action: 'checkin', status, lateByMins });
    } else if (punch_type === 'out') {
      const record = await pool.query(`SELECT * FROM attendance_records WHERE staff_id = $1 AND attendance_date = $2`, [staffId, punchDate]);
      if (!record.rows.length) {
        res.json({ matched: true, action: 'checkout_no_checkin', message: "No check-in record found" }); return;
      }
      const rec = record.rows[0] as any;
      const checkinTime = rec.actual_checkin_time ? new Date(rec.actual_checkin_time) : null;
      const checkoutTime = new Date(punch_time);
      const hoursWorked = checkinTime ? Math.round((checkoutTime.getTime() - checkinTime.getTime()) / 3600000 * 100) / 100 : null;
      const ra = assignment.rows[0] as any;
      const scheduledHours = ra?.shift_duration_hours || 8;
      const otHours = hoursWorked && hoursWorked > scheduledHours ? Math.round((hoursWorked - scheduledHours) * 100) / 100 : 0;
      let leftEarlyMins = 0;
      let finalStatus = rec.attendance_status;
      if (ra?.end_time) {
        const schedEnd = new Date(punchDate + 'T' + ra.end_time);
        const diff = Math.round((schedEnd.getTime() - checkoutTime.getTime()) / 60000);
        if (diff > gracePeriod) { leftEarlyMins = diff; finalStatus = 'left_early'; }
      }
      if (hoursWorked && hoursWorked < 4) finalStatus = 'half_day';

      await pool.query(
        `UPDATE attendance_records SET actual_checkout_time = $1, checkout_method = 'biometric', actual_hours_worked = $2, ot_hours = $3, left_early_by_mins = $4, attendance_status = $5, updated_at = NOW() WHERE id = $6`,
        [punch_time, hoursWorked, otHours, leftEarlyMins, finalStatus === 'late' ? 'late' : finalStatus, rec.id]
      );
      await pool.query(`UPDATE biometric_raw_logs SET processed = TRUE WHERE id = $1`, [rawLog.rows[0].id]);
      res.json({ matched: true, action: 'checkout', hoursWorked, otHours, status: finalStatus });
    } else {
      await pool.query(`UPDATE biometric_raw_logs SET processed = TRUE, staff_id = $1 WHERE id = $2`, [staffId, rawLog.rows[0].id]);
      res.json({ matched: true, action: punch_type, message: "Break punch recorded" });
    }
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/attendance/app-checkin", requireAuth, async (req: Request, res: Response) => {
  try {
    const staffId = req.user?.userId;
    const { lat, lng, timestamp } = req.body;
    const punchDate = new Date(timestamp || Date.now()).toISOString().split('T')[0];

    const assignment = await pool.query(
      `SELECT ra.*, sm.start_time, sm.end_time, sm.shift_duration_hours FROM roster_assignments ra LEFT JOIN shift_master sm ON ra.shift_id = sm.id WHERE ra.staff_id = $1 AND ra.assignment_date = $2 LIMIT 1`,
      [staffId, punchDate]
    );
    const ra = assignment.rows[0] as any;
    const profileLookup = await pool.query(`SELECT branch_id FROM staff_roster_profile WHERE staff_id = $1 LIMIT 1`, [staffId]);
    const staffBranchId: number | null = ra?.branch_id ?? profileLookup.rows[0]?.branch_id ?? null;
    if (!assertBranchAllowed(req, res, staffBranchId, { allowNull: true })) return;
    const config = await pool.query(`SELECT * FROM roster_config LIMIT 1`);
    const gracePeriod = (config.rows[0] as any)?.grace_period_minutes || 15;

    const punchTime = timestamp ? new Date(timestamp) : new Date();
    let lateByMins = 0;
    let status = 'present';
    if (ra?.start_time) {
      const schedDate = new Date(punchDate + 'T' + ra.start_time);
      const diffMins = Math.round((punchTime.getTime() - schedDate.getTime()) / 60000);
      if (diffMins > gracePeriod) { lateByMins = diffMins; status = 'late'; }
    }

    const existing = await pool.query(`SELECT id FROM attendance_records WHERE staff_id = $1 AND attendance_date = $2`, [staffId, punchDate]);
    if (existing.rows.length) {
      await pool.query(
        `UPDATE attendance_records SET actual_checkin_time = $1, checkin_method = 'app', gps_checkin_lat = $2, gps_checkin_lng = $3, late_by_mins = $4, attendance_status = $5, updated_at = NOW() WHERE id = $6`,
        [punchTime, lat ?? null, lng ?? null, lateByMins, status, existing.rows[0].id]
      );
    } else {
      await pool.query(
        `INSERT INTO attendance_records (staff_id, attendance_date, actual_checkin_time, checkin_method, gps_checkin_lat, gps_checkin_lng, late_by_mins, attendance_status, scheduled_shift_id, scheduled_checkin, scheduled_checkout, roster_assignment_id, branch_id) VALUES ($1, $2, $3, 'app', $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [staffId, punchDate, punchTime, lat ?? null, lng ?? null, lateByMins, status, ra?.shift_id ?? null, ra?.start_time ?? null, ra?.end_time ?? null, ra?.id ?? null, staffBranchId]
      );
    }
    res.json({ success: true, status, lateByMins });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/attendance/app-checkout", requireAuth, async (req: Request, res: Response) => {
  try {
    const staffId = req.user?.userId;
    const { lat, lng, timestamp } = req.body;
    const punchDate = new Date(timestamp || Date.now()).toISOString().split('T')[0];

    const record = await pool.query(`SELECT * FROM attendance_records WHERE staff_id = $1 AND attendance_date = $2`, [staffId, punchDate]);
    if (!record.rows.length) { res.status(404).json({ error: "No check-in found for today" }); return; }
    const rec = record.rows[0] as any;
    if (!assertBranchAllowed(req, res, rec.branch_id ?? null, { allowNull: true })) return;
    const checkoutTime = timestamp ? new Date(timestamp) : new Date();
    const checkinTime = rec.actual_checkin_time ? new Date(rec.actual_checkin_time) : null;
    const hoursWorked = checkinTime ? Math.round((checkoutTime.getTime() - checkinTime.getTime()) / 3600000 * 100) / 100 : null;

    const assignment = await pool.query(
      `SELECT sm.shift_duration_hours, sm.end_time FROM roster_assignments ra LEFT JOIN shift_master sm ON ra.shift_id = sm.id WHERE ra.staff_id = $1 AND ra.assignment_date = $2 LIMIT 1`,
      [staffId, punchDate]
    );
    const ra = assignment.rows[0] as any;
    const scheduledHours = ra?.shift_duration_hours || 8;
    const otHours = hoursWorked && hoursWorked > scheduledHours ? Math.round((hoursWorked - scheduledHours) * 100) / 100 : 0;
    const config = await pool.query(`SELECT * FROM roster_config LIMIT 1`);
    const gracePeriod = (config.rows[0] as any)?.grace_period_minutes || 15;
    let leftEarlyMins = 0;
    if (ra?.end_time) {
      const schedEnd = new Date(punchDate + 'T' + ra.end_time);
      const diff = Math.round((schedEnd.getTime() - checkoutTime.getTime()) / 60000);
      if (diff > gracePeriod) leftEarlyMins = diff;
    }

    let finalStatus = rec.attendance_status;
    if (leftEarlyMins > 0 && finalStatus !== 'late') finalStatus = 'left_early';
    if (hoursWorked && hoursWorked < 4) finalStatus = 'half_day';

    await pool.query(
      `UPDATE attendance_records SET actual_checkout_time = $1, checkout_method = 'app', actual_hours_worked = $2, ot_hours = $3, left_early_by_mins = $4, attendance_status = $5, updated_at = NOW() WHERE id = $6`,
      [checkoutTime, hoursWorked, otHours, leftEarlyMins, finalStatus, rec.id]
    );
    res.json({ success: true, hoursWorked, otHours, leftEarlyMins, status: finalStatus });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/attendance/manual", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.staff_id || !b.attendance_date) { res.status(400).json({ error: "staff_id and attendance_date required" }); return; }
    if (!b.reason) { res.status(400).json({ error: "Reason mandatory for manual entry" }); return; }

    const assignment = await pool.query(
      `SELECT ra.*, sm.start_time, sm.end_time FROM roster_assignments ra LEFT JOIN shift_master sm ON ra.shift_id = sm.id WHERE ra.staff_id = $1 AND ra.assignment_date = $2 LIMIT 1`,
      [b.staff_id, b.attendance_date]
    );
    const ra = assignment.rows[0] as any;
    const profileLookup = await pool.query(`SELECT branch_id FROM staff_roster_profile WHERE staff_id = $1 LIMIT 1`, [b.staff_id]);
    const scope = resolveRequestBranchScope(req);
    let targetBranchId: number | null = (b.branch_id != null ? Number(b.branch_id) : null) ?? ra?.branch_id ?? profileLookup.rows[0]?.branch_id ?? null;
    if (targetBranchId == null && Array.isArray(scope) && scope.length > 0) targetBranchId = scope[0];
    if (!assertBranchAllowed(req, res, targetBranchId, { allowNull: false })) return;

    const existing = await pool.query(`SELECT id, branch_id FROM attendance_records WHERE staff_id = $1 AND attendance_date = $2`, [b.staff_id, b.attendance_date]);
    if (existing.rows.length) {
      const existingBranch = (existing.rows[0] as any).branch_id ?? null;
      if (!assertBranchAllowed(req, res, existingBranch, { allowNull: true })) return;
      await pool.query(
        `UPDATE attendance_records SET attendance_status = $1, actual_checkin_time = $2, actual_checkout_time = $3, checkin_method = 'manual', checkout_method = 'manual', actual_hours_worked = $4, absent_reason = $5, branch_id = COALESCE(branch_id, $6), updated_at = NOW() WHERE id = $7`,
        [b.status || 'present', b.checkin_time ?? null, b.checkout_time ?? null, b.hours_worked ?? null, b.reason, targetBranchId, existing.rows[0].id]
      );
      res.json({ updated: true, id: existing.rows[0].id });
    } else {
      const result = await pool.query(
        `INSERT INTO attendance_records (staff_id, attendance_date, attendance_status, actual_checkin_time, actual_checkout_time, checkin_method, checkout_method, actual_hours_worked, absent_reason, scheduled_shift_id, scheduled_checkin, scheduled_checkout, roster_assignment_id, branch_id) VALUES ($1, $2, $3, $4, $5, 'manual', 'manual', $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [b.staff_id, b.attendance_date, b.status || 'present', b.checkin_time ?? null, b.checkout_time ?? null, b.hours_worked ?? null, b.reason, ra?.shift_id ?? null, ra?.start_time ?? null, ra?.end_time ?? null, ra?.id ?? null, targetBranchId]
      );
      res.json({ created: true, id: result.rows[0].id });
    }
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/attendance/:id/regularize", requireAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const staffId = req.user?.userId;
    const { reason, corrected_checkin, corrected_checkout } = req.body;
    if (!reason) { res.status(400).json({ error: "Reason required" }); return; }

    const record = await pool.query(`SELECT * FROM attendance_records WHERE id = $1`, [id]);
    if (!record.rows.length) { res.status(404).json({ error: "Record not found" }); return; }
    const rec = record.rows[0] as any;
    if (rec.staff_id !== staffId) { res.status(403).json({ error: "Can only regularize own records" }); return; }
    if (!assertBranchAllowed(req, res, rec.branch_id ?? null, { allowNull: true })) return;

    await pool.query(
      `UPDATE attendance_records SET regularization_requested = TRUE, regularization_reason = $1, updated_at = NOW() WHERE id = $2`,
      [reason, id]
    );
    res.json({ success: true });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/attendance/:id/regularize-approve", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { action, corrected_checkin, corrected_checkout } = req.body;

    const record = await pool.query(`SELECT * FROM attendance_records WHERE id = $1 AND regularization_requested = TRUE`, [id]);
    if (!record.rows.length) { res.status(404).json({ error: "No regularization request found" }); return; }
    if (!assertBranchAllowed(req, res, (record.rows[0] as any).branch_id ?? null, { allowNull: true })) return;

    if (action === 'approve') {
      const updates: string[] = ['regularization_approved_by = $1', 'regularization_approved_at = NOW()', 'updated_at = NOW()'];
      const params: any[] = [req.user?.userId];
      let idx = 2;
      if (corrected_checkin) { updates.push(`actual_checkin_time = $${idx}`); params.push(corrected_checkin); idx++; }
      if (corrected_checkout) {
        updates.push(`actual_checkout_time = $${idx}`); params.push(corrected_checkout); idx++;
        if (corrected_checkin) {
          const hours = Math.round((new Date(corrected_checkout).getTime() - new Date(corrected_checkin).getTime()) / 3600000 * 100) / 100;
          updates.push(`actual_hours_worked = $${idx}`); params.push(hours); idx++;
        }
      }
      updates.push(`attendance_status = $${idx}`); params.push('present'); idx++;
      params.push(id);
      await pool.query(`UPDATE attendance_records SET ${updates.join(', ')} WHERE id = $${idx}`, params);
    } else {
      await pool.query(`UPDATE attendance_records SET regularization_requested = FALSE, regularization_reason = NULL, updated_at = NOW() WHERE id = $1`, [id]);
    }
    const updated = await pool.query(`SELECT * FROM attendance_records WHERE id = $1`, [id]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/attendance/detect-absent", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const config = await pool.query(`SELECT * FROM roster_config LIMIT 1`);
    const alertAfterMins = (config.rows[0] as any)?.absent_alert_after_minutes || 30;

    const bf = branchFilterRaw(req, "ra", 2, "branch_id");
    const scheduled = await pool.query(
      `SELECT ra.*, sm.start_time, sm.shift_name, u.full_name AS staff_name, srp.department_id
       FROM roster_assignments ra
       LEFT JOIN shift_master sm ON ra.shift_id = sm.id
       LEFT JOIN auth_users u ON ra.staff_id = u.id
       LEFT JOIN staff_roster_profile srp ON srp.staff_id = ra.staff_id
       WHERE ra.assignment_date = $1 AND ra.assignment_type NOT IN ('off','leave','comp_off','holiday') AND ${bf.clause}`,
      [today, ...bf.params]
    );

    const absentees: any[] = [];
    for (const s of scheduled.rows as any[]) {
      const hasCheckin = await pool.query(`SELECT id FROM attendance_records WHERE staff_id = $1 AND attendance_date = $2 AND actual_checkin_time IS NOT NULL`, [s.staff_id, today]);
      if (!hasCheckin.rows.length) {
        const existingAbsent = await pool.query(`SELECT id FROM attendance_records WHERE staff_id = $1 AND attendance_date = $2 AND attendance_status = 'absent'`, [s.staff_id, today]);
        if (!existingAbsent.rows.length) {
          await pool.query(
            `INSERT INTO attendance_records (staff_id, attendance_date, attendance_status, scheduled_shift_id, scheduled_checkin, roster_assignment_id, branch_id) VALUES ($1, $2, 'absent', $3, $4, $5, $6)`,
            [s.staff_id, today, s.shift_id, s.start_time, s.id, s.branch_id ?? null]
          );
        }

        const existingRepl = await pool.query(`SELECT id FROM absence_replacement_requests WHERE absent_staff_id = $1 AND absent_date = $2`, [s.staff_id, today]);
        if (!existingRepl.rows.length) {
          const candidates = await pool.query(
            `SELECT srp.staff_id, u.full_name FROM staff_roster_profile srp LEFT JOIN auth_users u ON srp.staff_id = u.id WHERE srp.department_id = $1 AND srp.staff_id != $2 AND srp.staff_id NOT IN (SELECT ra2.staff_id FROM roster_assignments ra2 WHERE ra2.assignment_date = $3 AND ra2.assignment_type NOT IN ('off','leave','comp_off','holiday')) LIMIT 5`,
            [s.department_id, s.staff_id, today]
          );
          const suggested = (candidates.rows as any[]).map(c => ({ staff_id: c.staff_id, name: c.full_name, availability: 'off_duty', response: 'pending' }));
          await pool.query(
            `INSERT INTO absence_replacement_requests (absent_staff_id, absent_date, shift_id, department_id, suggested_replacements, urgency) VALUES ($1, $2, $3, $4, $5, 'urgent')`,
            [s.staff_id, today, s.shift_id, s.department_id, JSON.stringify(suggested)]
          );
        }
        absentees.push({ staff_id: s.staff_id, staff_name: s.staff_name, shift: s.shift_name, start_time: s.start_time });
      }
    }
    res.json({ date: today, absentees, count: absentees.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/attendance/replacements", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { date } = req.query;
    const targetDate = date || new Date().toISOString().split('T')[0];
    const bf = branchFilterRaw(req, "arr", 2, "branch_id");
    const result = await pool.query(
      `SELECT arr.*, u.full_name AS absent_staff_name, sm.shift_name FROM absence_replacement_requests arr LEFT JOIN auth_users u ON arr.absent_staff_id = u.id LEFT JOIN shift_master sm ON arr.shift_id = sm.id WHERE arr.absent_date = $1 AND ${bf.clause} ORDER BY arr.created_at DESC`,
      [targetDate, ...bf.params]
    );
    res.json({ requests: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/attendance/replacements/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { replacement_staff_id, action } = req.body;
    const existingReq = await pool.query(`SELECT branch_id FROM absence_replacement_requests WHERE id = $1`, [id]);
    if (!existingReq.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existingReq.rows[0] as any).branch_id ?? null, { allowNull: true })) return;
    if (action === 'confirm' && replacement_staff_id) {
      const repl = await pool.query(`SELECT * FROM absence_replacement_requests WHERE id = $1`, [id]);
      if (!repl.rows.length) { res.status(404).json({ error: "Not found" }); return; }
      const r = repl.rows[0] as any;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO roster_assignments (org_id, branch_id, staff_id, department_id, assignment_date, shift_id, assignment_type, created_by) VALUES ($1, $2, $3, $4, $5, $6, 'extra_duty', $7)`,
          [r.org_id, r.branch_id, replacement_staff_id, r.department_id, r.absent_date, r.shift_id, req.user?.userId]
        );
        await client.query(
          `UPDATE absence_replacement_requests SET replacement_staff_id = $1, replacement_confirmed_at = NOW(), replacement_confirmed_by = $2, status = 'replacement_found' WHERE id = $3`,
          [replacement_staff_id, req.user?.userId, id]
        );
        await client.query(
          `UPDATE attendance_records SET replacement_arranged = TRUE, replacement_staff_id = $1 WHERE staff_id = $2 AND attendance_date = $3`,
          [replacement_staff_id, r.absent_staff_id, r.absent_date]
        );
        await client.query('COMMIT');
      } catch (txErr: any) { await client.query('ROLLBACK'); throw txErr; } finally { client.release(); }
    } else if (action === 'cancel') {
      await pool.query(`UPDATE absence_replacement_requests SET status = 'cancelled' WHERE id = $1`, [id]);
    } else if (action === 'no_replacement') {
      await pool.query(`UPDATE absence_replacement_requests SET status = 'no_replacement' WHERE id = $1`, [id]);
    }
    const updated = await pool.query(`SELECT * FROM absence_replacement_requests WHERE id = $1`, [id]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/attendance/staff-history/:staffId", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { staffId } = req.params;
    const { month, year } = req.query;
    const y = year || new Date().getFullYear();
    const m = month || (new Date().getMonth() + 1);
    const startDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const endDate = new Date(Number(y), Number(m), 0).toISOString().split('T')[0];

    const bf = branchFilterRaw(req, "", 4, "branch_id");
    const records = await pool.query(
      `SELECT * FROM attendance_records WHERE staff_id = $1 AND attendance_date BETWEEN $2 AND $3 AND ${bf.clause} ORDER BY attendance_date`,
      [staffId, startDate, endDate, ...bf.params]
    );

    const summary = { present: 0, absent: 0, late: 0, halfDay: 0, leftEarly: 0, onLeave: 0, holiday: 0, weeklyOff: 0, compOff: 0, totalHours: 0, otHours: 0 };
    for (const r of records.rows as any[]) {
      if (r.attendance_status === 'present') summary.present++;
      else if (r.attendance_status === 'absent') summary.absent++;
      else if (r.attendance_status === 'late') { summary.late++; summary.present++; }
      else if (r.attendance_status === 'half_day') summary.halfDay++;
      else if (r.attendance_status === 'left_early') { summary.leftEarly++; summary.present++; }
      else if (r.attendance_status === 'on_leave') summary.onLeave++;
      else if (r.attendance_status === 'holiday') summary.holiday++;
      else if (r.attendance_status === 'weekly_off') summary.weeklyOff++;
      else if (r.attendance_status === 'comp_off') summary.compOff++;
      summary.totalHours += parseFloat(r.actual_hours_worked || '0');
      summary.otHours += parseFloat(r.ot_hours || '0');
    }

    res.json({ staffId, month: m, year: y, records: records.rows, summary });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/attendance/biometric-status", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const branchClause = branchScopeRawClause(scope, "srp.branch_id");
    const devices = await pool.query(
      `SELECT brl.device_id, brl.device_location, MAX(brl.punch_time) AS last_punch, COUNT(*) FILTER (WHERE brl.processed = FALSE) AS unprocessed
       FROM biometric_raw_logs brl
       LEFT JOIN staff_roster_profile srp ON srp.staff_id = brl.staff_id
       WHERE (brl.staff_id IS NULL OR ${branchClause})
       GROUP BY brl.device_id, brl.device_location ORDER BY last_punch DESC`
    );
    res.json({ devices: devices.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/attendance/regularization-pending", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilterRaw(req, "ar", 1, "branch_id");
    const result = await pool.query(
      `SELECT ar.*, u.full_name AS staff_name FROM attendance_records ar LEFT JOIN auth_users u ON ar.staff_id = u.id WHERE ar.regularization_requested = TRUE AND ar.regularization_approved_by IS NULL AND ${bf.clause} ORDER BY ar.attendance_date DESC`,
      bf.params
    );
    res.json({ requests: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
