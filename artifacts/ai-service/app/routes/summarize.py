from fastapi import APIRouter
from app.models.schemas import SummarizeRequest, SummarizeResponse
from app.services.llm import chat_completion_json

router = APIRouter(prefix="/ai/summarize", tags=["Summarization"])

SUMMARIZE_SYSTEM_PROMPT = """You are a medical documentation AI assistant for a Hospital Information Management System.
You summarize clinical notes, patient histories, and medical reports into clear, concise summaries.

Respond in JSON format:
{
    "summary": "concise clinical summary",
    "key_points": ["list of key clinical findings or important points"]
}"""


@router.post("/", response_model=SummarizeResponse)
async def summarize_text(req: SummarizeRequest):
    user_msg = f"Summary type: {req.summary_type}\n\nText to summarize:\n{req.text}"
    result = chat_completion_json(SUMMARIZE_SYSTEM_PROMPT, user_msg)
    return SummarizeResponse(**result)
