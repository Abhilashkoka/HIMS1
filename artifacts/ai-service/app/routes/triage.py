from typing import List, Optional
from fastapi import APIRouter
from pydantic import BaseModel
from app.services.llm import chat_completion_json

router = APIRouter(prefix="/ai/triage", tags=["Triage"])


class SecondOpinionRequest(BaseModel):
    bp_systolic: Optional[float] = None
    bp_diastolic: Optional[float] = None
    pulse: Optional[float] = None
    temperature: Optional[float] = None
    spo2: Optional[float] = None
    respiratory_rate: Optional[float] = None
    blood_sugar_mg: Optional[float] = None
    pain_score: Optional[float] = None
    chief_complaint: Optional[str] = None
    nurse_notes: Optional[str] = None
    rules_suggested: Optional[str] = None
    rules_signals: Optional[List[str]] = None


class SecondOpinionResponse(BaseModel):
    suggested: str
    agrees_with_rules: bool
    rationale: str
    red_flags: List[str]
    recommended_actions: List[str]


SYSTEM_PROMPT = """You are an experienced emergency-department triage nurse assisting a colleague.
Given a patient's vitals, chief complaint, and a rules-based triage suggestion, provide a clinical second opinion.

Categories (ESI-aligned): routine, urgent, emergent, critical.
- critical: immediate life threat (airway/breathing/circulation failure, altered mental status with red flags)
- emergent: high-risk situation, should be seen within ~15 minutes
- urgent: stable but needs evaluation within ~1 hour
- routine: can wait safely

Return STRICT JSON with these keys:
- suggested: one of routine|urgent|emergent|critical
- agrees_with_rules: boolean — true if your suggested matches rules_suggested
- rationale: 2-3 sentence clinical reasoning (plain English, no markdown)
- red_flags: array of short strings (specific concerning findings; empty if none)
- recommended_actions: array of 2-4 short, actionable next steps for the nurse

Be conservative: when uncertain, escalate one level. Never recommend specific medications or doses."""


@router.post("/second-opinion", response_model=SecondOpinionResponse)
def second_opinion(req: SecondOpinionRequest) -> SecondOpinionResponse:
    parts: List[str] = []
    vitals = []
    if req.bp_systolic is not None or req.bp_diastolic is not None:
        vitals.append(f"BP {req.bp_systolic or '?'}/{req.bp_diastolic or '?'}")
    if req.pulse is not None: vitals.append(f"HR {req.pulse}")
    if req.respiratory_rate is not None: vitals.append(f"RR {req.respiratory_rate}")
    if req.spo2 is not None: vitals.append(f"SpO2 {req.spo2}%")
    if req.temperature is not None: vitals.append(f"Temp {req.temperature}°C")
    if req.blood_sugar_mg is not None: vitals.append(f"Glucose {req.blood_sugar_mg} mg/dL")
    if req.pain_score is not None: vitals.append(f"Pain {req.pain_score}/10")
    parts.append("Vitals: " + (", ".join(vitals) if vitals else "not recorded"))
    if req.chief_complaint:
        parts.append(f"Chief complaint: {req.chief_complaint}")
    if req.nurse_notes:
        parts.append(f"Nurse notes: {req.nurse_notes}")
    if req.rules_suggested:
        parts.append(f"Rules-based suggestion: {req.rules_suggested}")
    if req.rules_signals:
        parts.append("Rules signals: " + "; ".join(req.rules_signals))

    user_message = "\n".join(parts)

    try:
        data = chat_completion_json(SYSTEM_PROMPT, user_message, temperature=0.2)
    except Exception as e:
        return SecondOpinionResponse(
            suggested=req.rules_suggested or "routine",
            agrees_with_rules=True,
            rationale=f"AI second opinion unavailable ({type(e).__name__}); deferring to rules-based suggestion.",
            red_flags=[],
            recommended_actions=["Use the rules-based suggestion as guidance.", "Reassess vitals if patient deteriorates."],
        )

    suggested = str(data.get("suggested", req.rules_suggested or "routine")).lower().strip()
    if suggested not in {"routine", "urgent", "emergent", "critical"}:
        suggested = req.rules_suggested or "routine"
    rationale = str(data.get("rationale", "")).strip() or "No rationale provided."
    red_flags = data.get("red_flags") or []
    if not isinstance(red_flags, list): red_flags = []
    actions = data.get("recommended_actions") or []
    if not isinstance(actions, list): actions = []
    return SecondOpinionResponse(
        suggested=suggested,
        agrees_with_rules=(suggested == (req.rules_suggested or "")),
        rationale=rationale,
        red_flags=[str(x) for x in red_flags][:6],
        recommended_actions=[str(x) for x in actions][:6],
    )
