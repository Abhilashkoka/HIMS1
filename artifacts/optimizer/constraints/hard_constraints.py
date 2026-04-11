from datetime import date, timedelta, datetime
from typing import List, Dict, Set, Tuple
from models.roster_input import RosterSolveRequest, StaffInput, ShiftInput


def get_night_shift_codes(shifts: List[ShiftInput]) -> Set[str]:
    return {s.shift_code for s in shifts if s.is_night_shift}


def get_morning_shift_codes(shifts: List[ShiftInput]) -> List[str]:
    return [s.shift_code for s in shifts if not s.is_night_shift and s.is_working_shift and s.start_time < "12:00"]


def get_working_shift_codes(shifts: List[ShiftInput]) -> Set[str]:
    return {s.shift_code for s in shifts if s.is_working_shift}


def check_rest_gap_violation(staff: StaffInput, day1_shift: ShiftInput, day2_shift: ShiftInput, min_rest: int) -> bool:
    try:
        end_h, end_m = map(int, day1_shift.end_time.split(":"))
        start_h, start_m = map(int, day2_shift.start_time.split(":"))
        if day1_shift.is_night_shift:
            gap = start_h + 24 - end_h
        else:
            gap = start_h - end_h
        return gap < min_rest
    except:
        return False


def is_staff_unavailable(staff: StaffInput, d: str) -> bool:
    return d in staff.unavailable_dates


def is_pregnancy_restricted(staff: StaffInput, shift: ShiftInput) -> bool:
    return (staff.is_pregnant or staff.night_shift_restricted) and shift.is_night_shift


def validate_solution_hard(request: RosterSolveRequest, assignments: List[dict]) -> List[dict]:
    violations = []
    staff_map = {s.staff_id: s for s in request.staff}
    shift_map = {s.shift_code: s for s in request.shifts}
    night_codes = get_night_shift_codes(request.shifts)
    working_codes = get_working_shift_codes(request.shifts)

    staff_day_shifts: Dict[int, Dict[str, str]] = {}
    for a in assignments:
        sid = a["staff_id"]
        if sid not in staff_day_shifts:
            staff_day_shifts[sid] = {}
        staff_day_shifts[sid][a["date"]] = a["shift_code"]

    for sid, day_shifts in staff_day_shifts.items():
        staff = staff_map.get(sid)
        if not staff:
            continue

        dates_sorted = sorted(day_shifts.keys())

        for d in dates_sorted:
            sc = day_shifts[d]
            if is_staff_unavailable(staff, d) and sc in working_codes:
                violations.append({
                    "type": "LEAVE_VIOLATION",
                    "severity": "red",
                    "description": f"Staff {sid} assigned working shift on unavailable date {d}",
                    "date": d
                })

            if sc in night_codes and is_pregnancy_restricted(staff, shift_map.get(sc, ShiftInput(shift_code=sc))):
                violations.append({
                    "type": "PREGNANCY_NIGHT_VIOLATION",
                    "severity": "red",
                    "description": f"Staff {sid} (restricted) assigned night shift on {d}",
                    "date": d
                })

        consec_nights = 0
        max_consec = request.constraints.hard.max_consecutive_night_shifts
        for d in dates_sorted:
            if day_shifts[d] in night_codes:
                consec_nights += 1
                if consec_nights > max_consec:
                    violations.append({
                        "type": "MAX_CONSECUTIVE_NIGHTS",
                        "severity": "red",
                        "description": f"Staff {sid} exceeds {max_consec} consecutive night shifts at {d}",
                        "date": d
                    })
            else:
                consec_nights = 0

    return violations
