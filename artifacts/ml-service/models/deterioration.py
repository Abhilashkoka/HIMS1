from typing import Dict, Any
from utils.features import safe_float, calculate_mews


class DeteriorationHandler:
    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        vitals = {
            "systolic_bp": features.get("systolic_bp"),
            "heart_rate": features.get("heart_rate"),
            "respiratory_rate": features.get("respiratory_rate"),
            "temperature": features.get("temperature"),
            "avpu": features.get("avpu", "A"),
            "spo2": features.get("spo2"),
            "urine_output_ml_hr": features.get("urine_output_ml_hr"),
        }

        mews = calculate_mews(vitals)
        total_score = mews["total_score"]
        breakdown = mews["breakdown"]

        if total_score >= 7:
            risk_level = "critical"
            probability = min(0.95, 0.7 + total_score * 0.03)
        elif total_score >= 5:
            risk_level = "high"
            probability = 0.5 + (total_score - 5) * 0.1
        elif total_score >= 3:
            risk_level = "medium"
            probability = 0.2 + (total_score - 3) * 0.1
        else:
            risk_level = "low"
            probability = max(0.05, total_score * 0.05)

        confidence = 0.85

        explanations = []
        for param, score in breakdown.items():
            if score >= 2:
                explanations.append(f"{param.replace('_', ' ').title()}: critically abnormal (score {score})")
            elif score >= 1:
                explanations.append(f"{param.replace('_', ' ').title()}: mildly abnormal (score {score})")

        if not explanations:
            explanations.append("All vital parameters within normal limits")

        actions = []
        if risk_level == "critical":
            actions.extend([
                "IMMEDIATE: Call Medical Emergency Team (MET)",
                "Continuous vital sign monitoring",
                "Senior doctor review within 15 minutes",
                "Prepare for possible ICU transfer",
                "Establish IV access if not already done",
            ])
        elif risk_level == "high":
            actions.extend([
                "Increase monitoring frequency to every 30 minutes",
                "Senior doctor review within 1 hour",
                "Consider ICU outreach team review",
                "Reassess fluid status and medications",
            ])
        elif risk_level == "medium":
            actions.extend([
                "Increase monitoring to hourly",
                "Inform on-call doctor",
                "Reassess in 2 hours",
            ])
        else:
            actions.append("Continue routine 4-hourly observations")

        return {
            "prediction": risk_level,
            "probability": round(probability, 4),
            "confidence": round(confidence, 3),
            "risk_level": risk_level,
            "mews_score": total_score,
            "mews_breakdown": breakdown,
            "explanation": explanations,
            "recommended_actions": actions,
        }
