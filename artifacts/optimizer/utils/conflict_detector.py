from typing import List, Dict
from models.roster_input import RosterSolveRequest


def detect_conflicts(request: RosterSolveRequest, assignments: List[dict]) -> List[dict]:
    conflicts = []
    shift_map = {s.shift_code: s for s in request.shifts}
    staff_map = {s.staff_id: s for s in request.staff}

    dept_date_shift: Dict[str, List[dict]] = {}
    for a in assignments:
        key = f"{a['department_id']}_{a['date']}_{a['shift_code']}"
        if key not in dept_date_shift:
            dept_date_shift[key] = []
        dept_date_shift[key].append(a)

    for dept in request.departments:
        for sr in dept.shift_requirements:
            from datetime import date as dt_date, timedelta
            try:
                start = dt_date.fromisoformat(str(request.metadata.period_from))
                end = dt_date.fromisoformat(str(request.metadata.period_to))
            except:
                continue
            current = start
            while current <= end:
                if current.weekday() not in sr.applies_to_days:
                    current += timedelta(days=1)
                    continue
                key = f"{dept.department_id}_{current.isoformat()}_{sr.shift_code}"
                assigned = dept_date_shift.get(key, [])
                count = len(assigned)

                if count < sr.minimum_staff:
                    shortfall = sr.minimum_staff - count
                    conflicts.append({
                        "type": "UNDERSTAFFING",
                        "severity": "red",
                        "department_id": dept.department_id,
                        "date": current.isoformat(),
                        "shift_code": sr.shift_code,
                        "description": f"{dept.department_name} {sr.shift_code} on {current}: {count}/{sr.minimum_staff} staff (short {shortfall})",
                        "suggestion": f"Need {shortfall} more staff"
                    })
                elif count < sr.optimal_staff:
                    conflicts.append({
                        "type": "SUBOPTIMAL_STAFFING",
                        "severity": "amber",
                        "department_id": dept.department_id,
                        "date": current.isoformat(),
                        "shift_code": sr.shift_code,
                        "description": f"{dept.department_name} {sr.shift_code} on {current}: {count}/{sr.optimal_staff} optimal",
                        "suggestion": ""
                    })

                for mix in sr.skill_mix:
                    if mix.is_mandatory:
                        qualified = 0
                        for a in assigned:
                            s = staff_map.get(a["staff_id"])
                            if s and s.role_type == mix.role_type:
                                if not mix.certification_ids or all(c in s.certification_ids for c in mix.certification_ids):
                                    qualified += 1
                        if qualified < mix.minimum_count:
                            conflicts.append({
                                "type": "SKILL_MIX_VIOLATION",
                                "severity": "red",
                                "department_id": dept.department_id,
                                "date": current.isoformat(),
                                "shift_code": sr.shift_code,
                                "description": f"{dept.department_name} needs {mix.minimum_count} {mix.role_type} but has {qualified}",
                                "suggestion": ""
                            })

                current += timedelta(days=1)

    return conflicts
