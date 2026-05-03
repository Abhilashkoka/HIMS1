/**
 * Physiotherapy & Rehabilitation addon — core Drizzle declarations.
 *
 * Lazy table creation lives in
 * `artifacts/api-server/src/services/physio/bootstrap.ts` — these
 * declarations exist for type-safety and IDE hints in services and
 * routes. Foundation scope intentionally only declares the most-used
 * tables; the rest of the spec's `physio_*` tables exist in the DDL
 * and will get Drizzle declarations as the corresponding feature
 * surfaces are built out.
 */
import {
  pgTable,
  serial,
  bigserial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  jsonb,
  date,
  index,
} from "drizzle-orm/pg-core";

export const physioReferralsTable = pgTable(
  "physio_referrals",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    patientId: integer("patient_id").notNull(),
    uhid: varchar("uhid", { length: 64 }),
    referralNumber: varchar("referral_number", { length: 40 }),
    /** opd | ipd | external | self | er */
    referralSource: varchar("referral_source", { length: 20 }).notNull(),
    referringDoctorId: integer("referring_doctor_id"),
    referringDept: varchar("referring_dept", { length: 120 }),
    ipdAdmissionId: integer("ipd_admission_id"),
    surgeryId: integer("surgery_id"),
    diagnosis: text("diagnosis"),
    icd10Code: varchar("icd10_code", { length: 20 }),
    referralReason: text("referral_reason"),
    /** immediate | urgent | routine */
    urgency: varchar("urgency", { length: 15 }).notNull().default("routine"),
    precautions: text("precautions"),
    contraindications: text("contraindications"),
    /** NWB | PWB | WBAT | FWB | NA */
    weightBearingStatus: varchar("weight_bearing_status", { length: 8 }),
    romRestrictions: jsonb("rom_restrictions"),
    specificInstructions: text("specific_instructions"),
    /** pending | accepted | in_progress | discharged | cancelled */
    referralStatus: varchar("referral_status", { length: 20 }).notNull().default("pending"),
    assignedPhysioId: integer("assigned_physio_id"),
    prioritySetAt: timestamp("priority_set_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    firstSessionAt: timestamp("first_session_at", { withTimezone: true }),
    dischargedAt: timestamp("discharged_at", { withTimezone: true }),
    aiProtocolSuggested: jsonb("ai_protocol_suggested"),
    createdBy: integer("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgBranchIdx: index("physio_referrals_org_branch_idx").on(t.orgId, t.branchId),
    patientIdx: index("physio_referrals_patient_idx").on(t.patientId),
    statusIdx: index("physio_referrals_status_idx").on(t.referralStatus),
  }),
);

export const physioCareEpisodesTable = pgTable(
  "physio_care_episodes",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    patientId: integer("patient_id").notNull(),
    referralId: integer("referral_id"),
    episodeNumber: varchar("episode_number", { length: 40 }),
    /** outpatient | inpatient | tele | home */
    episodeType: varchar("episode_type", { length: 15 }).notNull().default("outpatient"),
    ipdAdmissionId: integer("ipd_admission_id"),
    primaryPhysioId: integer("primary_physio_id"),
    /** active | on_hold | discharged | transferred */
    episodeStatus: varchar("episode_status", { length: 15 }).notNull().default("active"),
    startDate: date("start_date"),
    dischargeDate: date("discharge_date"),
    diagnosis: text("diagnosis"),
    icd10Primary: varchar("icd10_primary", { length: 20 }),
    icd10Secondary: jsonb("icd10_secondary"),
    bodyRegion: varchar("body_region", { length: 60 }),
    totalSessionsPlanned: integer("total_sessions_planned"),
    sessionsCompleted: integer("sessions_completed").notNull().default(0),
    sessionsCancelled: integer("sessions_cancelled").notNull().default(0),
    sessionsNoShow: integer("sessions_no_show").notNull().default(0),
    aiOutcomePrediction: jsonb("ai_outcome_prediction"),
    aiRecoveryTimelineDays: integer("ai_recovery_timeline_days"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgBranchIdx: index("physio_episodes_org_branch_idx").on(t.orgId, t.branchId),
    patientIdx: index("physio_episodes_patient_idx").on(t.patientId),
    statusIdx: index("physio_episodes_status_idx").on(t.episodeStatus),
  }),
);

