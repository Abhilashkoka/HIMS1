from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from app.database import get_db
from app.models.schemas import (
    EmbeddingRequest,
    SemanticSearchRequest,
    SemanticSearchResult,
)
from app.services.embeddings import store_embedding, semantic_search

router = APIRouter(prefix="/ai/embeddings", tags=["Embeddings & RAG"])


@router.post("/store")
async def store_patient_embedding(req: EmbeddingRequest, db: Session = Depends(get_db)):
    record = store_embedding(db, req.patient_id, req.content_type, req.content_text)
    return {
        "id": record.id,
        "patient_id": record.patient_id,
        "content_type": record.content_type,
        "stored": True,
    }


@router.post("/search", response_model=list[SemanticSearchResult])
async def search_embeddings(req: SemanticSearchRequest, db: Session = Depends(get_db)):
    results = semantic_search(db, req.query, req.patient_id, req.limit)
    return results
