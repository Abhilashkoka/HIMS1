import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { db, pool } from "@workspace/db";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";
import { requireUserOrgId } from "../lib/tenant-scope";

const router = Router();

router.get("/roster/fatigue/scores", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { date, department_id } = req.query;
    const targetDate = date || new Date().toISOString().split("T")[0];
    // fatigue_scores has no branch_id; scope via staff_roster_profile.branch_id
    const bf = branchFilterRaw(req, "srp", 3, "branch_id");
    let q = `SELECT fs.*, srp.department_id, au.username, d.name AS department_name
      FROM fatigue_scores fs
      LEFT JOIN staff_roster_profile srp ON fs.staff_id = srp.staff_id
      LEFT JOIN auth_users au ON fs.staff_id = au.id
      LEFT JOIN departments d ON srp.department_id = d.id
      WHERE fs.org_id = $1 AND fs.score_date = $2 AND ${bf.clause}`;
    const params: any[] = [orgId, targetDate, ...bf.params];
    if (department_id) { q += ` AND srp.department_id = $${params.length + 1}`; params.push(department_id); }
    q += " ORDER BY fs.total_fatigue_score DESC";
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/fatigue/staff/:staffId", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    // Verify staff is in scope via staff_roster_profile
    const sp = await pool.query(`SELECT branch_id FROM staff_roster_profile WHERE staff_id = $1 LIMIT 1`, [req.params.staffId]);
    if (sp.rows.length) {
      if (!assertBranchAllowed(req, res, (sp.rows[0] as any).branch_id ?? null, { allowNull: true })) return;
    }
    const r = await pool.query(
      `SELECT * FROM fatigue_scores WHERE staff_id = $1 AND org_id = $2 ORDER BY score_date DESC LIMIT 90`,
      [req.params.staffId, orgId]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/fatigue/calculate", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;
  try {
    const { date, staff_ids } = req.body;
    const targetDate = date || new Date().toISOString().split("T")[0];

    const bf = branchFilterRaw(req, "srp", 2, "branch_id");
    let staffQuery = `SELECT srp.staff_id, srp.department_id, srp.branch_id FROM staff_roster_profile srp WHERE srp.is_active = TRUE AND srp.org_id = $1 AND ${bf.clause}`;
    const params: any[] = [orgId, ...bf.params];
    if (staff_ids?.length) { staffQuery += ` AND srp.staff_id = ANY($${params.length + 1})`; params.push(staff_ids); }
    const staffResult = await pool.query(staffQuery, params);
    const results: any[] = [];

    for (const staff of staffResult.rows) {
      const sid = staff.staff_id;

      const consec = await pool.query(
        `WITH recent AS (
          SELECT assignment_date FROM roster_assignments
          WHERE staff_id = $1 AND assignment_type NOT IN ('off','leave','comp_off','holiday')
          AND assignment_date <= $2::date ORDER BY assignment_date DESC)
         SELECT COUNT(*) AS consec FROM recent
         WHERE assignment_date >= $2::date - INTERVAL '7 days'`, [sid, targetDate]);
      const consecDays = parseInt(consec.rows[0]?.consec || "0");
      const consecutiveScore = Math.min(consecDays * 12, 100);

      const nights = await pool.query(
        `SELECT COUNT(*) FROM roster_assignments ra
         JOIN shift_master sm ON ra.shift_id = sm.id
         WHERE ra.staff_id = $1 AND sm.is_night_shift = TRUE
         AND ra.assignment_date BETWEEN $2::date - INTERVAL '14 days' AND $2::date`, [sid, targetDate]);
      const nightCount = parseInt(nights.rows[0]?.count || "0");
      const nightScore = Math.min(nightCount * 14, 100);

      const hours7 = await pool.query(
        `SELECT COALESCE(SUM(sm.duration_hours), 0) AS total FROM roster_assignments ra
         JOIN shift_master sm ON ra.shift_id = sm.id
         WHERE ra.staff_id = $1 AND ra.assignment_date BETWEEN $2::date - INTERVAL '7 days' AND $2::date
         AND ra.assignment_type NOT IN ('off','leave','comp_off','holiday')`, [sid, targetDate]);
      const h7 = parseFloat(hours7.rows[0]?.total || "0");
      const hours7Score = Math.min(Math.max(h7 - 48, 0) * 5, 100);

      const hours14 = await pool.query(
        `SELECT COALESCE(SUM(sm.duration_hours), 0) AS total FROM roster_assignments ra
         JOIN shift_master sm ON ra.shift_id = sm.id
         WHERE ra.staff_id = $1 AND ra.assignment_date BETWEEN $2::date - INTERVAL '14 days' AND $2::date
         AND ra.assignment_type NOT IN ('off','leave','comp_off','holiday')`, [sid, targetDate]);
      const h14 = parseFloat(hours14.rows[0]?.total || "0");
      const hours14Score = Math.min(Math.max(h14 - 96, 0) * 3, 100);

      const intensityR = await pool.query(
        `SELECT COALESCE(AVG(COALESCE(sim.intensity_score, 5)), 5) AS avg_intensity
         FROM roster_assignments ra
         LEFT JOIN shift_master sm ON ra.shift_id = sm.id
         LEFT JOIN shift_intensity_master sim ON sim.department_id = ra.department_id AND sim.shift_code = sm.shift_code
         WHERE ra.staff_id = $1 AND ra.assignment_date BETWEEN $2::date - INTERVAL '7 days' AND $2::date
         AND ra.assignment_type NOT IN ('off','leave','comp_off','holiday')`, [sid, targetDate]);
      const intensityScore = parseFloat(intensityR.rows[0]?.avg_intensity || "5") * 10;

      const restScore = 0;
      const restDaysScore = 0;

      const weights = { consecutive: 0.20, night: 0.25, hours7: 0.20, hours14: 0.10, intensity: 0.10, rest: 0.10, restDays: 0.05 };
      const total = consecutiveScore * weights.consecutive + nightScore * weights.night +
        hours7Score * weights.hours7 + hours14Score * weights.hours14 + intensityScore * weights.intensity +
        restScore * weights.rest + restDaysScore * weights.restDays;

      const level = total >= 85 ? "CRITICAL" : total >= 70 ? "HIGH" : total >= 50 ? "MODERATE" : "LOW";

      await pool.query(
        `INSERT INTO fatigue_scores (org_id, staff_id, score_date,
          consecutive_shifts_score, night_frequency_score, hours_last_7_days_score,
          hours_last_14_days_score, shift_intensity_score, rest_adequacy_score,
          days_since_adequate_rest_score, total_fatigue_score, fatigue_level)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT DO NOTHING`,
        [orgId, sid, targetDate, consecutiveScore, nightScore, hours7Score, hours14Score,
         intensityScore, restScore, restDaysScore, Math.round(total * 10) / 10, level]);

      results.push({ staff_id: sid, total_fatigue_score: Math.round(total * 10) / 10, fatigue_level: level });
    }

    res.json({ calculated: results.length, date: targetDate, results });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/fatigue/intensity", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    // SCOPE: org-wide master config
    const r = await pool.query(
      `SELECT sim.*, d.name AS department_name FROM shift_intensity_master sim
       LEFT JOIN departments d ON sim.department_id = d.id WHERE sim.org_id = $1`, [orgId]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/fatigue/intensity", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const { department_id, shift_code, intensity_score, intensity_reason } = req.body;
    // SCOPE: org-wide master config
    const r = await pool.query(
      `INSERT INTO shift_intensity_master (org_id, department_id, shift_code, intensity_score, intensity_reason)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [orgId, department_id, shift_code, intensity_score, intensity_reason]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/fatigue/intensity/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { intensity_score, intensity_reason } = req.body;
    // SCOPE: org-wide master config
    const r = await pool.query(
      `UPDATE shift_intensity_master SET intensity_score = COALESCE($2, intensity_score), intensity_reason = COALESCE($3, intensity_reason) WHERE id = $1 RETURNING *`,
      [req.params.id, intensity_score, intensity_reason]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/wellbeing/surveys", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { period } = req.query;
    // wellbeing_surveys has no branch_id; scope via staff_roster_profile.branch_id
    const bf = branchFilterRaw(req, "srp", 2, "branch_id");
    let q = `SELECT ws.*, au.username FROM wellbeing_surveys ws
      LEFT JOIN auth_users au ON ws.staff_id = au.id
      LEFT JOIN staff_roster_profile srp ON ws.staff_id = srp.staff_id
      WHERE ws.org_id = $1 AND ${bf.clause}`;
    const params: any[] = [orgId, ...bf.params];
    if (period) { q += ` AND ws.survey_period = $${params.length + 1}`; params.push(period); }
    q += " ORDER BY ws.sent_at DESC";
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/wellbeing/surveys", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const { staff_ids, survey_period } = req.body;
    const period = survey_period || new Date().toISOString().slice(0, 7);
    let created = 0;
    for (const sid of (staff_ids || [])) {
      // Lookup staff branch and validate scope
      const sp = await pool.query(`SELECT branch_id FROM staff_roster_profile WHERE staff_id = $1 LIMIT 1`, [sid]);
      const sbBranch = (sp.rows[0] as any)?.branch_id ?? null;
      if (!assertBranchAllowed(req, res, sbBranch, { allowNull: true })) return;
      await pool.query(
        `INSERT INTO wellbeing_surveys (org_id, staff_id, survey_period) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [orgId, sid, period]);
      created++;
    }
    res.json({ sent: created, period });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/wellbeing/surveys/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { roster_satisfaction, rest_adequacy, workload_fairness, preferences_considered,
      overall_wellbeing, concerns_text, suggestions_text } = req.body;

    // Verify caller can edit this survey via staff branch
    const existing = await pool.query(
      `SELECT srp.branch_id FROM wellbeing_surveys ws LEFT JOIN staff_roster_profile srp ON ws.staff_id = srp.staff_id WHERE ws.id = $1`,
      [req.params.id]);
    if (!existing.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id ?? null, { allowNull: true })) return;

    const scores = [roster_satisfaction, rest_adequacy, workload_fairness, preferences_considered, overall_wellbeing].filter(Boolean);
    const wellbeing_score = scores.length > 0 ? (scores.reduce((a: number, b: number) => a + b, 0) / scores.length).toFixed(1) : null;

    const r = await pool.query(
      `UPDATE wellbeing_surveys SET roster_satisfaction=$2, rest_adequacy=$3, workload_fairness=$4,
       preferences_considered=$5, overall_wellbeing=$6, concerns_text=$7, suggestions_text=$8,
       wellbeing_score=$9, completed_at=NOW() WHERE id=$1 RETURNING *`,
      [req.params.id, roster_satisfaction, rest_adequacy, workload_fairness, preferences_considered,
       overall_wellbeing, concerns_text, suggestions_text, wellbeing_score]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/burnout/register", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const bf = branchFilterRaw(req, "br", 2, "branch_id");
    const r = await pool.query(
      `SELECT br.*, au.username, d.name AS department_name
       FROM burnout_risk_register br
       LEFT JOIN auth_users au ON br.staff_id = au.id
       LEFT JOIN staff_roster_profile srp ON br.staff_id = srp.staff_id
       LEFT JOIN departments d ON srp.department_id = d.id
       WHERE br.org_id = $1 AND ${bf.clause} ORDER BY br.flagged_date DESC`, [orgId, ...bf.params]);
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/burnout/evaluate", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const bf = branchFilterRaw(req, "srp", 2, "branch_id");
    const staffResult = await pool.query(
      `SELECT srp.staff_id, srp.branch_id FROM staff_roster_profile srp WHERE srp.is_active = TRUE AND srp.org_id = $1 AND ${bf.clause}`, [orgId, ...bf.params]);

    let flagged = 0;
    const today = new Date().toISOString().split("T")[0];

    for (const staff of staffResult.rows) {
      const sid = staff.staff_id;

      const fatigueR = await pool.query(
        `SELECT AVG(total_fatigue_score) AS avg_score FROM fatigue_scores
         WHERE staff_id = $1 AND score_date >= CURRENT_DATE - INTERVAL '30 days'`, [sid]);
      const avgFatigue = parseFloat(fatigueR.rows[0]?.avg_score || "0");

      const surveyR = await pool.query(
        `SELECT wellbeing_score FROM wellbeing_surveys
         WHERE staff_id = $1 AND completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT 1`, [sid]);
      const surveyScore = parseFloat(surveyR.rows[0]?.wellbeing_score || "5");

      const swapR = await pool.query(
        `SELECT COUNT(*) FROM shift_swap_requests WHERE requester_id = $1
         AND created_at >= CURRENT_DATE - INTERVAL '30 days'`, [sid]);
      const swapCount = parseInt(swapR.rows[0]?.count || "0");

      let riskLevel = "LOW";
      if (avgFatigue >= 70 || surveyScore <= 2 || swapCount >= 5) riskLevel = "HIGH";
      else if (avgFatigue >= 50 || surveyScore <= 3 || swapCount >= 3) riskLevel = "MEDIUM";

      if (riskLevel === "HIGH" || riskLevel === "CRITICAL") {
        await pool.query(
          `INSERT INTO burnout_risk_register (org_id, branch_id, staff_id, flagged_date,
           avg_fatigue_score_last_30_days, wellbeing_survey_score, swap_requests_initiated,
           risk_level, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open')`,
          [orgId, staff.branch_id, sid, today, avgFatigue, surveyScore, swapCount, riskLevel]);
        flagged++;
      }
    }

    res.json({ evaluated: staffResult.rows.length, flagged });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/burnout/register/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { status, action_taken, welfare_check_date, welfare_check_completed } = req.body;

    const existing = await pool.query(`SELECT branch_id FROM burnout_risk_register WHERE id = $1`, [req.params.id]);
    if (!existing.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id ?? null, { allowNull: true })) return;

    const r = await pool.query(
      `UPDATE burnout_risk_register SET status=COALESCE($2,status), action_taken=COALESCE($3,action_taken),
       welfare_check_scheduled=COALESCE($4,welfare_check_scheduled),
       welfare_check_date=COALESCE($5,welfare_check_date),
       welfare_check_completed=COALESCE($6,welfare_check_completed),
       resolved_at = CASE WHEN $2 = 'resolved' THEN NOW() ELSE resolved_at END
       WHERE id=$1 RETURNING *`,
      [req.params.id, status, action_taken, welfare_check_date ? true : undefined,
       welfare_check_date, welfare_check_completed]);
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/fatigue/dashboard", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const targetDate = (req.query.date as string) || new Date().toISOString().split("T")[0];

    // fatigue_scores has no branch_id; scope via srp join
    const bf1 = branchFilterRaw(req, "srp", 3, "branch_id");
    const distribution = await pool.query(
      `SELECT fs.fatigue_level, COUNT(*) AS count FROM fatigue_scores fs
       LEFT JOIN staff_roster_profile srp ON fs.staff_id = srp.staff_id
       WHERE fs.org_id = $1 AND fs.score_date = $2 AND ${bf1.clause} GROUP BY fs.fatigue_level`, [orgId, targetDate, ...bf1.params]);

    const bf2 = branchFilterRaw(req, "srp", 3, "branch_id");
    const deptAvg = await pool.query(
      `SELECT d.name AS department_name, AVG(fs.total_fatigue_score) AS avg_score, COUNT(*) AS staff_count
       FROM fatigue_scores fs
       JOIN staff_roster_profile srp ON fs.staff_id = srp.staff_id
       JOIN departments d ON srp.department_id = d.id
       WHERE fs.org_id = $1 AND fs.score_date = $2 AND ${bf2.clause}
       GROUP BY d.name ORDER BY avg_score DESC`, [orgId, targetDate, ...bf2.params]);

    const bf3 = branchFilterRaw(req, "", 2, "branch_id");
    const burnoutOpen = await pool.query(
      `SELECT risk_level, COUNT(*) FROM burnout_risk_register WHERE org_id = $1 AND status = 'open' AND ${bf3.clause} GROUP BY risk_level`, [orgId, ...bf3.params]);

    const bf4 = branchFilterRaw(req, "srp", 3, "branch_id");
    const criticalStaff = await pool.query(
      `SELECT fs.staff_id, au.username, fs.total_fatigue_score, d.name AS department_name
       FROM fatigue_scores fs
       JOIN auth_users au ON fs.staff_id = au.id
       LEFT JOIN staff_roster_profile srp ON fs.staff_id = srp.staff_id
       LEFT JOIN departments d ON srp.department_id = d.id
       WHERE fs.org_id = $1 AND fs.score_date = $2 AND fs.fatigue_level IN ('HIGH','CRITICAL') AND ${bf4.clause}
       ORDER BY fs.total_fatigue_score DESC LIMIT 20`, [orgId, targetDate, ...bf4.params]);

    res.json({ date: targetDate, distribution: distribution.rows, departmentAverages: deptAvg.rows,
      burnoutOpenCases: burnoutOpen.rows, criticalStaff: criticalStaff.rows });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
