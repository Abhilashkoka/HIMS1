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


class VitalsExtractor:
    VITAL_COLORS = {
        "green": {"lower": np.array([35, 50, 50]), "upper": np.array([85, 255, 255])},
        "red": {"lower": np.array([0, 80, 80]), "upper": np.array([10, 255, 255])},
        "yellow": {"lower": np.array([20, 50, 50]), "upper": np.array([35, 255, 255])},
        "cyan": {"lower": np.array([85, 50, 50]), "upper": np.array([100, 255, 255])},
        "white": {"lower": np.array([0, 0, 180]), "upper": np.array([180, 30, 255])},
    }

    COLOR_VITAL_MAP = {
        "green": "heart_rate",
        "red": "blood_pressure",
        "yellow": "spo2",
        "cyan": "respiratory_rate",
        "white": "temperature",
    }

    def extract(self, img: np.ndarray) -> dict:
        if not TESSERACT_AVAILABLE:
            return {
                "success": False,
                "error": "Tesseract OCR is not available on this system",
                "vitals": {},
            }

        vitals = {}

        color_regions = self._segment_by_color(img)
        for color, region in color_regions.items():
            text = self._ocr_region(region)
            numbers = self._extract_numbers(text)
            vital_name = self.COLOR_VITAL_MAP.get(color)
            if vital_name and numbers:
                vitals[vital_name] = self._assign_vital_value(vital_name, numbers)

        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        enhanced = cv2.convertScaleAbs(gray, alpha=2.0, beta=30)
        _, thresh = cv2.threshold(enhanced, 180, 255, cv2.THRESH_BINARY)
        full_text = self._ocr_region(thresh)
        text_vitals = self._parse_vitals_text(full_text)

        for key, val in text_vitals.items():
            if key not in vitals:
                vitals[key] = val

        validated = self._validate_vitals(vitals)

        return {
            "success": True,
            "vitals": validated,
            "raw_text": full_text,
            "extraction_method": "color_segmentation_and_ocr",
        }

    def _segment_by_color(self, img: np.ndarray) -> dict:
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        regions = {}

        for color, bounds in self.VITAL_COLORS.items():
            mask = cv2.inRange(hsv, bounds["lower"], bounds["upper"])
            kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
            mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)

            pixel_count = np.sum(mask > 0)
            if pixel_count > 100:
                result = cv2.bitwise_and(img, img, mask=mask)
                gray = cv2.cvtColor(result, cv2.COLOR_BGR2GRAY)
                _, thresh = cv2.threshold(gray, 1, 255, cv2.THRESH_BINARY)

                contours, _ = cv2.findContours(thresh, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                if contours:
                    all_points = np.vstack(contours)
                    x, y, w, h = cv2.boundingRect(all_points)
                    pad = 10
                    x = max(0, x - pad)
                    y = max(0, y - pad)
                    w = min(img.shape[1] - x, w + 2 * pad)
                    h = min(img.shape[0] - y, h + 2 * pad)
                    regions[color] = img[y : y + h, x : x + w]

        return regions

    def _ocr_region(self, img: np.ndarray) -> str:
        if img is None or img.size == 0:
            return ""
        try:
            if len(img.shape) == 3:
                gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
            else:
                gray = img

            scaled = cv2.resize(gray, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
            _, binary = cv2.threshold(scaled, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
            config = "--psm 7 -c tessedit_char_whitelist=0123456789./%"
            return pytesseract.image_to_string(binary, config=config).strip()
        except Exception:
            return ""

    def _extract_numbers(self, text: str) -> list:
        return [float(n) if "." in n else int(n) for n in re.findall(r"\d+\.?\d*", text)]

    def _assign_vital_value(self, vital_name: str, numbers: list) -> dict:
        if vital_name == "blood_pressure" and len(numbers) >= 2:
            sys_candidates = [n for n in numbers if n > 40]
            dia_candidates = [n for n in numbers if n > 20]
            if not sys_candidates or not dia_candidates:
                return {"value": numbers[0]}
            sys_val = max(sys_candidates)
            dia_val = min(dia_candidates)
            return {"systolic": int(sys_val), "diastolic": int(dia_val), "display": f"{int(sys_val)}/{int(dia_val)}"}
        elif vital_name == "heart_rate" and numbers:
            return {"value": int(numbers[0]), "unit": "bpm"}
        elif vital_name == "spo2" and numbers:
            val = numbers[0]
            if val > 100:
                val = int(str(int(val))[:2])
            return {"value": int(val), "unit": "%"}
        elif vital_name == "respiratory_rate" and numbers:
            return {"value": int(numbers[0]), "unit": "breaths/min"}
        elif vital_name == "temperature" and numbers:
            val = numbers[0]
            unit = "°C"
            if val > 50:
                unit = "°F"
            return {"value": round(val, 1), "unit": unit}
        elif numbers:
            return {"value": numbers[0]}
        return {}

    def _parse_vitals_text(self, text: str) -> dict:
        vitals = {}
        lower = text.lower()

        hr_match = re.search(r"(?:hr|heart\s*rate|pulse)\s*[:\-]?\s*(\d{2,3})", lower)
        if hr_match:
            vitals["heart_rate"] = {"value": int(hr_match.group(1)), "unit": "bpm"}

        bp_match = re.search(r"(\d{2,3})\s*/\s*(\d{2,3})", text)
        if bp_match:
            vitals["blood_pressure"] = {
                "systolic": int(bp_match.group(1)),
                "diastolic": int(bp_match.group(2)),
                "display": f"{bp_match.group(1)}/{bp_match.group(2)}",
            }

        spo2_match = re.search(r"(?:spo2|sp02|o2)\s*[:\-]?\s*(\d{2,3})", lower)
        if spo2_match:
            vitals["spo2"] = {"value": int(spo2_match.group(1)), "unit": "%"}

        rr_match = re.search(r"(?:rr|resp)\s*[:\-]?\s*(\d{1,2})", lower)
        if rr_match:
            vitals["respiratory_rate"] = {"value": int(rr_match.group(1)), "unit": "breaths/min"}

        temp_match = re.search(r"(?:temp)\s*[:\-]?\s*([\d\.]+)", lower)
        if temp_match:
            val = float(temp_match.group(1))
            unit = "°F" if val > 50 else "°C"
            vitals["temperature"] = {"value": round(val, 1), "unit": unit}

        return vitals

    def _validate_vitals(self, vitals: dict) -> dict:
        validated = {}
        ranges = {
            "heart_rate": (20, 300),
            "spo2": (50, 100),
            "respiratory_rate": (4, 60),
        }

        for key, val in vitals.items():
            if key in ranges and isinstance(val, dict) and "value" in val:
                low, high = ranges[key]
                if low <= val["value"] <= high:
                    val["in_range"] = True
                else:
                    val["in_range"] = False
                    val["warning"] = f"Value {val['value']} outside expected range ({low}-{high})"
            validated[key] = val

        if "blood_pressure" in validated:
            bp = validated["blood_pressure"]
            if "systolic" in bp and "diastolic" in bp:
                if 60 <= bp["systolic"] <= 300 and 30 <= bp["diastolic"] <= 200:
                    bp["in_range"] = True
                else:
                    bp["in_range"] = False
                    bp["warning"] = "Blood pressure values outside expected range"

        return validated
