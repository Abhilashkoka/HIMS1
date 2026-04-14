from typing import Dict, Any
import numpy as np
from utils.features import safe_float, safe_int, calculate_cci


class LOSHandler:
    FEATURE_NAMES = [
        "age", "admission_type", "severity_score", "cci_score",
        "num_comorbidities", "has_surgery", "icu_admission",
        "abnormal_lab_count",
    ]

    ADMISSION_TYPE_MAP = {
        "elective": 0, "emergency": 1, "urgent": 2, "transfer": 3,
    }

    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        age = safe_int(features.get("age"), 50)
        admission_type = self.ADMISSION_TYPE_MAP.get(
            str(features.get("admission_type", "elective")).lower(), 0
        )
        severity = safe_int(features.get("severity_score"), 2)
        comorbidities = features.get("comorbidities", [])
        cci = calculate_cci(comorbidities)
        has_surgery = 1 if features.get("has_surgery") else 0
        icu_admission = 1 if features.get("icu_admission") else 0
        abnormal_labs = safe_int(features.get("abnormal_lab_count"), 0)

        if is_fallback or model is None:
            base_days = 3.0
            if admission_type == 1:
                base_days += 2.0
            elif admission_type == 2:
                base_days += 1.0
            base_days += severity * 0.8
            base_days += cci * 0.5
            if has_surgery:
                base_days += 2.0
            if icu_admission:
                base_days += 3.0
            base_days += abnormal_labs * 0.3
            if age >= 70:
                base_days *= 1.2
            elif age >= 60:
                base_days *= 1.1

            predicted_los = max(1.0, round(base_days, 1))
            confidence = 0.50
        else:
            X = np.array([[age, admission_type, severity, cci,
                          len(comorbidities), has_surgery, icu_admission, abnormal_labs]])
            try:
                predicted_los = max(1.0, round(float(model.predict(X)[0]), 1))
                confidence = 0.78
            except Exception:
                predicted_los = 5.0
                confidence = 0.40

        los_range_low = max(1, round(predicted_los * 0.7))
        los_range_high = round(predicted_los * 1.4)

        explanations = []
        actions = []

        if cci >= 4:
            explanations.append(f"High comorbidity burden (CCI={cci})")
        if icu_admission:
            explanations.append("ICU admission increases LOS")
        if has_surgery:
            explanations.append("Surgical case adds recovery time")
        if admission_type == 1:
            explanations.append("Emergency admission (typically longer stay)")
        if age >= 70:
            explanations.append(f"Advanced age ({age}) extends recovery")

        if not explanations:
            explanations.append("Standard case profile")

        if predicted_los >= 7:
            actions.extend([
                "Plan early discharge pathway",
                "Initiate discharge planning on day 1",
                "Schedule multidisciplinary team review",
                "Arrange post-discharge support",
            ])
        elif predicted_los >= 4:
            actions.extend([
                "Monitor for complications to prevent extended stay",
                "Begin discharge planning by day 2",
            ])
        else:
            actions.append("Standard care pathway")

        return {
            "prediction": predicted_los,
            "probability": round(1.0 / (1.0 + predicted_los / 10.0), 4),
            "confidence": round(confidence, 3),
            "predicted_los_days": predicted_los,
            "los_range": {"low": los_range_low, "high": los_range_high},
            "explanation": explanations,
            "recommended_actions": actions,
        }
