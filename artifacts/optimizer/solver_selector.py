from models.roster_input import RosterSolveRequest


def select_solver(request: RosterSolveRequest) -> tuple:
    override = request.metadata.solver_config.override

    if override and override != "auto":
        return override, f"Manual override: {override} solver selected"

    total_staff = len(request.staff)
    dept_count = len(request.departments)
    branch_count = len(request.metadata.branch_ids)
    multi_branch = request.multi_branch_config.enabled

    if multi_branch and branch_count >= 3 and total_staff >= 500:
        return "optaplanner", (
            f"Enterprise multi-branch: {total_staff} staff, "
            f"{branch_count} branches - using OptaPlanner"
        )

    if total_staff >= 100 and dept_count >= 5:
        return "ortools", (
            f"Mid-large hospital: {total_staff} staff, "
            f"{dept_count} departments - using OR-Tools CP-SAT"
        )

    return "pulp", (
        f"Small hospital: {total_staff} staff, "
        f"{dept_count} departments - using PuLP MILP"
    )


def get_solver_capabilities():
    return {
        "pulp": {
            "max_staff_recommended": 100,
            "max_branches": 1,
            "avg_solve_time": "10-30 seconds",
            "solution_type": "Optimal (MILP)",
            "complexity": "Low",
            "python_package": "pulp",
            "available": _check_pulp(),
            "pros": "Exact optimal solution, simple setup",
            "cons": "Slow for large problems"
        },
        "ortools": {
            "max_staff_recommended": 500,
            "max_branches": 3,
            "avg_solve_time": "15-60 seconds",
            "solution_type": "Near-optimal (CP-SAT)",
            "complexity": "Medium",
            "python_package": "ortools",
            "available": _check_ortools(),
            "pros": "Fast, highly scalable, great for complex constraints",
            "cons": "May not be globally optimal (time-limited)"
        },
        "optaplanner": {
            "max_staff_recommended": 10000,
            "max_branches": "unlimited",
            "avg_solve_time": "60-300 seconds",
            "solution_type": "Best-found (metaheuristic)",
            "complexity": "High",
            "python_package": "optapy",
            "available": True,
            "pros": "Best for very large multi-branch, highly configurable",
            "cons": "Longer setup, longer solve time, needs more memory"
        }
    }


def _check_pulp():
    try:
        import pulp
        return True
    except ImportError:
        return False


def _check_ortools():
    try:
        from ortools.sat.python import cp_model
        return True
    except ImportError:
        return False
