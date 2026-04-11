from fastapi import APIRouter, UploadFile, File, Form
from pydantic import BaseModel
from typing import Optional
import json

router = APIRouter(prefix="/medasr", tags=["MedASR"])


class TranscribeResponse(BaseModel):
    text: str
    confidence: float
    duration_seconds: float


class SOAPSummary(BaseModel):
    subjective: str
    objective: str
    assessment: str
    plan: str
    diagnosis_codes: list
    medications_mentioned: list


class SummarizeRequest(BaseModel):
    transcript: str
    patient_context: Optional[str] = None


@router.post("/transcribe", response_model=TranscribeResponse)
async def transcribe_audio(
    audio: UploadFile = File(...),
    language: str = Form(default="en"),
):
    audio_bytes = await audio.read()
    duration = len(audio_bytes) / 16000.0

    return TranscribeResponse(
        text="[MedASR] Audio transcription placeholder. In production, this connects to a speech-to-text model for real-time medical dictation.",
        confidence=0.0,
        duration_seconds=round(duration, 2),
    )


@router.post("/summarize-consultation", response_model=SOAPSummary)
async def summarize_consultation(req: SummarizeRequest):
    transcript = req.transcript.strip()
    if not transcript:
        return SOAPSummary(
            subjective="No transcript provided",
            objective="",
            assessment="",
            plan="",
            diagnosis_codes=[],
            medications_mentioned=[],
        )

    try:
        from app.config import OPENAI_BASE_URL, OPENAI_API_KEY
        if OPENAI_BASE_URL and OPENAI_API_KEY:
            import httpx
            prompt = f"""You are a medical documentation assistant. Given the following doctor-patient consultation transcript, extract a structured SOAP note.

Transcript:
{transcript}

{f"Patient Context: {req.patient_context}" if req.patient_context else ""}

Respond in JSON format:
{{
  "subjective": "patient's reported symptoms and history",
  "objective": "clinical findings and vitals observed",
  "assessment": "diagnosis or differential diagnosis",
  "plan": "treatment plan, medications, follow-up",
  "diagnosis_codes": ["ICD-10 codes if identifiable"],
  "medications_mentioned": ["medication names mentioned"]
}}"""

            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(
                    f"{OPENAI_BASE_URL}/chat/completions",
                    headers={"Authorization": f"Bearer {OPENAI_API_KEY}"},
                    json={
                        "model": "gpt-4o-mini",
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.3,
                        "response_format": {"type": "json_object"},
                    },
                )
                if resp.status_code == 200:
                    data = resp.json()
                    content = data["choices"][0]["message"]["content"]
                    parsed = json.loads(content)
                    return SOAPSummary(
                        subjective=parsed.get("subjective", ""),
                        objective=parsed.get("objective", ""),
                        assessment=parsed.get("assessment", ""),
                        plan=parsed.get("plan", ""),
                        diagnosis_codes=parsed.get("diagnosis_codes", []),
                        medications_mentioned=parsed.get("medications_mentioned", []),
                    )
    except Exception as e:
        import logging
        logging.getLogger("medasr").warning(f"AI summarization fallback: {e}")

    sentences = [s.strip() for s in transcript.split(".") if s.strip()]
    return SOAPSummary(
        subjective=sentences[0] if sentences else transcript[:200],
        objective="Refer to nurse assessment vitals",
        assessment="To be determined by physician",
        plan="Pending physician review",
        diagnosis_codes=[],
        medications_mentioned=[],
    )


@router.get("/health")
async def medasr_health():
    return {"status": "healthy", "service": "medasr", "features": ["transcribe", "summarize-consultation"]}
