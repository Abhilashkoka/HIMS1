import os
import sys
import time
import logging
from typing import Optional, Dict, Any, List
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from models.manager import ModelManager, MODEL_NAMES

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(levelname)s: %(message)s")
logger = logging.getLogger("ml-service")

manager = ModelManager()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Loading ML models...")
    start = time.time()
    manager.load_all()
    elapsed = round(time.time() - start, 2)
    logger.info(f"All models loaded in {elapsed}s")
    yield
    logger.info("ML service shutting down")


app = FastAPI(
    title="HIMS ML Prediction Service",
    description="Local machine learning predictions for clinical and operational use. "
                "10 models: readmission, no-show, LOS, deterioration, revenue, fraud, wound, outbreak, churn, demand.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class MLRequest(BaseModel):
    model_name: str = Field(..., description="One of: readmission, noshow, los, deterioration, revenue, fraud, wound, outbreak, churn, demand")
    features: Dict[str, Any] = Field(default_factory=dict, description="Model-specific input features")
    org_id: int = Field(default=1, description="Organization ID for multi-tenant isolation")
    branch_id: int = Field(default=1, description="Branch ID for multi-tenant isolation")


class MLResponse(BaseModel):
    success: bool
    model_name: str
    prediction: Any
    probability: float
    confidence: float
    risk_level: Optional[str] = None
    explanation: List[str] = []
    recommended_actions: List[str] = []
    model_source: str = "fallback"
    org_id: int = 1
    branch_id: int = 1
    latency_ms: int = 0
    details: Dict[str, Any] = {}


@app.post("/ml/predict", response_model=MLResponse)
async def predict(request: MLRequest):
    start = time.time()

    if request.model_name not in MODEL_NAMES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown model: {request.model_name}. Available: {MODEL_NAMES}"
        )

    try:
        result = manager.predict(request.model_name, request.features, request.org_id, request.branch_id)
    except Exception as e:
        logger.error(f"Prediction error for {request.model_name}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Prediction failed: {str(e)}")

    latency_ms = int((time.time() - start) * 1000)

    known_keys = {"prediction", "probability", "confidence", "risk_level",
                  "explanation", "recommended_actions", "model_name", "model_source",
                  "org_id", "branch_id"}
    details = {k: v for k, v in result.items() if k not in known_keys}

    return MLResponse(
        success=True,
        model_name=result.get("model_name", request.model_name),
        prediction=result.get("prediction"),
        probability=result.get("probability", 0.0),
        confidence=result.get("confidence", 0.0),
        risk_level=result.get("risk_level"),
        explanation=result.get("explanation", []),
        recommended_actions=result.get("recommended_actions", []),
        model_source=result.get("model_source", "unknown"),
        org_id=result.get("org_id", request.org_id),
        branch_id=result.get("branch_id", request.branch_id),
        latency_ms=latency_ms,
        details=details,
    )


@app.post("/ml/batch")
async def batch_predict(requests: List[MLRequest]):
    results = []
    for req in requests[:20]:
        try:
            result = await predict(req)
            results.append(result)
        except HTTPException as e:
            results.append({
                "success": False,
                "model_name": req.model_name,
                "error": e.detail,
            })
        except Exception as e:
            results.append({
                "success": False,
                "model_name": req.model_name,
                "error": str(e),
            })
    return {"results": results, "count": len(results)}


@app.get("/ml/health")
async def health():
    model_status = manager.get_status()
    loaded_count = sum(1 for v in model_status.values() if v["loaded"])
    return {
        "status": "healthy",
        "service": "ml-prediction-service",
        "version": "1.0.0",
        "models_loaded": loaded_count,
        "total_models": len(MODEL_NAMES),
        "available_models": MODEL_NAMES,
        "model_status": model_status,
    }


@app.get("/ml/models")
async def list_models():
    return {
        "models": MODEL_NAMES,
        "details": {
            "readmission": {
                "description": "30-day hospital readmission risk prediction",
                "features": ["age", "comorbidities", "prior_admissions_12m", "los_days", "num_medications", "has_abnormal_labs"],
            },
            "noshow": {
                "description": "Appointment no-show probability prediction",
                "features": ["lead_time_days", "distance_km", "prior_noshow_rate", "appointment_date", "is_new_patient"],
            },
            "los": {
                "description": "Length of stay prediction (days)",
                "features": ["age", "admission_type", "severity_score", "comorbidities", "has_surgery", "icu_admission"],
            },
            "deterioration": {
                "description": "Patient deterioration risk (MEWS-based)",
                "features": ["systolic_bp", "heart_rate", "respiratory_rate", "temperature", "avpu", "spo2", "urine_output_ml_hr"],
            },
            "revenue": {
                "description": "Revenue forecasting with time-series analysis",
                "features": ["historical_revenue", "forecast_days", "department"],
            },
            "fraud": {
                "description": "Billing fraud/anomaly detection",
                "features": ["bill_amount", "avg_bill_amount", "duplicate_items", "after_hours_billing", "discount_percent"],
            },
            "wound": {
                "description": "Wound healing trajectory prediction",
                "features": ["initial_area_cm2", "current_area_cm2", "days_since_onset", "wound_type", "has_diabetes", "has_infection"],
            },
            "outbreak": {
                "description": "Disease outbreak detection with IDSP reporting",
                "features": ["diagnosis_counts", "baseline_counts", "period_days", "geographic_area"],
            },
            "churn": {
                "description": "Referral partner churn risk prediction",
                "features": ["days_since_last_referral", "total_referrals", "referrals_last_90d", "satisfaction_score"],
            },
            "demand": {
                "description": "Procedure/appointment demand forecasting",
                "features": ["procedure_type", "historical_daily_counts", "forecast_days", "department"],
            },
        },
    }


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("ML_SERVICE_PORT", "8002"))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
