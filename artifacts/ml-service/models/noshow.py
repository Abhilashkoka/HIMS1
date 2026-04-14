from typing import Dict, Any
import numpy as np
from utils.features import safe_float, safe_int, day_of_week_features


class NoshowHandler:
    FEATURE_NAMES = [
        "lead_time_days", "day_of_week", "is_weekend",
        "appointment_hour", "prior_noshow_rate",
        "prior_appointments", "is_new_patient",
    ]

    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        lead_time = safe_int(features.get("lead_time_days"), 3)
        distance_km = safe_float(features.get("distance_km"), 5.0)
        prior_noshow_rate = safe_float(features.get("prior_noshow_rate"), 0.1)
        prior_appointments = safe_int(features.get("prior_appointments"), 0)
        is_new_patient = 1 if features.get("is_new_patient") else 0

        dow = day_of_week_features(features.get("appointment_date"))
        day_of_week = dow["day_of_week"]
        is_weekend = dow["is_weekend"]
        appointment_hour = safe_int(features.get("appointment_hour"), 10)

        if is_fallback or model is None:
            risk = 0.10
            if lead_time > 14:
                risk += 0.10
            elif lead_time > 7:
                risk += 0.05
            if distance_km > 20:
                risk += 0.08
            elif distance_km > 10:
                risk += 0.04
            risk += prior_noshow_rate * 0.3
            if is_new_patient:
                risk += 0.05
            if is_weekend:
                risk += 0.03
            if appointment_hour < 8 or appointment_hour > 17:
                risk += 0.05
            if prior_appointments == 0:
                risk += 0.03
            probability = min(max(risk, 0.02), 0.95)
            confidence = 0.55
        else:
            X = np.array([[lead_time, day_of_week, is_weekend,
                          appointment_hour, prior_noshow_rate,
                          prior_appointments, is_new_patient]])
            try:
                probability = float(model.predict_proba(X)[0][1])
                confidence = 0.80
            except Exception:
                probability = float(model.predict(X)[0])
                confidence = 0.65

        risk_level = "high" if probability >= 0.4 else "medium" if probability >= 0.2 else "low"
        explanations = []
        actions = []

        if lead_time > 14:
            explanations.append(f"Long lead time ({lead_time} days)")
        if distance_km > 20:
            explanations.append(f"Long travel distance ({distance_km} km)")
        if prior_noshow_rate > 0.3:
            explanations.append(f"History of no-shows ({prior_noshow_rate:.0%})")
        if is_new_patient:
            explanations.append("New patient (higher baseline no-show risk)")
        if is_weekend:
            explanations.append("Weekend appointment")

        if not explanations:
            explanations.append("Low no-show risk indicators")

        if risk_level == "high":
            actions.extend([
                "Send SMS reminder 48h and 24h before appointment",
                "Call patient 24h before to confirm",
                "Consider overbooking this slot",
                "Offer teleconsultation alternative",
            ])
        elif risk_level == "medium":
            actions.extend([
                "Send SMS reminder 24h before appointment",
                "Flag for front-desk follow-up",
            ])
        else:
            actions.append("Standard reminder protocol")

        return {
            "prediction": risk_level,
            "probability": round(probability, 4),
            "confidence": round(confidence, 3),
            "risk_level": risk_level,
            "explanation": explanations,
            "recommended_actions": actions,
        }
