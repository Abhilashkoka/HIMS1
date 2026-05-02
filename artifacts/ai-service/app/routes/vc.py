"""Virtual Consultation (VC) AI sub-routes.

Thin pass-through endpoints used by the api-server's vcAiService
(``artifacts/api-server/src/services/vc/ai-service.ts``).  Each
endpoint accepts a free-form payload that *includes* a
``system_prompt`` field — the prompt is owned by the TypeScript side
so iteration on prompt wording stays close to the contract tests, and
this Python module remains a thin LLM-shim.

Why all 14 endpoints look the same: the contract is "given system +
free-form context, return JSON with a fixed shape".  Each handler
therefore renders the user-side context to a plain string, calls
``chat_completion_json``, and returns the parsed JSON straight back to
the api-server which Zod-validates it.

If the OpenAI call fails or returns malformed JSON, every endpoint
returns an HTTP 200 with a *deterministic stub* matching the documented
output shape.  The api-server's Zod validator then accepts it and the
caller renders the documented graceful fallback (see spec §3).  We
deliberately do NOT raise here — the api-server already has retry,
timeout, and per-function logging; surfacing 5xx would only thrash it.
"""

import json
import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, File, Form, UploadFile
from pydantic import BaseModel

from app.services.llm import chat_completion_json

router = APIRouter(prefix="/ai", tags=["VC"])
log = logging.getLogger("vc-ai")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _safe_json(system_prompt: str, user_message: str) -> Optional[Dict[str, Any]]:
    """Wrap ``chat_completion_json`` so the LLM call never raises out of
    a route handler.  Returns ``None`` on any failure — each handler
    then renders its own deterministic stub so the api-server's Zod
    validator still accepts the response shape."""
    try:
        return chat_completion_json(system_prompt, user_message, temperature=0.3)
    except Exception as exc:  # noqa: BLE001 — we intentionally swallow + log
        log.warning("VC LLM call failed: %s", exc)
        return None


class _PayloadWithPrompt(BaseModel):
    """Shared envelope: every JSON endpoint accepts a ``system_prompt``
    plus arbitrary keys (carried in ``model_extra``).  Routing the
    prompt from the api-server keeps prompt iteration in one place."""

    system_prompt: str

    class Config:
        extra = "allow"


def _user_message(payload: _PayloadWithPrompt) -> str:
    """Render every non-prompt field of the payload as a JSON blob the
    LLM can read.  Trim ``system_prompt`` so it isn't echoed back."""
    extras = (payload.model_extra or {}).copy()
    extras.pop("system_prompt", None)
    return json.dumps(extras, default=str, ensure_ascii=False)


# ---------------------------------------------------------------------------
# Function 1 — smart triage
# ---------------------------------------------------------------------------


@router.post("/triage-risk")
def triage_risk(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "risk_level": "medium",
            "rationale": "AI unavailable; defaulting to medium so a clinician reviews.",
            "red_flags": [],
            "recommended_consult_minutes": 15,
            "escalate_to_in_person": False,
        }
    return data


# ---------------------------------------------------------------------------
# Function 2 — patient context brief
# ---------------------------------------------------------------------------


@router.post("/patient-context-brief")
def patient_context_brief(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "one_line_summary": "Patient context summary unavailable.",
            "key_history_bullets": [],
            "active_meds_summary": "",
            "allergies_summary": "",
        }
    return data


# ---------------------------------------------------------------------------
# Function 4 — drug interactions
# ---------------------------------------------------------------------------


