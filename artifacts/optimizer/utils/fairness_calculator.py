from typing import List, Dict
import statistics


def calculate_fairness_index(staff_night_counts: Dict[int, int], staff_weekend_counts: Dict[int, int]) -> float:
    scores = []

    if staff_night_counts:
        counts = list(staff_night_counts.values())
        if len(counts) >= 2:
            mean_val = statistics.mean(counts)
            std_val = statistics.stdev(counts)
            if mean_val > 0:
                cv = std_val / mean_val
                scores.append(max(0, 100 - cv * 100))
            else:
                scores.append(100)
        else:
            scores.append(100)

    if staff_weekend_counts:
        counts = list(staff_weekend_counts.values())
        if len(counts) >= 2:
            mean_val = statistics.mean(counts)
            std_val = statistics.stdev(counts)
            if mean_val > 0:
                cv = std_val / mean_val
                scores.append(max(0, 100 - cv * 100))
            else:
                scores.append(100)
        else:
            scores.append(100)

    return statistics.mean(scores) if scores else 100.0


def calculate_night_shift_std(staff_night_counts: Dict[int, int]) -> float:
    if not staff_night_counts:
        return 0
    counts = list(staff_night_counts.values())
    if len(counts) < 2:
        return 0
    return round(statistics.stdev(counts), 2)


def calculate_weekend_shift_std(staff_weekend_counts: Dict[int, int]) -> float:
    if not staff_weekend_counts:
        return 0
    counts = list(staff_weekend_counts.values())
    if len(counts) < 2:
        return 0
    return round(statistics.stdev(counts), 2)
