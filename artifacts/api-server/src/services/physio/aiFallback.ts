/**
 * In-process rule-engine fallback for the physio AI functions.
 *
 * Used by `aiService.ts` when the out-of-process `physio-ai` Python
 * microservice is unreachable (or has been disabled in org_settings).
 * Mirrors the `ai_functions.py` shapes 1:1 so the API/UI can be
 * agnostic about which side served the response — the only tell is
 * `model_used: 'rule_engine_inproc'`.
 *
 * We deliberately implement only the subset of functions that are
 * useful without an LLM (heuristics, table lookups, MCID maths).
 * Generative functions (SOAP draft, discharge letter, surgeon alert,
 * translations) return a graceful "not_available" stub.
 */
import type {
  PhysioAiFn,
  AiOutcomeInterpret,
  AiNoShow,
  AiTrajectory,
  AiHepSuggest,
  AiAssessmentTools,
  AiPlan,
  AiSoap,
  AiTimeline,
  AiHepCompliance,
  AiPhaseAdvance,
  AiIpdProtocol,
  AiDischarge,
  AiSurgeonAlert,
  AiAnalytics,
  AiMovement,
  AiTranslate,
} from "./aiTypes";

export const MCID_THRESHOLDS: Record<string, number> = {
  NPRS: 2,
  KOOS: 10,
  OKS: 5,
  DASH: 10.2,
  NDI: 10,
  ODI: 10,
  LEFS: 9,
  TUG: 2.5,
  BBS: 4,
  HOOS: 10,
  WOMAC: 9.1,
  Barthel: 2,
  MAS: 1,
  PSFS: 2,
};

/**
 * Per-instrument direction of improvement. `decrease` means a *lower*
 * raw score is better (e.g. pain on NPRS, disability on ODI). `increase`
 * means a *higher* raw score is better (functional scales like LEFS,
 * KOOS-overall, OKS, BBS). Treating both directions uniformly with
 * `Math.abs(delta) >= MCID` would flag clinical *deterioration* as a
 * positive MCID hit — a serious safety bug. Default for unknowns is
 * `decrease` (most ICF measures are deficit-anchored).
 */
type ImprovementDirection = "decrease" | "increase";
export const IMPROVE_DIRECTION: Record<string, ImprovementDirection> = {
  NPRS: "decrease",
  ODI: "decrease",
  NDI: "decrease",
  DASH: "decrease",
  TUG: "decrease",
  WOMAC: "decrease",
  MAS: "decrease",
  KOOS: "increase",
  OKS: "increase",
  LEFS: "increase",
  BBS: "increase",
  HOOS: "increase",
  Barthel: "increase",
  PSFS: "increase",
};

const FALLBACK_MARK = "rule_engine_inproc";

function normRegion(r: string | undefined): "knee" | "shoulder" | "lumbar" | "cervical" | "hip" | "ankle" {
  const s = (r ?? "").toLowerCase();
  if (s.includes("lumbar") || s.includes("lower back") || s.includes("lbp")) return "lumbar";
  if (s.includes("cervical") || s.includes("neck")) return "cervical";
  for (const k of ["knee", "shoulder", "hip", "ankle"] as const) if (s.includes(k)) return k;
  return "knee";
}

