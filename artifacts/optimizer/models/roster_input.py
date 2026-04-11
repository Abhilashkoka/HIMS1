from pydantic import BaseModel, Field
from typing import List, Optional
from datetime import date


class SolverConfig(BaseModel):
    override: str = "auto"
    time_limit_seconds: int = 60
    quality_vs_speed: str = "balanced"


class Metadata(BaseModel):
    org_id: int
    branch_ids: List[int]
    period_from: date
    period_to: date
    solver_config: SolverConfig = SolverConfig()


class StaffInput(BaseModel):
    staff_id: int
    branch_id: int
    department_id: int
    role_type: str = ""
    grade: str = ""
    employment_type: str = "permanent"
    eligible_shift_codes: List[str] = []
    max_shifts_per_week: int = 5
    max_hours_per_week: int = 48
    max_night_shifts_per_month: int = 10
    max_ot_hours_per_month: int = 50
    certification_ids: List[int] = []
    night_shift_restricted: bool = False
    is_pregnant: bool = False
    can_cross_branch: bool = False
    unavailable_dates: List[str] = []
    night_shifts_last_3_months: int = 0
    weekend_shifts_last_3_months: int = 0
    last_shift_end_datetime: Optional[str] = None
    current_fatigue_score: float = 0
    preferred_shift_type: Optional[str] = None
    preferred_off_dates: List[str] = []
    avoid_shift_type: Optional[str] = None


class SkillMix(BaseModel):
    role_type: str
    minimum_count: int = 1
    grade_minimum: Optional[str] = None
    certification_ids: List[int] = []
    is_mandatory: bool = True


class ShiftRequirement(BaseModel):
    shift_code: str
    shift_start: str = "08:00"
    shift_end: str = "16:00"
    minimum_staff: int = 1
    optimal_staff: int = 2
    maximum_staff: int = 5
    skill_mix: List[SkillMix] = []
    applies_to_days: List[int] = [0, 1, 2, 3, 4, 5, 6]
    applies_to_holidays: bool = True


class DepartmentInput(BaseModel):
    department_id: int
    branch_id: int
    department_name: str = ""
    never_leave_unstaffed: bool = False
    shift_requirements: List[ShiftRequirement] = []


class ShiftInput(BaseModel):
    shift_code: str
    shift_name: str = ""
    start_time: str = "08:00"
    end_time: str = "16:00"
    duration_hours: float = 8
    is_night_shift: bool = False
    is_working_shift: bool = True
    night_allowance: float = 0
    weekend_allowance: float = 0
    holiday_allowance: float = 0


class HardConstraints(BaseModel):
    min_rest_hours_between_shifts: int = 12
    max_consecutive_night_shifts: int = 3
    max_consecutive_working_days: int = 7
    enforce_leave_blocks: bool = True
    enforce_certification_requirements: bool = True
    enforce_pregnancy_night_restriction: bool = True
    enforce_female_solo_night_restriction: bool = True
    enforce_max_ot_hours: bool = True
    enforce_weekly_off: bool = True


class SoftConstraints(BaseModel):
    weight_night_fairness: int = 10
    weight_weekend_fairness: int = 8
    weight_preference_fulfillment: int = 6
    weight_minimize_ot: int = 9
    weight_minimize_fatigue: int = 7
    weight_consecutive_same_shift: int = 4
    weight_workload_balance: int = 5


class Constraints(BaseModel):
    hard: HardConstraints = HardConstraints()
    soft: SoftConstraints = SoftConstraints()


class MultiBranchConfig(BaseModel):
    enabled: bool = False
    shared_staff_ids: List[int] = []
    inter_branch_cost_multiplier: float = 1.2
    cross_branch_requires_approval: bool = True
    prioritize_home_branch: bool = True


class RosterSolveRequest(BaseModel):
    metadata: Metadata
    staff: List[StaffInput] = []
    departments: List[DepartmentInput] = []
    shifts: List[ShiftInput] = []
    holidays: List[str] = []
    weekend_days: List[int] = [0, 6]
    constraints: Constraints = Constraints()
    multi_branch_config: MultiBranchConfig = MultiBranchConfig()
