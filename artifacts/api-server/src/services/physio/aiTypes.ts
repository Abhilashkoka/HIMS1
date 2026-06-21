/**
 * Wire shapes for the 16 physio AI functions. Used by both
 * `aiService.ts` (the HTTP client) and `aiFallback.ts` (the in-process
 * rule-engine fallback) so callers — and the React UI — never have to
 * branch on which side served the response.
 *
 * Each interface carries an internal `_in` ghost type for input shape
 * inference inside the fallback. Inputs are loose because the API
 * server is the trust boundary (Zod validates at the route).
 */

export type PhysioAiFn =
  | "suggestAssessmentTools"
  | "generateTreatmentPlan"
  | "generateSoapNotes"
  | "analyseProgressTrajectory"
  | "suggestIpdProtocol"
  | "checkPhaseAdvancement"
  | "predictNoShow"
  | "monitorHepCompliance"
  | "interpretOutcomeScore"
  | "generateDischargeSummary"
  | "predictRecoveryTimeline"
  | "suggestHepExercises"
  | "analyseMovementVideo"
  | "generateMultilingualContent"
  | "generateSurgeonAlert"
  | "generatePopulationAnalytics";

export const PHYSIO_AI_FUNCTIONS: readonly PhysioAiFn[] = [
  "suggestAssessmentTools", "generateTreatmentPlan", "generateSoapNotes",
  "analyseProgressTrajectory", "suggestIpdProtocol", "checkPhaseAdvancement",
  "predictNoShow", "monitorHepCompliance", "interpretOutcomeScore",
  "generateDischargeSummary", "predictRecoveryTimeline", "suggestHepExercises",
  "analyseMovementVideo", "generateMultilingualContent",
  "generateSurgeonAlert", "generatePopulationAnalytics",
] as const;

interface BaseAi {
  model_used: string;
}

export interface AiAssessmentTools extends BaseAi {
  _in?: { body_region?: string; onset_type?: string };
  special_tests: { name: string; purpose: string; positive_finding: string }[];
  outcome_measures: { name: string; abbreviation: string; when_to_use: string }[];
  icd10_suggestion: { code: string; description: string };
  red_flag_screens: string[];
}

export interface AiPlan extends BaseAi {
  problems_list: string[];
  short_term_goals: { goal: string; target_value: number; target_unit: string; target_weeks: number }[];
  long_term_goals: { goal: string; target_value: number; target_unit: string; target_weeks: number }[];
  recommended_interventions: { type: string; rationale: string; frequency: string }[];
  suggested_exercises: AiHepSuggest["exercises"];
  session_frequency_per_week: number;
  programme_duration_weeks: number;
  precautions_to_highlight: string[];
  hep_recommended: boolean;
}

export interface AiSoap extends BaseAi {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  progress_status: "on_track" | "ahead" | "behind" | "plateau" | "deteriorating";
  adverse_reaction_detected: boolean;
  adverse_reaction_detail: string;
}

export interface AiTrajectory extends BaseAi {
  _in?: {
    pain_scores?: number[];
    outcome_scores?: { score_name: string; raw_score: number; max_score?: number }[];
    sessions_completed?: number;
    sessions_planned?: number;
  };
  trajectory: "improving" | "stable" | "plateau" | "deteriorating";
  trajectory_summary: string;
  goal_achievement_rate: number;
  predicted_sessions_to_discharge: number;
  clinical_recommendation: "continue" | "modify_plan" | "escalate";
  recommendation_rationale: string;
  specific_alerts: string[];
}

export interface AiIpdProtocol extends BaseAi {
  _in?: { surgery_type?: string; post_op_day?: number; weight_bearing_status?: string };
  recommended_protocol: string;
  current_phase: string;
  phase_modifications: string[];
  key_precautions: string[];
  expected_phase_duration_days: number;
  // Resolved at the AI route layer (not by the AI service itself): the
  // recommended protocol name matched to a concrete org protocol id, plus
  // the active-protocol list so the referral modal can offer an editable
  // dropdown to accept / edit / skip the suggestion.
  recommended_protocol_id?: number | null;
  protocol_options?: Array<{ id: number; name: string; surgeryType: string | null }>;
}

export interface AiPhaseAdvance extends BaseAi {
  _in?: { criteria_required?: string[]; criteria_met?: string[] };
  advancement_recommended: boolean;
  criteria_met: string[];
  criteria_not_met: string[];
  clinical_concerns: string[];
  recommendation: "advance" | "continue_current" | "flag_surgeon";
}

export interface AiNoShow extends BaseAi {
  _in?: {
    attendance_rate?: number;
    session_number?: number;
    hep_compliance_rate?: number;
    late_cancels_last_2w?: number;
    appointment_hour?: number;
    /** True when the patient has self-confirmed the appointment via
     *  the portal (Task #1081). Confirmed patients are dramatically
     *  less likely to no-show, so we knock the score down meaningfully
     *  when this is set. */
    patient_confirmed?: boolean;
  };
  no_show_risk_score: number;
  risk_band: "low" | "medium" | "high";
}

export interface AiHepCompliance extends BaseAi {
  _in?: {
    compliance_rate?: number;
    consecutive_missed_days?: number;
    patient_name?: string;
    condition?: string;
  };
  flag_noncompliance: boolean;
  motivational_message: string;
  compliance_rate: number;
}

export interface AiOutcomeInterpret extends BaseAi {
  _in?: { score_name: string; raw_score?: number; max_score?: number; baseline_score?: number };
  severity_category: string;
  interpretation: string;
  mcid_achieved: boolean | null;
  mcid_threshold: number | null;
  change_significance: "clinically_significant" | "minimal" | "no_change";
  population_comparison: string;
}

export interface AiDischarge extends BaseAi {
  _in?: {
    patient_name?: string;
    diagnosis?: string;
    total_sessions?: number;
    attendance_rate?: number;
    initial_outcome?: { score_name?: string; raw_score?: number };
    final_outcome?: { score_name?: string; raw_score?: number };
    goals_achieved?: string[];
    recommendations?: string;
  };
  summary_text: string;
}

export interface AiTimeline extends BaseAi {
  _in?: {
    diagnosis?: string;
    initial_pain_score?: number;
    onset_type?: string;
    surgery_type?: string;
    session_frequency_planned?: number;
  };
  estimated_weeks_to_discharge: number;
  confidence: "low" | "moderate" | "high";
  key_prognostic_factors: string[];
  factors_that_may_delay: string[];
  disclaimer: string;
}

export interface AiHepSuggest extends BaseAi {
  _in?: { diagnosis?: string; body_region?: string; session_number?: number };
  exercises: {
    name: string;
    sets: number;
    reps: number;
    frequency: string;
    exercise_type: string;
    rationale: string;
    suggested_hold_seconds: number;
    frequency_per_day: number;
    precaution: string;
    progression_note: string;
  }[];
}

export interface AiMovement extends BaseAi {
  _in?: { body_region?: string; movement_type?: string };
  movement_quality: string;
  compensations: string[];
  asymmetries: string[];
  limitations: string[];
  suggested_interventions: string[];
  disclaimer: string;
}

export interface AiTranslate extends BaseAi {
  _in?: { text: string; language: string };
  translated_text: string;
  language: string;
  note: string;
}

export interface AiSurgeonAlert extends BaseAi {
  _in?: { patient_name?: string; bed?: string; post_op_day?: number; concern?: string };
  alert_message: string;
  urgency: "low" | "medium" | "high";
}

export interface AiAnalytics extends BaseAi {
  _in?: { period_label?: string };
  period_label: string;
  insights: string[];
}