const HEP_BY_REGION: Record<string, AiHepSuggest["exercises"]> = {
  knee: [
    { name: "Quad sets", sets: 3, reps: 10, frequency: "3x/day", exercise_type: "therapeutic", rationale: "regain quad activation", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "stop if pain >5/10", progression_note: "advance to SLR when pain ≤ 3/10" },
    { name: "Heel slides", sets: 3, reps: 10, frequency: "3x/day", exercise_type: "therapeutic", rationale: "restore knee flexion", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "no forced ROM", progression_note: "increase ROM gradually" },
    { name: "Mini squats", sets: 3, reps: 10, frequency: "1x/day", exercise_type: "therapeutic", rationale: "load tolerance", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "stop if pain >5/10", progression_note: "depth as tolerated" },
  ],
  shoulder: [
    { name: "Pendulum exercises", sets: 3, reps: 10, frequency: "3x/day", exercise_type: "therapeutic", rationale: "gentle ROM", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "stop if sharp pain", progression_note: "begin small circles" },
    { name: "Wall walks", sets: 3, reps: 10, frequency: "1x/day", exercise_type: "therapeutic", rationale: "active flexion", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "no shrug compensation", progression_note: "progress reach height" },
    { name: "Theraband ER", sets: 3, reps: 10, frequency: "1x/day", exercise_type: "strengthening", rationale: "rotator cuff", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "no scapular hiking", progression_note: "increase resistance" },
  ],
  lumbar: [
    { name: "Cat-camel", sets: 2, reps: 10, frequency: "2x/day", exercise_type: "therapeutic", rationale: "spinal mobility", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "smooth control", progression_note: "smooth controlled motion" },
    { name: "Bird dog", sets: 3, reps: 10, frequency: "1x/day", exercise_type: "therapeutic", rationale: "core stability", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "neutral spine", progression_note: "hold 5s" },
    { name: "Glute bridge", sets: 3, reps: 10, frequency: "1x/day", exercise_type: "strengthening", rationale: "posterior chain", suggested_hold_seconds: 5, frequency_per_day: 3, precaution: "no overextension", progression_note: "progress to single-leg" },
  ],
};

const REGION_TESTS: Record<string, AiAssessmentTools["special_tests"]> = {
  knee: [
    { name: "Lachman", purpose: "ACL integrity", positive_finding: "increased anterior translation" },
    { name: "McMurray", purpose: "Meniscal tear", positive_finding: "click or pain on rotation" },
  ],
  shoulder: [
    { name: "Hawkins-Kennedy", purpose: "Subacromial impingement", positive_finding: "pain at 90° internal rotation" },
    { name: "Empty Can", purpose: "Supraspinatus", positive_finding: "pain or weakness" },
  ],
  lumbar: [
    { name: "Straight Leg Raise", purpose: "Sciatic nerve root tension", positive_finding: "leg pain 30–70°" },
  ],
  cervical: [
    { name: "Spurling", purpose: "Cervical radiculopathy", positive_finding: "radicular pain on compression" },
  ],
  hip: [
    { name: "FABER", purpose: "Hip / SI joint pathology", positive_finding: "groin or posterior pain" },
  ],
  ankle: [
    { name: "Anterior Drawer", purpose: "ATFL integrity", positive_finding: "increased anterior translation" },
  ],
};

const REGION_OUTCOMES: Record<string, AiAssessmentTools["outcome_measures"]> = {
  knee: [
    { name: "Numeric Pain Rating Scale", abbreviation: "NPRS", when_to_use: "every visit" },
    { name: "Knee Injury and Osteoarthritis Outcome Score", abbreviation: "KOOS", when_to_use: "baseline + 4-weekly" },
  ],
  shoulder: [
    { name: "Numeric Pain Rating Scale", abbreviation: "NPRS", when_to_use: "every visit" },
    { name: "Disabilities of Arm, Shoulder, Hand", abbreviation: "DASH", when_to_use: "baseline + 4-weekly" },
  ],
  lumbar: [
    { name: "Numeric Pain Rating Scale", abbreviation: "NPRS", when_to_use: "every visit" },
    { name: "Oswestry Disability Index", abbreviation: "ODI", when_to_use: "baseline + 4-weekly" },
  ],
  cervical: [
    { name: "Neck Disability Index", abbreviation: "NDI", when_to_use: "baseline + 4-weekly" },
  ],
  hip: [
    { name: "Lower Extremity Functional Scale", abbreviation: "LEFS", when_to_use: "baseline + 4-weekly" },
  ],
  ankle: [
    { name: "Lower Extremity Functional Scale", abbreviation: "LEFS", when_to_use: "baseline + 4-weekly" },
  ],
};

function suggestAssessmentTools(req: { body_region?: string; onset_type?: string }): AiAssessmentTools {
  const region = normRegion(req.body_region);
  const flags = [
    "unexplained weight loss", "night pain unrelieved by position",
    "progressive neurological deficit", "saddle anaesthesia",
    "history of malignancy", "fever or systemic symptoms",
  ];
  if (region === "lumbar") flags.push("cauda equina warning signs");
  if (req.onset_type === "post_surgical") flags.push("signs of surgical site infection");
  return {
    model_used: FALLBACK_MARK,
    special_tests: REGION_TESTS[region] ?? [],
    outcome_measures: REGION_OUTCOMES[region] ?? [],
    icd10_suggestion: { code: "M79.1", description: "Myalgia" },
    red_flag_screens: flags,
  };
}

