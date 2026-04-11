import time
from datetime import date, timedelta
from typing import List, Dict, Set
from models.roster_input import RosterSolveRequest, StaffInput, ShiftInput
from models.roster_output import RosterSolution, Assignment, Scores, Statistics, StaffSummary, Conflict
from utils.fairness_calculator import calculate_fairness_index, calculate_night_shift_std, calculate_weekend_shift_std
from utils.cost_estimator import estimate_roster_cost
from utils.conflict_detector import detect_conflicts
from constraints.hard_constraints import validate_solution_hard
from constraints.soft_constraints import calculate_soft_score, calculate_preference_fulfillment
import uuid

try:
    import pulp
    PULP_AVAILABLE = True
except ImportError:
    PULP_AVAILABLE = False


def solve_with_pulp(request: RosterSolveRequest) -> RosterSolution:
    start_time = time.time()
    run_id = str(uuid.uuid4())

    if not PULP_AVAILABLE:
        return _fallback_solver(request, run_id, start_time, "PuLP not installed")

    try:
        return _pulp_solve(request, run_id, start_time)
    except Exception as e:
        return _fallback_solver(request, run_id, start_time, str(e))


def _pulp_solve(request: RosterSolveRequest, run_id: str, start_time: float) -> RosterSolution:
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
    morning_codes = [s.shift_code for s in working_shifts if s.start_time < "12:00" and not s.is_night_shift]

    prob = pulp.LpProblem("HospitalRoster", pulp.LpMinimize)

    x = {}
    for staff in request.staff:
        eligible = [s for s in working_shifts if s.shift_code in staff.eligible_shift_codes]
        for day_idx, d in enumerate(date_range):
            d_str = d.isoformat()
            for shift in eligible:
                var_name = f"x_{staff.staff_id}_{day_idx}_{shift.shift_code}"
                x[(staff.staff_id, day_idx, shift.shift_code)] = pulp.LpVariable(var_name, cat='Binary')

    night_counts = {}
    for staff in request.staff:
        nc = []
        for day_idx in range(num_days):
            for nc_code in night_codes:
                key = (staff.staff_id, day_idx, nc_code)
                if key in x:
                    nc.append(x[key])
        if nc:
            night_counts[staff.staff_id] = nc

    avg_night = pulp.LpVariable("avg_night", lowBound=0)
    night_devs = {}
    if night_counts:
        n_staff = len(night_counts)
        prob += avg_night == pulp.lpSum(
            v for vlist in night_counts.values() for v in vlist
        ) / n_staff

        for sid, nc in night_counts.items():
            dev_pos = pulp.LpVariable(f"nd_p_{sid}", lowBound=0)
            dev_neg = pulp.LpVariable(f"nd_n_{sid}", lowBound=0)
            prob += pulp.lpSum(nc) - avg_night == dev_pos - dev_neg
            night_devs[sid] = (dev_pos, dev_neg)

    weights = request.constraints.soft
    obj_terms = []
    for sid, (dp, dn) in night_devs.items():
        obj_terms.append(weights.weight_night_fairness * (dp + dn))
    prob += pulp.lpSum(obj_terms) if obj_terms else 0

    for staff in request.staff:
        for day_idx in range(num_days):
            day_vars = [x[k] for k in x if k[0] == staff.staff_id and k[1] == day_idx]
            if day_vars:
                prob += pulp.lpSum(day_vars) <= 1

    dept_staff = {}
    for staff in request.staff:
        if staff.department_id not in dept_staff:
            dept_staff[staff.department_id] = []
        dept_staff[staff.department_id].append(staff)

    for dept in request.departments:
        eligible_staff = dept_staff.get(dept.department_id, [])
        for sr in dept.shift_requirements:
            for day_idx, d in enumerate(date_range):
                if d.weekday() not in sr.applies_to_days:
                    continue
                d_str = d.isoformat()
                if d_str in request.holidays and not sr.applies_to_holidays:
                    continue
                shift_vars = []
                for s in eligible_staff:
                    key = (s.staff_id, day_idx, sr.shift_code)
                    if key in x:
                        shift_vars.append(x[key])
                if shift_vars:
                    prob += pulp.lpSum(shift_vars) >= sr.minimum_staff

    for staff in request.staff:
        for day_idx in range(num_days - 1):
            for nc in night_codes:
                for mc in morning_codes:
                    k_night = (staff.staff_id, day_idx, nc)
                    k_morning = (staff.staff_id, day_idx + 1, mc)
                    if k_night in x and k_morning in x:
                        prob += x[k_night] + x[k_morning] <= 1

    for staff in request.staff:
        for d_str in staff.unavailable_dates:
            try:
                ud = date.fromisoformat(d_str)
                day_idx = (ud - period_from).days
                if 0 <= day_idx < num_days:
                    for shift in working_shifts:
                        key = (staff.staff_id, day_idx, shift.shift_code)
                        if key in x:
                            prob += x[key] == 0
            except:
                pass

    max_consec_nights = request.constraints.hard.max_consecutive_night_shifts
    for staff in request.staff:
        for day_idx in range(num_days - max_consec_nights):
            window_vars = []
            for w in range(max_consec_nights + 1):
                for nc in night_codes:
                    key = (staff.staff_id, day_idx + w, nc)
                    if key in x:
                        window_vars.append(x[key])
            if window_vars:
                prob += pulp.lpSum(window_vars) <= max_consec_nights

    for staff in request.staff:
        if staff.is_pregnant or staff.night_shift_restricted:
            for day_idx in range(num_days):
                for nc in night_codes:
                    key = (staff.staff_id, day_idx, nc)
                    if key in x:
                        prob += x[key] == 0

    for staff in request.staff:
        for week_start in range(0, num_days - 6, 7):
            week_vars = []
            for w in range(7):
                for shift in working_shifts:
                    key = (staff.staff_id, week_start + w, shift.shift_code)
                    if key in x:
                        week_vars.append(x[key])
            if week_vars:
                prob += pulp.lpSum(week_vars) <= 6

    time_limit = request.metadata.solver_config.time_limit_seconds
    solver = pulp.getSolver("PULP_CBC_CMD", timeLimit=time_limit, msg=0)
    prob.solve(solver)

    status_map = {
        pulp.constants.LpStatusOptimal: "OPTIMAL",
        pulp.constants.LpStatusNotSolved: "TIMEOUT",
        pulp.constants.LpStatusInfeasible: "INFEASIBLE",
        pulp.constants.LpStatusUnbounded: "INFEASIBLE"
    }
    status = status_map.get(prob.status, "FEASIBLE")

    assignments = []
    staff_summaries: Dict[int, dict] = {}
    for staff in request.staff:
        staff_summaries[staff.staff_id] = {
            "morning": 0, "afternoon": 0, "night": 0, "total": 0, "off": 0, "ot_hours": 0
        }

    for (sid, day_idx, sc), var in x.items():
        if var.varValue and var.varValue > 0.5:
            d = date_range[day_idx]
            staff = next((s for s in request.staff if s.staff_id == sid), None)
            shift = next((s for s in request.shifts if s.shift_code == sc), None)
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
            elif shift and shift.start_time < "12:00":
                sm["morning"] = sm.get("morning", 0) + 1
            else:
                sm["afternoon"] = sm.get("afternoon", 0) + 1

    for sid in staff_summaries:
        staff_summaries[sid]["off"] = num_days - staff_summaries[sid].get("total", 0)

    duration_ms = int((time.time() - start_time) * 1000)

    assignment_objs = [Assignment(**a) for a in assignments]
    conflicts_raw = detect_conflicts(request, assignments)
    hard_violations = validate_solution_hard(request, assignments)
    all_conflicts = hard_violations + conflicts_raw
    conflict_objs = [Conflict(**c) for c in all_conflicts]

    staff_night_counts = {}
    staff_weekend_counts = {}
    for a in assignments:
        sid = a["staff_id"]
        if a["shift_code"] in night_codes:
            staff_night_counts[sid] = staff_night_counts.get(sid, 0) + 1
        try:
            d = date.fromisoformat(a["date"])
            if d.weekday() in request.weekend_days:
                staff_weekend_counts[sid] = staff_weekend_counts.get(sid, 0) + 1
        except:
            pass

    costs = estimate_roster_cost(request, assignments)
    pref_pct = calculate_preference_fulfillment(request, assignments)
    soft_score_val = calculate_soft_score(request, assignments)
    hard_score_val = -len(hard_violations)
    fairness = calculate_fairness_index(staff_night_counts, staff_weekend_counts)
    quality_pct = max(0, min(100, 50 + soft_score_val / 10 + (100 if hard_score_val == 0 else 0) / 2))

    per_staff = []
    for sid, sm in staff_summaries.items():
        per_staff.append(StaffSummary(
            staff_id=sid,
            total_shifts=sm.get("total", 0),
            morning_shifts=sm.get("morning", 0),
            afternoon_shifts=sm.get("afternoon", 0),
            night_shifts=sm.get("night", 0),
            off_days=sm.get("off", 0),
            ot_hours=sm.get("ot_hours", 0),
        ))

    return RosterSolution(
        run_id=run_id,
        solver_used="pulp",
        solver_selection_reason="Small hospital - PuLP MILP solver",
        status=status,
        duration_ms=duration_ms,
        scores=Scores(
            hard_score=hard_score_val,
            soft_score=soft_score_val,
            feasible=hard_score_val == 0,
            solution_quality_percent=round(quality_pct, 1)
        ),
        assignments=assignment_objs,
        conflicts=conflict_objs,
        statistics=Statistics(
            total_assignments=len(assignments),
            total_off_days=sum(sm.get("off", 0) for sm in staff_summaries.values()),
            ot_shifts=sum(1 for a in assignments if a.get("is_ot")),
            cross_branch_assignments=0,
            preference_fulfillment_percent=round(pref_pct, 1),
            night_shift_std_deviation=calculate_night_shift_std(staff_night_counts),
            weekend_shift_std_deviation=calculate_weekend_shift_std(staff_weekend_counts),
            estimated_roster_cost=costs["estimated_roster_cost"],
            estimated_ot_cost=costs["estimated_ot_cost"],
            fairness_index=round(fairness, 1)
        ),
        per_staff_summary=per_staff
    )


def _fallback_solver(request: RosterSolveRequest, run_id: str, start_time: float, reason: str) -> RosterSolution:
    from solvers.greedy_solver import solve_greedy
    solution = solve_greedy(request)
    solution.run_id = run_id
    solution.solver_used = "pulp_fallback"
    solution.solver_selection_reason = f"PuLP fallback ({reason}) - using greedy"
    solution.duration_ms = int((time.time() - start_time) * 1000)
    return solution
