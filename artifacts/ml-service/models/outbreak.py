from typing import Dict, Any, List
from utils.features import safe_float, safe_int
from collections import Counter


class OutbreakHandler:
    NOTIFIABLE_DISEASES = [
        "cholera", "plague", "yellow_fever", "dengue", "malaria",
        "typhoid", "hepatitis_a", "hepatitis_b", "hepatitis_e",
        "measles", "diphtheria", "pertussis", "meningitis",
        "acute_flaccid_paralysis", "chikungunya", "leptospirosis",
        "japanese_encephalitis", "kala_azar", "tuberculosis",
    ]

    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        diagnosis_counts = features.get("diagnosis_counts", {})
        baseline_counts = features.get("baseline_counts", {})
        period_days = safe_int(features.get("period_days"), 7)
        geographic_area = features.get("geographic_area", "unknown")

        clusters = []
        outbreak_signal = False
        idsp_required = False
        max_ratio = 0.0

        for disease, count in diagnosis_counts.items():
            count = safe_int(count, 0)
            baseline = safe_float(baseline_counts.get(disease, count * 0.5), max(count * 0.5, 1))

            if baseline <= 0:
                baseline = 1.0
            ratio = count / baseline

            if ratio > max_ratio:
                max_ratio = ratio

            if ratio >= 2.0:
                clusters.append({
                    "disease": disease,
                    "count": count,
                    "expected": round(baseline, 1),
                    "ratio": round(ratio, 2),
                    "geographic_area": geographic_area,
                })

                if ratio >= 3.0:
                    outbreak_signal = True

                disease_lower = disease.lower().replace(" ", "_").replace("-", "_")
                if disease_lower in self.NOTIFIABLE_DISEASES:
                    idsp_required = True

        if outbreak_signal:
            risk_level = "outbreak_detected"
            probability = min(0.95, 0.6 + (max_ratio - 3) * 0.1)
        elif clusters:
            risk_level = "elevated"
            probability = min(0.6, 0.3 + len(clusters) * 0.1)
        else:
            risk_level = "normal"
            probability = 0.05

        confidence = 0.70 if period_days >= 7 else 0.50

        explanations = []
        for c in clusters[:5]:
            explanations.append(
                f"{c['disease']}: {c['count']} cases vs {c['expected']} expected "
                f"({c['ratio']}x baseline) in {c['geographic_area']}"
            )

        if not explanations:
            explanations.append(f"No unusual disease patterns detected in {period_days}-day period")

        actions = []
        if outbreak_signal:
            actions.extend([
                "ALERT: Potential outbreak detected",
                "Notify District Surveillance Officer immediately",
                "Activate outbreak response protocol",
                "Begin active case search in affected area",
                "Ensure adequate supplies (testing kits, medications)",
            ])
            if idsp_required:
                actions.insert(1, "MANDATORY: File IDSP (P/L/S) form within 24 hours")
        elif clusters:
            actions.extend([
                "Increase surveillance for identified diseases",
                "Review infection control measures",
                "Monitor trend over next 3-5 days",
            ])
            if idsp_required:
                actions.append("Prepare IDSP notification as precaution")
        else:
            actions.append("Continue routine disease surveillance")

        contact_tracing = outbreak_signal and any(
            c["ratio"] >= 3.0 for c in clusters
        )

        return {
            "prediction": risk_level,
            "probability": round(probability, 4),
            "confidence": round(confidence, 3),
            "risk_level": risk_level,
            "outbreak_signal": outbreak_signal,
            "clusters": clusters[:10],
            "idsp_reporting_required": idsp_required,
            "contact_tracing_recommended": contact_tracing,
            "period_days": period_days,
            "explanation": explanations,
            "recommended_actions": actions,
        }
