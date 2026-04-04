from fastapi import APIRouter
from app.models.schemas import DiagnosisRequest, DiagnosisResponse
from app.services.llm import chat_completion_json

router = APIRouter(prefix="/ai/diagnosis", tags=["Diagnosis"])

DIAGNOSIS_SYSTEM_PROMPT = """You are a clinical decision support AI assistant for a Hospital Information Management System. 
You help doctors by suggesting possible diagnoses based on symptoms, vitals, and patient history.

IMPORTANT: You are a decision SUPPORT tool. All suggestions must be reviewed by a qualified physician.
Never provide definitive diagnoses. Always include confidence notes and differentials.

Respond in JSON format with the following structure:
{
    "suggestions": [
        {"condition": "string", "probability": "high/medium/low", "reasoning": "string"}
    ],
    "confidence_note": "string explaining limitations",
    "recommended_tests": ["list of recommended diagnostic tests"],
    "differentials": ["list of differential diagnoses to consider"]
}"""


@router.post("/suggest", response_model=DiagnosisResponse)
async def suggest_diagnosis(req: DiagnosisRequest):
    user_msg = f"Symptoms: {req.symptoms}"
    if req.patient_age:
        user_msg += f"\nAge: {req.patient_age}"
    if req.patient_gender:
        user_msg += f"\nGender: {req.patient_gender}"
    if req.vitals:
        user_msg += f"\nVitals: {req.vitals}"
    if req.medical_history:
        user_msg += f"\nMedical History: {req.medical_history}"

    result = chat_completion_json(DIAGNOSIS_SYSTEM_PROMPT, user_msg)
    return DiagnosisResponse(**result)
