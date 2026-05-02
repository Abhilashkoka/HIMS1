"""Virtual Consultation (VC) AI sub-routes.

Thin pass-through endpoints used by the api-server's vcAiService
(``artifacts/api-server/src/services/vc/ai-service.ts``).  Each
endpoint accepts a free-form payload that *includes* a
``system_prompt`` field — the prompt is owned by the TypeScript side
so iteration on prompt wording stays close to the contract tests, and
this Python module remains a thin LLM-shim.

Failure semantics
-----------------
If the upstream LLM call fails or returns malformed JSON, every
endpoint raises ``HTTPException(502)`` rather than returning a
success-shaped stub.  This is deliberate: the api-server's
``callAi`` is the single point that owns *both* per-function logging
to ``vc_ai_logs`` AND the deterministic fallback the documentation
guarantees to callers.  If we returned a stub here with HTTP 200, the
api-server would log it as ``status='ok'`` and the compliance
dashboard / cost rollup would understate real failure rates.
"""

import json
import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

from app.services.llm import chat_completion_json

router = APIRouter(prefix="/ai", tags=["VC"])
log = logging.getLogger("vc-ai")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _llm_or_502(system_prompt: str, user_message: str) -> Dict[str, Any]:
    """Call the LLM and surface failures as HTTP 502 so the api-server's
    ``callAi`` can classify the call as ``http_error``, write the
    ``vc_ai_logs`` row with ``success=false``, and render the documented
    fallback for the caller.  Returning a stub with HTTP 200 here would
    silently log every LLM outage as ``status='ok'``."""
    try:
        result = chat_completion_json(system_prompt, user_message, temperature=0.3)
    except Exception as exc:  # noqa: BLE001 — we intentionally translate to HTTP 502
        log.warning("VC LLM call failed: %s", exc)
        raise HTTPException(status_code=502, detail="ai_upstream_failure") from exc
    if not result or not isinstance(result, dict):
        raise HTTPException(status_code=502, detail="ai_empty_or_malformed")
    return result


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
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 2 — patient context brief
# ---------------------------------------------------------------------------


@router.post("/patient-context-brief")
def patient_context_brief(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 4 — drug interactions
# ---------------------------------------------------------------------------


@router.post("/drug-interactions")
def drug_interactions(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 5 — ICD-10 suggest
# ---------------------------------------------------------------------------


@router.post("/icd10-suggest")
def icd10_suggest(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 6 — prescription compliance
# ---------------------------------------------------------------------------


@router.post("/prescription-compliance")
def prescription_compliance(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 7 — differential diagnosis
# ---------------------------------------------------------------------------


@router.post("/differentials")
def differentials(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 8 — patient summary
# ---------------------------------------------------------------------------


@router.post("/patient-summary")
def patient_summary(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 9 — follow-up letter
# ---------------------------------------------------------------------------


@router.post("/followup-letter")
def followup_letter(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 10 — no-show prediction
# ---------------------------------------------------------------------------


@router.post("/no-show-predict")
def no_show_predict(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 11 — subscription upsell
# ---------------------------------------------------------------------------


@router.post("/upsell-message")
def upsell_message(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 12 — slot optimiser
# ---------------------------------------------------------------------------


@router.post("/slot-optimiser")
def slot_optimiser(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 13 — corporate utilisation
# ---------------------------------------------------------------------------


@router.post("/corporate-utilisation")
def corporate_utilisation(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 14 — chronic trajectory
# ---------------------------------------------------------------------------


@router.post("/chronic-trajectory")
def chronic_trajectory(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


# ---------------------------------------------------------------------------
# Function 15 — analyse uploaded image (multipart per spec)
# ---------------------------------------------------------------------------


@router.post("/analyse-image")
async def analyse_image(
    image: UploadFile = File(...),
    body_region: str = Form(default=""),
    system_prompt: str = Form(default=""),
) -> Dict[str, Any]:
    """Multipart image upload — the api-server forwards a
    ``multipart/form-data`` body with ``image`` (file), ``body_region``
    (optional string), and ``system_prompt`` (string).  Failures raise
    HTTP 502 so the api-server logs them; success returns the model's
    JSON, with ``safety_disclaimer`` defaulted if the model omits it."""
    raw = await image.read()
    user = json.dumps(
        {"body_region": body_region, "image_bytes": len(raw)}, ensure_ascii=False
    )
    prompt = system_prompt or "Describe the medical image briefly."
    data = _llm_or_502(prompt, user)
    data.setdefault(
        "safety_disclaimer",
        "AI image analysis is informational only and is not a diagnosis.",
    )
    return data


# ---------------------------------------------------------------------------
# Function 16 — multilingual summary
# ---------------------------------------------------------------------------


@router.post("/multilingual-summary")
def multilingual_summary(payload: _PayloadWithPrompt) -> Dict[str, Any]:
    return _llm_or_502(payload.system_prompt, _user_message(payload))


@router.get("/vc/health")
def vc_health() -> Dict[str, Any]:
    return {"status": "healthy", "service": "vc-ai", "endpoints": 14}
