from typing import List, Dict, Set
import statistics
from models.roster_input import RosterSolveRequest, ShiftInput


def get_night_shift_codes(shifts: List[ShiftInput]) -> Set[str]:
    return {s.shift_code for s in shifts if s.is_night_shift}


def calculate_night_fairness(staff_night_counts: Dict[int, int]) -> float:
    if not staff_night_counts:
        return 0
    counts = list(staff_night_counts.values())
    if len(counts) < 2:
        return 0
    return statistics.stdev(counts)


def calculate_weekend_fairness(staff_weekend_counts: Dict[int, int]) -> float:
    if not staff_weekend_counts:
        return 0
    counts = list(staff_weekend_counts.values())
    if len(counts) < 2:
        return 0
    return statistics.stdev(counts)


def calculate_preference_fulfillment(request: RosterSolveRequest, assignments: List[dict]) -> float:
    total_prefs = 0
    met_prefs = 0

    staff_assignments: Dict[int, Dict[str, str]] = {}
    for a in assignments:
        sid = a["staff_id"]
        if sid not in staff_assignments:
            staff_assignments[sid] = {}
        staff_assignments[sid][a["date"]] = a["shift_code"]

    for staff in request.staff:
        sa = staff_assignments.get(staff.staff_id, {})

        if staff.preferred_off_dates:
            for d in staff.preferred_off_dates:
                total_prefs += 1
                if d not in sa:
                    met_prefs += 1

        if staff.preferred_shift_type:
            total_prefs += 1
            shift_type_map = {"morning": ["M", "EM"], "afternoon": ["A", "EA"], "night": ["N", "LN"]}
            preferred_codes = shift_type_map.get(staff.preferred_shift_type, [])
            assigned_preferred = sum(1 for sc in sa.values() if sc in preferred_codes)
            total_assigned = len(sa)
            if total_assigned > 0 and assigned_preferred / total_assigned >= 0.5:
                met_prefs += 1

    return (met_prefs / total_prefs * 100) if total_prefs > 0 else 100.0


def calculate_soft_score(request: RosterSolveRequest, assignments: List[dict]) -> int:
    night_codes = get_night_shift_codes(request.shifts)
    staff_nights: Dict[int, int] = {}
    staff_weekends: Dict[int, int] = {}
    ot_count = 0

    for a in assignments:
        sid = a["staff_id"]
        if a["shift_code"] in night_codes:
            staff_nights[sid] = staff_nights.get(sid, 0) + 1
        if a.get("is_ot"):
            ot_count += 1

    weights = request.constraints.soft
    score = 0
    night_std = calculate_night_fairness(staff_nights)
    score -= int(night_std * weights.weight_night_fairness)
    score -= ot_count * weights.weight_minimize_ot

    pref_pct = calculate_preference_fulfillment(request, assignments)
    score += int(pref_pct * weights.weight_preference_fulfillment / 10)

    return score
