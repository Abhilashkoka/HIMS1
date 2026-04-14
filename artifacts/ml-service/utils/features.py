import math
from typing import Dict, Any, List, Optional
from datetime import datetime


def safe_float(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    try:
        return float(val)
    except (ValueError, TypeError):
        return default


def safe_int(val: Any, default: int = 0) -> int:
    if val is None:
        return default
    try:
        return int(val)
    except (ValueError, TypeError):
        return default


def calculate_cci(comorbidities: List[str]) -> int:
    cci_weights = {
        "myocardial_infarction": 1, "congestive_heart_failure": 1,
        "peripheral_vascular_disease": 1, "cerebrovascular_disease": 1,
        "dementia": 1, "chronic_pulmonary_disease": 1,
        "rheumatic_disease": 1, "peptic_ulcer_disease": 1,
        "mild_liver_disease": 1, "diabetes_without_complications": 1,
        "diabetes_with_complications": 2, "hemiplegia": 2,
        "renal_disease": 2, "malignancy": 2, "moderate_liver_disease": 3,
        "metastatic_solid_tumor": 6, "aids_hiv": 6,
    }
    if not comorbidities:
        return 0
    score = 0
    for c in comorbidities:
        key = c.lower().replace(" ", "_").replace("-", "_")
        score += cci_weights.get(key, 1)
    return score


def calculate_mews(vitals: Dict[str, Any]) -> Dict[str, Any]:
    score = 0
    breakdown = {}

    sbp = safe_float(vitals.get("systolic_bp"))
    if sbp > 0:
        if sbp <= 70:
            s = 3
        elif sbp <= 80:
            s = 2
        elif sbp <= 100:
            s = 1
        elif sbp <= 199:
            s = 0
        else:
            s = 2
        score += s
        breakdown["systolic_bp"] = s

    hr = safe_float(vitals.get("heart_rate"))
    if hr > 0:
        if hr < 40:
            s = 2
        elif hr <= 50:
            s = 1
        elif hr <= 100:
            s = 0
        elif hr <= 110:
            s = 1
        elif hr <= 129:
            s = 2
        else:
            s = 3
        score += s
        breakdown["heart_rate"] = s

    rr = safe_float(vitals.get("respiratory_rate"))
    if rr > 0:
        if rr < 9:
            s = 2
        elif rr <= 14:
            s = 0
        elif rr <= 20:
            s = 1
        elif rr <= 29:
            s = 2
        else:
            s = 3
        score += s
        breakdown["respiratory_rate"] = s

    temp = safe_float(vitals.get("temperature"))
    if temp > 0:
        if temp < 35.0:
            s = 2
        elif temp <= 38.4:
            s = 0
        else:
            s = 2
        score += s
        breakdown["temperature"] = s

    avpu = str(vitals.get("avpu", "A")).upper()
    avpu_map = {"A": 0, "V": 1, "P": 2, "U": 3}
    s = avpu_map.get(avpu, 0)
    score += s
    breakdown["avpu"] = s

    spo2 = safe_float(vitals.get("spo2"))
    if spo2 > 0:
        if spo2 >= 96:
            s = 0
        elif spo2 >= 94:
            s = 1
        elif spo2 >= 92:
            s = 2
        else:
            s = 3
        score += s
        breakdown["spo2"] = s

    urine = safe_float(vitals.get("urine_output_ml_hr"))
    if urine > 0:
        if urine >= 45:
            s = 0
        elif urine >= 30:
            s = 1
        elif urine >= 15:
            s = 2
        else:
            s = 3
        score += s
        breakdown["urine_output"] = s

    return {"total_score": score, "breakdown": breakdown}


def day_of_week_features(date_str: Optional[str] = None) -> Dict[str, int]:
    if date_str:
        try:
            dt = datetime.fromisoformat(str(date_str).replace("Z", "+00:00"))
        except (ValueError, TypeError):
            dt = datetime.now()
    else:
        dt = datetime.now()

    dow = dt.weekday()
    return {
        "day_of_week": dow,
        "is_weekend": 1 if dow >= 5 else 0,
        "is_monday": 1 if dow == 0 else 0,
    }


def exponential_decay_area(initial_area: float, current_area: float, days: int) -> Dict[str, Any]:
    if days <= 0 or initial_area <= 0:
        return {"decay_rate": 0.0, "predicted_heal_days": 999, "stalled": False}

    ratio = max(current_area / initial_area, 0.001)
    decay_rate = -math.log(ratio) / days

    if decay_rate <= 0.001:
        return {"decay_rate": 0.0, "predicted_heal_days": 999, "stalled": True}

    target_ratio = 0.05
    predicted_days = -math.log(target_ratio) / decay_rate

    weekly_reduction = 1 - math.exp(-decay_rate * 7)
    stalled = weekly_reduction < 0.05

    return {
        "decay_rate": round(decay_rate, 4),
        "predicted_heal_days": round(predicted_days),
        "weekly_reduction_pct": round(weekly_reduction * 100, 1),
        "stalled": stalled,
    }
