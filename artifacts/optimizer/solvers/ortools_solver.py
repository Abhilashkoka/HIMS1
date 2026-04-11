import time
import uuid
from datetime import date, timedelta
from typing import List, Dict, Set
from models.roster_input import RosterSolveRequest
from models.roster_output import RosterSolution, Assignment, Scores, Statistics, StaffSummary, Conflict
from utils.fairness_calculator import calculate_fairness_index, calculate_night_shift_std, calculate_weekend_shift_std
from utils.cost_estimator import estimate_roster_cost
from utils.conflict_detector import detect_conflicts
from constraints.hard_constraints import validate_solution_hard
from constraints.soft_constraints import calculate_soft_score, calculate_preference_fulfillment

try:
    from ortools.sat.python import cp_model
    ORTOOLS_AVAILABLE = True
except ImportError:
    ORTOOLS_AVAILABLE = False


def solve_with_ortools(request: RosterSolveRequest) -> RosterSolution:
    start_time = time.time()
    run_id = str(uuid.uuid4())

    if not ORTOOLS_AVAILABLE:
        from solvers.greedy_solver import solve_greedy
        solution = solve_greedy(request)
        solution.solver_used = "ortools_fallback"
        solution.solver_selection_reason = "OR-Tools not installed - using greedy fallback"
        solution.duration_ms = int((time.time() - start_time) * 1000)
        return solution

    try:
        return _ortools_solve(request, run_id, start_time)
    except Exception as e:
        from solvers.greedy_solver import solve_greedy
        solution = solve_greedy(request)
        solution.solver_used = "ortools_fallback"
        solution.solver_selection_reason = f"OR-Tools error ({str(e)[:100]}) - using greedy"
        solution.duration_ms = int((time.time() - start_time) * 1000)
        return solution


