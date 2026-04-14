from typing import Dict, Any, List
import numpy as np
from utils.features import safe_float, safe_int, day_of_week_features


class DemandHandler:
    DOW_MULTIPLIERS = [1.15, 1.10, 1.05, 1.00, 0.95, 0.70, 0.60]

    def create_fallback(self):
        return None

    def predict(self, model: Any, features: Dict[str, Any], is_fallback: bool) -> Dict[str, Any]:
        procedure_type = features.get("procedure_type", "general_consultation")
        historical_counts = features.get("historical_daily_counts", [])
        forecast_days = safe_int(features.get("forecast_days"), 14)
        department = features.get("department", "general")

        if not historical_counts:
            historical_counts = [20] * 14

        values = [safe_float(v) for v in historical_counts]
        n = len(values)

        if n < 3:
            avg = np.mean(values) if values else 20
            forecast = []
            for d in range(min(forecast_days, 30)):
                dow_mult = self.DOW_MULTIPLIERS[d % 7]
                forecast.append(round(avg * dow_mult))
            confidence = 0.35
        else:
            window = min(7, n)
            moving_avg = np.mean(values[-window:])

            if n >= 14:
                dow_pattern = []
                for i in range(7):
                    day_vals = [values[j] for j in range(i, n, 7) if j < n]
                    dow_pattern.append(np.mean(day_vals) / moving_avg if moving_avg > 0 else 1.0)
            else:
                dow_pattern = self.DOW_MULTIPLIERS.copy()

            if n >= 5:
                x = np.arange(n)
                coeffs = np.polyfit(x, values, 1)
                slope = coeffs[0]
            else:
                slope = 0

            forecast = []
            for d in range(min(forecast_days, 30)):
                base = moving_avg + slope * (d + 1)
                dow_mult = dow_pattern[d % 7]
                day_forecast = max(0, round(base * dow_mult))
                forecast.append(day_forecast)

            confidence = min(0.70, 0.40 + n * 0.01)

        peak_day_idx = int(np.argmax(forecast)) if forecast else 0
        low_day_idx = int(np.argmin(forecast)) if forecast else 0
        avg_demand = round(np.mean(forecast), 1) if forecast else 0
        total_demand = sum(forecast)
        peak_demand = max(forecast) if forecast else 0
        low_demand = min(forecast) if forecast else 0

        day_names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

        explanations = [
            f"Forecasting {procedure_type} demand for {department} department",
            f"Based on {n} days of historical data",
            f"Average daily demand: {avg_demand}",
            f"Peak demand expected on {day_names[peak_day_idx % 7]} ({peak_demand})",
            f"Lowest demand on {day_names[low_day_idx % 7]} ({low_demand})",
        ]

        actions = []
        if peak_demand > avg_demand * 1.5:
            actions.append(f"Staff up on peak days ({day_names[peak_day_idx % 7]})")
        if low_demand < avg_demand * 0.5:
            actions.append(f"Consider reduced scheduling on {day_names[low_day_idx % 7]}")

        actions.extend([
            f"Ensure {peak_demand} slots available on peak days",
            "Review equipment and room availability for forecast period",
        ])

        if n < 14:
            actions.append("Collect more historical data for improved accuracy")

        return {
            "prediction": total_demand,
            "probability": round(confidence, 4),
            "confidence": round(confidence, 3),
            "demand_summary": {
                "total_forecast": total_demand,
                "average_daily": avg_demand,
                "peak_demand": peak_demand,
                "low_demand": low_demand,
                "forecast_days": len(forecast),
                "procedure_type": procedure_type,
                "department": department,
            },
            "daily_forecast": forecast,
            "explanation": explanations,
            "recommended_actions": actions,
        }