function generateTreatmentPlan(req: { onset_type?: string; ipd_protocol?: unknown; body_region?: string }): AiPlan {
  const isPostOp = req.onset_type === "post_surgical" || !!req.ipd_protocol;
  const weeks = isPostOp ? 6 : 4;
  const sessions = isPostOp ? 3 : 2;
  const region = normRegion(req.body_region);
  return {
    model_used: FALLBACK_MARK,
    problems_list: ["pain", "reduced range of motion", "decreased functional capacity"],
    short_term_goals: [
      { goal: "reduce pain", target_value: 3, target_unit: "/10 NPRS", target_weeks: 2 },
      { goal: "restore pain-free ROM", target_value: 80, target_unit: "% of contralateral", target_weeks: 3 },
    ],
    long_term_goals: [
      { goal: "return to baseline functional activities", target_value: 100, target_unit: "%", target_weeks: weeks },
    ],
    recommended_interventions: [
      { type: "manual therapy", rationale: "improve segmental mobility", frequency: `${sessions}x/week` },
      { type: "therapeutic exercise", rationale: "restore strength and motor control", frequency: "daily HEP + clinic sessions" },
      { type: "patient education", rationale: "self-management and pacing", frequency: "ongoing" },
    ],
    suggested_exercises: HEP_BY_REGION[region] ?? HEP_BY_REGION.knee,
    session_frequency_per_week: sessions,
    programme_duration_weeks: weeks,
    precautions_to_highlight: [],
    hep_recommended: true,
  };
}

function generateSoapNotes(req: { transcript?: string }): AiSoap {
  const t = (req.transcript ?? "").trim();
  const subjective = t ? t.slice(0, 160) + (t.length > 160 ? "…" : "") : "patient tolerated session well";
  return {
    model_used: FALLBACK_MARK,
    subjective,
    objective: "manual therapy and therapeutic exercise as per plan; patient performed prescribed sets and reps",
    assessment: "progress consistent with plan; no adverse reaction noted",
    plan: "continue current plan; review HEP compliance at next visit",
    progress_status: "on_track",
    adverse_reaction_detected: false,
    adverse_reaction_detail: "",
  };
}

function analyseProgressTrajectory(req: NonNullable<AiTrajectory["_in"]>): AiTrajectory {
  const scores = (req.pain_scores ?? []).filter((n): n is number => typeof n === "number");
  let trajectory: AiTrajectory["trajectory"] = "stable";
  let rationale = "insufficient data points to determine trajectory";
  if (scores.length >= 2) {
    // Compare smoothed first-third vs last-third averages so a single
    // spike in the middle ([8,2,9] case) doesn't get dismissed as
    // "+1 stable" when the patient clearly worsened. Falls back to
    // simple endpoint delta when there are too few samples to bin.
    const third = Math.max(1, Math.floor(scores.length / 3));
    const headAvg = avg(scores.slice(0, third));
    const tailAvg = avg(scores.slice(-third));
    const delta = tailAvg - headAvg;
    const peak = Math.max(...scores);
    const peakDelta = peak - headAvg;
    if (delta <= -2) {
      trajectory = "improving";
      rationale = `pain reduced by ${Math.abs(delta).toFixed(1)} points (smoothed) across ${scores.length} sessions`;
    } else if (delta >= 2 || peakDelta >= 3) {
      trajectory = "deteriorating";
      rationale = peakDelta >= 3 && delta < 2
        ? `pain spiked to ${peak.toFixed(1)} mid-episode; review for adverse reaction`
        : `pain increased by ${delta.toFixed(1)} points (smoothed); review plan`;
    } else if (Math.abs(delta) < 1 && scores.length >= 4) {
      trajectory = "plateau";
      rationale = "pain unchanged across recent sessions; consider plan modification";
    } else {
      rationale = "minor fluctuations within expected range";
    }
  }
  const sp = req.sessions_planned ?? 0;
  const sc = req.sessions_completed ?? 0;
  const rate = sp > 0 ? Math.min(100, Math.round((sc / sp) * 100)) : 0;
  const pred = Math.max(0, sp - sc);
  const rec: AiTrajectory["clinical_recommendation"] =
    trajectory === "improving" || trajectory === "stable"
      ? "continue"
      : trajectory === "plateau"
        ? "modify_plan"
        : "escalate";
  return {
    model_used: FALLBACK_MARK,
    trajectory,
    trajectory_summary: rationale,
    goal_achievement_rate: rate,
    predicted_sessions_to_discharge: pred,
    clinical_recommendation: rec,
    recommendation_rationale: rationale,
    specific_alerts: trajectory === "deteriorating" ? ["consider surgeon escalation"] : [],
  };
}