/**
 * physio_initial_assessments — Phase 2.
 *
 * One assessment per (episode, assessment_type) is the typical
 * pattern; a re-assessment can land a second row of type
 * `progress` or `discharge`. Heavy clinical fields (body chart,
 * ROM, MMT, special tests, outcome scores) are stored as JSONB so
 * the frontend forms can evolve without DDL churn.
 */
export const physioInitialAssessmentsTable = pgTable(
  "physio_initial_assessments",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    episodeId: integer("episode_id").notNull(),
    patientId: integer("patient_id").notNull(),
    physioId: integer("physio_id"),
    assessmentDate: timestamp("assessment_date", { withTimezone: true }).notNull().defaultNow(),
    /** initial | progress | discharge */
    assessmentType: varchar("assessment_type", { length: 15 }).notNull().default("initial"),
    chiefComplaint: text("chief_complaint"),
    onsetDate: date("onset_date"),
    onsetType: varchar("onset_type", { length: 20 }),
    durationWeeks: integer("duration_weeks"),
    painScoreNrs: integer("pain_score_nrs"),
    bodyChartData: jsonb("body_chart_data"),
    aggravatingFactors: text("aggravating_factors"),
    easingFactors: text("easing_factors"),
    previousEpisodes: boolean("previous_episodes"),
    previousPhysio: boolean("previous_physio"),
    previousPhysioOutcome: text("previous_physio_outcome"),
    redFlags: jsonb("red_flags"),
    yellowFlags: jsonb("yellow_flags"),
    posturalFindings: text("postural_findings"),
    gaitFindings: text("gait_findings"),
    romMeasurements: jsonb("rom_measurements"),
    strengthTesting: jsonb("strength_testing"),
    specialTests: jsonb("special_tests"),
    neurologicalFindings: jsonb("neurological_findings"),
    functionalScores: jsonb("functional_scores"),
    clinicalImpression: text("clinical_impression"),
    physioDiagnosis: text("physio_diagnosis"),
    icd10Suggestion: varchar("icd10_suggestion", { length: 20 }),
    icd10AiSuggested: jsonb("icd10_ai_suggested"),
    precautions: text("precautions"),
    contraindications: text("contraindications"),
    aiAssessmentSummary: text("ai_assessment_summary"),
    aiSpecialTestsSuggested: jsonb("ai_special_tests_suggested"),
    aiDiagnosisSuggestions: jsonb("ai_diagnosis_suggestions"),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    episodeIdx: index("physio_ia_episode_idx").on(t.episodeId),
    patientIdx: index("physio_ia_patient_idx").on(t.patientId),
  }),
);

/**
 * physio_treatment_plans — Phase 3.
 *
 * Versioned per episode. `plan_status='active'` is the current
 * plan; previous versions stay around for audit. Patient consent
 * is required before any session is recorded against the plan.
 */
export const physioTreatmentPlansTable = pgTable(
  "physio_treatment_plans",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    episodeId: integer("episode_id").notNull(),
    patientId: integer("patient_id").notNull(),
    physioId: integer("physio_id"),
    planVersion: integer("plan_version").notNull().default(1),
    /** active | completed | cancelled */
    planStatus: varchar("plan_status", { length: 15 }).notNull().default("active"),
    problemsList: jsonb("problems_list"),
    shortTermGoals: jsonb("short_term_goals"),
    longTermGoals: jsonb("long_term_goals"),
    plannedInterventions: jsonb("planned_interventions"),
    sessionFrequency: integer("session_frequency"),
    programmeDurationWeeks: integer("programme_duration_weeks"),
    totalSessionsPlanned: integer("total_sessions_planned"),
    reviewIntervalSessions: integer("review_interval_sessions").notNull().default(6),
    hepIncluded: boolean("hep_included").notNull().default(false),
    precautions: text("precautions"),
    patientConsent: boolean("patient_consent").notNull().default(false),
    patientConsentAt: timestamp("patient_consent_at", { withTimezone: true }),
    aiPlanGenerated: boolean("ai_plan_generated").notNull().default(false),
    aiPlanDraft: jsonb("ai_plan_draft"),
    therapistModified: boolean("therapist_modified").notNull().default(false),
    ipdProtocolId: integer("ipd_protocol_id"),
    ipdCurrentPhase: integer("ipd_current_phase"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    episodeIdx: index("physio_plans_episode_idx").on(t.episodeId),
  }),
);

