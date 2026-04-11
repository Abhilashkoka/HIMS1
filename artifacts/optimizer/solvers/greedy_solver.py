import time
import uuid
from datetime import date, timedelta
from typing import List, Dict, Set
from models.roster_input import RosterSolveRequest
from models.roster_output import RosterSolution, Assignment, Scores, Statistics, StaffSummary, Conflict
from utils.fairness_calculator import calculate_fairness_index, calculate_night_shift_std, calculate_weekend_shift_std
from utils.cost_estimator import estimate_roster_cost
from utils.conflict_detector import detect_conflicts
from constraints.soft_constraints import calculate_preference_fulfillment


def solve_greedy(request: RosterSolveRequest) -> RosterSolution:
    start_time = time.time()
    run_id = str(uuid.uuid4())

    period_from = request.metadata.period_from
    period_to = request.metadata.period_to
    date_range = []
    current = period_from
    while current <= period_to:
        date_range.append(current)
        current += timedelta(days=1)

    night_codes = {s.shift_code for s in request.shifts if s.is_night_shift}
    working_shifts = [s for s in request.shifts if s.is_working_shift]

    dept_staff: Dict[int, List] = {}
    for s in request.staff:
        if s.department_id not in dept_staff:
            dept_staff[s.department_id] = []
        dept_staff[s.department_id].append(s)

    assignments = []
    staff_state: Dict[int, dict] = {}
    for s in request.staff:
        staff_state[s.staff_id] = {
            "consec_work": 0, "consec_nights": 0, "total_shifts": 0,
            "nights": 0, "weekends": 0, "last_shift": None
        }

    for d in date_range:
        d_str = d.isoformat()
        is_weekend = d.weekday() in request.weekend_days
        is_holiday = d_str in request.holidays

        for dept in request.departments:
            staff_pool = dept_staff.get(dept.department_id, [])
            if not staff_pool:
                continue

            for sr in dept.shift_requirements:
                if d.weekday() not in sr.applies_to_days:
                    continue
                if is_holiday and not sr.applies_to_holidays:
                    continue

                eligible = []
                for s in staff_pool:
                    if sr.shift_code not in s.eligible_shift_codes:
                        continue
                    if d_str in s.unavailable_dates:
                        continue
                    if (s.is_pregnant or s.night_shift_restricted) and sr.shift_code in night_codes:
                        continue
                    st = staff_state[s.staff_id]
                    if st["consec_work"] >= request.constraints.hard.max_consecutive_working_days:
                        continue
                    if sr.shift_code in night_codes and st["consec_nights"] >= request.constraints.hard.max_consecutive_night_shifts:
                        continue
                    if st["last_shift"] == d_str:
                        continue
                    eligible.append(s)

                eligible.sort(key=lambda s: (
                    staff_state[s.staff_id]["nights"] if sr.shift_code in night_codes else staff_state[s.staff_id]["total_shifts"],
                    s.current_fatigue_score
                ))

                assigned_count = 0
                for s in eligible:
                    if assigned_count >= sr.minimum_staff:
                        break
                    assignments.append({
                        "staff_id": s.staff_id,
                        "branch_id": s.branch_id,
                        "department_id": s.department_id,
                        "date": d_str,
                        "shift_code": sr.shift_code,
                        "is_cross_branch": False,
                        "is_ot": False,
                        "assignment_reason": "auto_generated"
                    })
                    st = staff_state[s.staff_id]
                    st["total_shifts"] += 1
                    st["consec_work"] += 1
                    st["last_shift"] = d_str
                    if sr.shift_code in night_codes:
                        st["nights"] += 1
                        st["consec_nights"] += 1
                    else:
                        st["consec_nights"] = 0
                    if is_weekend:
                        st["weekends"] += 1
                    assigned_count += 1

        assigned_today = {a["staff_id"] for a in assignments if a["date"] == d_str}
        for sid, st in staff_state.items():
            if sid not in assigned_today:
                st["consec_work"] = 0
                st["consec_nights"] = 0

    duration_ms = int((time.time() - start_time) * 1000)

    assignment_objs = [Assignment(**a) for a in assignments]
    conflicts_raw = detect_conflicts(request, assignments)
    conflict_objs = [Conflict(**c) for c in conflicts_raw]

    staff_night_counts = {}
    staff_weekend_counts = {}
    for a in assignments:
        sid = a["staff_id"]
        if a["shift_code"] in night_codes:
            staff_night_counts[sid] = staff_night_counts.get(sid, 0) + 1
        try:
            ad = date.fromisoformat(a["date"])
            if ad.weekday() in request.weekend_days:
                staff_weekend_counts[sid] = staff_weekend_counts.get(sid, 0) + 1
        except:
            pass

    costs = estimate_roster_cost(request, assignments)
    pref_pct = calculate_preference_fulfillment(request, assignments)
    fairness = calculate_fairness_index(staff_night_counts, staff_weekend_counts)

    per_staff = []
    for sid, st in staff_state.items():
        per_staff.append(StaffSummary(
            staff_id=sid,
            total_shifts=st["total_shifts"],
            night_shifts=st["nights"],
            off_days=len(date_range) - st["total_shifts"],
        ))

    red_count = sum(1 for c in conflicts_raw if c.get("severity") == "red")

    return RosterSolution(
        run_id=run_id,
        solver_used="greedy",
        solver_selection_reason="Greedy constraint-satisfaction fallback",
        status="FEASIBLE" if red_count == 0 else "FEASIBLE",
        duration_ms=duration_ms,
        scores=Scores(
            hard_score=-red_count,
            soft_score=0,
            feasible=red_count == 0,
            solution_quality_percent=max(0, 100 - red_count * 5)
        ),
        assignments=assignment_objs,
        conflicts=conflict_objs,
        statistics=Statistics(
            total_assignments=len(assignments),
            total_off_days=sum(st["total_shifts"] for st in staff_state.values()),
            ot_shifts=0,
            preference_fulfillment_percent=round(pref_pct, 1),
            night_shift_std_deviation=calculate_night_shift_std(staff_night_counts),
            weekend_shift_std_deviation=calculate_weekend_shift_std(staff_weekend_counts),
            estimated_roster_cost=costs["estimated_roster_cost"],
            estimated_ot_cost=costs["estimated_ot_cost"],
            fairness_index=round(fairness, 1)
        ),
        per_staff_summary=per_staff
    )
