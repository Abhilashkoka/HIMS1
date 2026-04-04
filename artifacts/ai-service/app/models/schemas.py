from pydantic import BaseModel
from typing import Optional


class DiagnosisRequest(BaseModel):
    symptoms: str
    patient_age: Optional[int] = None
    patient_gender: Optional[str] = None
    vitals: Optional[dict] = None
    medical_history: Optional[str] = None


class DiagnosisResponse(BaseModel):
    suggestions: list[dict]
    confidence_note: str
    recommended_tests: list[str]
    differentials: list[str]


class SummarizeRequest(BaseModel):
    text: str
    summary_type: str = "clinical"


class SummarizeResponse(BaseModel):
    summary: str
    key_points: list[str]


class MedicationCheckRequest(BaseModel):
    medications: list[dict]
    patient_age: Optional[int] = None
    patient_conditions: Optional[list[str]] = None


class MedicationCheckResponse(BaseModel):
    interactions: list[dict]
    warnings: list[str]
    suggestions: list[str]


class EmbeddingRequest(BaseModel):
    patient_id: int
    content_type: str
    content_text: str


class SemanticSearchRequest(BaseModel):
    query: str
    patient_id: Optional[int] = None
    limit: int = 10


class SemanticSearchResult(BaseModel):
    patient_id: int
    content_type: str
    content_text: str
    similarity: float


class LabInterpretRequest(BaseModel):
    test_name: str
    test_results: dict
    patient_age: Optional[int] = None
    patient_gender: Optional[str] = None
    reference_ranges: Optional[dict] = None


class LabInterpretResponse(BaseModel):
    interpretation: str
    abnormal_values: list[dict]
    clinical_significance: str
    recommendations: list[str]
