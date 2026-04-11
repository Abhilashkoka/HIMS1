from typing import List, Dict
from models.roster_input import RosterSolveRequest, ShiftInput


def estimate_roster_cost(request: RosterSolveRequest, assignments: List[dict]) -> Dict[str, float]:
    shift_map = {s.shift_code: s for s in request.shifts}
    total_cost = 0.0
    ot_cost = 0.0
    weekend_days_set = set(request.weekend_days)
    holidays_set = set(request.holidays)

    for a in assignments:
        shift = shift_map.get(a["shift_code"])
        if not shift:
            continue

        base_cost = shift.duration_hours * 100

        if shift.is_night_shift:
            base_cost += shift.night_allowance

        d_str = a["date"]
        try:
            from datetime import date as dt_date
            d = dt_date.fromisoformat(d_str)
            if d.weekday() in weekend_days_set:
                base_cost += shift.weekend_allowance
            if d_str in holidays_set:
                base_cost += shift.holiday_allowance
        except:
            pass

        if a.get("is_ot", False):
            ot_premium = base_cost * 0.5
            ot_cost += ot_premium
            base_cost += ot_premium

        total_cost += base_cost

    return {
        "estimated_roster_cost": round(total_cost, 2),
        "estimated_ot_cost": round(ot_cost, 2)
    }
