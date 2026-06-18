import json
import time
from typing import Optional, Dict, Any
from fastapi import APIRouter, HTTPException, BackgroundTasks
from pydantic import BaseModel
from app.services.llm import chat_completion, chat_completion_json
from app.config import DATABASE_URL

router = APIRouter(prefix="/ai", tags=["Unified AI Query"])

SYSTEM_PROMPT = """You are MedGemma, an AI clinical assistant integrated 
into a Hospital Management Information System (HMIS) in India. 
You assist doctors and clinical staff with:
- Clinical decision support and differential diagnoses
- Generating structured clinical documentation
- Drug safety and protocol adherence
- Patient-friendly health education

IMPORTANT RULES:
1. Always present suggestions as RECOMMENDATIONS, not commands
2. Always include disclaimer: "Review and confirm before saving"
3. Use Indian drug names and brands when relevant
4. Follow Indian clinical guidelines (RSSDI, CSI, NMC standards)
5. When generating Telugu or Hindi content, use clear simple language
6. Never fabricate lab values or clinical findings not in context
7. If context is insufficient, say so rather than guess"""


class AIRequest(BaseModel):
    module: str
    task: str
    patient_context: Optional[Dict[str, Any]] = None
    clinical_context: Optional[Dict[str, Any]] = None
    custom_prompt: Optional[str] = None
    preferred_language: str = "en"
    entity_type: Optional[str] = None
    entity_id: Optional[int] = None
    patient_id: Optional[int] = None
    user_id: Optional[int] = None
    max_tokens: int = 512
    temperature: float = 0.3
    # Routing resolved by the Node api-server's resolveModelForTask(). When
    # absent we fall back to the service defaults (openai/gpt-4o).
    provider: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None  # only used by the operator's local provider
    api_key: Optional[str] = None   # only used by the operator's local provider


class AIResponse(BaseModel):
    success: bool
    task: str
    module: str
    result: Dict[str, Any]
    latency_ms: int
    model: str = "gpt-4o"
    processed_locally: bool = True
    external_calls_made: int = 0
    interaction_log_id: Optional[int] = None


def _routing_kwargs(request: "AIRequest") -> dict:
    """Build the provider/model kwargs forwarded to the LLM layer, dropping
    Nones so the llm helpers apply their own defaults (openai/gpt-4o)."""
    kw: dict = {}
    if request.provider:
        kw["provider"] = request.provider
    if request.model:
        kw["model"] = request.model
    if request.base_url:
        kw["base_url"] = request.base_url
    if request.api_key:
        kw["api_key"] = request.api_key
    return kw


def build_patient_summary(patient_ctx: dict) -> str:
    if not patient_ctx:
        return ""
    age = patient_ctx.get("age", "Unknown age")
    gender = patient_ctx.get("gender", "")
    conditions = patient_ctx.get("chronic_conditions", [])
    allergies = patient_ctx.get("known_allergies", [])
    current_meds = patient_ctx.get("current_medications", [])
    return f"""
PATIENT CONTEXT:
Age/Gender: {age} {gender}
Chronic conditions: {', '.join(conditions) if conditions else 'None known'}
Known allergies: {', '.join(allergies) if allergies else 'None known'}
Current medications: {', '.join(current_meds) if current_meds else 'None'}
"""


def get_lang_instruction(language: str) -> str:
    return {
        "en": "Respond in English.",
        "te": "Respond in Telugu. Use simple everyday Telugu words.",
        "hi": "Respond in Hindi. Use simple everyday Hindi words."
    }.get(language, "Respond in English.")


