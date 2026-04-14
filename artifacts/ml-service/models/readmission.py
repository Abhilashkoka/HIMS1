from typing import Dict, Any
from sklearn.dummy import DummyClassifier
import numpy as np
from utils.features import safe_float, safe_int, calculate_cci


class ReadmissionHandler:
    FEATURE_NAMES = [
        "age", "cci_score", "num_comorbidities", "prior_admissions_12m",
        "los_days", "num_medications", "has_abnormal_labs", "discharge_disposition",
    ]

    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        age = safe_int(features.get("age"), 50)
        comorbidities = features.get("comorbidities", [])
        cci = calculate_cci(comorbidities)
        prior_admissions = safe_int(features.get("prior_admissions_12m"), 0)
        los_days = safe_int(features.get("los_days"), 3)
        num_medications = safe_int(features.get("num_medications"), 2)
        has_abnormal_labs = 1 if features.get("has_abnormal_labs") else 0
        discharge_disposition = safe_int(features.get("discharge_disposition"), 0)

        if is_fallback or model is None:
            risk_score = 0.0
            risk_score += min(age / 100.0, 0.15)
            risk_score += min(cci * 0.05, 0.25)
            risk_score += min(prior_admissions * 0.1, 0.2)
            risk_score += min(los_days * 0.02, 0.15)
            risk_score += min(num_medications * 0.01, 0.1)
            risk_score += has_abnormal_labs * 0.05
            risk_score += discharge_disposition * 0.05
            probability = min(max(risk_score, 0.05), 0.95)
            confidence = 0.55
        else:
            X = np.array([[age, cci, len(comorbidities), prior_admissions,
                          los_days, num_medications, has_abnormal_labs, discharge_disposition]])
            try:
                probability = float(model.predict_proba(X)[0][1])
                confidence = 0.80
            except Exception:
                probability = float(model.predict(X)[0])
                confidence = 0.65

        risk_level = "high" if probability >= 0.5 else "medium" if probability >= 0.25 else "low"
        explanations = []
        actions = []

        if cci >= 4:
            explanations.append(f"High Charlson Comorbidity Index ({cci})")
        if prior_admissions >= 2:
            explanations.append(f"{prior_admissions} prior admissions in last 12 months")
        if los_days >= 7:
            explanations.append(f"Extended length of stay ({los_days} days)")
        if age >= 70:
            explanations.append(f"Advanced age ({age})")
        if num_medications >= 5:
            explanations.append("Polypharmacy risk")

        if not explanations:
            explanations.append("No major risk factors identified")

        if risk_level == "high":
            actions.extend([
                "Schedule follow-up within 7 days of discharge",
                "Arrange transitional care coordination",
                "Medication reconciliation before discharge",
                "Patient education on warning signs",
            ])
        elif risk_level == "medium":
            actions.extend([
                "Schedule follow-up within 14 days",
                "Ensure discharge instructions are clear",
                "Consider home health referral",
            ])
        else:
            actions.append("Standard discharge protocol")

        return {
            "prediction": risk_level,
            "probability": round(probability, 4),
            "confidence": round(confidence, 3),
            "risk_level": risk_level,
            "cci_score": cci,
            "explanation": explanations,
            "recommended_actions": actions,
        }
