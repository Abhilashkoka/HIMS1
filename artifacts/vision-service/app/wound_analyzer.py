import numpy as np
import cv2
from typing import Optional


class WoundAnalyzer:
    TISSUE_RANGES = {
        "granulation": {
            "lower": np.array([0, 50, 50]),
            "upper": np.array([15, 255, 255]),
            "lower2": np.array([160, 50, 50]),
            "upper2": np.array([180, 255, 255]),
        },
        "slough": {
            "lower": np.array([15, 30, 100]),
            "upper": np.array([40, 255, 255]),
        },
        "necrotic": {
            "lower": np.array([0, 0, 0]),
            "upper": np.array([180, 255, 80]),
        },
        "epithelialisation": {
            "lower": np.array([0, 0, 150]),
            "upper": np.array([25, 80, 255]),
        },
    }

    def analyze(
        self,
        img: np.ndarray,
        reference_object_mm: Optional[float] = None,
    ) -> dict:
        wound_mask = self._segment_wound(img)
        contours, _ = cv2.findContours(wound_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        if not contours:
            return {
                "wound_detected": False,
                "message": "No wound region detected in the image.",
            }

        largest = max(contours, key=cv2.contourArea)
        pixel_area = cv2.contourArea(largest)
        perimeter = cv2.arcLength(largest, True)

        px_per_mm = self._calibrate(img, reference_object_mm)

        dimensions = self._measure_dimensions(largest, px_per_mm)
        area_cm2 = None
        if px_per_mm and px_per_mm > 0:
            area_cm2 = round(pixel_area / (px_per_mm ** 2) / 100, 2)

        tissue = self._classify_tissue(img, wound_mask)
        score = self._healing_score(tissue, area_cm2)
        periwound = self._assess_periwound(img, wound_mask)
        dressing = self._recommend_dressing(tissue, area_cm2, periwound)

        return {
            "wound_detected": True,
            "pixel_area": int(pixel_area),
            "area_cm2": area_cm2,
            "dimensions": dimensions,
            "perimeter_px": round(perimeter, 1),
            "tissue_composition": tissue,
            "healing_score": score,
            "periwound": periwound,
            "dressing_recommendations": dressing,
            "contour_points": len(largest),
        }

    def _segment_wound(self, img: np.ndarray) -> np.ndarray:
        lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)
        _, a_channel, _ = cv2.split(lab)

        _, thresh = cv2.threshold(a_channel, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

        mean_val = np.mean(a_channel)
        if mean_val > 128:
            thresh = cv2.bitwise_not(thresh)

        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        thresh = cv2.morphologyEx(thresh, cv2.MORPH_CLOSE, kernel, iterations=2)
        thresh = cv2.morphologyEx(thresh, cv2.MORPH_OPEN, kernel, iterations=1)

        contours, _ = cv2.findContours(thresh, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if contours:
            min_area = img.shape[0] * img.shape[1] * 0.01
            mask = np.zeros_like(thresh)
            for c in contours:
                if cv2.contourArea(c) > min_area:
                    cv2.drawContours(mask, [c], -1, 255, -1)
            return mask

        return thresh

    def _calibrate(
        self, img: np.ndarray, reference_mm: Optional[float]
    ) -> Optional[float]:
        if not reference_mm:
            return None

        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        edges = cv2.Canny(gray, 50, 150)
        contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        if not contours:
            return None

        ref_candidates = []
        for c in contours:
            area = cv2.contourArea(c)
            peri = cv2.arcLength(c, True)
            if peri == 0:
                continue
            circularity = 4 * np.pi * area / (peri ** 2)
            approx = cv2.approxPolyDP(c, 0.04 * peri, True)
            if circularity > 0.7 or len(approx) == 4:
                ref_candidates.append(c)

        if not ref_candidates:
            return None

        ref_contour = max(ref_candidates, key=cv2.contourArea)
        _, (w, h), _ = cv2.minAreaRect(ref_contour)
        ref_px_size = max(w, h)

        if ref_px_size == 0:
            return None

        return ref_px_size / reference_mm

    def _measure_dimensions(
        self, contour: np.ndarray, px_per_mm: Optional[float]
    ) -> dict:
        result = {}

        if len(contour) >= 5:
            ellipse = cv2.fitEllipse(contour)
            (cx, cy), (ma, MA), angle = ellipse
            result["major_axis_px"] = round(MA, 1)
            result["minor_axis_px"] = round(ma, 1)
            result["angle"] = round(angle, 1)
            result["center"] = {"x": round(cx, 1), "y": round(cy, 1)}

            if px_per_mm and px_per_mm > 0:
                result["major_axis_mm"] = round(MA / px_per_mm, 1)
                result["minor_axis_mm"] = round(ma / px_per_mm, 1)
                result["major_axis_cm"] = round(MA / px_per_mm / 10, 2)
                result["minor_axis_cm"] = round(ma / px_per_mm / 10, 2)
        else:
            rect = cv2.minAreaRect(contour)
            (cx, cy), (w, h), angle = rect
            result["width_px"] = round(w, 1)
            result["height_px"] = round(h, 1)
            result["angle"] = round(angle, 1)
            result["center"] = {"x": round(cx, 1), "y": round(cy, 1)}

            if px_per_mm and px_per_mm > 0:
                result["width_mm"] = round(w / px_per_mm, 1)
                result["height_mm"] = round(h / px_per_mm, 1)

        return result

    def _classify_tissue(self, img: np.ndarray, wound_mask: np.ndarray) -> dict:
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        total_wound_px = max(np.sum(wound_mask > 0), 1)

        composition = {}
        classified_total = 0

        for tissue_type, ranges in self.TISSUE_RANGES.items():
            mask = cv2.inRange(hsv, ranges["lower"], ranges["upper"])

            if "lower2" in ranges:
                mask2 = cv2.inRange(hsv, ranges["lower2"], ranges["upper2"])
                mask = cv2.bitwise_or(mask, mask2)

            tissue_in_wound = cv2.bitwise_and(mask, wound_mask)
            px_count = np.sum(tissue_in_wound > 0)
            classified_total += px_count
            composition[tissue_type] = px_count

        for tissue_type in composition:
            if classified_total > 0:
                pct = composition[tissue_type] / classified_total * 100
            else:
                pct = 0.0
            composition[tissue_type] = round(pct, 1)

        return composition

    def _healing_score(self, tissue: dict, area_cm2: Optional[float]) -> dict:
        gran = tissue.get("granulation", 0)
        epi = tissue.get("epithelialisation", 0)
        slough = tissue.get("slough", 0)
        necrotic = tissue.get("necrotic", 0)

        score = min(100, gran * 0.4 + epi * 0.5 - slough * 0.2 - necrotic * 0.4)
        score = max(0, round(score, 1))

        if score >= 70:
            status = "healing_well"
        elif score >= 40:
            status = "moderate"
        else:
            status = "poor"

        result = {
            "score": score,
            "status": status,
            "max_score": 100,
        }

        if area_cm2 is not None:
            if area_cm2 < 5:
                result["size_category"] = "small"
            elif area_cm2 < 20:
                result["size_category"] = "medium"
            else:
                result["size_category"] = "large"

        return result

    def _assess_periwound(self, img: np.ndarray, wound_mask: np.ndarray) -> dict:
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (30, 30))
        dilated = cv2.dilate(wound_mask, kernel, iterations=2)
        periwound_mask = cv2.bitwise_and(dilated, cv2.bitwise_not(wound_mask))

        periwound_px = max(np.sum(periwound_mask > 0), 1)
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)

        red_lower = np.array([0, 80, 80])
        red_upper = np.array([10, 255, 255])
        red_mask = cv2.inRange(hsv, red_lower, red_upper)
        erythema_mask = cv2.bitwise_and(red_mask, periwound_mask)
        erythema_pct = round(np.sum(erythema_mask > 0) / periwound_px * 100, 1)

        b, g, r = cv2.split(img)
        white_mask = cv2.inRange(img, np.array([200, 200, 200]), np.array([255, 255, 255]))
        maceration_mask = cv2.bitwise_and(white_mask, periwound_mask)
        maceration_pct = round(np.sum(maceration_mask > 0) / periwound_px * 100, 1)

        return {
            "erythema_percent": erythema_pct,
            "maceration_percent": maceration_pct,
            "erythema_present": erythema_pct > 5,
            "maceration_present": maceration_pct > 5,
        }

    def _recommend_dressing(
        self, tissue: dict, area_cm2: Optional[float], periwound: dict
    ) -> list:
        recs = []
        necrotic = tissue.get("necrotic", 0)
        slough = tissue.get("slough", 0)
        gran = tissue.get("granulation", 0)

        if necrotic > 30:
            recs.append({
                "type": "hydrogel",
                "reason": "High necrotic tissue requires autolytic debridement",
                "priority": "high",
            })
        if slough > 30:
            recs.append({
                "type": "alginate",
                "reason": "Significant slough present, needs moisture management",
                "priority": "high",
            })
        if gran > 50:
            recs.append({
                "type": "foam_dressing",
                "reason": "Good granulation tissue, protect and maintain moist environment",
                "priority": "medium",
            })
        if periwound.get("maceration_present"):
            recs.append({
                "type": "barrier_cream",
                "reason": "Periwound maceration detected, protect surrounding skin",
                "priority": "high",
            })
        if periwound.get("erythema_present"):
            recs.append({
                "type": "non_adherent_dressing",
                "reason": "Periwound erythema present, minimize trauma on removal",
                "priority": "medium",
            })

        if not recs:
            recs.append({
                "type": "foam_dressing",
                "reason": "General wound coverage recommended",
                "priority": "low",
            })

        return recs