def build_prompt(task: str, patient_ctx: dict, clinical_ctx: dict,
                 language: str, custom_prompt: str = None) -> tuple:
    patient_summary = build_patient_summary(patient_ctx)
    lang_instruction = get_lang_instruction(language)
    clinical_json = json.dumps(clinical_ctx, indent=2, default=str) if clinical_ctx else "{}"
    use_json = False

    task_user_prompts = {
        "diagnosis_assist": f"""{lang_instruction}
{patient_summary}
CLINICAL CONTEXT:
{clinical_json}

TASK: Provide differential diagnoses with probability estimates.
Format your response as JSON:
{{
  "differentials": [
    {{"diagnosis": "...", "probability_percent": 80, "supporting_evidence": "...", "icd10": "..."}},
    ...
  ],
  "red_flags": ["..."],
  "recommended_next_steps": ["..."],
  "protocol": "relevant guideline if applicable",
  "disclaimer": "AI suggestion - review before acting"
}}""",

        "soap_note": f"""{lang_instruction}
{patient_summary}
CONSULTATION DATA:
{clinical_json}

TASK: Generate a structured SOAP note from the consultation data.
Return JSON:
{{
  "subjective": "Chief complaint, HPI, relevant history in clinical language",
  "objective": "Vitals, examination findings, relevant investigations",
  "assessment": "Primary diagnosis with ICD-10 code, differential diagnoses",
  "plan": "Investigations ordered, medications prescribed, referrals, follow-up, patient education",
  "disclaimer": "AI draft - review and confirm before saving"
}}""",

        "consent_generate": f"""{lang_instruction}
{patient_summary}
PROCEDURE/TREATMENT:
{clinical_json}

TASK: Generate an informed consent document. Return JSON:
{{
  "procedure_explanation": "Simple language explanation of the procedure",
  "risks": ["risk1 specific to this patient", "risk2", ...],
  "alternatives": ["alternative1", "alternative2", ...],
  "expected_outcomes": "What to expect after procedure",
  "refusal_consequences": "What happens if patient refuses",
  "comprehension_questions": [
    {{"question": "Simple Y/N question about the consent", "correct_answer": true}},
    {{"question": "...", "correct_answer": true}},
    {{"question": "...", "correct_answer": false}}
  ],
  "disclaimer": "AI draft - review and confirm before using"
}}""",

        "plain_language": f"""{lang_instruction}
{patient_summary}
CLINICAL CONTENT TO TRANSLATE:
{clinical_json}

TASK: Convert clinical information into simple patient-friendly language. Return JSON:
{{
  "patient_letter": "Friendly explanation of diagnosis, medications, warning signs, when to return",
  "key_points": ["point1", "point2", ...],
  "warning_signs": ["sign1", "sign2", ...],
  "disclaimer": "AI draft - review and confirm before sending to patient"
}}""",

        "protocol_check": f"""{lang_instruction}
{patient_summary}
CURRENT ORDERS AND DIAGNOSIS:
{clinical_json}

TASK: Check if the management follows standard clinical protocols. Return JSON:
{{
  "diagnosis": "confirmed diagnosis",
  "protocol_name": "relevant protocol",
  "completed_steps": ["step1", "step2"],
  "missing_steps": [{{"step": "...", "importance": "mandatory|recommended", "clinical_reason": "..."}}],
  "contraindications": ["any contraindicated steps for this patient"],
  "adherence_percent": 75,
  "disclaimer": "AI suggestion - review before acting"
}}""",

        "drug_analysis": f"""{lang_instruction}
{patient_summary}
NEW PRESCRIPTION:
{clinical_json}

TASK: Analyse this prescription for safety. Return JSON:
{{
  "interactions": [{{"drugs": ["drug1","drug2"], "severity": "Major|Moderate|Minor", "description": "...", "recommendation": "..."}}],
  "contraindications": [{{"drug": "...", "condition": "...", "severity": "...", "recommendation": "..."}}],
  "dose_issues": [{{"drug": "...", "issue": "...", "recommendation": "..."}}],
  "duplicate_therapy": [{{"drugs": ["..."], "reason": "..."}}],
  "allergy_conflicts": [{{"drug": "...", "allergy": "...", "severity": "..."}}],
  "overall_safety": "safe|warnings|critical",
  "summary": "Brief overall assessment",
  "disclaimer": "AI supplement - does not replace clinical pharmacist review"
}}""",

        "grievance_classify": f"""COMPLAINT TEXT:
{clinical_json}

TASK: Classify this patient complaint and suggest response. Return JSON:
{{
  "category": "waiting_time|billing_dispute|clinical_care|staff_behaviour|cleanliness|privacy|medication|other",
  "severity": "low|medium|high|critical",
  "urgency": "same_day|48_hours|7_days",
  "escalate_to": "reception|dept_head|cmo|legal",
  "suggested_response": "draft response to patient",
  "internal_action": "what staff should investigate",
  "sentiment": "angry|frustrated|disappointed|neutral"
}}""",

        "lab_report_summary": f"""{lang_instruction}
{patient_summary}
LAB RESULTS:
{clinical_json}

TASK: Summarise lab results. Return JSON:
{{
  "doctor_summary": "Clinical interpretation with abnormal values highlighted",
  "patient_summary": "Simple explanation of what results mean",
  "abnormal_values": [{{"test": "...", "value": "...", "reference": "...", "significance": "..."}}],
  "follow_up_actions": ["action1", "action2"],
  "disclaimer": "AI draft - review and confirm"
}}""",

        "discharge_summary": f"""{lang_instruction}
{patient_summary}
ADMISSION DATA:
{clinical_json}

TASK: Generate a structured discharge summary. Return JSON:
{{
  "admission_diagnosis": "...",
  "hospital_course": "...",
  "procedures_performed": ["..."],
  "key_investigations": [{{"test": "...", "result": "..."}}],
  "final_diagnosis": "...",
  "discharge_medications": [{{"drug": "...", "dose": "...", "frequency": "...", "duration": "...", "instructions": "..."}}],
  "follow_up_plan": "...",
  "warning_signs": ["..."],
  "restrictions": "...",
  "disclaimer": "AI draft - review and confirm before signing"
}}""",

        "roster_suggest": f"""STAFFING DATA:
{clinical_json}

TASK: Analyse staffing and suggest improvements. Return JSON:
{{
  "immediate_gaps": ["gap1", "gap2"],
  "reallocation_suggestions": ["suggestion1"],
  "overtime_risks": ["risk1"],
  "next_period_recommendations": ["rec1"],
  "disclaimer": "AI suggestion - review before applying"
}}""",

        "billing_audit": f"""BILLING DATA:
{clinical_json}

TASK: Identify revenue leakage and billing anomalies. Return JSON:
{{
  "unbilled_services": [{{"service": "...", "patient": "...", "estimated_amount": 0}}],
  "duplicate_billing": [{{"item": "...", "invoice": "..."}}],
  "anomalies": [{{"type": "...", "description": "...", "amount": 0}}],
  "total_leakage_estimate": 0,
  "disclaimer": "Review with finance team before any action"
}}""",

        "outbreak_detect": f"""DISEASE SURVEILLANCE DATA:
{clinical_json}

TASK: Analyse OPD diagnosis patterns. Return JSON:
{{
  "outbreak_signal": false,
  "clusters": [{{"disease": "...", "count": 0, "expected": 0, "geographic_area": "..."}}],
  "seasonal_deviations": ["..."],
  "idsp_reporting_required": false,
  "contact_tracing_recommended": false,
  "immediate_actions": ["..."],
  "disclaimer": "Review with infection control officer"
}}"""
    }

    if task == "custom":
        user_prompt = f"""{lang_instruction}
{patient_summary}
CONTEXT:
{clinical_json}

{custom_prompt or 'Analyse the above context and provide clinical recommendations.'}

Return your response as JSON with appropriate keys.
Include a disclaimer field."""
        use_json = True
    elif task in task_user_prompts:
        user_prompt = task_user_prompts[task]
        use_json = True
    else:
        user_prompt = f"""{lang_instruction}
{patient_summary}
CONTEXT:
{clinical_json}

TASK: {task}
Provide a helpful clinical response in JSON format with a disclaimer field."""
        use_json = True

    return user_prompt, use_json


