---
name: AI stack real backend (MedGemma/Gemma branding == gpt-4o)
description: What the HIMS "MedGemma/Gemma4/Vision" AI services actually are under the hood, and their multimodal limits.
---

The user-facing AI branding does NOT match the literal backend. Verify before assuming capability.

- **"MedGemma" / "Gemma 4" AI Hub** = OpenAI **gpt-4o** via the Replit AI Integration proxy. Confirmed in `artifacts/ai-service/app/services/llm.py` (`MODEL = "gpt-4o"`, client uses `OPENAI_BASE_URL`/`OPENAI_API_KEY` from `app/config.py`). Embeddings = `text-embedding-3-small`.
- **AI service `/ai/query` is text-only.** `chat_completion` / `chat_completion_json` build text-only `messages` arrays — no image content blocks. gpt-4o is multimodal-capable, but nothing currently sends images to it.
- **Vision Service (port 8002)** is classical CV only: `/vision/wound/analyze` (wound *measurement* w/ reference object), `/vision/ocr/extract`, `/vision/vitals/extract`, `/vision/id/scan`. All accept **multipart `UploadFile`**, NOT JSON. There is NO general "diagnose this symptom photo" endpoint.
- **`analyzeVision` helper (aiHub.ts) is effectively dormant/mismatched**: it POSTs JSON `{image_data,image_url,metadata}` to `${VISION_SERVICE_URL}${endpoint}` with `endpoint:"/wound/analyze"`, but the Python service exposes `/vision/wound/analyze` and wants multipart. Path + content-type both mismatch — do not assume it works for new image features.
- **physio-ai service** = rule engine only (`models.engine = "rule_engine"`), no LLM, no vision.

**Implication:** to add image/photo diagnosis, either send image content blocks to gpt-4o via the AI service (cheapest, in-house branding) or add a real multipart-aware path. Don't build on the JSON `analyzeVision` contract.