def _ortools_solve(request: RosterSolveRequest, run_id: str, start_time: float) -> RosterSolution:
    period_from = request.metadata.period_from
    period_to = request.metadata.period_to
    date_range = []
    current = period_from
    while current <= period_to:
        date_range.append(current)
        current += timedelta(days=1)
    num_days = len(date_range)

    working_shifts = [s for s in request.shifts if s.is_working_shift]
    night_codes = {s.shift_code for s in request.shifts if s.is_night_shift}
    morning_codes = {s.shift_code for s in working_shifts if s.start_time < "12:00" and not s.is_night_shift}

    model = cp_model.CpModel()

    shifts = {}
    for staff in request.staff:
        for day_idx in range(num_days):
            for shift in working_shifts:
                if shift.shift_code in staff.eligible_shift_codes:
                    shifts[(staff.staff_id, day_idx, shift.shift_code)] = model.NewBoolVar(
                        f"s_{staff.staff_id}_{day_idx}_{shift.shift_code}"
                    )

    for staff in request.staff:
        for day_idx in range(num_days):
            day_vars = [shifts[k] for k in shifts if k[0] == staff.staff_id and k[1] == day_idx]
            if day_vars:
                model.AddAtMostOne(day_vars)

    dept_staff = {}
    for s in request.staff:
        if s.department_id not in dept_staff:
            dept_staff[s.department_id] = []
        dept_staff[s.department_id].append(s)

    for dept in request.departments:
        pool = dept_staff.get(dept.department_id, [])
        for sr in dept.shift_requirements:
            for day_idx, d in enumerate(date_range):
                if d.weekday() not in sr.applies_to_days:
                    continue
                d_str = d.isoformat()
                if d_str in request.holidays and not sr.applies_to_holidays:
                    continue
                eligible_vars = []
                for s in pool:
                    key = (s.staff_id, day_idx, sr.shift_code)
                    if key in shifts:
                        eligible_vars.append(shifts[key])
                if eligible_vars and len(eligible_vars) >= sr.minimum_staff:
                    model.Add(sum(eligible_vars) >= sr.minimum_staff)

    for staff in request.staff:
        for day_idx in range(num_days - 1):
            for nc in night_codes:
                for mc in morning_codes:
                    k_night = (staff.staff_id, day_idx, nc)
                    k_morning = (staff.staff_id, day_idx + 1, mc)
                    if k_night in shifts and k_morning in shifts:
                        model.AddImplication(shifts[k_night], shifts[k_morning].Not())

    for staff in request.staff:
        for d_str in staff.unavailable_dates:
            try:
                ud = date.fromisoformat(d_str)
                day_idx = (ud - period_from).days
                if 0 <= day_idx < num_days:
                    for shift in working_shifts:
                        key = (staff.staff_id, day_idx, shift.shift_code)
                        if key in shifts:
                            model.Add(shifts[key] == 0)
            except:
                pass

    max_consec = request.constraints.hard.max_consecutive_night_shifts
    for staff in request.staff:
        for day_idx in range(num_days - max_consec):
            window_vars = []
            for w in range(max_consec + 1):
                for nc in night_codes:
                    key = (staff.staff_id, day_idx + w, nc)
                    if key in shifts:
                        window_vars.append(shifts[key])
            if window_vars:
                model.Add(sum(window_vars) <= max_consec)

    for staff in request.staff:
        if staff.is_pregnant or staff.night_shift_restricted:
            for day_idx in range(num_days):
                for nc in night_codes:
                    key = (staff.staff_id, day_idx, nc)
                    if key in shifts:
                        model.Add(shifts[key] == 0)

    for staff in request.staff:
        for week_start in range(0, num_days - 6, 7):
            week_vars = []
            for w in range(7):
                for shift in working_shifts:
                    key = (staff.staff_id, week_start + w, shift.shift_code)
                    if key in shifts:
                        week_vars.append(shifts[key])
            if week_vars:
                model.Add(sum(week_vars) <= 6)

    staff_night_vars: Dict[int, list] = {}
    for staff in request.staff:
        nvars = []
        for day_idx in range(num_days):
            for nc in night_codes:
                key = (staff.staff_id, day_idx, nc)
                if key in shifts:
                    nvars.append(shifts[key])
        if nvars:
            staff_night_vars[staff.staff_id] = nvars

    if len(staff_night_vars) >= 2:
        night_totals = {}
        for sid, nvars in staff_night_vars.items():
            nt = model.NewIntVar(0, num_days, f"nt_{sid}")
            model.Add(nt == sum(nvars))
            night_totals[sid] = nt

        max_nights = model.NewIntVar(0, num_days, "max_nights")
        min_nights = model.NewIntVar(0, num_days, "min_nights")
        model.AddMaxEquality(max_nights, list(night_totals.values()))
        model.AddMinEquality(min_nights, list(night_totals.values()))
        night_diff = model.NewIntVar(0, num_days, "night_diff")
        model.Add(night_diff == max_nights - min_nights)
        model.Minimize(night_diff * request.constraints.soft.weight_night_fairness)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = request.metadata.solver_config.time_limit_seconds
    solver.parameters.num_workers = 4
    cp_status = solver.Solve(model)

    status_map = {
        cp_model.OPTIMAL: "OPTIMAL",
        cp_model.FEASIBLE: "FEASIBLE",
        cp_model.INFEASIBLE: "INFEASIBLE",
        cp_model.MODEL_INVALID: "INFEASIBLE",
        cp_model.UNKNOWN: "TIMEOUT"
    }
    status = status_map.get(cp_status, "TIMEOUT")

    assignments = []
    staff_summaries: Dict[int, dict] = {}
    for s in request.staff:
        staff_summaries[s.staff_id] = {"morning": 0, "afternoon": 0, "night": 0, "total": 0, "off": 0}

    if cp_status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        for (sid, day_idx, sc), var in shifts.items():
            if solver.Value(var) == 1:
                d = date_range[day_idx]
                staff = next((s for s in request.staff if s.staff_id == sid), None)
                assignments.append({
                    "staff_id": sid,
                    "branch_id": staff.branch_id if staff else request.metadata.branch_ids[0],
                    "department_id": staff.department_id if staff else 0,
                    "date": d.isoformat(),
                    "shift_code": sc,
                    "is_cross_branch": False,
                    "is_ot": False,
                    "assignment_reason": "auto_generated"
                })
                sm = staff_summaries.get(sid, {})
                sm["total"] = sm.get("total", 0) + 1
                if sc in night_codes:
                    sm["night"] = sm.get("night", 0) + 1
                elif sc in morning_codes:
                    sm["morning"] = sm.get("morning", 0) + 1
                else:
                    sm["afternoon"] = sm.get("afternoon", 0) + 1

    for sid in staff_summaries:
        staff_summaries[sid]["off"] = num_days - staff_summaries[sid].get("total", 0)

    duration_ms = int((time.time() - start_time) * 1000)

    conflicts_raw = detect_conflicts(request, assignments)
    hard_violations = validate_solution_hard(request, assignments)
    all_conflicts = hard_violations + conflicts_raw
    conflict_objs = [Conflict(**c) for c in all_conflicts]

    s_night_counts = {}
    s_weekend_counts = {}
    for a in assignments:
        sid = a["staff_id"]
        if a["shift_code"] in night_codes:
            s_night_counts[sid] = s_night_counts.get(sid, 0) + 1
        try:
            ad = date.fromisoformat(a["date"])
            if ad.weekday() in request.weekend_days:
                s_weekend_counts[sid] = s_weekend_counts.get(sid, 0) + 1
        except:
            pass

    costs = estimate_roster_cost(request, assignments)
    pref_pct = calculate_preference_fulfillment(request, assignments)
    fairness = calculate_fairness_index(s_night_counts, s_weekend_counts)
    soft_score_val = calculate_soft_score(request, assignments)
    hard_score_val = -len(hard_violations)
    quality_pct = max(0, min(100, 50 + soft_score_val / 10 + (100 if hard_score_val == 0 else 0) / 2))

    per_staff = [
        StaffSummary(
            staff_id=sid,
            total_shifts=sm.get("total", 0),
            morning_shifts=sm.get("morning", 0),
            afternoon_shifts=sm.get("afternoon", 0),
            night_shifts=sm.get("night", 0),
            off_days=sm.get("off", 0),
        )
        for sid, sm in staff_summaries.items()
    ]

    return RosterSolution(
        run_id=run_id,
        solver_used="ortools",
        solver_selection_reason="Mid-large hospital - OR-Tools CP-SAT solver",
        status=status,
        duration_ms=duration_ms,
        scores=Scores(
            hard_score=hard_score_val,
            soft_score=soft_score_val,
            feasible=hard_score_val == 0,
            solution_quality_percent=round(quality_pct, 1)
        ),
        assignments=[Assignment(**a) for a in assignments],
        conflicts=conflict_objs,
        statistics=Statistics(
            total_assignments=len(assignments),
            total_off_days=sum(sm.get("off", 0) for sm in staff_summaries.values()),
            ot_shifts=0,
            preference_fulfillment_percent=round(pref_pct, 1),
            night_shift_std_deviation=calculate_night_shift_std(s_night_counts),
            weekend_shift_std_deviation=calculate_weekend_shift_std(s_weekend_counts),
            estimated_roster_cost=costs["estimated_roster_cost"],
            estimated_ot_cost=costs["estimated_ot_cost"],
            fairness_index=round(fairness, 1)
        ),
        per_staff_summary=per_staff
    )
