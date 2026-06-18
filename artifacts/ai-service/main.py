import os
import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import AI_SERVICE_PORT, DATABASE_URL, OPENAI_API_KEY, OPENAI_BASE_URL
from app.database import init_db
from app.routes.diagnosis import router as diagnosis_router
from app.routes.summarize import router as summarize_router
from app.routes.medications import router as medications_router
from app.routes.lab_interpret import router as lab_interpret_router
from app.routes.embeddings import router as embeddings_router
from app.routes.medasr import router as medasr_router
from app.routes.unified_query import router as unified_query_router
from app.routes.discharge import router as discharge_router
from app.routes.triage import router as triage_router
from app.routes.crm_score import router as crm_score_router
from app.routes.vc import router as vc_router
from app.services.llm import MODEL as CHAT_MODEL
from app.services.embeddings import EMBEDDING_DIM, EMBEDDING_MODEL

SERVICE_NAME = "ai-service"
SERVICE_VERSION = "1.0.0"

app = FastAPI(
    title="MedCore HIMS AI Service",
    description="AI microservice for clinical decision support, report summarization, medication checks, lab interpretation, and semantic search via RAG.",
    version=SERVICE_VERSION,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(diagnosis_router)
app.include_router(summarize_router)
app.include_router(medications_router)
app.include_router(lab_interpret_router)
app.include_router(embeddings_router)
app.include_router(medasr_router)
app.include_router(unified_query_router)
app.include_router(discharge_router)
app.include_router(triage_router)
app.include_router(crm_score_router)
app.include_router(vc_router)


def _read_replica_id():
    # Optional, opt-in via env. Mirrors the API server's API_REPLICA_ID
    # contract: we intentionally don't auto-fall back to the container
    # hostname because random per-restart hostnames would just be noise
    # on the admin badge. Operators running multiple AI replicas behind
    # a load balancer can set AI_REPLICA_ID explicitly (typically to the
    # platform's deploy/replica name) so admins can tell which replica
    # served a given probe during a partial roll-out.
    raw = os.environ.get("AI_REPLICA_ID")
    if not isinstance(raw, str):
        return None
    trimmed = raw.strip()
    if not trimmed:
        return None
    # Cap the length so a runaway env value can't blow up the badge UI.
    return trimmed[:64] if len(trimmed) > 64 else trimmed


def _build_service_info():
    # Stable shape consumed by the API server's /public-api/system/health
    # probe and rendered on /admin/system. Keep this lightweight (no DB
    # hits, no upstream calls) so admins can poll it cheaply during an
    # incident. Feature flags reflect "is this surface configured?",
    # not "is it currently working" — health is what /health reports.
    info = {
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
        "status": "healthy",
        "models": {
            "chat": CHAT_MODEL,
            "embedding": EMBEDDING_MODEL,
            "embeddingDim": EMBEDDING_DIM,
        },
        "features": {
            "llm": bool(OPENAI_API_KEY and OPENAI_BASE_URL),
            "embeddings": bool(OPENAI_API_KEY and OPENAI_BASE_URL),
            "rag": bool(DATABASE_URL),
        },
    }
    replica_id = _read_replica_id()
    if replica_id:
        # Only include the field when set so older clients see the same
        # shape they did before AI_REPLICA_ID existed.
        info["replicaId"] = replica_id
    return info


@app.get("/health")
async def health_check():
    # Liveness probe — kept lightweight for orchestrators (Kubernetes,
    # load balancers). For the richer payload that surfaces on the
    # admin system status page, see /info.
    return {"status": "healthy", "service": SERVICE_NAME, "version": SERVICE_VERSION}


@app.get("/info")
async def service_info():
    # Build/version metadata for the admin system status page. Returns
    # the same shape as /health (status + service + version) plus the
    # active model identifiers and a small feature flag block. Safe
    # for the API server to proxy because it never returns secrets —
    # only configured/not-configured booleans.
    return _build_service_info()


@app.on_event("startup")
async def startup_event():
    # uvicorn runs the lifespan startup BEFORE it binds the listening socket,
    # so any slow work here delays the port from opening. Under restart-time DB
    # contention init_db() (CREATE EXTENSION + metadata create_all) can take
    # several seconds, which trips the workflow supervisor's port-open detection
    # ("didn't open a port"). init_db only provisions the embeddings table, which
    # is not needed for health/routing/multimodal, so run it off the critical
    # path in a background thread and let the socket bind immediately.
    import threading

    def _init_db_bg():
        try:
            init_db()
        except Exception as exc:  # pragma: no cover - best-effort provisioning
            print(f"[ai-service] init_db failed (will retry on demand): {exc}")

    threading.Thread(target=_init_db_bg, name="init-db", daemon=True).start()


if __name__ == "__main__":
    # reload spawns a watcher parent + worker child; the workflow supervisor
    # tracks the parent while the child binds the port, which can intermittently
    # trip "didn't open a port" detection. Default to a single direct-binding
    # process here (the Replit workflow restarts the service on changes anyway);
    # opt back into autoreload locally with AI_SERVICE_RELOAD=1.
    _reload = os.environ.get("AI_SERVICE_RELOAD", "").lower() in ("1", "true", "yes")
    if _reload:
        uvicorn.run("main:app", host="0.0.0.0", port=AI_SERVICE_PORT, reload=True)
    else:
        uvicorn.run(app, host="0.0.0.0", port=AI_SERVICE_PORT)
