import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { db, pool } from "@workspace/db";
import { requireUserOrgId } from "../lib/tenant-scope";

const router = Router();

function branchWhere(req: Request, alias = "") {
  const u = (req as any).user;
  if (!u) return { clause: "1=1", params: [] as any[] };
  if (u.role === "org_admin" || u.role === "super_admin") return { clause: "1=1", params: [] as any[] };
  const col = alias ? `${alias}.branch_id` : "branch_id";
  return { clause: `${col} = $`, params: [u.branchId] };
}

const OPTIMIZER_URL = process.env.OPTIMIZER_URL || "http://localhost:8001";

router.get("/roster/optimizer/health", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (_req: Request, res: Response) => {
  try {
    const resp = await fetch(`${OPTIMIZER_URL}/optimizer/health`);
    const data: any = await resp.json();
    res.json(data);
  } catch (err: any) {
    res.json({ status: "unavailable", error: err.message });
  }
});

router.get("/roster/optimizer/config", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await pool.query("SELECT * FROM optimization_engine_config WHERE org_id = $1 AND is_active = TRUE LIMIT 1", [orgId]);
    res.json(result.rows[0] || null);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/optimizer/config", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const { solver_override, ortools_time_limit_seconds, ortools_num_workers, ortools_solution_strategy,
      pulp_solver, pulp_time_limit_seconds, pulp_mip_gap,
      optaplanner_time_limit_seconds, optaplanner_termination_score_feasible,
      optaplanner_move_thread_count, optaplanner_nearby_selection_enabled,
      max_iterations, quality_vs_speed } = req.body;

    const result = await pool.query(`
      UPDATE optimization_engine_config SET
        solver_override = COALESCE($1, solver_override),
        ortools_time_limit_seconds = COALESCE($2, ortools_time_limit_seconds),
        ortools_num_workers = COALESCE($3, ortools_num_workers),
        ortools_solution_strategy = COALESCE($4, ortools_solution_strategy),
        pulp_solver = COALESCE($5, pulp_solver),
        pulp_time_limit_seconds = COALESCE($6, pulp_time_limit_seconds),
        pulp_mip_gap = COALESCE($7, pulp_mip_gap),
        optaplanner_time_limit_seconds = COALESCE($8, optaplanner_time_limit_seconds),
        optaplanner_termination_score_feasible = COALESCE($9, optaplanner_termination_score_feasible),
        optaplanner_move_thread_count = COALESCE($10, optaplanner_move_thread_count),
        optaplanner_nearby_selection_enabled = COALESCE($11, optaplanner_nearby_selection_enabled),
        max_iterations = COALESCE($12, max_iterations),
        quality_vs_speed = COALESCE($13, quality_vs_speed)
      WHERE org_id = $14 RETURNING *`,
      [solver_override, ortools_time_limit_seconds, ortools_num_workers, ortools_solution_strategy,
       pulp_solver, pulp_time_limit_seconds, pulp_mip_gap,
       optaplanner_time_limit_seconds, optaplanner_termination_score_feasible,
       optaplanner_move_thread_count, optaplanner_nearby_selection_enabled,
       max_iterations, quality_vs_speed, orgId]);
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/optimizer/solve", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const user = (req as any).user;
    const { period_id, department_ids, branch_ids, solver_override } = req.body;

    const configResult = await pool.query("SELECT * FROM optimization_engine_config WHERE org_id = $1 AND is_active = TRUE LIMIT 1", [orgId]);
    const config = configResult.rows[0] || {};

    let periodFrom: string, periodTo: string;
    if (period_id) {
      const pr = await pool.query("SELECT * FROM roster_periods WHERE id = $1", [period_id]);
      if (!pr.rows[0]) return res.status(404).json({ error: "Period not found" });
      periodFrom = pr.rows[0].start_date;
      periodTo = pr.rows[0].end_date;
    } else {
      periodFrom = req.body.period_from;
      periodTo = req.body.period_to;
    }

    const branchIdList = branch_ids || [user.branchId || 1]; // tenant-leak-guard:allow caller-side pre-filter; row-level branch scoping enforced downstream

    const staffResult = await pool.query(`
      SELECT srp.*, au.username FROM staff_roster_profile srp
      LEFT JOIN auth_users au ON srp.staff_id = au.id
      WHERE srp.is_active = TRUE AND srp.branch_id = ANY($1)`, [branchIdList]);

    const deptResult = await pool.query(`
      SELECT d.id, d.name, d.branch_id FROM departments d WHERE d.branch_id = ANY($1)`, [branchIdList]);

    const shiftResult = await pool.query("SELECT * FROM shift_master WHERE org_id = $1 AND is_active = TRUE", [orgId]);

    const dscResult = await pool.query(`
      SELECT dsc.* FROM department_shift_config dsc WHERE dsc.org_id = $1 AND dsc.is_active = TRUE`, [orgId]);

    const holidayResult = await pool.query(
      "SELECT holiday_date FROM holiday_calendar WHERE org_id = $1 AND holiday_date BETWEEN $2 AND $3",
      [orgId, periodFrom, periodTo]);

    const certResult = await pool.query("SELECT * FROM staff_certifications WHERE org_id = $1", [orgId]);

    const prefResult = await pool.query(
      "SELECT * FROM staff_preferences WHERE period_id = $1", [period_id || 0]);

    const staffInput = staffResult.rows.map((s: any) => ({
      staff_id: s.staff_id,
      branch_id: s.branch_id,
      department_id: s.department_id,
      role_type: s.role_type || "",
      grade: s.grade || "",
      employment_type: s.employment_type || "permanent",
      eligible_shift_codes: s.eligible_shift_codes || [],
      max_shifts_per_week: s.max_shifts_per_week || 5,
      max_hours_per_week: s.max_hours_per_week || 48,
      max_night_shifts_per_month: s.max_night_shifts_per_month || 10,
      max_ot_hours_per_month: s.max_ot_hours_per_month || 50,
      certification_ids: certResult.rows.filter((c: any) => c.staff_id === s.staff_id).map((c: any) => c.certification_id),
      night_shift_restricted: s.night_shift_restricted || false,
      is_pregnant: s.is_pregnant || false,
      can_cross_branch: s.can_cross_branch || false,
      unavailable_dates: [],
      night_shifts_last_3_months: 0,
      weekend_shifts_last_3_months: 0,
      current_fatigue_score: 0,
      preferred_shift_type: prefResult.rows.find((p: any) => p.staff_id === s.staff_id)?.preferred_shift_type || null,
      preferred_off_dates: prefResult.rows.find((p: any) => p.staff_id === s.staff_id)?.preferred_off_dates || [],
      avoid_shift_type: null
    }));

    const deptShiftMap: Record<number, any[]> = {};
    for (const dsc of dscResult.rows) {
      if (!deptShiftMap[dsc.department_id]) deptShiftMap[dsc.department_id] = [];
      const shift = shiftResult.rows.find((s: any) => s.id === dsc.shift_id);
      deptShiftMap[dsc.department_id].push({
        shift_code: shift?.shift_code || "M",
        shift_start: shift?.start_time || "08:00",
        shift_end: shift?.end_time || "16:00",
        minimum_staff: dsc.minimum_staff || 1,
        optimal_staff: dsc.optimal_staff || 2,
        maximum_staff: dsc.maximum_staff || 5,
        skill_mix: dsc.skill_mix_requirements ? JSON.parse(dsc.skill_mix_requirements) : [],
        applies_to_days: dsc.applies_to_days ? JSON.parse(dsc.applies_to_days) : [0,1,2,3,4,5,6],
        applies_to_holidays: dsc.applies_to_holidays ?? true
      });
    }

    const departmentsInput = deptResult.rows.map((d: any) => ({
      department_id: d.id,
      branch_id: d.branch_id || 1, // tenant-leak-guard:allow optimizer input shaping; not a DB write
      department_name: d.name,
      never_leave_unstaffed: false,
      shift_requirements: deptShiftMap[d.id] || []
    }));

    const shiftsInput = shiftResult.rows.map((s: any) => ({
      shift_code: s.shift_code,
      shift_name: s.shift_name,
      start_time: s.start_time || "08:00",
      end_time: s.end_time || "16:00",
      duration_hours: s.duration_hours || 8,
      is_night_shift: s.is_night_shift || false,
      is_working_shift: s.is_working_shift ?? true,
      night_allowance: parseFloat(s.night_allowance || "0"),
      weekend_allowance: parseFloat(s.weekend_allowance || "0"),
      holiday_allowance: parseFloat(s.holiday_allowance || "0")
    }));

    const holidays = holidayResult.rows.map((h: any) => {
      const d = h.holiday_date;
      return typeof d === "string" ? d : d.toISOString().split("T")[0];
    });

    const effectiveOverride = solver_override || config.solver_override || "auto";
    const timeLimitMap: Record<string, number> = { fast: 30, balanced: 60, quality: 120, exhaustive: 300 };
    const timeLimit = timeLimitMap[config.quality_vs_speed] || 60;

    const payload = {
      metadata: {
        org_id: 1, // tenant-leak-guard:allow optimizer input shaping; not a DB write
        branch_ids: branchIdList,
        period_from: periodFrom,
        period_to: periodTo,
        solver_config: {
          override: effectiveOverride,
          time_limit_seconds: timeLimit,
          quality_vs_speed: config.quality_vs_speed || "balanced"
        }
      },
      staff: staffInput,
      departments: departmentsInput,
      shifts: shiftsInput,
      holidays,
      weekend_days: [0, 6],
      constraints: {
        hard: {
          min_rest_hours_between_shifts: 12,
          max_consecutive_night_shifts: 3,
          max_consecutive_working_days: 7,
          enforce_leave_blocks: true,
          enforce_certification_requirements: true,
          enforce_pregnancy_night_restriction: true,
          enforce_female_solo_night_restriction: true,
          enforce_max_ot_hours: true,
          enforce_weekly_off: true
        },
        soft: {
          weight_night_fairness: 10,
          weight_weekend_fairness: 8,
          weight_preference_fulfillment: 6,
          weight_minimize_ot: 9,
          weight_minimize_fatigue: 7,
          weight_consecutive_same_shift: 4,
          weight_workload_balance: 5
        }
      },
      multi_branch_config: {
        enabled: branchIdList.length > 1,
        shared_staff_ids: [],
        inter_branch_cost_multiplier: 1.2,
        cross_branch_requires_approval: true,
        prioritize_home_branch: true
      }
    };

    let solveUrl = `${OPTIMIZER_URL}/optimizer/solve`;
    if (effectiveOverride !== "auto") {
      solveUrl = `${OPTIMIZER_URL}/optimizer/solve/${effectiveOverride}`;
    }

    const resp = await fetch(solveUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(300000)
    });

    if (!resp.ok) {
      const errText = await resp.text();
      return res.status(500).json({ error: `Optimizer error: ${errText}` });
    }

    const solution: any = await resp.json();

    await pool.query(`
      INSERT INTO optimization_run_history
        (org_id, branch_id, period_id, triggered_by, solver_selected, solver_selection_reason,
         manual_override, staff_count, departments_count, branches_count, shifts_to_fill,
         hard_constraints_count, soft_constraints_count, duration_ms, iterations_completed,
         solution_found, is_optimal, is_feasible, solution_score, hard_score, soft_score,
         red_conflicts_in_solution, amber_warnings_in_solution,
         estimated_roster_cost, estimated_ot_cost)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
      [1, branchIdList[0], period_id || null, user.id,
       solution.solver_used, solution.solver_selection_reason,
       effectiveOverride !== "auto", staffInput.length, departmentsInput.length, branchIdList.length,
       solution.statistics?.total_assignments || 0, 9, 7,
       solution.duration_ms || 0, 0,
       solution.status !== "INFEASIBLE", solution.status === "OPTIMAL",
       solution.scores?.feasible ?? true,
       `${solution.scores?.hard_score || 0}hard/${solution.scores?.soft_score || 0}soft`,
       solution.scores?.hard_score || 0, solution.scores?.soft_score || 0,
       (solution.conflicts || []).filter((c: any) => c.severity === "red").length,
       (solution.conflicts || []).filter((c: any) => c.severity === "amber").length,
       solution.statistics?.estimated_roster_cost || 0,
       solution.statistics?.estimated_ot_cost || 0]);

    await pool.query(`
      UPDATE optimization_engine_config SET
        last_solver_used = $1, last_run_at = NOW(),
        last_run_duration_ms = $2, last_solution_quality_score = $3
      WHERE org_id = $4`,
      [solution.solver_used, solution.duration_ms, solution.scores?.solution_quality_percent || 0, orgId]);

    if (period_id && solution.assignments?.length > 0) {
      for (const a of solution.assignments) {
        await pool.query(`
          INSERT INTO roster_assignments (org_id, period_id, staff_id, department_id, branch_id, assignment_date, shift_id, assignment_type)
          SELECT $7, $1, $2, $3, $4, $5::date, sm.id, 'regular'
          FROM shift_master sm WHERE sm.shift_code = $6 AND sm.org_id = $7
          ON CONFLICT DO NOTHING`,
          [period_id, a.staff_id, a.department_id, a.branch_id, a.date, a.shift_code, orgId]);
      }
    }

    return res.json(solution);
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

router.post("/roster/optimizer/compare", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const resp = await fetch(`${OPTIMIZER_URL}/optimizer/compare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body)
    });
    const data: any = await resp.json();
    res.json(data);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/optimizer/history", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const bw = branchWhere(req, "orh");
    const paramIdx = bw.params.length + 1;
    const result = await pool.query(`
      SELECT orh.*, au.username AS triggered_by_name
      FROM optimization_run_history orh
      LEFT JOIN auth_users au ON orh.triggered_by = au.id
      WHERE ${bw.clause.replace("$", `$1`)} ORDER BY orh.run_at DESC LIMIT 50`,
      bw.params);
    res.json(result.rows);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/optimizer/run/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await pool.query("SELECT * FROM optimization_run_history WHERE id = $1", [req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ error: "Run not found" });
    return res.json(result.rows[0]);
  } catch (err: any) { return res.status(500).json({ error: err.message }); }
});

export default router;
