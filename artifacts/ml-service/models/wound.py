from typing import Dict, Any
from utils.features import safe_float, safe_int, exponential_decay_area


class WoundHandler:
    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        initial_area = safe_float(features.get("initial_area_cm2"), 10.0)
        current_area = safe_float(features.get("current_area_cm2"), 8.0)
        days_since_onset = safe_int(features.get("days_since_onset"), 7)
        wound_type = str(features.get("wound_type", "surgical")).lower()
        patient_age = safe_int(features.get("patient_age"), 50)
        has_diabetes = 1 if features.get("has_diabetes") else 0
        has_infection = 1 if features.get("has_infection") else 0
        nutrition_status = str(features.get("nutrition_status", "adequate")).lower()

        decay = exponential_decay_area(initial_area, current_area, days_since_onset)
        decay_rate = decay["decay_rate"]
        predicted_heal_days = decay["predicted_heal_days"]
        stalled = decay["stalled"]

        if has_diabetes:
            predicted_heal_days = int(predicted_heal_days * 1.4)
        if has_infection:
            predicted_heal_days = int(predicted_heal_days * 1.5)
            stalled = True
        if patient_age >= 70:
            predicted_heal_days = int(predicted_heal_days * 1.2)
        if nutrition_status == "poor":
            predicted_heal_days = int(predicted_heal_days * 1.3)

        if stalled or has_infection:
            trajectory = "stalled"
            probability = 0.3
        elif decay_rate > 0.05:
            trajectory = "healing_well"
            probability = 0.85
        elif decay_rate > 0.02:
            trajectory = "slow_healing"
            probability = 0.6
        else:
            trajectory = "stalled"
            probability = 0.3

        confidence = 0.65 if days_since_onset >= 7 else 0.45

        reduction_pct = round((1 - current_area / initial_area) * 100, 1) if initial_area > 0 else 0

        explanations = []
        if stalled and not has_infection:
            explanations.append("Wound healing has stalled (<5% weekly reduction)")
        if has_infection:
            explanations.append("Active infection impeding wound healing")
        if has_diabetes:
            explanations.append("Diabetes impairs wound healing")
        if patient_age >= 70:
            explanations.append("Advanced age slows healing")
        if nutrition_status == "poor":
            explanations.append("Poor nutrition status affects healing")
        if trajectory == "healing_well":
            explanations.append(f"Good progress: {reduction_pct}% area reduction in {days_since_onset} days")

        if not explanations:
            explanations.append("Wound healing progressing normally")

        actions = []
        if trajectory == "stalled":
            actions.extend([
                "Review wound care protocol",
                "Consider wound bed preparation techniques",
                "Assess for underlying infection",
                "Nutritional assessment and supplementation",
                "Consider advanced wound care (VAC, growth factors)",
            ])
            if has_infection:
                actions.insert(0, "Treat active infection before wound optimization")
        elif trajectory == "slow_healing":
            actions.extend([
                "Optimize wound environment",
                "Review dressing protocol",
                "Ensure adequate nutrition",
                "Follow up in 1 week",
            ])
        else:
            actions.extend([
                "Continue current wound care protocol",
                "Next assessment in 1-2 weeks",
            ])

        return {
            "prediction": trajectory,
            "probability": round(probability, 4),
            "confidence": round(confidence, 3),
            "trajectory": trajectory,
            "wound_metrics": {
                "initial_area_cm2": initial_area,
                "current_area_cm2": current_area,
                "reduction_percent": reduction_pct,
                "days_since_onset": days_since_onset,
                "decay_rate": decay_rate,
                "predicted_heal_days": predicted_heal_days,
                "weekly_reduction_pct": decay.get("weekly_reduction_pct", 0),
            },
            "explanation": explanations,
            "recommended_actions": actions,
        }
