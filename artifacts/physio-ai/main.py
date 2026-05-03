"""
physio-ai — Physiotherapy AI microservice (Phase 10).

A small FastAPI app that exposes the 16 AI functions called for in the
physio addon spec. Implementations are rule-based fallbacks; when real
MedGemma / Gemma 4 / MedASR endpoints are deployed, swap each function
in `ai_functions.py` and the wire shape stays identical.

The HMIS API server is the only client. It calls these endpoints
server-to-server (no proxy routing, no CORS in practice — wide-open
CORS is set anyway to make local debugging easier).

Environment:
  PORT        — uvicorn bind port (defaults to 8003 for parity with the
                spec which assumes Gemma 4 on 8003).
"""
from __future__ import annotations

import logging
import os
from typing import Any, Dict, List, Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import ai_functions as f


SERVICE_NAME = "physio-ai"
SERVICE_VERSION = "1.0.0"

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(levelname)s: %(message)s")
log = logging.getLogger(SERVICE_NAME)


app = FastAPI(
    title="MedCore Physio AI Service",
    description=(
        "Rule-based fallback implementations of the 16 physiotherapy AI "
        "functions (Section 3 of the addon spec). Drop-in replaceable "
        "with real LLM-backed endpoints — wire shape is stable."
    ),
    version=SERVICE_VERSION,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ─── Health/info ────────────────────────────────────────────────
@app.get("/health")
def health() -> Dict[str, Any]:
    return {"status": "healthy", "service": SERVICE_NAME, "version": SERVICE_VERSION}


@app.get("/info")
def info() -> Dict[str, Any]:
    return {
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
        "status": "healthy",
        "models": {"engine": "rule_engine"},
        "features": {"llm": False, "rule_engine": True, "fallback_only": True},
        "functions": [
            "suggestAssessmentTools", "generateTreatmentPlan", "generateSoapNotes",
            "analyseProgressTrajectory", "suggestIpdProtocol", "checkPhaseAdvancement",
            "predictNoShow", "monitorHepCompliance", "interpretOutcomeScore",
            "generateDischargeSummary", "predictRecoveryTimeline", "suggestHepExercises",
            "analyseMovementVideo", "generateMultilingualContent",
            "generateSurgeonAlert", "generatePopulationAnalytics",
        ],
    }


# ─── Pydantic request bodies ────────────────────────────────────
class _Lax(BaseModel):
    class Config:
        extra = "allow"


class AssessmentToolsReq(_Lax):
    body_region: str
    diagnosis_text: Optional[str] = ""
    patient_age: Optional[int] = None
    referral_reason: Optional[str] = ""
    onset_type: Optional[str] = None


class PlanReq(_Lax):
    physio_diagnosis: Optional[str] = ""
    icd10_code: Optional[str] = ""
    body_region: Optional[str] = ""
    pain_score: Optional[int] = None
    onset_type: Optional[str] = None
    patient_age: Optional[int] = None
    ipd_protocol: Optional[Dict[str, Any]] = None


class SoapReq(_Lax):
    transcript: Optional[str] = ""
    session_context: Optional[Dict[str, Any]] = None


class TrajectoryReq(_Lax):
    pain_scores: Optional[List[float]] = None
    outcome_scores: Optional[List[Dict[str, Any]]] = None
    sessions_completed: Optional[int] = 0
    sessions_planned: Optional[int] = 0


class IpdProtocolReq(_Lax):
    surgery_type: Optional[str] = ""
    post_op_day: Optional[int] = None
    weight_bearing_status: Optional[str] = ""


class PhaseAdvanceReq(_Lax):
    criteria_required: Optional[List[str]] = None
    criteria_met: Optional[List[str]] = None


class NoShowReq(_Lax):
    attendance_rate: Optional[float] = None
    session_number: Optional[int] = None
    hep_compliance_rate: Optional[float] = None
    late_cancels_last_2w: Optional[int] = None
    appointment_hour: Optional[int] = None


class HepComplianceReq(_Lax):
    compliance_rate: Optional[float] = None
    consecutive_missed_days: Optional[int] = 0
    patient_name: Optional[str] = ""
    condition: Optional[str] = ""


class OutcomeInterpretReq(_Lax):
    score_name: str
    raw_score: Optional[float] = None
    max_score: Optional[float] = None
    baseline_score: Optional[float] = None


class DischargeReq(_Lax):
    patient_name: Optional[str] = ""
    diagnosis: Optional[str] = ""
    total_sessions: Optional[int] = 0
    attendance_rate: Optional[float] = None
    initial_outcome: Optional[Dict[str, Any]] = None
    final_outcome: Optional[Dict[str, Any]] = None
    goals_achieved: Optional[List[str]] = None
    recommendations: Optional[str] = ""


class TimelineReq(_Lax):
    diagnosis: Optional[str] = ""
    initial_pain_score: Optional[int] = None
    onset_type: Optional[str] = None
    surgery_type: Optional[str] = ""
    session_frequency_planned: Optional[int] = 2


class HepSuggestReq(_Lax):
    diagnosis: Optional[str] = ""
    body_region: Optional[str] = ""
    session_number: Optional[int] = 1


class MovementReq(_Lax):
    body_region: Optional[str] = ""
    movement_type: Optional[str] = ""


class TranslateReq(_Lax):
    text: str
    language: str


class SurgeonAlertReq(_Lax):
    patient_name: Optional[str] = ""
    bed: Optional[str] = ""
    post_op_day: Optional[int] = 0
    concern: Optional[str] = ""


class AnalyticsReq(_Lax):
    period_label: Optional[str] = "this week"


# ─── Routes — one per AI function ───────────────────────────────
@app.post("/ai/suggestAssessmentTools")
def r1(body: AssessmentToolsReq):
    return f.suggest_assessment_tools(**body.model_dump())


@app.post("/ai/generateTreatmentPlan")
def r2(body: PlanReq):
    return f.generate_treatment_plan(**body.model_dump())


@app.post("/ai/generateSoapNotes")
def r3(body: SoapReq):
    return f.generate_soap_notes(**body.model_dump())


@app.post("/ai/analyseProgressTrajectory")
def r4(body: TrajectoryReq):
    return f.analyse_progress_trajectory(**body.model_dump())


@app.post("/ai/suggestIpdProtocol")
def r5(body: IpdProtocolReq):
    return f.suggest_ipd_protocol(**body.model_dump())


@app.post("/ai/checkPhaseAdvancement")
def r6(body: PhaseAdvanceReq):
    return f.check_phase_advancement(**body.model_dump())


@app.post("/ai/predictNoShow")
def r7(body: NoShowReq):
    return f.predict_no_show(**body.model_dump())


@app.post("/ai/monitorHepCompliance")
def r8(body: HepComplianceReq):
    return f.monitor_hep_compliance(**body.model_dump())


@app.post("/ai/interpretOutcomeScore")
def r9(body: OutcomeInterpretReq):
    return f.interpret_outcome_score(**body.model_dump())


@app.post("/ai/generateDischargeSummary")
def r10(body: DischargeReq):
    return f.generate_discharge_summary(**body.model_dump())


@app.post("/ai/predictRecoveryTimeline")
def r11(body: TimelineReq):
    return f.predict_recovery_timeline(**body.model_dump())


@app.post("/ai/suggestHepExercises")
def r12(body: HepSuggestReq):
    return {"model_used": "rule_engine", "exercises": f.suggest_hep_exercises(**body.model_dump())}


@app.post("/ai/analyseMovementVideo")
def r13(body: MovementReq):
    return f.analyse_movement_video(**body.model_dump())


@app.post("/ai/generateMultilingualContent")
def r14(body: TranslateReq):
    return f.generate_multilingual_content(**body.model_dump())


@app.post("/ai/generateSurgeonAlert")
def r15(body: SurgeonAlertReq):
    return f.generate_surgeon_alert(**body.model_dump())


@app.post("/ai/generatePopulationAnalytics")
def r16(body: AnalyticsReq):
    return f.generate_population_analytics(**body.model_dump())


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", os.environ.get("PHYSIO_AI_PORT", "8003")))
    log.info(f"Starting {SERVICE_NAME} on port {port}")
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=False)
