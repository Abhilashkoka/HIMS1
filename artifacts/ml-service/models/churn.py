from typing import Dict, Any
import numpy as np
from utils.features import safe_float, safe_int


class ChurnHandler:
    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        days_since_last_referral = safe_int(features.get("days_since_last_referral"), 30)
        total_referrals = safe_int(features.get("total_referrals"), 10)
        referrals_last_90d = safe_int(features.get("referrals_last_90d"), 3)
        referrals_last_180d = safe_int(features.get("referrals_last_180d"), 6)
        avg_monthly_referrals = safe_float(features.get("avg_monthly_referrals"), 2.0)
        revenue_from_partner = safe_float(features.get("revenue_from_partner"), 50000)
        satisfaction_score = safe_float(features.get("satisfaction_score"), 3.5)
        pending_payments = safe_float(features.get("pending_payments"), 0)
        partner_type = str(features.get("partner_type", "clinic")).lower()

        if referrals_last_180d > 0:
            recent_trend = referrals_last_90d / (referrals_last_180d / 2.0)
        else:
            recent_trend = 0.0

        if is_fallback or model is None:
            risk = 0.10

            if days_since_last_referral > 90:
                risk += 0.25
            elif days_since_last_referral > 60:
                risk += 0.15
            elif days_since_last_referral > 30:
                risk += 0.05

            if recent_trend < 0.5:
                risk += 0.15
            elif recent_trend < 0.8:
                risk += 0.08

            if satisfaction_score < 2.5:
                risk += 0.15
            elif satisfaction_score < 3.0:
                risk += 0.08

            if pending_payments > revenue_from_partner * 0.3:
                risk += 0.10

            if referrals_last_90d == 0 and total_referrals > 5:
                risk += 0.20

            probability = min(max(risk, 0.02), 0.95)
            confidence = 0.55
        else:
            X = np.array([[days_since_last_referral, total_referrals, referrals_last_90d,
                          referrals_last_180d, avg_monthly_referrals, revenue_from_partner,
                          satisfaction_score, pending_payments]])
            try:
                probability = float(model.predict_proba(X)[0][1])
                confidence = 0.78
            except Exception:
                probability = float(model.predict(X)[0])
                confidence = 0.60

        risk_level = "high" if probability >= 0.5 else "medium" if probability >= 0.25 else "low"

        explanations = []
        if days_since_last_referral > 60:
            explanations.append(f"No referrals for {days_since_last_referral} days")
        if recent_trend < 0.5 and referrals_last_180d > 0:
            explanations.append(f"Referral volume declining ({recent_trend:.0%} of previous rate)")
        if satisfaction_score < 3.0:
            explanations.append(f"Low satisfaction score ({satisfaction_score}/5)")
        if pending_payments > 0:
            explanations.append(f"Pending incentive payments: ₹{pending_payments:,.0f}")
        if referrals_last_90d == 0 and total_referrals > 5:
            explanations.append("Previously active partner gone silent")

        if not explanations:
            explanations.append("Partner relationship appears healthy")

        actions = []
        if risk_level == "high":
            actions.extend([
                "Schedule face-to-face meeting with partner",
                "Review and resolve any pending payments",
                "Discuss feedback on patient outcomes",
                "Offer enhanced incentive plan or partnership terms",
                "Assign dedicated relationship manager",
            ])
        elif risk_level == "medium":
            actions.extend([
                "Schedule phone call with partner",
                "Share patient outcome reports",
                "Review referral process for friction points",
            ])
        else:
            actions.append("Continue regular engagement activities")

        return {
            "prediction": risk_level,
            "probability": round(probability, 4),
            "confidence": round(confidence, 3),
            "risk_level": risk_level,
            "partner_metrics": {
                "days_since_last_referral": days_since_last_referral,
                "recent_trend_ratio": round(recent_trend, 2),
                "total_referrals": total_referrals,
                "referrals_last_90d": referrals_last_90d,
                "revenue_from_partner": revenue_from_partner,
            },
            "explanation": explanations,
            "recommended_actions": actions,
        }