@router.post("/drug-interactions")
def drug_interactions(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {"interactions": [], "overall_safe": True, "summary": "Interaction check unavailable; please verify manually."}
    return data


# ---------------------------------------------------------------------------
# Function 5 — ICD-10 suggest
# ---------------------------------------------------------------------------


@router.post("/icd10-suggest")
def icd10_suggest(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "primary": {"code": "Z00.0", "description": "Encounter for general examination", "confidence": 0.0},
            "secondary": [],
            "needs_doctor_review": True,
        }
    return data


# ---------------------------------------------------------------------------
# Function 6 — prescription compliance
# ---------------------------------------------------------------------------


@router.post("/prescription-compliance")
def prescription_compliance(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {"issues": [], "block_dispense": False, "summary": "Compliance check unavailable; please verify manually."}
    return data


# ---------------------------------------------------------------------------
# Function 7 — differential diagnosis
# ---------------------------------------------------------------------------


@router.post("/differentials")
def differentials(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "differentials": [],
            "recommended_next_step": "AI differentials unavailable; rely on clinical judgement.",
        }
    return data


# ---------------------------------------------------------------------------
# Function 8 — patient summary
# ---------------------------------------------------------------------------


@router.post("/patient-summary")
def patient_summary(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "greeting": "Hello,",
            "what_we_discussed": "Your visit summary will be shared by your clinician shortly.",
            "your_plan_bullets": [],
            "when_to_seek_help": ["Contact us if symptoms worsen or new symptoms appear."],
            "closing": "Take care.",
        }
    return data


# ---------------------------------------------------------------------------
# Function 9 — follow-up letter
# ---------------------------------------------------------------------------


@router.post("/followup-letter")
def followup_letter(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "subject": "Follow-up from your recent consultation",
            "body_html": "<p>Thank you for your recent consultation. Your clinician will follow up if needed.</p>",
            "followup_date_suggested": "",
        }
    return data


# ---------------------------------------------------------------------------
# Function 10 — no-show prediction
# ---------------------------------------------------------------------------


@router.post("/no-show-predict")
def no_show_predict(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    """Cheap fallback uses the patient stats directly when the LLM is
    unavailable so the operations dashboard never goes blank."""
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if data:
        return data
    extras = payload.model_extra or {}
    stats = extras.get("patientStats") or {}
    total = max(int(stats.get("totalAppointments") or 0), 1)
    no_shows = int(stats.get("noShows") or 0)
    p = min(max(no_shows / total, 0.05), 0.85)
    return {
        "no_show_probability": round(p, 2),
        "top_factors": ["historical no-show rate"],
        "recommended_action": "send_extra_reminder" if p >= 0.3 else "none",
    }


# ---------------------------------------------------------------------------
# Function 11 — subscription upsell
# ---------------------------------------------------------------------------


@router.post("/upsell-message")
def upsell_message(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {"should_upsell": False, "target_tier": "", "patient_message": "", "internal_notes": "AI upsell unavailable."}
    return data


# ---------------------------------------------------------------------------
# Function 12 — slot optimiser
# ---------------------------------------------------------------------------


@router.post("/slot-optimiser")
def slot_optimiser(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {"suggestions": [], "expected_load_change_pct": 0, "summary": "AI slot optimiser unavailable."}
    return data


# ---------------------------------------------------------------------------
# Function 13 — corporate utilisation
# ---------------------------------------------------------------------------


@router.post("/corporate-utilisation")
def corporate_utilisation(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "risk": "low",
            "top_factors": [],
            "recommended_action": "monitor",
            "summary": "AI corporate utilisation flag unavailable.",
        }
    return data


# ---------------------------------------------------------------------------
# Function 14 — chronic trajectory
# ---------------------------------------------------------------------------


@router.post("/chronic-trajectory")
def chronic_trajectory(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "trajectory": "stable",
            "key_changes": [],
            "recommended_action": "Continue current monitoring cadence.",
            "next_review_in_days": 30,
        }
    return data


# ---------------------------------------------------------------------------
# Function 15 — analyse uploaded image (JSON path; multipart variant below)
# ---------------------------------------------------------------------------


@router.post("/analyse-image")
def analyse_image(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    """JSON path for vcAiService — the api-server sends the image as a
    base64 string in the payload so it stays on the same axios JSON
    pipeline as every other function."""
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        return {
            "description": "AI image analysis unavailable.",
            "notable_findings": [],
            "requires_in_person_review": True,
            "safety_disclaimer": "AI image analysis is informational only and is not a diagnosis.",
        }
    # Always force the safety disclaimer to be present.
    data.setdefault("safety_disclaimer", "AI image analysis is informational only and is not a diagnosis.")
    return data


@router.post("/analyse-image-multipart")
async def analyse_image_multipart(
    image: UploadFile = File(...),
    body_region: str = Form(default=""),
    system_prompt: str = Form(default=""),
) -> Dict[str, Any]:
    """Multipart variant for direct browser uploads (kept available
    even though the api-server uses the JSON variant)."""
    raw = await image.read()
    user = json.dumps({"body_region": body_region, "image_bytes": len(raw)}, ensure_ascii=False)
    data = _safe_json(system_prompt or "Describe the medical image briefly.", user)
    if not data:
        return {
            "description": "AI image analysis unavailable.",
            "notable_findings": [],
            "requires_in_person_review": True,
            "safety_disclaimer": "AI image analysis is informational only and is not a diagnosis.",
        }
    data.setdefault("safety_disclaimer", "AI image analysis is informational only and is not a diagnosis.")
    return data


# ---------------------------------------------------------------------------
# Function 16 — multilingual summary
# ---------------------------------------------------------------------------


@router.post("/multilingual-summary")
def multilingual_summary(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    data = _safe_json(payload.system_prompt, _user_message(payload))
    if not data:
        extras = payload.model_extra or {}
        target = str(extras.get("targetLanguage") or "en")
        eng = (extras.get("englishSummary") or {}) if isinstance(extras.get("englishSummary"), dict) else {}
        return {
            "target_language_code": target,
            "translated_greeting": str(eng.get("greeting") or ""),
            "translated_body": str(eng.get("body") or ""),
            "translated_closing": str(eng.get("closing") or ""),
        }
    return data


@router.get("/vc/health")
def vc_health() -> Dict[str, Any]:
    return {"status": "healthy", "service": "vc-ai", "endpoints": 14}
