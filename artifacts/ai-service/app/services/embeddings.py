import numpy as np
from sqlalchemy.orm import Session
from sqlalchemy import text
from app.database import PatientEmbedding
from app.services.llm import client


EMBEDDING_MODEL = "text-embedding-3-small"
EMBEDDING_DIM = 1536


def generate_embedding(text_content: str) -> list[float]:
    response = client.embeddings.create(
        model=EMBEDDING_MODEL,
        input=text_content,
    )
    return response.data[0].embedding


def store_embedding(
    db: Session,
    patient_id: int,
    content_type: str,
    content_text: str,
) -> PatientEmbedding:
    embedding_vector = generate_embedding(content_text)
    record = PatientEmbedding(
        patient_id=patient_id,
        content_type=content_type,
        content_text=content_text,
        embedding=embedding_vector,
    )
    db.add(record)
    db.commit()
    db.refresh(record)
    return record


def semantic_search(
    db: Session,
    query: str,
    patient_id: int | None = None,
    limit: int = 10,
) -> list[dict]:
    query_embedding = generate_embedding(query)
    embedding_str = "[" + ",".join(str(x) for x in query_embedding) + "]"

    sql = """
        SELECT
            id, patient_id, content_type, content_text,
            1 - (embedding <=> :embedding::vector) as similarity
        FROM patient_embeddings
    """
    params: dict = {"embedding": embedding_str, "limit": limit}

    if patient_id is not None:
        sql += " WHERE patient_id = :patient_id"
        params["patient_id"] = patient_id

    sql += " ORDER BY embedding <=> :embedding::vector LIMIT :limit"

    result = db.execute(text(sql), params)
    rows = result.fetchall()

    return [
        {
            "patient_id": row.patient_id,
            "content_type": row.content_type,
            "content_text": row.content_text,
            "similarity": round(float(row.similarity), 4),
        }
        for row in rows
    ]
