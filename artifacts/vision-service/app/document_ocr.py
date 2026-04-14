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


class DocumentOCR:
    DOCUMENT_TYPES = [
        "referral_letter",
        "prescription",
        "lab_report",
        "vitals_monitor",
        "insurance_card",
        "general",
    ]

    def extract(self, img: np.ndarray, doc_type: str = "general") -> dict:
        if not TESSERACT_AVAILABLE:
            return {
                "success": False,
                "error": "Tesseract OCR is not available on this system",
                "raw_text": "",
                "fields": {},
                "confidence": 0,
            }

        processed = self._preprocess(img)
        raw_text, confidence = self._run_ocr(processed)

        if doc_type == "referral_letter":
            fields = self._parse_referral_letter(raw_text)
        elif doc_type == "prescription":
            fields = self._parse_prescription(raw_text)
        elif doc_type == "lab_report":
            fields = self._parse_lab_report(raw_text)
        elif doc_type == "vitals_monitor":
            fields = self._parse_vitals_monitor(raw_text)
        elif doc_type == "insurance_card":
            fields = self._parse_insurance_card(raw_text)
        else:
            fields = {"text": raw_text}

        return {
            "success": True,
            "document_type": doc_type,
            "raw_text": raw_text,
            "fields": fields,
            "confidence": confidence,
        }

    def _preprocess(self, img: np.ndarray) -> np.ndarray:
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if len(img.shape) == 3 else img.copy()
        gray = self._deskew(gray)
        gray = cv2.adaptiveThreshold(
            gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 10
        )
        gray = cv2.fastNlMeansDenoising(gray, None, h=10, templateWindowSize=7, searchWindowSize=21)
        return gray

    def _deskew(self, gray: np.ndarray) -> np.ndarray:
        coords = np.column_stack(np.where(gray > 0))
        if len(coords) < 10:
            return gray
        try:
            angle = cv2.minAreaRect(coords)[-1]
            if angle < -45:
                angle = -(90 + angle)
            else:
                angle = -angle
            if abs(angle) < 0.5:
                return gray
            if abs(angle) > 15:
                return gray
            (h, w) = gray.shape[:2]
            center = (w // 2, h // 2)
            M = cv2.getRotationMatrix2D(center, angle, 1.0)
            return cv2.warpAffine(
                gray, M, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE
            )
        except Exception:
            return gray

    def _run_ocr(self, img: np.ndarray) -> tuple:
        lang = SUPPORTED_LANGUAGES

        raw_text = ""
        try:
            raw_text = pytesseract.image_to_string(img, lang=lang).strip()
        except Exception:
            try:
                raw_text = pytesseract.image_to_string(img, lang="eng").strip()
            except Exception:
                return ("", 0)

        confidences = []
        try:
            data = pytesseract.image_to_data(img, lang=lang, output_type=pytesseract.Output.DICT)
            for i, text in enumerate(data["text"]):
                conf = int(data["conf"][i])
                if conf > 0 and text.strip():
                    confidences.append(conf)
        except Exception:
            pass

        avg_conf = round(sum(confidences) / max(len(confidences), 1), 1) if confidences else 0
        return raw_text, avg_conf

    def _parse_referral_letter(self, text: str) -> dict:
        fields = {}
        patterns = {
            "patient_name": [
                r"(?:patient\s*(?:name)?|name)\s*[:\-]?\s*([A-Za-z\s\.]+?)(?:\n|,|age|dob|\d)",
                r"(?:Mr|Mrs|Ms|Dr)\.?\s+([A-Za-z\s]+)",
            ],
            "age": [
                r"(?:age)\s*[:\-]?\s*(\d{1,3})\s*(?:y|yr|years?)?",
            ],
            "gender": [
                r"(?:gender|sex)\s*[:\-]?\s*(male|female|m|f)",
            ],
            "phone": [
                r"(?:phone|mobile|contact|tel)\s*[:\-]?\s*([\d\-\+\s]{7,15})",
            ],
            "diagnosis": [
                r"(?:diagnosis|diagnosed|condition)\s*[:\-]?\s*(.+?)(?:\n|$)",
            ],
            "urgency": [
                r"(?:urgency|priority|urgent)\s*[:\-]?\s*(urgent|routine|emergency|emergent|elective)",
            ],
            "specialty": [
                r"(?:specialty|department|refer\s*to|consultation)\s*[:\-]?\s*([A-Za-z\s]+?)(?:\n|,|$)",
            ],
            "referring_doctor": [
                r"(?:referring\s*(?:doctor|physician|dr)|referred\s*by|from\s*dr)\s*[:\-.]?\s*([A-Za-z\s\.]+?)(?:\n|,|$)",
                r"Dr\.?\s+([A-Za-z\s]+?)(?:\n|,|$)",
            ],
            "tests_done": [
                r"(?:tests?\s*done|investigations?|reports?)\s*[:\-]?\s*(.+?)(?:\n\n|\n[A-Z]|$)",
            ],
            "medications": [
                r"(?:medications?|medicines?|drugs?|current\s*(?:medications?|rx))\s*[:\-]?\s*(.+?)(?:\n\n|\n[A-Z]|$)",
            ],
        }

        lower_text = text.lower()
        for field, pats in patterns.items():
            for pat in pats:
                match = re.search(pat, lower_text if field != "patient_name" else text, re.IGNORECASE)
                if match:
                    fields[field] = match.group(1).strip()
                    break

        return fields

    def _parse_prescription(self, text: str) -> dict:
        medications = []
        lines = text.split("\n")
        med_pattern = re.compile(
            r"(\d+\.?\s*)?([A-Za-z\s]+(?:mg|ml|mcg|g|iu)?)\s*[-–]?\s*"
            r"(\d+\s*(?:mg|ml|mcg|g|iu|tablet|tab|cap|capsule)s?)?\s*[-–]?\s*"
            r"((?:once|twice|thrice|\d+\s*times?)?\s*(?:daily|a\s*day|bd|tds|qds|od|bid|tid|qid|hs|prn|sos)?)",
            re.IGNORECASE,
        )

        for line in lines:
            line = line.strip()
            if not line or len(line) < 3:
                continue
            match = med_pattern.search(line)
            if match:
                name = match.group(2).strip() if match.group(2) else ""
                dose = match.group(3).strip() if match.group(3) else ""
                frequency = match.group(4).strip() if match.group(4) else ""
                if name and len(name) > 2:
                    medications.append({
                        "drug_name": name,
                        "dose": dose,
                        "frequency": frequency,
                        "raw_line": line,
                    })

        return {"medications": medications, "count": len(medications)}

    def _parse_lab_report(self, text: str) -> dict:
        results = []
        lab_pattern = re.compile(
            r"([A-Za-z\s\(\)]+?)\s*[:\-]?\s*"
            r"([\d\.]+)\s*"
            r"([a-zA-Z/%µ]+(?:/[a-zA-Z]+)?)?\s*"
            r"(?:\(?\s*(?:ref|reference|normal|range)?\s*[:\-]?\s*([\d\.\-–]+(?:\s*-\s*[\d\.]+)?)\s*\)?)?"
        )

        lines = text.split("\n")
        for line in lines:
            line = line.strip()
            if not line or len(line) < 5:
                continue
            match = lab_pattern.search(line)
            if match:
                test_name = match.group(1).strip()
                value = match.group(2).strip()
                unit = match.group(3).strip() if match.group(3) else ""
                ref_range = match.group(4).strip() if match.group(4) else ""

                if test_name and value and len(test_name) > 1:
                    abnormal = False
                    if ref_range:
                        abnormal = self._check_abnormal(value, ref_range)

                    results.append({
                        "test_name": test_name,
                        "value": value,
                        "unit": unit,
                        "reference_range": ref_range,
                        "abnormal": abnormal,
                    })

        return {"results": results, "count": len(results)}

    def _parse_vitals_monitor(self, text: str) -> dict:
        vitals = {}
        patterns = {
            "heart_rate": r"(?:hr|heart\s*rate|pulse|bpm)\s*[:\-]?\s*(\d{2,3})",
            "blood_pressure_systolic": r"(?:bp|blood\s*pressure|sys)\s*[:\-]?\s*(\d{2,3})\s*/",
            "blood_pressure_diastolic": r"(?:bp|blood\s*pressure)?\s*/\s*(\d{2,3})",
            "spo2": r"(?:spo2|sp02|o2\s*sat|oxygen)\s*[:\-]?\s*(\d{2,3})\s*%?",
            "respiratory_rate": r"(?:rr|resp\s*rate|respiratory)\s*[:\-]?\s*(\d{1,2})",
            "temperature": r"(?:temp|temperature)\s*[:\-]?\s*([\d\.]{2,5})\s*(?:°?[cfCF])?",
        }

        lower = text.lower()
        for vital, pat in patterns.items():
            match = re.search(pat, lower)
            if match:
                val = match.group(1)
                try:
                    vitals[vital] = float(val) if "." in val else int(val)
                except ValueError:
                    vitals[vital] = val

        if "blood_pressure_systolic" in vitals and "blood_pressure_diastolic" in vitals:
            vitals["blood_pressure"] = f"{vitals['blood_pressure_systolic']}/{vitals['blood_pressure_diastolic']}"

        return vitals

    def _parse_insurance_card(self, text: str) -> dict:
        fields = {}
        patterns = {
            "policy_number": r"(?:policy|id|member)\s*(?:no|number|#)?\s*[:\-]?\s*([A-Z0-9\-]+)",
            "name": r"(?:name|member|insured)\s*[:\-]?\s*([A-Za-z\s\.]+?)(?:\n|$)",
            "group_number": r"(?:group)\s*(?:no|number|#)?\s*[:\-]?\s*([A-Z0-9\-]+)",
            "plan_type": r"(?:plan|type)\s*[:\-]?\s*([A-Za-z\s]+?)(?:\n|$)",
            "effective_date": r"(?:effective|valid\s*from|start)\s*[:\-]?\s*([\d/\-\.]+)",
            "expiry_date": r"(?:expiry|valid\s*(?:till|to|until)|end)\s*[:\-]?\s*([\d/\-\.]+)",
        }

        for field, pat in patterns.items():
            match = re.search(pat, text, re.IGNORECASE)
            if match:
                fields[field] = match.group(1).strip()

        return fields

    def _check_abnormal(self, value: str, ref_range: str) -> bool:
        try:
            val = float(value)
            parts = re.split(r"[-–]", ref_range)
            if len(parts) == 2:
                low = float(parts[0].strip())
                high = float(parts[1].strip())
                return val < low or val > high
        except (ValueError, IndexError):
            pass
        return False