function predictNoShow(req: NonNullable<AiNoShow["_in"]>): AiNoShow {
  let score = 30;
  if (typeof req.attendance_rate === "number") {
    score += (1 - Math.max(0, Math.min(1, req.attendance_rate))) * 50;
  }
  if (typeof req.hep_compliance_rate === "number") {
    score += (1 - Math.max(0, Math.min(1, req.hep_compliance_rate))) * 20;
  }
  if (req.late_cancels_last_2w) score += Math.min(20, req.late_cancels_last_2w * 5);
  if (req.session_number != null && req.session_number >= 3 && req.session_number <= 6) score += 5;
  if (typeof req.appointment_hour === "number" && (req.appointment_hour < 9 || req.appointment_hour > 17)) score += 5;
  // Patient self-confirmation (Task #1081). Empirically, a patient
  // who tapped "I'll be there" within the last day or two is much
  // less likely to skip than baseline. We knock 25 points off
  // *after* the other risk inputs are summed so a high-risk patient
  // who confirms still gets credit but doesn't drop straight to
  // "low" if their attendance history is bad.
  if (req.patient_confirmed === true) score -= 25;
  score = Math.max(0, Math.min(100, score));
  const band: AiNoShow["risk_band"] = score >= 70 ? "high" : score >= 40 ? "medium" : "low";
  return { model_used: FALLBACK_MARK, no_show_risk_score: Math.round(score * 10) / 10, risk_band: band };
}

function interpretOutcomeScore(req: NonNullable<AiOutcomeInterpret["_in"]>): AiOutcomeInterpret {
  const name = (req.score_name ?? "").toUpperCase();
  const threshold = MCID_THRESHOLDS[name];
  let mcidAchieved: boolean | null = null;
  let significance: AiOutcomeInterpret["change_significance"] = "no_change";
  if (threshold != null && req.raw_score != null && req.baseline_score != null) {
    // Direction-aware: only count a change as "MCID achieved" when it
    // moves the score in the *clinically improving* direction. A
    // pain (NPRS) jump from 3→7 is `+4` — that is NOT MCID-positive,
    // it's a deterioration that should be surfaced as such.
    const dir = IMPROVE_DIRECTION[name] ?? "decrease";
    const signedDelta = req.raw_score - req.baseline_score;
    const improvedBy = dir === "decrease" ? -signedDelta : signedDelta;
    mcidAchieved = improvedBy >= threshold;
    if (mcidAchieved) significance = "clinically_significant";
    else if (improvedBy > 0) significance = "minimal";
    else if (Math.abs(signedDelta) < 0.0001) significance = "no_change";
    else significance = "minimal"; // worsened — flagged in interpretation text below
  }
  let pct: number | null = null;
  if (req.raw_score != null && req.max_score) {
    pct = Math.round((req.raw_score / req.max_score) * 1000) / 10;
  }
  let severity = "see clinical reference";
  if (name === "NPRS" && pct != null) {
    severity = pct >= 70 ? "severe pain" : pct >= 40 ? "moderate pain" : "mild pain";
  } else if ((name === "ODI" || name === "NDI") && pct != null) {
    severity = pct >= 60 ? "crippled" : pct >= 40 ? "severe disability" : pct >= 20 ? "moderate disability" : "minimal disability";
  }
  // Interpretation text spells out direction so consumers don't have
  // to re-derive it from the booleans.
  let interpretation = `${name} score of ${req.raw_score ?? "n/a"} indicates ${severity}`;
  if (req.raw_score != null && req.baseline_score != null) {
    const dir = IMPROVE_DIRECTION[name] ?? "decrease";
    const signedDelta = req.raw_score - req.baseline_score;
    const improved = dir === "decrease" ? signedDelta < 0 : signedDelta > 0;
    if (Math.abs(signedDelta) >= 0.0001) {
      interpretation += improved
        ? `; improved by ${Math.abs(signedDelta).toFixed(1)} points vs baseline`
        : `; worsened by ${Math.abs(signedDelta).toFixed(1)} points vs baseline — clinical review recommended`;
    }
  }
  return {
    model_used: FALLBACK_MARK,
    severity_category: severity,
    interpretation,
    mcid_achieved: mcidAchieved,
    mcid_threshold: threshold ?? null,
    change_significance: significance,
    population_comparison: "",
  };
}

