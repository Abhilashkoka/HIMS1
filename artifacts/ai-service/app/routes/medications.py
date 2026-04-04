from fastapi import APIRouter
from app.models.schemas import MedicationCheckRequest, MedicationCheckResponse
from app.services.llm import chat_completion_json

router = APIRouter(prefix="/ai/medications", tags=["Medications"])

MEDICATION_SYSTEM_PROMPT = """You are a pharmaceutical AI assistant for a Hospital Information Management System.
You check for drug interactions, contraindications, and provide medication safety suggestions.

IMPORTANT: All medication advice must be verified by a qualified pharmacist or physician.

Respond in JSON format:
{
    "interactions": [
        {"drug_pair": ["drug1", "drug2"], "severity": "high/medium/low", "description": "string"}
    ],
    "warnings": ["list of important warnings"],
    "suggestions": ["list of dosage or safety suggestions"]
}"""


@router.post("/check-interactions", response_model=MedicationCheckResponse)
async def check_interactions(req: MedicationCheckRequest):
    meds_str = "\n".join(
        f"- {m.get('name', 'Unknown')}: {m.get('dosage', 'N/A')}, {m.get('frequency', 'N/A')}"
        for m in req.medications
    )
    user_msg = f"Medications:\n{meds_str}"
    if req.patient_age:
        user_msg += f"\nPatient age: {req.patient_age}"
    if req.patient_conditions:
        user_msg += f"\nExisting conditions: {', '.join(req.patient_conditions)}"

    result = chat_completion_json(MEDICATION_SYSTEM_PROMPT, user_msg)
    return MedicationCheckResponse(**result)
