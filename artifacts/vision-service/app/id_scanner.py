import re
import numpy as np
import cv2
from app.config import TESSERACT_CMD, SUPPORTED_LANGUAGES

try:
    import pytesseract
    pytesseract.pytesseract.tesseract_cmd = TESSERACT_CMD
    TESSERACT_AVAILABLE = True
except Exception:
    TESSERACT_AVAILABLE = False


class IDScanner:
    def scan(self, img: np.ndarray, id_type: str = "auto") -> dict:
        if not TESSERACT_AVAILABLE:
            return {
                "success": False,
                "error": "Tesseract OCR is not available on this system",
                "fields": {},
            }

        processed = self._preprocess(img)
        text = self._extract_text(processed)

        if id_type == "auto":
            id_type = self._detect_id_type(text)

        if id_type == "aadhaar":
            fields = self._parse_aadhaar(text)
        elif id_type == "patient_id":
            fields = self._parse_patient_id(text)
        else:
            fields = {"raw_text": text, "id_type": "unknown"}

        return {
            "success": True,
            "id_type": id_type,
            "fields": fields,
            "raw_text": text,
        }

    def _preprocess(self, img: np.ndarray) -> np.ndarray:
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if len(img.shape) == 3 else img.copy()
        gray = cv2.resize(gray, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
        gray = cv2.adaptiveThreshold(
            gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 10
        )
        gray = cv2.fastNlMeansDenoising(gray, None, h=10)
        return gray

    def _extract_text(self, img: np.ndarray) -> str:
        lang = SUPPORTED_LANGUAGES
        try:
            return pytesseract.image_to_string(img, lang=lang).strip()
        except Exception:
            try:
                return pytesseract.image_to_string(img, lang="eng").strip()
            except Exception:
                return ""

    def _detect_id_type(self, text: str) -> str:
        lower = text.lower()
        if "aadhaar" in lower or "unique identification" in lower or "uidai" in lower:
            return "aadhaar"
        if re.search(r"\d{4}\s*\d{4}\s*\d{4}", text):
            return "aadhaar"
        if "patient" in lower or "hospital" in lower or "medical" in lower or "uhid" in lower:
            return "patient_id"
        return "unknown"

    def _parse_aadhaar(self, text: str) -> dict:
        fields = {}

        aadhaar_match = re.search(r"(\d{4}\s*\d{4}\s*\d{4})", text)
        if aadhaar_match:
            fields["aadhaar_number"] = aadhaar_match.group(1).replace(" ", "")

        name_match = re.search(r"(?:name|नाम)\s*[:\-]?\s*([A-Za-z\s]+)", text, re.IGNORECASE)
        if name_match:
            fields["name"] = name_match.group(1).strip()

        dob_match = re.search(r"(?:dob|date\s*of\s*birth|जन्म)\s*[:\-]?\s*([\d/\-\.]+)", text, re.IGNORECASE)
        if dob_match:
            fields["date_of_birth"] = dob_match.group(1).strip()

        gender_match = re.search(r"(?:gender|लिंग)\s*[:\-]?\s*(male|female|transgender|पुरुष|महिला)", text, re.IGNORECASE)
        if gender_match:
            fields["gender"] = gender_match.group(1).strip()

        addr_match = re.search(r"(?:address|पता)\s*[:\-]?\s*(.+?)(?:\d{6}|$)", text, re.IGNORECASE | re.DOTALL)
        if addr_match:
            fields["address"] = " ".join(addr_match.group(1).strip().split())

        pin_match = re.search(r"\b(\d{6})\b", text)
        if pin_match:
            fields["pincode"] = pin_match.group(1)

        return fields

    def _parse_patient_id(self, text: str) -> dict:
        fields = {}

        uhid_match = re.search(r"(?:uhid|patient\s*id|mrn|hospital\s*(?:id|no))\s*[:\-]?\s*([A-Z0-9\-/]+)", text, re.IGNORECASE)
        if uhid_match:
            fields["patient_id"] = uhid_match.group(1).strip()

        name_match = re.search(r"(?:patient\s*name|name)\s*[:\-]?\s*([A-Za-z\s\.]+?)(?:\n|,|age|\d)", text, re.IGNORECASE)
        if name_match:
            fields["name"] = name_match.group(1).strip()

        age_match = re.search(r"(?:age)\s*[:\-]?\s*(\d{1,3})", text, re.IGNORECASE)
        if age_match:
            fields["age"] = age_match.group(1)

        gender_match = re.search(r"(?:gender|sex)\s*[:\-]?\s*(male|female|m|f)", text, re.IGNORECASE)
        if gender_match:
            fields["gender"] = gender_match.group(1).strip()

        blood_match = re.search(r"(?:blood\s*(?:group|type))\s*[:\-]?\s*([ABO]{1,2}[\+\-]?)", text, re.IGNORECASE)
        if blood_match:
            fields["blood_group"] = blood_match.group(1).strip()

        phone_match = re.search(r"(?:phone|mobile|contact)\s*[:\-]?\s*([\d\-\+\s]{7,15})", text, re.IGNORECASE)
        if phone_match:
            fields["phone"] = phone_match.group(1).strip()

        return fields