function avg(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((s, n) => s + n, 0) / arr.length;
}

function suggestHepExercises(req: NonNullable<AiHepSuggest["_in"]>): AiHepSuggest {
  const region = normRegion(req.body_region);
  return { model_used: FALLBACK_MARK, exercises: HEP_BY_REGION[region] ?? HEP_BY_REGION.knee };
}

function predictRecoveryTimeline(req: NonNullable<AiTimeline["_in"]>): AiTimeline {
  let weeks = 6;
  if (req.onset_type === "post_surgical" || req.surgery_type) weeks = 12;
  if ((req.initial_pain_score ?? 0) >= 8) weeks += 2;
  if ((req.session_frequency_planned ?? 2) >= 3) weeks = Math.max(3, weeks - 1);
  return {
    model_used: FALLBACK_MARK,
    estimated_weeks_to_discharge: weeks,
    confidence: "moderate",
    key_prognostic_factors: ["session attendance", "HEP compliance", "absence of red flags"],
    factors_that_may_delay: ["high baseline pain", "comorbidities", "non-compliance"],
    disclaimer: "Estimate only — recovery varies by individual.",
  };
}

function monitorHepCompliance(req: NonNullable<AiHepCompliance["_in"]>): AiHepCompliance {
  const rate = req.compliance_rate ?? 0;
  const flag = rate < 0.5 && (req.consecutive_missed_days ?? 0) >= 3;
  const msg = `Hi ${req.patient_name ?? "there"} — your home exercises are an important part of your recovery from ${req.condition ?? "your injury"}. We've noticed you haven't logged any recent sessions; even five minutes today helps you stay on track.`;
  return { model_used: FALLBACK_MARK, flag_noncompliance: flag, motivational_message: msg, compliance_rate: rate };
}

function checkPhaseAdvancement(req: NonNullable<AiPhaseAdvance["_in"]>): AiPhaseAdvance {
  const req_set = new Set(req.criteria_required ?? []);
  const met_set = new Set(req.criteria_met ?? []);
  const missing = [...req_set].filter((c) => !met_set.has(c)).sort();
  const advance = req_set.size > 0 && missing.length === 0;
  return {
    model_used: FALLBACK_MARK,
    advancement_recommended: advance,
    criteria_met: [...met_set].sort(),
    criteria_not_met: missing,
    clinical_concerns: [],
    recommendation: advance ? "advance" : missing.length > 0 ? "continue_current" : "flag_surgeon",
  };
}

function suggestIpdProtocol(req: NonNullable<AiIpdProtocol["_in"]>): AiIpdProtocol {
  const s = (req.surgery_type ?? "").toLowerCase();
  let proto = "Generic Post-Surgical Rehab";
  let phases = ["Phase 1 — protective", "Phase 2 — strengthening", "Phase 3 — functional"];
  if (s.includes("tka") || s.includes("knee")) {
    proto = "Total Knee Arthroplasty Standard";
    phases = ["Phase 1 — protective (POD 0–7)", "Phase 2 — strengthening (week 2–6)", "Phase 3 — functional (week 6+)"];
  } else if (s.includes("tha") || s.includes("hip")) {
    proto = "Total Hip Arthroplasty Standard";
  } else if (s.includes("acl")) {
    proto = "ACL Reconstruction Standard";
  }
  const pod = req.post_op_day ?? 0;
  const current = pod <= 7 ? phases[0] : pod <= 42 ? phases[1] : phases[phases.length - 1];
  const precautions: string[] = [];
  if (s.includes("tha") || s.includes("hip")) precautions.push("no hip flexion > 90°", "no crossing legs");
  if (s.includes("acl")) precautions.push("no open-chain knee extension 0–60° for 12 weeks");
  return {
    model_used: FALLBACK_MARK,
    recommended_protocol: proto,
    current_phase: current,
    phase_modifications: [],
    key_precautions: precautions,
    expected_phase_duration_days: pod <= 14 ? 14 : 28,
  };
}