/**
 * physio_session_notes — Phase 4.
 *
 * One row per appointment slot. SOAP fields are filled either
 * manually or via the AI ambient-scribe pipeline (Phase 10).
 * `signed_at` is set when the physio signs off the note.
 */
export const physioSessionNotesTable = pgTable(
  "physio_session_notes",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    episodeId: integer("episode_id").notNull(),
    patientId: integer("patient_id").notNull(),
    physioId: integer("physio_id"),
    planId: integer("plan_id"),
    sessionNumber: integer("session_number"),
    sessionDate: date("session_date"),
    sessionTime: varchar("session_time", { length: 8 }),
    durationMinutes: integer("duration_minutes"),
    /** present | cancelled | no_show | late_cancel */
    attendanceStatus: varchar("attendance_status", { length: 20 }).notNull().default("present"),
    cancellationReason: text("cancellation_reason"),
    painScore: integer("pain_score"),
    /** done | partial | not_done | no_hep */
    hepCompliance: varchar("hep_compliance", { length: 15 }),
    subjectiveNotes: text("subjective_notes"),
    objectiveMeasurements: jsonb("objective_measurements"),
    treatmentsAdministered: jsonb("treatments_administered"),
    responseToTreatment: text("response_to_treatment"),
    adverseReaction: boolean("adverse_reaction").notNull().default(false),
    adverseReactionDetail: text("adverse_reaction_detail"),
    assessmentNotes: text("assessment_notes"),
    /** on_track | ahead | behind | plateau | deteriorating */
    progressStatus: varchar("progress_status", { length: 20 }),
    planNextSession: text("plan_next_session"),
    soapSubjective: text("soap_subjective"),
    soapObjective: text("soap_objective"),
    soapAssessment: text("soap_assessment"),
    soapPlan: text("soap_plan"),
    aiSoapDraft: jsonb("ai_soap_draft"),
    aiSoapGenerated: boolean("ai_soap_generated").notNull().default(false),
    aiSoapConfirmed: boolean("ai_soap_confirmed").notNull().default(false),
    audioFilePath: text("audio_file_path"),
    medasrTranscript: text("medasr_transcript"),
    medasrTranscriptStatus: varchar("medasr_transcript_status", { length: 20 }),
    ipdSession: boolean("ipd_session").notNull().default(false),
    ipdWard: varchar("ipd_ward", { length: 80 }),
    ipdBedNumber: varchar("ipd_bed_number", { length: 40 }),
    ipdPostOpDay: integer("ipd_post_op_day"),
    billingItemId: integer("billing_item_id"),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    episodeDateIdx: index("physio_sessions_episode_date_idx").on(t.episodeId, t.sessionDate),
    physioDateIdx: index("physio_sessions_physio_date_idx").on(t.physioId, t.sessionDate),
    patientIdx: index("physio_sessions_patient_idx").on(t.patientId),
  }),
);

export const physioAiLogsTable = pgTable(
  "physio_ai_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    episodeId: integer("episode_id"),
    sessionId: integer("session_id"),
    aiFunction: varchar("ai_function", { length: 60 }).notNull(),
    modelUsed: varchar("model_used", { length: 40 }),
    endpointCalled: text("endpoint_called"),
    latencyMs: integer("latency_ms"),
    success: boolean("success").notNull().default(false),
    errorMessage: text("error_message"),
    responsePreview: text("response_preview"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    fnIdx: index("physio_ai_logs_function_idx").on(t.aiFunction, t.createdAt),
    orgIdx: index("physio_ai_logs_org_idx").on(t.orgId, t.createdAt),
  }),
);
