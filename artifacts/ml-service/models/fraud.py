from typing import Dict, Any
import numpy as np
from utils.features import safe_float, safe_int


class FraudHandler:
    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        bill_amount = safe_float(features.get("bill_amount"), 0)
        avg_bill_amount = safe_float(features.get("avg_bill_amount"), 5000)
        num_items = safe_int(features.get("num_items"), 1)
        avg_items = safe_float(features.get("avg_items_per_bill"), 5)
        duplicate_items = safe_int(features.get("duplicate_items"), 0)
        unbilled_services = safe_int(features.get("unbilled_services"), 0)
        bill_to_avg_ratio = bill_amount / avg_bill_amount if avg_bill_amount > 0 else 1.0
        after_hours = 1 if features.get("after_hours_billing") else 0
        frequent_amendments = safe_int(features.get("frequent_amendments"), 0)
        discount_percent = safe_float(features.get("discount_percent"), 0)

        if is_fallback or model is None:
            anomaly_score = 0.0

            if bill_to_avg_ratio > 3.0:
                anomaly_score += 0.3
            elif bill_to_avg_ratio > 2.0:
                anomaly_score += 0.15
            elif bill_to_avg_ratio < 0.2 and bill_amount > 0:
                anomaly_score += 0.1

            if duplicate_items > 0:
                anomaly_score += min(duplicate_items * 0.15, 0.3)

            if after_hours:
                anomaly_score += 0.1

            if frequent_amendments > 3:
                anomaly_score += 0.15
            elif frequent_amendments > 1:
                anomaly_score += 0.08

            if discount_percent > 50:
                anomaly_score += 0.15
            elif discount_percent > 30:
                anomaly_score += 0.08

            if num_items > avg_items * 3:
                anomaly_score += 0.1

            probability = min(max(anomaly_score, 0.01), 0.95)
            confidence = 0.50
        else:
            X = np.array([[bill_amount, avg_bill_amount, bill_to_avg_ratio,
                          num_items, avg_items, duplicate_items, after_hours,
                          frequent_amendments, discount_percent]])
            try:
                pred = model.predict(X)[0]
                scores = model.decision_function(X)[0]
                probability = max(0.01, min(0.99, 0.5 - scores * 0.1))
                confidence = 0.75
            except Exception:
                probability = 0.1
                confidence = 0.40

        if probability >= 0.5:
            risk_level = "high_anomaly"
        elif probability >= 0.25:
            risk_level = "suspicious"
        else:
            risk_level = "normal"

        explanations = []
        if bill_to_avg_ratio > 2.0:
            explanations.append(f"Bill amount is {bill_to_avg_ratio:.1f}x the average")
        if duplicate_items > 0:
            explanations.append(f"{duplicate_items} duplicate billing items detected")
        if after_hours:
            explanations.append("Bill created outside business hours")
        if frequent_amendments > 1:
            explanations.append(f"{frequent_amendments} amendments to this bill")
        if discount_percent > 30:
            explanations.append(f"Unusually high discount ({discount_percent}%)")

        if not explanations:
            explanations.append("No anomalous billing patterns detected")

        actions = []
        if risk_level == "high_anomaly":
            actions.extend([
                "Flag for immediate audit review",
                "Freeze bill modifications pending investigation",
                "Cross-check with clinical records",
                "Notify billing supervisor",
            ])
        elif risk_level == "suspicious":
            actions.extend([
                "Queue for periodic audit review",
                "Verify billing items against clinical documentation",
            ])
        else:
            actions.append("No action required")

        return {
            "prediction": risk_level,
            "probability": round(probability, 4),
            "confidence": round(confidence, 3),
            "risk_level": risk_level,
            "anomaly_indicators": {
                "bill_to_avg_ratio": round(bill_to_avg_ratio, 2),
                "duplicate_items": duplicate_items,
                "after_hours": bool(after_hours),
                "amendments": frequent_amendments,
                "discount_percent": discount_percent,
            },
            "explanation": explanations,
            "recommended_actions": actions,
        }