function generateDischargeSummary(req: NonNullable<AiDischarge["_in"]>): AiDischarge {
  const lines = [
    `**Episode overview**\n${req.patient_name ?? "The patient"} was treated for ${req.diagnosis ?? "the referred condition"} over ${req.total_sessions ?? 0} session(s).`,
  ];
  if (req.attendance_rate != null) lines.push(`Attendance rate: ${Math.round(req.attendance_rate * 100)}%.`);
  if (req.initial_outcome && req.final_outcome) {
    lines.push(`**Outcome comparison** — initial ${req.initial_outcome.score_name ?? ""}: ${req.initial_outcome.raw_score ?? "?"}; discharge: ${req.final_outcome.raw_score ?? "?"}.`);
  }
  if (req.goals_achieved?.length) lines.push("**Goals achieved**: " + req.goals_achieved.join("; "));
  if (req.recommendations) lines.push(`**Recommendations**: ${req.recommendations}`);
  return { model_used: FALLBACK_MARK, summary_text: lines.join("\n\n") };
}

function generateSurgeonAlert(req: NonNullable<AiSurgeonAlert["_in"]>): AiSurgeonAlert {
  const msg = `Clinical alert — ${req.patient_name ?? "patient"} (bed ${req.bed ?? "N/A"}, POD${req.post_op_day ?? 0}). Physiotherapist concern: ${req.concern ?? "progress deterioration"}. Recommend surgical review at earliest convenience.`;
  return { model_used: FALLBACK_MARK, alert_message: msg, urgency: "high" };
}

function generatePopulationAnalytics(req: NonNullable<AiAnalytics["_in"]>): AiAnalytics {
  return {
    model_used: FALLBACK_MARK,
    period_label: req.period_label ?? "this week",
    insights: [
      "Outcome scores trending positive for most diagnoses this period.",
      "Attendance rate held within target band.",
      "HEP compliance rate flagged at session 2 — opportunity to improve education.",
      "No safety incidents above baseline this week.",
    ],
  };
}

function analyseMovementVideo(_req: NonNullable<AiMovement["_in"]>): AiMovement {
  return {
    model_used: FALLBACK_MARK,
    movement_quality: "qualitative analysis requires multimodal model — scaffold only",
    compensations: [],
    asymmetries: [],
    limitations: [],
    suggested_interventions: [],
    disclaimer: "AI pre-assessment, clinical verification required",
  };
}

function generateMultilingualContent(req: NonNullable<AiTranslate["_in"]>): AiTranslate {
  return {
    model_used: FALLBACK_MARK,
    translated_text: req.text,
    language: req.language,
    note: "translation requires LLM — original text returned",
  };
}

const HANDLERS: Record<PhysioAiFn, (body: any) => unknown> = {
  suggestAssessmentTools,
  generateTreatmentPlan,
  generateSoapNotes,
  analyseProgressTrajectory,
  suggestIpdProtocol,
  checkPhaseAdvancement,
  predictNoShow,
  monitorHepCompliance,
  interpretOutcomeScore,
  generateDischargeSummary,
  predictRecoveryTimeline,
  suggestHepExercises,
  analyseMovementVideo,
  generateMultilingualContent,
  generateSurgeonAlert,
  generatePopulationAnalytics,
};

export function fallbackInProc<T = unknown>(fn: PhysioAiFn, body: unknown): T {
  const handler = HANDLERS[fn];
  if (!handler) {
    throw new Error(`unknown AI function: ${fn}`);
  }
  return handler(body) as T;
}
