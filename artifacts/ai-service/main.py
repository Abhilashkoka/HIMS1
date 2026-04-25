import os
import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import AI_SERVICE_PORT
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

app = FastAPI(
    title="MedCore HIMS AI Service",
    description="AI microservice for clinical decision support, report summarization, medication checks, lab interpretation, and semantic search via RAG.",
    version="1.0.0",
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


@app.get("/health")
async def health_check():
    return {"status": "healthy", "service": "ai-service", "version": "1.0.0"}


@app.on_event("startup")
async def startup_event():
    init_db()


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=AI_SERVICE_PORT, reload=True)
