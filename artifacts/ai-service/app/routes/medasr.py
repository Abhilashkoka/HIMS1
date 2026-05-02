from fastapi import APIRouter, UploadFile, File, Form
from pydantic import BaseModel
from typing import Optional
import json

router = APIRouter(prefix="/medasr", tags=["MedASR"])


class TranscribeResponse(BaseModel):
    text: str
    confidence: float
    duration_seconds: float


class PrescriptionItem(BaseModel):
    drug_name: str
    dosage: str
    frequency: str
    duration: str
    route: str
    instructions: str


class InvestigationItem(BaseModel):
    test_name: str
    urgency: str
    notes: str


class SOAPSummary(BaseModel):
    subjective: str
    objective: str
    assessment: str
    plan: str
    diagnosis_codes: list
    medications_mentioned: list
    prescriptions: list = []
    investigations: list = []
    follow_up_date: str = ""
    follow_up_notes: str = ""


class SummarizeRequest(BaseModel):
    transcript: str
    patient_context: Optional[str] = None
    # Optional pre-consult triage summary (chief complaint, red flags, …)
    # forwarded by the api-server's vcAiService.generateSoapNotes so the
    # SOAP author can see what the triage layer flagged before the visit.
    triage_summary: Optional[str] = None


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
            prompt = f"""You are a medical documentation assistant. Given the following doctor-patient consultation transcript, extract a structured SOAP note with prescriptions and investigations.

Transcript:
{transcript}

{f"Patient Context: {req.patient_context}" if req.patient_context else ""}

{f"Pre-consult Triage Summary: {req.triage_summary}" if req.triage_summary else ""}

Respond in JSON format:
{{
  "subjective": "patient's reported symptoms and history",
  "objective": "clinical findings and vitals observed",
  "assessment": "diagnosis or differential diagnosis",
  "plan": "treatment plan, medications, follow-up",
  "diagnosis_codes": ["ICD-10 codes if identifiable"],
  "medications_mentioned": ["medication names mentioned"],
  "prescriptions": [
    {{
      "drug_name": "medication name",
      "dosage": "e.g. 500mg",
      "frequency": "OD|BD|TDS|QID|SOS|STAT|HS",
      "duration": "e.g. 5 days",
      "route": "oral|iv|im|sc|topical|inhaled",
      "instructions": "e.g. after meals"
    }}
  ],
  "investigations": [
    {{
      "test_name": "e.g. CBC, X-Ray Chest",
      "urgency": "routine|urgent|stat",
      "notes": "any specific instructions"
    }}
  ],
  "follow_up_date": "YYYY-MM-DD if mentioned, empty string otherwise",
  "follow_up_notes": "follow-up instructions if mentioned"
}}

Extract all medications mentioned as structured prescriptions. Use standard medical abbreviations for frequency (OD=once daily, BD=twice, TDS=thrice, QID=four times, SOS=as needed, STAT=immediately, HS=bedtime). Default route to "oral" if not specified. Extract any lab tests or imaging mentioned as investigations."""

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
                        prescriptions=parsed.get("prescriptions", []),
                        investigations=parsed.get("investigations", []),
                        follow_up_date=parsed.get("follow_up_date", ""),
                        follow_up_notes=parsed.get("follow_up_notes", ""),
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
