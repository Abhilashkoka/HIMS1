import os
import sys
import time
from datetime import datetime
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from models.roster_input import RosterSolveRequest
from models.roster_output import RosterSolution, RunStatus, ValidationResult, ComparisonResult
from solver_selector import select_solver, get_solver_capabilities
from solvers.pulp_solver import solve_with_pulp
from solvers.ortools_solver import solve_with_ortools
from solvers.optaplanner_solver import solve_with_optaplanner
from constraints.hard_constraints import validate_solution_hard
from utils.conflict_detector import detect_conflicts

app = FastAPI(title="Roster Optimization Engine", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

run_store = {}
last_run_info = {"solver": None, "time": None}


@app.get("/optimizer/health")
async def health():
    caps = get_solver_capabilities()
    return {
        "status": "healthy",
        "solvers_available": {k: v["available"] for k, v in caps.items()},
        "solver_capabilities": caps,
        "last_run": last_run_info
    }


@app.post("/optimizer/solve", response_model=RosterSolution)
async def solve(request: RosterSolveRequest):
    solver_name, reason = select_solver(request)
    solution = _run_solver(solver_name, request)
    solution.solver_selection_reason = reason

    last_run_info["solver"] = solver_name
    last_run_info["time"] = datetime.utcnow().isoformat()
    run_store[solution.run_id] = {"status": "completed", "solver": solver_name}

    return solution


@app.post("/optimizer/solve/ortools", response_model=RosterSolution)
async def solve_ortools(request: RosterSolveRequest):
    solution = solve_with_ortools(request)
    solution.solver_selection_reason = "Forced: OR-Tools CP-SAT"
    last_run_info["solver"] = "ortools"
    last_run_info["time"] = datetime.utcnow().isoformat()
    return solution


@app.post("/optimizer/solve/pulp", response_model=RosterSolution)
async def solve_pulp(request: RosterSolveRequest):
    solution = solve_with_pulp(request)
    solution.solver_selection_reason = "Forced: PuLP MILP"
    last_run_info["solver"] = "pulp"
    last_run_info["time"] = datetime.utcnow().isoformat()
    return solution


@app.post("/optimizer/solve/optaplanner", response_model=RosterSolution)
async def solve_optaplanner(request: RosterSolveRequest):
    solution = solve_with_optaplanner(request)
    solution.solver_selection_reason = "Forced: OptaPlanner metaheuristic"
    last_run_info["solver"] = "optaplanner"
    last_run_info["time"] = datetime.utcnow().isoformat()
    return solution


@app.get("/optimizer/status/{run_id}", response_model=RunStatus)
async def get_status(run_id: str):
    info = run_store.get(run_id)
    if not info:
        raise HTTPException(404, "Run not found")
    return RunStatus(
        run_id=run_id,
        status=info["status"],
        progress_percent=100 if info["status"] == "completed" else 50,
        solver_used=info.get("solver", "")
    )


@app.post("/optimizer/validate", response_model=ValidationResult)
async def validate(request: RosterSolveRequest):
    from solvers.greedy_solver import solve_greedy
    solution = solve_greedy(request)
    assignments = [a.model_dump() for a in solution.assignments]
    hard = validate_solution_hard(request, assignments)
    soft = detect_conflicts(request, assignments)

    from models.roster_output import Conflict
    return ValidationResult(
        valid=len(hard) == 0,
        hard_violations=[Conflict(**h) for h in hard],
        soft_warnings=[Conflict(**s) for s in soft if s.get("severity") == "amber"],
        total_hard=len(hard),
        total_soft=len([s for s in soft if s.get("severity") == "amber"])
    )


@app.post("/optimizer/compare", response_model=ComparisonResult)
async def compare(data: dict):
    sol_a = data.get("solution_a", {})
    sol_b = data.get("solution_b", {})

    qa = sol_a.get("scores", {}).get("solution_quality_percent", 0)
    qb = sol_b.get("scores", {}).get("solution_quality_percent", 0)
    stats_a = sol_a.get("statistics", {})
    stats_b = sol_b.get("statistics", {})

    return ComparisonResult(
        solution_a_quality=qa,
        solution_b_quality=qb,
        recommended="a" if qa >= qb else "b",
        differences={
            "quality_diff": round(qa - qb, 1),
            "cost_diff": round(
                stats_a.get("estimated_roster_cost", 0) - stats_b.get("estimated_roster_cost", 0), 2
            ),
            "fairness_diff": round(
                stats_a.get("fairness_index", 0) - stats_b.get("fairness_index", 0), 1
            ),
            "ot_diff": stats_a.get("ot_shifts", 0) - stats_b.get("ot_shifts", 0),
            "solver_a": sol_a.get("solver_used", ""),
            "solver_b": sol_b.get("solver_used", ""),
        }
    )


def _run_solver(solver_name: str, request: RosterSolveRequest) -> RosterSolution:
    if solver_name == "ortools":
        return solve_with_ortools(request)
    elif solver_name == "optaplanner":
        return solve_with_optaplanner(request)
    else:
        return solve_with_pulp(request)


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("OPTIMIZER_PORT", "8001"))
    uvicorn.run(app, host="0.0.0.0", port=port)
