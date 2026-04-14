import logging
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from contextlib import asynccontextmanager
from typing import Optional

import numpy as np
import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware

from app.config import VISION_SERVICE_PORT, MAX_IMAGE_SIZE
from app.image_utils import bytes_to_cv2, strip_exif, resize_image, blur_faces
from app.wound_analyzer import WoundAnalyzer
from app.document_ocr import DocumentOCR
from app.id_scanner import IDScanner
from app.vitals_extractor import VitalsExtractor

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("vision-service")

MAX_PIXEL_COUNT = 50_000_000


def sanitize(obj):
    if isinstance(obj, dict):
        return {k: sanitize(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize(v) for v in obj]
    if isinstance(obj, (np.bool_,)):
        return bool(obj)
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.floating,)):
        return float(obj)
    if isinstance(obj, np.ndarray):
        return obj.tolist()
    return obj


def decode_and_validate(image_bytes: bytes) -> np.ndarray:
    try:
        clean_bytes = strip_exif(image_bytes)
    except Exception:
        raise HTTPException(status_code=422, detail="Failed to process image metadata")

    try:
        img = bytes_to_cv2(clean_bytes)
    except (ValueError, Exception):
        raise HTTPException(status_code=422, detail="Invalid or corrupt image file")

    h, w = img.shape[:2]
    if h * w > MAX_PIXEL_COUNT:
        raise HTTPException(
            status_code=413,
            detail=f"Image dimensions too large ({w}x{h}). Max {MAX_PIXEL_COUNT} pixels.",
        )

    return resize_image(img)


wound_analyzer: Optional[WoundAnalyzer] = None
document_ocr: Optional[DocumentOCR] = None
id_scanner: Optional[IDScanner] = None
vitals_extractor: Optional[VitalsExtractor] = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global wound_analyzer, document_ocr, id_scanner, vitals_extractor
    wound_analyzer = WoundAnalyzer()
    document_ocr = DocumentOCR()
    id_scanner = IDScanner()
    vitals_extractor = VitalsExtractor()
    logger.info("Vision service models initialized")
    yield
    wound_analyzer = None
    document_ocr = None
    id_scanner = None
    vitals_extractor = None


app = FastAPI(
    title="HIMS Vision Analysis Service",
    description="Computer vision microservice for wound measurement, document OCR, vitals extraction, and ID scanning.",
    version="1.0.0",
    lifespan=lifespan,
)

ALLOWED_ORIGINS = os.environ.get("VISION_CORS_ORIGINS", "").strip()
cors_origins = [o.strip() for o in ALLOWED_ORIGINS.split(",") if o.strip()] if ALLOWED_ORIGINS else ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True if ALLOWED_ORIGINS else False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/vision/health")
async def health_check():
    try:
        import cv2
        cv2_version = cv2.__version__
    except Exception:
        cv2_version = None

    tesseract_available = False
    try:
        import pytesseract
        pytesseract.get_tesseract_version()
        tesseract_available = True
    except Exception:
        pass

    return {
        "status": "healthy",
        "service": "vision-service",
        "version": "1.0.0",
        "capabilities": {
            "wound_analysis": wound_analyzer is not None,
            "document_ocr": document_ocr is not None,
            "id_scanning": id_scanner is not None,
            "vitals_extraction": vitals_extractor is not None,
        },
        "dependencies": {
            "opencv": cv2_version,
            "tesseract": tesseract_available,
        },
    }


@app.post("/vision/wound/analyze")
async def analyze_wound(
    image: UploadFile = File(...),
    reference_object_mm: Optional[float] = Form(None),
    blur_face: bool = Form(False),
):
    if wound_analyzer is None:
        raise HTTPException(status_code=503, detail="Wound analyzer not initialized")

    image_bytes = await image.read()
    if len(image_bytes) > MAX_IMAGE_SIZE:
        raise HTTPException(status_code=413, detail="Image too large")

    img = decode_and_validate(image_bytes)

    if blur_face:
        img = blur_faces(img)

    try:
        result = await run_in_threadpool(wound_analyzer.analyze, img, reference_object_mm)
    except Exception as e:
        logger.error("Wound analysis failed: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail="Wound analysis processing error")

    return sanitize(result)


@app.post("/vision/ocr/extract")
async def extract_document(
    image: UploadFile = File(...),
    document_type: str = Form("general"),
):
    if document_ocr is None:
        raise HTTPException(status_code=503, detail="Document OCR not initialized")

    valid_types = DocumentOCR.DOCUMENT_TYPES
    if document_type not in valid_types:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid document_type. Must be one of: {valid_types}",
        )

    image_bytes = await image.read()
    if len(image_bytes) > MAX_IMAGE_SIZE:
        raise HTTPException(status_code=413, detail="Image too large")

    img = decode_and_validate(image_bytes)

    try:
        result = await run_in_threadpool(document_ocr.extract, img, document_type)
    except Exception as e:
        logger.error("OCR extraction failed: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail="OCR processing error")

    return sanitize(result)


@app.post("/vision/vitals/extract")
async def extract_vitals(
    image: UploadFile = File(...),
):
    if vitals_extractor is None:
        raise HTTPException(status_code=503, detail="Vitals extractor not initialized")

    image_bytes = await image.read()
    if len(image_bytes) > MAX_IMAGE_SIZE:
        raise HTTPException(status_code=413, detail="Image too large")

    img = decode_and_validate(image_bytes)

    try:
        result = await run_in_threadpool(vitals_extractor.extract, img)
    except Exception as e:
        logger.error("Vitals extraction failed: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail="Vitals extraction processing error")

    return sanitize(result)


@app.post("/vision/id/scan")
async def scan_id(
    image: UploadFile = File(...),
    id_type: str = Form("auto"),
):
    if id_scanner is None:
        raise HTTPException(status_code=503, detail="ID scanner not initialized")

    valid_types = ["auto", "aadhaar", "patient_id"]
    if id_type not in valid_types:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid id_type. Must be one of: {valid_types}",
        )

    image_bytes = await image.read()
    if len(image_bytes) > MAX_IMAGE_SIZE:
        raise HTTPException(status_code=413, detail="Image too large")

    img = decode_and_validate(image_bytes)

    try:
        result = await run_in_threadpool(id_scanner.scan, img, id_type)
    except Exception as e:
        logger.error("ID scanning failed: %s", e, exc_info=True)
        raise HTTPException(status_code=500, detail="ID scanning processing error")

    return sanitize(result)


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=VISION_SERVICE_PORT, reload=True)
