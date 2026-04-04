from fastapi import APIRouter
from app.models.schemas import LabInterpretRequest, LabInterpretResponse
from app.services.llm import chat_completion_json

router = APIRouter(prefix="/ai/lab", tags=["Lab Interpretation"])

LAB_SYSTEM_PROMPT = """You are a clinical laboratory AI assistant for a Hospital Information Management System.
You interpret lab test results and provide clinical context for physicians.

IMPORTANT: All interpretations must be verified by a qualified pathologist or physician.

Respond in JSON format:
{
    "interpretation": "overall clinical interpretation of the results",
    "abnormal_values": [
        {"parameter": "string", "value": "string", "status": "high/low/critical", "significance": "string"}
    ],
    "clinical_significance": "what these results may indicate clinically",
    "recommendations": ["list of recommended follow-up actions"]
}"""


@router.post("/interpret", response_model=LabInterpretResponse)
async def interpret_lab_results(req: LabInterpretRequest):
    user_msg = f"Test: {req.test_name}\nResults: {req.test_results}"
    if req.patient_age:
        user_msg += f"\nPatient age: {req.patient_age}"
    if req.patient_gender:
        user_msg += f"\nPatient gender: {req.patient_gender}"
    if req.reference_ranges:
        user_msg += f"\nReference ranges: {req.reference_ranges}"

    result = chat_completion_json(LAB_SYSTEM_PROMPT, user_msg)
    return LabInterpretResponse(**result)