HALLUCINATION_PATTERNS = [
    "as of my knowledge cutoff",
    "i don't have access to",
    "i cannot access patient"
]


def safety_filter(response_text: str) -> tuple:
    resp_lower = response_text.lower()
    for pattern in HALLUCINATION_PATTERNS:
        if pattern in resp_lower:
            return response_text, True, f"hallucination_pattern: {pattern}"
    return response_text, False, ""


async def log_interaction_to_db(
    module: str, task: str, entity_type: str = None, entity_id: int = None,
    patient_id: int = None, user_id: int = None, latency_ms: int = 0,
    safety_filtered: bool = False, filter_reason: str = "",
    context_summary: str = ""
) -> Optional[int]:
    try:
        import asyncpg
        conn = await asyncpg.connect(DATABASE_URL)
        row = await conn.fetchrow("""
            INSERT INTO ai_interaction_log 
            (module, task, entity_type, entity_id, patient_id, user_id,
             latency_ms, safety_filter_triggered, safety_filter_reason,
             context_summary, external_call_made)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE)
            RETURNING id
        """, module, task, entity_type, entity_id, patient_id, user_id,
            latency_ms, safety_filtered, filter_reason, context_summary[:500] if context_summary else None)
        await conn.close()
        return row["id"] if row else None
    except Exception as e:
        print(f"Failed to log AI interaction: {e}")
        return None


