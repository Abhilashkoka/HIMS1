from typing import Dict, Any, List
import numpy as np
from utils.features import safe_float, safe_int


class RevenueHandler:
    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        historical_revenue = features.get("historical_revenue", [])
        forecast_days = safe_int(features.get("forecast_days"), 30)
        department = features.get("department", "all")

        if not historical_revenue:
            historical_revenue = [100000] * 12

        values = [safe_float(v) for v in historical_revenue]
        n = len(values)

        if n < 2:
            avg = values[0] if values else 100000
            forecast = [round(avg)] * min(forecast_days, 90)
            trend = "stable"
            confidence = 0.30
        else:
            avg = np.mean(values)
            recent_avg = np.mean(values[-min(3, n):])
            overall_avg = np.mean(values)

            if n >= 7:
                weekly_pattern = []
                for i in range(7):
                    day_vals = [values[j] for j in range(i, n, 7)]
                    weekly_pattern.append(np.mean(day_vals) / avg if avg > 0 else 1.0)
            else:
                weekly_pattern = [1.0] * 7

            if n >= 3:
                x = np.arange(n)
                coeffs = np.polyfit(x, values, 1)
                slope = coeffs[0]
            else:
                slope = 0

            forecast = []
            for d in range(min(forecast_days, 90)):
                base = recent_avg + slope * (d + 1)
                seasonal_mult = weekly_pattern[d % 7]
                day_forecast = max(0, base * seasonal_mult)
                forecast.append(round(day_forecast, 2))

            if slope > avg * 0.01:
                trend = "increasing"
            elif slope < -avg * 0.01:
                trend = "decreasing"
            else:
                trend = "stable"

            confidence = min(0.75, 0.4 + n * 0.01)

        total_forecast = round(sum(forecast), 2)
        avg_daily = round(total_forecast / max(len(forecast), 1), 2)

        explanations = []
        if trend == "increasing":
            explanations.append(f"Revenue trend is upward for {department}")
        elif trend == "decreasing":
            explanations.append(f"Revenue trend is declining for {department}")
        else:
            explanations.append(f"Revenue is stable for {department}")

        if n < 30:
            explanations.append(f"Limited historical data ({n} points) - forecast accuracy will improve with more data")

        actions = []
        if trend == "decreasing":
            actions.extend([
                "Review department-wise revenue breakdown",
                "Analyze patient volume trends",
                "Check for seasonal patterns or external factors",
                "Consider targeted marketing for underperforming services",
            ])
        elif trend == "increasing":
            actions.extend([
                "Ensure capacity to handle growing demand",
                "Review staffing levels for projected volume",
            ])
        else:
            actions.append("Continue monitoring revenue trends weekly")

        return {
            "prediction": total_forecast,
            "probability": round(confidence, 4),
            "confidence": round(confidence, 3),
            "forecast_summary": {
                "total": total_forecast,
                "average_daily": avg_daily,
                "trend": trend,
                "forecast_days": len(forecast),
            },
            "daily_forecast": forecast[:30],
            "explanation": explanations,
            "recommended_actions": actions,
        }
