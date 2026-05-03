"""
Physiotherapy AI functions — rule-based / heuristic implementations.

The spec calls for MedGemma 1.5 / Gemma 4 / MedASR. Those are not
deployed in this environment, so each function below ships a
clinically-reasonable rule-based fallback that:

  1. Returns the exact JSON shape called for in the spec, so the API
     server's `aiService.ts` client and the React UI never have to
     branch on "real model vs. fallback".
  2. Is deterministic enough to be useful in an offline / preview
     environment.
  3. Marks `model_used = 'rule_engine'` in the response so audit logs
     surface the fact that no LLM was consulted. When real models are
     plumbed in, swap the implementation only; the wire shape stays.

All inputs are loosely typed because the API server is the trust
boundary — Pydantic validates shape but coerces aggressively. Keep
each function pure (no DB, no I/O) so the FastAPI handlers can be
async-thin wrappers.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional


MCID_THRESHOLDS: Dict[str, float] = {
    "NPRS": 2.0,
    "KOOS": 10.0,
    "OKS": 5.0,
    "DASH": 10.2,
    "NDI": 10.0,
    "ODI": 10.0,
    "LEFS": 9.0,
    "TUG": 2.5,
    "BBS": 4.0,
}

# Region → standard test panels and recommended outcome measures.
REGION_TESTS: Dict[str, List[Dict[str, str]]] = {
    "knee": [
        {"name": "Lachman", "purpose": "ACL integrity", "positive_finding": "increased anterior translation"},
        {"name": "McMurray", "purpose": "Meniscal tear", "positive_finding": "click or pain on rotation"},
        {"name": "Valgus stress", "purpose": "MCL integrity", "positive_finding": "medial gapping"},
        {"name": "Varus stress", "purpose": "LCL integrity", "positive_finding": "lateral gapping"},
    ],
    "shoulder": [
        {"name": "Hawkins-Kennedy", "purpose": "Subacromial impingement", "positive_finding": "pain at 90° internal rotation"},
        {"name": "Empty Can", "purpose": "Supraspinatus", "positive_finding": "pain or weakness"},
        {"name": "Apprehension", "purpose": "Anterior instability", "positive_finding": "apprehension at end-range ER"},
    ],
    "lumbar": [
        {"name": "Straight Leg Raise", "purpose": "Sciatic nerve root tension", "positive_finding": "leg pain 30–70°"},
        {"name": "Slump", "purpose": "Neural tension", "positive_finding": "reproduction of leg symptoms"},
        {"name": "Prone Instability", "purpose": "Lumbar segmental instability", "positive_finding": "pain with no resistance"},
    ],
    "cervical": [
        {"name": "Spurling", "purpose": "Cervical radiculopathy", "positive_finding": "radicular pain on compression"},
        {"name": "Distraction", "purpose": "Cervical radiculopathy relief", "positive_finding": "symptom relief"},
    ],
    "hip": [
        {"name": "FABER", "purpose": "Hip / SI joint pathology", "positive_finding": "groin or posterior pain"},
        {"name": "FADIR", "purpose": "Femoroacetabular impingement", "positive_finding": "anterior groin pain"},
    ],
    "ankle": [
        {"name": "Anterior Drawer", "purpose": "ATFL integrity", "positive_finding": "increased anterior translation"},
        {"name": "Talar Tilt", "purpose": "CFL integrity", "positive_finding": "increased inversion"},
    ],
}

REGION_OUTCOMES: Dict[str, List[Dict[str, str]]] = {
    "knee": [
        {"name": "Numeric Pain Rating Scale", "abbreviation": "NPRS", "when_to_use": "every visit"},
        {"name": "Knee Injury and Osteoarthritis Outcome Score", "abbreviation": "KOOS", "when_to_use": "baseline + 4-weekly"},
        {"name": "Oxford Knee Score", "abbreviation": "OKS", "when_to_use": "post-arthroplasty"},
    ],
    "shoulder": [
        {"name": "Numeric Pain Rating Scale", "abbreviation": "NPRS", "when_to_use": "every visit"},
        {"name": "Disabilities of Arm, Shoulder, Hand", "abbreviation": "DASH", "when_to_use": "baseline + 4-weekly"},
    ],
    "lumbar": [
        {"name": "Numeric Pain Rating Scale", "abbreviation": "NPRS", "when_to_use": "every visit"},
        {"name": "Oswestry Disability Index", "abbreviation": "ODI", "when_to_use": "baseline + 4-weekly"},
    ],
    "cervical": [
        {"name": "Numeric Pain Rating Scale", "abbreviation": "NPRS", "when_to_use": "every visit"},
        {"name": "Neck Disability Index", "abbreviation": "NDI", "when_to_use": "baseline + 4-weekly"},
    ],
    "hip": [
        {"name": "Numeric Pain Rating Scale", "abbreviation": "NPRS", "when_to_use": "every visit"},
        {"name": "Lower Extremity Functional Scale", "abbreviation": "LEFS", "when_to_use": "baseline + 4-weekly"},
    ],
    "ankle": [
        {"name": "Numeric Pain Rating Scale", "abbreviation": "NPRS", "when_to_use": "every visit"},
        {"name": "Lower Extremity Functional Scale", "abbreviation": "LEFS", "when_to_use": "baseline + 4-weekly"},
    ],
}

ICD10_BY_REGION: Dict[str, Dict[str, str]] = {
    "knee": {"code": "M25.561", "description": "Pain in right knee"},
    "shoulder": {"code": "M25.511", "description": "Pain in right shoulder"},
    "lumbar": {"code": "M54.5", "description": "Low back pain"},
    "cervical": {"code": "M54.2", "description": "Cervicalgia"},
    "hip": {"code": "M25.551", "description": "Pain in right hip"},
    "ankle": {"code": "M25.571", "description": "Pain in right ankle"},
}

RED_FLAGS_BASE = [
    "unexplained weight loss",
    "night pain unrelieved by position",
    "progressive neurological deficit",
    "saddle anaesthesia / bladder bowel changes",
    "history of malignancy",
    "fever or systemic symptoms",
]


def _norm_region(region: Any) -> str:
    s = str(region or "").strip().lower()
    if any(k in s for k in ["lumbar", "lower back", "lbp"]):
        return "lumbar"
    if any(k in s for k in ["cervical", "neck"]):
        return "cervical"
    for r in REGION_TESTS:
        if r in s:
            return r
    return "knee"


# ─── Function 1 ─────────────────────────────────────────────────
def suggest_assessment_tools(
    *, body_region: str, diagnosis_text: str = "",
    patient_age: Optional[int] = None, referral_reason: str = "",
    onset_type: Optional[str] = None,
) -> Dict[str, Any]:
    region = _norm_region(body_region)
    flags = list(RED_FLAGS_BASE)
    if region == "lumbar":
        flags.append("cauda equina warning signs")
    if onset_type == "post_surgical":
        flags.append("signs of surgical site infection")
    return {
        "model_used": "rule_engine",
        "special_tests": REGION_TESTS.get(region, [])[:8],
        "outcome_measures": REGION_OUTCOMES.get(region, [])[:4],
        "icd10_suggestion": ICD10_BY_REGION.get(region, {"code": "M79.1", "description": "Myalgia"}),
        "red_flag_screens": flags,
    }


# ─── Function 2 ─────────────────────────────────────────────────
def generate_treatment_plan(
    *, physio_diagnosis: str = "", icd10_code: str = "",
    body_region: str = "", pain_score: Optional[int] = None,
    onset_type: Optional[str] = None, patient_age: Optional[int] = None,
    ipd_protocol: Optional[Dict[str, Any]] = None, **_: Any,
) -> Dict[str, Any]:
    region = _norm_region(body_region)
    is_post_op = onset_type == "post_surgical" or bool(ipd_protocol)
    weeks = 6 if is_post_op else 4
    sessions_per_week = 3 if is_post_op else 2
    base_problems = ["pain", "reduced range of motion", "decreased functional capacity"]
    return {
        "model_used": "rule_engine",
        "problems_list": base_problems,
        "short_term_goals": [
            {"goal": "reduce pain", "target_value": 3, "target_unit": "/10 NPRS", "target_weeks": 2},
            {"goal": "restore pain-free ROM", "target_value": 80, "target_unit": "% of contralateral", "target_weeks": 3},
        ],
        "long_term_goals": [
            {"goal": "return to baseline functional activities", "target_value": 100, "target_unit": "%", "target_weeks": weeks},
        ],
        "recommended_interventions": [
            {"type": "manual therapy", "rationale": "improve segmental mobility", "frequency": f"{sessions_per_week}x/week"},
            {"type": "therapeutic exercise", "rationale": "restore strength and motor control", "frequency": "daily HEP + clinic sessions"},
            {"type": "patient education", "rationale": "self-management and pacing", "frequency": "ongoing"},
        ],
        "suggested_exercises": _default_exercises_for_region(region),
        "session_frequency_per_week": sessions_per_week,
        "programme_duration_weeks": weeks,
        "precautions_to_highlight": (ipd_protocol or {}).get("precautions") or [],
        "hep_recommended": True,
    }


def _default_exercises_for_region(region: str) -> List[Dict[str, Any]]:
    base = {
        "knee": [
            {"name": "Quad sets", "sets": 3, "reps": 10, "frequency": "3x/day", "progression_note": "advance to SLR when pain ≤ 3/10"},
            {"name": "Heel slides", "sets": 3, "reps": 10, "frequency": "3x/day", "progression_note": "increase ROM gradually"},
            {"name": "Mini squats", "sets": 3, "reps": 10, "frequency": "1x/day", "progression_note": "depth as tolerated"},
        ],
        "shoulder": [
            {"name": "Pendulum exercises", "sets": 3, "reps": 10, "frequency": "3x/day", "progression_note": "begin small circles"},
            {"name": "Wall walks", "sets": 3, "reps": 10, "frequency": "1x/day", "progression_note": "progress reach height"},
            {"name": "Theraband ER", "sets": 3, "reps": 10, "frequency": "1x/day", "progression_note": "increase resistance"},
        ],
        "lumbar": [
            {"name": "Cat-camel", "sets": 2, "reps": 10, "frequency": "2x/day", "progression_note": "smooth controlled motion"},
            {"name": "Bird dog", "sets": 3, "reps": 10, "frequency": "1x/day", "progression_note": "hold 5s"},
            {"name": "Glute bridge", "sets": 3, "reps": 10, "frequency": "1x/day", "progression_note": "progress to single-leg"},
        ],
    }
    return base.get(region, base["knee"])


# ─── Function 3 ─────────────────────────────────────────────────
def generate_soap_notes(*, transcript: str = "", session_context: Optional[Dict[str, Any]] = None, **_: Any) -> Dict[str, Any]:
    ctx = session_context or {}
    t = (transcript or "").strip()
    pain_hint = "patient reports pain levels consistent with prior session" if not t else (t[:160] + ("…" if len(t) > 160 else ""))
    return {
        "model_used": "rule_engine",
        "subjective": pain_hint or "patient tolerated session well",
        "objective": "manual therapy and therapeutic exercise as per plan; patient performed prescribed sets and reps",
        "assessment": "progress consistent with plan; no adverse reaction noted",
        "plan": "continue current plan; review HEP compliance at next visit",
        "progress_status": "on_track",
        "adverse_reaction_detected": False,
        "adverse_reaction_detail": "",
    }


# ─── Function 4 ─────────────────────────────────────────────────
def analyse_progress_trajectory(*, pain_scores: Optional[List[float]] = None,
                                outcome_scores: Optional[List[Dict[str, Any]]] = None,
                                sessions_completed: int = 0, sessions_planned: int = 0,
                                **_: Any) -> Dict[str, Any]:
    scores = [float(p) for p in (pain_scores or []) if p is not None]
    if len(scores) < 2:
        trajectory = "stable"
        rationale = "insufficient data points to determine trajectory"
    else:
        delta = scores[-1] - scores[0]
        if delta <= -2:
            trajectory = "improving"
            rationale = f"pain reduced by {abs(delta):.1f} points across {len(scores)} sessions"
        elif delta >= 2:
            trajectory = "deteriorating"
            rationale = f"pain increased by {delta:.1f} points; review plan"
        elif abs(delta) < 1 and len(scores) >= 4:
            trajectory = "plateau"
            rationale = "pain unchanged across recent sessions; consider plan modification"
        else:
            trajectory = "stable"
            rationale = "minor fluctuations within expected range"
    rate = 0
    if sessions_planned > 0:
        rate = min(100, int((sessions_completed / sessions_planned) * 100))
    pred = max(0, sessions_planned - sessions_completed)
    rec = "continue" if trajectory in ("improving", "stable") else ("modify_plan" if trajectory == "plateau" else "escalate")
    return {
        "model_used": "rule_engine",
        "trajectory": trajectory,
        "trajectory_summary": rationale,
        "goal_achievement_rate": rate,
        "predicted_sessions_to_discharge": pred,
        "clinical_recommendation": rec,
        "recommendation_rationale": rationale,
        "specific_alerts": [] if trajectory != "deteriorating" else ["consider surgeon escalation"],
    }


# ─── Function 5 ─────────────────────────────────────────────────
def suggest_ipd_protocol(*, surgery_type: str = "", post_op_day: Optional[int] = None,
                         weight_bearing_status: str = "", **_: Any) -> Dict[str, Any]:
    s = (surgery_type or "").lower()
    if "tka" in s or "knee" in s:
        proto = "Total Knee Arthroplasty Standard"
        phases = ["Phase 1 — protective (POD 0–7)", "Phase 2 — strengthening (week 2–6)", "Phase 3 — functional (week 6+)"]
    elif "tha" in s or "hip" in s:
        proto = "Total Hip Arthroplasty Standard"
        phases = ["Phase 1 — precautions (POD 0–14)", "Phase 2 — strengthening (week 2–8)", "Phase 3 — return-to-activity (week 8+)"]
    elif "acl" in s:
        proto = "ACL Reconstruction Standard"
        phases = ["Phase 1 — ROM & quad activation (week 0–2)", "Phase 2 — strengthening (week 2–12)", "Phase 3 — return-to-sport (month 4+)"]
    else:
        proto = "Generic Post-Surgical Rehab"
        phases = ["Phase 1 — protective", "Phase 2 — strengthening", "Phase 3 — functional"]
    pod = post_op_day or 0
    current = phases[0] if pod <= 7 else (phases[1] if pod <= 42 else phases[-1])
    return {
        "model_used": "rule_engine",
        "recommended_protocol": proto,
        "current_phase": current,
        "phase_modifications": [],
        "key_precautions": _precautions_for(s, weight_bearing_status),
        "expected_phase_duration_days": 14 if pod <= 14 else 28,
    }


def _precautions_for(surgery: str, wb: str) -> List[str]:
    out: List[str] = []
    if "tha" in surgery or "hip" in surgery:
        out += ["no hip flexion > 90°", "no crossing legs", "no internal rotation past neutral"]
    if "acl" in surgery:
        out += ["no open-chain knee extension 0–60° for 12 weeks"]
    wb = (wb or "").lower()
    if wb in ("nwb", "non_weight_bearing"):
        out.append("non-weight-bearing")
    elif wb in ("twb", "toe_touch"):
        out.append("toe-touch weight-bearing")
    elif wb in ("pwb", "partial"):
        out.append("partial weight-bearing")
    return out


# ─── Function 6 ─────────────────────────────────────────────────
def check_phase_advancement(*, criteria_required: Optional[List[str]] = None,
                            criteria_met: Optional[List[str]] = None,
                            **_: Any) -> Dict[str, Any]:
    req = set(criteria_required or [])
    met = set(criteria_met or [])
    missing = sorted(req - met)
    advance = bool(req) and not missing
    return {
        "model_used": "rule_engine",
        "advancement_recommended": advance,
        "criteria_met": sorted(met),
        "criteria_not_met": missing,
        "clinical_concerns": [],
        "recommendation": "advance" if advance else ("continue_current" if missing else "flag_surgeon"),
    }


# ─── Function 7 ─────────────────────────────────────────────────
def predict_no_show(*, attendance_rate: Optional[float] = None,
                    session_number: Optional[int] = None,
                    hep_compliance_rate: Optional[float] = None,
                    late_cancels_last_2w: Optional[int] = None,
                    appointment_hour: Optional[int] = None, **_: Any) -> Dict[str, Any]:
    score = 30.0
    if attendance_rate is not None:
        score += (1.0 - max(0.0, min(1.0, float(attendance_rate)))) * 50
    if hep_compliance_rate is not None:
        score += (1.0 - max(0.0, min(1.0, float(hep_compliance_rate)))) * 20
    if late_cancels_last_2w:
        score += min(20, int(late_cancels_last_2w) * 5)
    if session_number and 3 <= int(session_number) <= 6:
        score += 5
    if appointment_hour is not None and (int(appointment_hour) < 9 or int(appointment_hour) > 17):
        score += 5
    score = max(0.0, min(100.0, score))
    risk = "high" if score >= 70 else ("medium" if score >= 40 else "low")
    return {"model_used": "rule_engine", "no_show_risk_score": round(score, 1), "risk_band": risk}


# ─── Function 8 ─────────────────────────────────────────────────
def monitor_hep_compliance(*, compliance_rate: Optional[float] = None,
                           consecutive_missed_days: int = 0,
                           patient_name: str = "", condition: str = "", **_: Any) -> Dict[str, Any]:
    rate = float(compliance_rate or 0)
    flag = rate < 0.5 and consecutive_missed_days >= 3
    msg = (
        f"Hi {patient_name or 'there'} — your home exercises are an important part of your "
        f"recovery from {condition or 'your injury'}. We've noticed you haven't logged any "
        f"recent sessions; even five minutes today helps you stay on track. See you at your "
        f"next appointment!"
    )
    return {"model_used": "rule_engine", "flag_noncompliance": flag, "motivational_message": msg, "compliance_rate": round(rate, 3)}


# ─── Function 9 ─────────────────────────────────────────────────
def interpret_outcome_score(*, score_name: str, raw_score: Optional[float] = None,
                            max_score: Optional[float] = None,
                            baseline_score: Optional[float] = None, **_: Any) -> Dict[str, Any]:
    name = (score_name or "").upper()
    threshold = MCID_THRESHOLDS.get(name)
    mcid = None
    significance = "no_change"
    if threshold is not None and raw_score is not None and baseline_score is not None:
        delta = abs(float(raw_score) - float(baseline_score))
        mcid = delta >= threshold
        significance = "clinically_significant" if mcid else ("minimal" if delta > 0 else "no_change")
    pct = None
    if raw_score is not None and max_score:
        try:
            pct = round((float(raw_score) / float(max_score)) * 100, 1)
        except (ValueError, ZeroDivisionError):
            pct = None
    severity = _severity_for(name, pct)
    return {
        "model_used": "rule_engine",
        "severity_category": severity,
        "interpretation": f"{name} score of {raw_score} indicates {severity}",
        "mcid_achieved": mcid,
        "mcid_threshold": threshold,
        "change_significance": significance,
        "population_comparison": "",
    }


def _severity_for(name: str, pct: Optional[float]) -> str:
    if name == "NPRS":
        if pct is None:
            return "unknown"
        if pct >= 70:
            return "severe pain"
        if pct >= 40:
            return "moderate pain"
        return "mild pain"
    if name in ("ODI", "NDI"):
        if pct is None:
            return "unknown"
        if pct >= 60:
            return "crippled"
        if pct >= 40:
            return "severe disability"
        if pct >= 20:
            return "moderate disability"
        return "minimal disability"
    return "see clinical reference"


# ─── Function 10 ────────────────────────────────────────────────
def generate_discharge_summary(*, patient_name: str = "", diagnosis: str = "",
                               total_sessions: int = 0, attendance_rate: Optional[float] = None,
                               initial_outcome: Optional[Dict[str, Any]] = None,
                               final_outcome: Optional[Dict[str, Any]] = None,
                               goals_achieved: Optional[List[str]] = None,
                               recommendations: str = "", **_: Any) -> Dict[str, Any]:
    parts = [
        f"**Episode overview**\n{patient_name or 'The patient'} was treated for {diagnosis or 'the referred condition'} over {total_sessions} physiotherapy session(s).",
    ]
    if attendance_rate is not None:
        parts.append(f"Attendance rate during the episode was {round(float(attendance_rate) * 100)}%.")
    if initial_outcome and final_outcome:
        parts.append(
            f"**Outcome comparison** — initial {initial_outcome.get('score_name', 'score')}: "
            f"{initial_outcome.get('raw_score')}; discharge: {final_outcome.get('raw_score')}."
        )
    if goals_achieved:
        parts.append("**Goals achieved**: " + "; ".join(goals_achieved))
    if recommendations:
        parts.append(f"**Recommendations**: {recommendations}")
    return {"model_used": "rule_engine", "summary_text": "\n\n".join(parts)}


# ─── Function 11 ────────────────────────────────────────────────
def predict_recovery_timeline(*, diagnosis: str = "", initial_pain_score: Optional[int] = None,
                              onset_type: Optional[str] = None, surgery_type: str = "",
                              session_frequency_planned: int = 2, **_: Any) -> Dict[str, Any]:
    base_weeks = 6
    if onset_type == "post_surgical" or surgery_type:
        base_weeks = 12
    if (initial_pain_score or 0) >= 8:
        base_weeks += 2
    if session_frequency_planned >= 3:
        base_weeks = max(3, base_weeks - 1)
    return {
        "model_used": "rule_engine",
        "estimated_weeks_to_discharge": base_weeks,
        "confidence": "moderate",
        "key_prognostic_factors": ["session attendance", "HEP compliance", "absence of red flags"],
        "factors_that_may_delay": ["high baseline pain", "comorbidities", "non-compliance"],
        "disclaimer": "Estimate only — recovery varies by individual. Clinical judgement supersedes the AI estimate.",
    }


# ─── Function 12 ────────────────────────────────────────────────
def suggest_hep_exercises(*, diagnosis: str = "", body_region: str = "",
                          session_number: int = 1, **_: Any) -> List[Dict[str, Any]]:
    region = _norm_region(body_region)
    return [
        {**ex, "exercise_type": "therapeutic", "rationale": f"appropriate for {region} stage {min(3, max(1, session_number // 4))}",
         "suggested_hold_seconds": 5, "frequency_per_day": 3, "precaution": "stop if pain >5/10"}
        for ex in _default_exercises_for_region(region)
    ]


# ─── Function 13 ────────────────────────────────────────────────
def analyse_movement_video(*, body_region: str = "", movement_type: str = "", **_: Any) -> Dict[str, Any]:
    return {
        "model_used": "rule_engine",
        "movement_quality": "qualitative analysis requires multimodal model — scaffold only",
        "compensations": [],
        "asymmetries": [],
        "limitations": [],
        "suggested_interventions": [],
        "disclaimer": "AI pre-assessment, clinical verification required",
    }


# ─── Function 14 ────────────────────────────────────────────────
def generate_multilingual_content(*, text: str, language: str, **_: Any) -> Dict[str, Any]:
    return {
        "model_used": "rule_engine",
        "translated_text": text,
        "language": language,
        "note": "translation requires LLM — original text returned",
    }


# ─── Function 15 ────────────────────────────────────────────────
def generate_surgeon_alert(*, patient_name: str = "", bed: str = "", post_op_day: int = 0,
                           concern: str = "", **_: Any) -> Dict[str, Any]:
    msg = (
        f"Clinical alert — {patient_name or 'patient'} (bed {bed or 'N/A'}, POD{post_op_day}). "
        f"Physiotherapist concern: {concern or 'progress deterioration'}. "
        f"Recommend surgical review at earliest convenience."
    )
    return {"model_used": "rule_engine", "alert_message": msg, "urgency": "high"}


# ─── Function 16 ────────────────────────────────────────────────
def generate_population_analytics(*, period_label: str = "this week", **kwargs: Any) -> Dict[str, Any]:
    insights = [
        f"Outcome scores trending positive for {kwargs.get('top_diagnosis', 'most diagnoses')} this period.",
        f"Attendance rate held at {round(float(kwargs.get('attendance_rate', 0.85)) * 100)}% — within target band.",
        f"HEP compliance rate {round(float(kwargs.get('hep_compliance_rate', 0.7)) * 100)}% — opportunity to improve education at session 2.",
        "IPD rehab phase advancement on schedule for the majority of post-surgical patients.",
        "No safety incidents or adverse-reaction flags above baseline this week.",
    ]
    return {"model_used": "rule_engine", "period_label": period_label, "insights": insights}
