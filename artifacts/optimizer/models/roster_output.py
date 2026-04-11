from pydantic import BaseModel, Field
from typing import List, Optional
from datetime import datetime
import uuid


class Scores(BaseModel):
    hard_score: int = 0
    soft_score: int = 0
    feasible: bool = True
    solution_quality_percent: float = 0


class Assignment(BaseModel):
    staff_id: int
    branch_id: int
    department_id: int
    date: str
    shift_code: str
    is_cross_branch: bool = False
    is_ot: bool = False
    assignment_reason: str = "auto_generated"


class Conflict(BaseModel):
    type: str
    severity: str = "amber"
    department_id: Optional[int] = None
    date: Optional[str] = None
    shift_code: Optional[str] = None
    description: str = ""
    suggestion: str = ""


class Statistics(BaseModel):
    total_assignments: int = 0
    total_off_days: int = 0
    ot_shifts: int = 0
    cross_branch_assignments: int = 0
    preference_fulfillment_percent: float = 0
    night_shift_std_deviation: float = 0
    weekend_shift_std_deviation: float = 0
    estimated_roster_cost: float = 0
    estimated_ot_cost: float = 0
    fairness_index: float = 0


class StaffSummary(BaseModel):
    staff_id: int
    total_shifts: int = 0
    morning_shifts: int = 0
    afternoon_shifts: int = 0
    night_shifts: int = 0
    off_days: int = 0
    ot_hours: float = 0
    estimated_allowances: float = 0
    preferences_met: int = 0
    preferences_total: int = 0
    fatigue_score_end_of_period: float = 0


class RosterSolution(BaseModel):
    run_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    solver_used: str = "pulp"
    solver_selection_reason: str = ""
    status: str = "FEASIBLE"
    duration_ms: int = 0
    scores: Scores = Scores()
    assignments: List[Assignment] = []
    conflicts: List[Conflict] = []
    statistics: Statistics = Statistics()
    per_staff_summary: List[StaffSummary] = []


class RunStatus(BaseModel):
    run_id: str
    status: str = "running"
    progress_percent: float = 0
    solver_used: str = ""
    elapsed_ms: int = 0


class ValidationResult(BaseModel):
    valid: bool = True
    hard_violations: List[Conflict] = []
    soft_warnings: List[Conflict] = []
    total_hard: int = 0
    total_soft: int = 0


class ComparisonResult(BaseModel):
    solution_a_quality: float = 0
    solution_b_quality: float = 0
    recommended: str = "a"
    differences: dict = {}