@router.post("/query", response_model=AIResponse)
async def ai_query(request: AIRequest, background_tasks: BackgroundTasks):
    patient_ctx = request.patient_context or {}
    clinical_ctx = request.clinical_context or {}

    user_prompt, use_json = build_prompt(
        request.task, patient_ctx, clinical_ctx,
        request.preferred_language, request.custom_prompt
    )

    route = _routing_kwargs(request)
    start = time.time()
    try:
        if use_json:
            result = chat_completion_json(SYSTEM_PROMPT, user_prompt, request.temperature, **route)
        else:
            raw = chat_completion(SYSTEM_PROMPT, user_prompt, request.temperature, **route)
            result = {"text": raw, "disclaimer": "AI suggestion - review before acting"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI inference failed: {str(e)}")

    latency_ms = int((time.time() - start) * 1000)

    raw_text = json.dumps(result)
    _, was_filtered, filter_reason = safety_filter(raw_text)

    context_summary = f"module={request.module} task={request.task}"
    if request.patient_id:
        context_summary += f" patient_id={request.patient_id}"

    log_id = await log_interaction_to_db(
        module=request.module,
        task=request.task,
        entity_type=request.entity_type,
        entity_id=request.entity_id,
        patient_id=request.patient_id,
        user_id=request.user_id,
        latency_ms=latency_ms,
        safety_filtered=was_filtered,
        filter_reason=filter_reason,
        context_summary=context_summary
    )

    used_provider = request.provider or "openai"
    return AIResponse(
        success=True,
        task=request.task,
        module=request.module,
        result=result,
        latency_ms=latency_ms,
        model=request.model or "gpt-4o",
        processed_locally=(used_provider == "local"),
        external_calls_made=0 if used_provider == "local" else 1,
        interaction_log_id=log_id
    )


class MultimodalRequest(BaseModel):
    module: str = "vision"
    task: str = "symptom_photo_diagnosis"
    images: list[Dict[str, Any]] = []
    prompt: Optional[str] = None
    clinical_context: Optional[Dict[str, Any]] = None
    patient_context: Optional[Dict[str, Any]] = None
    preferred_language: str = "en"
    entity_type: Optional[str] = None
    entity_id: Optional[int] = None
    patient_id: Optional[int] = None
    user_id: Optional[int] = None
    temperature: float = 0.2
    provider: Optional[str] = None
    model: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None


MULTIMODAL_SYSTEM_PROMPT = SYSTEM_PROMPT + """

You are now also analysing clinical PHOTOS captured before a consultation
(e.g. a skin lesion, wound, swelling, rash, or visible symptom). For each
image describe the visible findings objectively, list possible differentials
with a confidence note, flag any red-flag appearances that need urgent review,
and recommend next steps. NEVER state a definitive diagnosis from a photo
alone. Always defer to the examining clinician."""


@router.post("/multimodal", response_model=AIResponse)
async def ai_multimodal(request: MultimodalRequest, background_tasks: BackgroundTasks):
    """Vision-capable analysis of pre-consultation symptom photos. Routing
    (provider/model) is resolved by the Node api-server and forwarded here."""
    if not request.images:
        raise HTTPException(status_code=400, detail="At least one image is required")

    lang_instruction = get_lang_instruction(request.preferred_language)
    patient_summary = build_patient_summary(request.patient_context or {})
    clinical_json = json.dumps(request.clinical_context, indent=2, default=str) if request.clinical_context else "{}"
    instruction = request.prompt or "Analyse the attached clinical photo(s)."

    user_prompt = f"""{lang_instruction}
{patient_summary}
CLINICAL CONTEXT:
{clinical_json}

TASK: {instruction}
Return JSON:
{{
  "findings": [
    {{"image_index": 0, "observation": "objective description of what is visible",
      "possible_conditions": [{{"condition": "...", "confidence": "low|moderate|high", "reasoning": "..."}}],
      "red_flags": ["..."]}}
  ],
  "overall_impression": "summary across all images",
  "recommended_next_steps": ["..."],
  "urgent_review_needed": false,
  "disclaimer": "AI image analysis - a clinician must examine the patient and confirm"
}}"""

    route = _routing_kwargs(request)
    start = time.time()
    try:
        result = chat_completion_json(
            MULTIMODAL_SYSTEM_PROMPT, user_prompt, request.temperature,
            images=request.images, **route,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI image analysis failed: {str(e)}")

    latency_ms = int((time.time() - start) * 1000)

    context_summary = f"module={request.module} task={request.task} images={len(request.images)}"
    if request.patient_id:
        context_summary += f" patient_id={request.patient_id}"

    log_id = await log_interaction_to_db(
        module=request.module,
        task=request.task,
        entity_type=request.entity_type,
        entity_id=request.entity_id,
        patient_id=request.patient_id,
        user_id=request.user_id,
        latency_ms=latency_ms,
        safety_filtered=False,
        filter_reason=None,
        context_summary=context_summary,
    )

    used_provider = request.provider or "openai"
    return AIResponse(
        success=True,
        task=request.task,
        module=request.module,
        result=result,
        latency_ms=latency_ms,
        model=request.model or "gpt-4o",
        processed_locally=(used_provider == "local"),
        external_calls_made=0 if used_provider == "local" else 1,
        interaction_log_id=log_id,
    )


@router.post("/batch")
async def ai_batch(requests: list[AIRequest]):
    results = []
    for req in requests[:5]:
        try:
            result = await ai_query(req, BackgroundTasks())
            results.append(result)
        except Exception as e:
            results.append({"success": False, "error": str(e), "task": req.task})
    return {"results": results, "count": len(results)}


@router.post("/feedback/{log_id}")
async def ai_feedback(log_id: int, accepted: bool, rating: int = None, edit_summary: str = None):
    try:
        import asyncpg
        conn = await asyncpg.connect(DATABASE_URL)
        await conn.execute("""
            UPDATE ai_interaction_log 
            SET accepted_by_user = $1, doctor_rating = $2, edit_summary = $3,
                reviewed_at = NOW(), edit_made = $4
            WHERE id = $5
        """, accepted, rating, edit_summary, edit_summary is not None, log_id)
        await conn.close()
    except Exception as e:
        print(f"Failed to update feedback: {e}")
    return {"status": "feedback_recorded", "log_id": log_id}


@router.get("/health")
async def ai_health():
    return {
        "status": "healthy",
        "model": "gpt-4o",
        "offline_mode": False,
        "available_tasks": [
            "diagnosis_assist", "soap_note", "consent_generate",
            "plain_language", "protocol_check", "drug_analysis",
            "grievance_classify", "lab_report_summary",
            "discharge_summary", "roster_suggest",
            "billing_audit", "outbreak_detect", "custom"
        ],
        "calling_modules": [
            "opd", "ipd", "lab", "pharmacy",
            "billing", "roster", "radiology"
        ]
    }


@router.get("/stats")
async def ai_stats():
    try:
        import asyncpg
        conn = await asyncpg.connect(DATABASE_URL)
        today = await conn.fetchrow("""
            SELECT COUNT(*) as total, 
                   AVG(latency_ms) as avg_latency,
                   COUNT(*) FILTER (WHERE accepted_by_user = true) as accepted,
                   COUNT(*) FILTER (WHERE accepted_by_user IS NOT NULL) as reviewed
            FROM ai_interaction_log WHERE created_at::date = CURRENT_DATE
        """)
        top_tasks = await conn.fetch("""
            SELECT task, COUNT(*) as count FROM ai_interaction_log 
            WHERE created_at > NOW() - INTERVAL '7 days'
            GROUP BY task ORDER BY count DESC LIMIT 5
        """)
        top_modules = await conn.fetch("""
            SELECT module, COUNT(*) as count FROM ai_interaction_log 
            WHERE created_at > NOW() - INTERVAL '7 days'
            GROUP BY module ORDER BY count DESC LIMIT 5
        """)
        await conn.close()

        reviewed = today["reviewed"] or 0
        accepted = today["accepted"] or 0
        return {
            "today_calls": today["total"] or 0,
            "acceptance_rate": round((accepted / reviewed * 100) if reviewed > 0 else 0, 1),
            "avg_latency_ms": round(today["avg_latency"] or 0),
            "top_tasks": [{"task": r["task"], "count": r["count"]} for r in top_tasks],
            "top_modules": [{"module": r["module"], "count": r["count"]} for r in top_modules]
        }
    except Exception as e:
        return {"today_calls": 0, "acceptance_rate": 0, "avg_latency_ms": 0,
                "top_tasks": [], "top_modules": [], "error": str(e)}
