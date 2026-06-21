/**
 * Physiotherapy & Rehabilitation addon — Drizzle declarations.
 *
 * Lazy table creation lives in
 * `artifacts/api-server/src/services/physio/bootstrap.ts` — these
 * declarations exist for type-safety and IDE hints in services and
 * routes. All 18 spec tables are declared here; the DDL in
 * `bootstrap.ts` must stay in sync.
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
  numeric,
  time,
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
    /**
     * Clinical specialty this episode belongs to (e.g. musculoskeletal,
     * neurological, cardiopulmonary). Drives the default pre-filter of
     * the outcome-instrument dropdown on the Initial Assessment and
     * Outcome Tracker. Optional — when null the frontend derives a
     * specialty from body_region / ICD-10 / diagnosis instead.
     */
    specialty: varchar("specialty", { length: 60 }),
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
    sessionTime: time("session_time"),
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
    /**
     * Section 11 — drives the billing rate selected at sign-off.
     * One of: initial_assessment | treatment_session | progress_review |
     * discharge_assessment | tele_physio_session. Falls back to
     * `treatment_session` when null.
     */
    sessionType: varchar("session_type", { length: 30 }),
    /**
     * When set, the session is consumed against a pre-paid package
     * row (`physio_billing_packages`) instead of generating a fresh
     * `patient_bills` row. The package's bill is the
     * `billing_item_id` written back on sign-off.
     */
    billingPackageId: integer("billing_package_id"),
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

/**
 * physio_progress_reviews — Phase 5.
 *
 * Periodic review (typically every N sessions per the plan's
 * `review_interval_sessions`). Captures pain/ROM/strength/functional
 * deltas, AI trajectory hint, and a clinical decision
 * (continue / modify_plan / discharge / refer_back).
 */
export const physioProgressReviewsTable = pgTable(
  "physio_progress_reviews",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    episodeId: integer("episode_id").notNull(),
    patientId: integer("patient_id").notNull(),
    physioId: integer("physio_id"),
    reviewDate: timestamp("review_date", { withTimezone: true }).notNull().defaultNow(),
    sessionsSinceLast: integer("sessions_since_last"),
    painScore: integer("pain_score"),
    romMeasurements: jsonb("rom_measurements"),
    strengthTesting: jsonb("strength_testing"),
    functionalScores: jsonb("functional_scores"),
    goalsReview: jsonb("goals_review"),
    /** improving | static | deteriorating | mixed */
    aiTrajectory: varchar("ai_trajectory", { length: 20 }),
    aiTrajectoryDetail: text("ai_trajectory_detail"),
    /** continue | modify_plan | discharge | refer_back */
    clinicalDecision: varchar("clinical_decision", { length: 20 }),
    planModificationNotes: text("plan_modification_notes"),
    referringDoctorNotified: boolean("referring_doctor_notified").notNull().default(false),
    /**
     * Section 12 follow-up scheduling: when a review is completed and
     * the clinical decision keeps the patient on plan, the POST handler
     * inserts a `pending` placeholder row with `scheduledDate = today
     * + physio_progress_review_weeks * 7d`. The J4 scheduler picks up
     * pending rows whose `scheduledDate` has passed and notifies the
     * assigned physio. Default is `completed` so historical rows
     * created before this column existed stay visible in clinical
     * history (the GET handler hides only `pending`).
     */
    scheduledDate: date("scheduled_date"),
    reviewStatus: varchar("review_status", { length: 15 }).notNull().default("completed"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    episodeIdx: index("physio_reviews_episode_idx").on(t.episodeId),
    pendingIdx: index("physio_reviews_pending_idx").on(t.orgId, t.reviewStatus, t.scheduledDate),
  }),
);

/**
 * physio_discharge_assessments — Phase 7.
 *
 * One per episode (typical). Stores final clinical state, %
 * improvement vs baseline, achieved/partial/missed goals, and
 * whether a discharge HEP / referral letter went out.
 */
export const physioDischargeAssessmentsTable = pgTable(
  "physio_discharge_assessments",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    episodeId: integer("episode_id").notNull(),
    patientId: integer("patient_id").notNull(),
    physioId: integer("physio_id"),
    dischargeDate: timestamp("discharge_date", { withTimezone: true }).notNull().defaultNow(),
    /** goals_met | plateau | patient_request | non_compliance | referred_back | transferred | other */
    dischargeReason: varchar("discharge_reason", { length: 30 }),
    totalSessionsAttended: integer("total_sessions_attended"),
    finalPainScore: integer("final_pain_score"),
    finalRomMeasurements: jsonb("final_rom_measurements"),
    finalFunctionalScores: jsonb("final_functional_scores"),
    outcomeSummary: text("outcome_summary"),
    percentageImprovement: jsonb("percentage_improvement"),
    goalsAchieved: jsonb("goals_achieved"),
    goalsPartial: jsonb("goals_partial"),
    goalsNotAchieved: jsonb("goals_not_achieved"),
    residualLimitations: text("residual_limitations"),
    dischargeHepPrescribed: boolean("discharge_hep_prescribed").notNull().default(false),
    recommendations: text("recommendations"),
    returnIfNeeded: boolean("return_if_needed").notNull().default(false),
    referralOnDischarge: text("referral_on_discharge"),
    aiDischargeSummary: text("ai_discharge_summary"),
    dischargeLetterSent: boolean("discharge_letter_sent").notNull().default(false),
    dischargeLetterSentAt: timestamp("discharge_letter_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    episodeIdx: index("physio_discharge_episode_idx").on(t.episodeId),
  }),
);

/**
 * physio_discharge_letter_sends — audit trail of every discharge
 * letter email.
 *
 * One row per `email-letter` POST (not per recipient). `recipients`
 * captures the structured breakdown so the UI can render lines like
 * "Emailed to patient on 5 May 2026, to Dr Patel on 5 May 2026":
 *   [{ role: "patient" | "referring_doctor" | "additional",
 *      name: string | null, email: string }]
 * Failed sends are recorded too (`success = false`, `errorMessage`
 * populated) so clinicians can see an attempt was made and retried.
 * Visible to anyone with view access to the parent discharge.
 */
export const physioDischargeLetterSendsTable = pgTable(
  "physio_discharge_letter_sends",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    dischargeId: integer("discharge_id").notNull(),
    episodeId: integer("episode_id").notNull(),
    sentBy: integer("sent_by"),
    sentByName: varchar("sent_by_name", { length: 200 }),
    recipients: jsonb("recipients").notNull(),
    recipientEmails: text("recipient_emails").array(),
    success: boolean("success").notNull().default(true),
    errorMessage: text("error_message"),
    attachmentFilename: varchar("attachment_filename", { length: 255 }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    dischargeIdx: index("physio_discharge_sends_discharge_idx").on(t.dischargeId),
    orgBranchIdx: index("physio_discharge_sends_org_branch_idx").on(t.orgId, t.branchId),
  }),
);

/**
 * physio_hep_programs — Phase 6.
 *
 * Versioned per episode (one row per version). At most one row per
 * episode can have hep_status='active' — enforced by a partial
 * unique index in bootstrap. Creating a new version supersedes the
 * prior active to 'superseded'.
 */
export const physioHepProgramsTable = pgTable(
  "physio_hep_programs",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    episodeId: integer("episode_id").notNull(),
    patientId: integer("patient_id").notNull(),
    physioId: integer("physio_id"),
    hepName: varchar("hep_name", { length: 200 }),
    hepVersion: integer("hep_version").notNull().default(1),
    /** active | superseded | completed | cancelled */
    hepStatus: varchar("hep_status", { length: 15 }).notNull().default("active"),
    issuedDate: date("issued_date"),
    validUntil: date("valid_until"),
    overallFrequency: varchar("overall_frequency", { length: 80 }),
    specialInstructions: text("special_instructions"),
    pdfUrl: text("pdf_url"),
    sentToPatient: boolean("sent_to_patient").notNull().default(false),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    episodeIdx: index("physio_hep_episode_idx").on(t.episodeId),
  }),
);

/** physio_hep_exercises — line items belonging to a HEP version. */
export const physioHepExercisesTable = pgTable(
  "physio_hep_exercises",
  {
    id: serial("id").primaryKey(),
    hepId: integer("hep_id").notNull(),
    exerciseLibraryId: integer("exercise_library_id"),
    exerciseName: varchar("exercise_name", { length: 200 }).notNull(),
    description: text("description"),
    sets: integer("sets"),
    reps: integer("reps"),
    holdSeconds: integer("hold_seconds"),
    frequencyPerDay: integer("frequency_per_day"),
    restBetweenSets: integer("rest_between_sets"),
    bodyPosition: varchar("body_position", { length: 120 }),
    equipmentNeeded: text("equipment_needed"),
    imageUrl: text("image_url"),
    videoUrl: text("video_url"),
    therapistNotes: text("therapist_notes"),
    painLimit: integer("pain_limit"),
    displayOrder: integer("display_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    hepIdx: index("physio_hep_ex_hep_idx").on(t.hepId),
  }),
);

/** physio_hep_compliance_logs — patient-reported daily HEP completion. */
export const physioHepComplianceLogsTable = pgTable(
  "physio_hep_compliance_logs",
  {
    id: serial("id").primaryKey(),
    hepId: integer("hep_id").notNull(),
    patientId: integer("patient_id").notNull(),
    logDate: date("log_date").notNull(),
    exercisesCompleted: jsonb("exercises_completed"),
    /** done | partial | not_done */
    overallCompliance: varchar("overall_compliance", { length: 10 }),
    patientNotes: text("patient_notes"),
    /** patient_app | physio_phoned | sms_reply | in_session */
    loggedVia: varchar("logged_via", { length: 20 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    hepDateIdx: index("physio_hep_log_hep_date_idx").on(t.hepId, t.logDate),
    patientIdx: index("physio_hep_log_patient_idx").on(t.patientId),
  }),
);

/**
 * physio_outcome_scores — Phase 8.
 *
 * Standardised outcome measures (NPRS, KOOS, OKS, DASH, etc.)
 * captured at well-known measurement points across an episode.
 * One row per (score_name, measurement_point) is the typical
 * shape but the schema allows multiple if a clinician re-takes.
 */
export const physioOutcomeScoresTable = pgTable(
  "physio_outcome_scores",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    episodeId: integer("episode_id").notNull(),
    patientId: integer("patient_id").notNull(),
    physioId: integer("physio_id"),
    scoreDate: timestamp("score_date", { withTimezone: true }).notNull().defaultNow(),
    /** baseline | week_2 | week_4 | mid_treatment | discharge | follow_up_3m | follow_up_6m */
    measurementPoint: varchar("measurement_point", { length: 20 }),
    /** NPRS | KOOS | OKS | DASH | NDI | ODI | LEFS | TUG | BBS | other */
    scoreName: varchar("score_name", { length: 20 }).notNull(),
    rawScore: numeric("raw_score", { precision: 10, scale: 2 }),
    maxScore: numeric("max_score", { precision: 10, scale: 2 }),
    percentageScore: numeric("percentage_score", { precision: 6, scale: 2 }),
    interpretation: text("interpretation"),
    changeFromBaseline: numeric("change_from_baseline", { precision: 10, scale: 2 }),
    mcidAchieved: boolean("mcid_achieved"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    episodeIdx: index("physio_outcome_episode_idx").on(t.episodeId),
  }),
);

/**
 * physio_exercise_library — Phase 9.
 *
 * Org-scoped catalogue of exercises with media + cues.
 * `org_id IS NULL` = system-wide template visible to every org.
 */
export const physioExerciseLibraryTable = pgTable(
  "physio_exercise_library",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id"),
    exerciseName: varchar("exercise_name", { length: 200 }).notNull(),
    alternateNames: jsonb("alternate_names"),
    bodyRegion: varchar("body_region", { length: 60 }),
    /** strengthening | mobility | stretch | balance | aerobic | proprioception | functional | other */
    exerciseType: varchar("exercise_type", { length: 30 }),
    /** beginner | intermediate | advanced */
    difficultyLevel: varchar("difficulty_level", { length: 15 }),
    equipment: text("equipment"),
    startingPosition: text("starting_position"),
    instructions: text("instructions"),
    commonErrors: text("common_errors"),
    precautions: text("precautions"),
    imageUrl: text("image_url"),
    videoUrl: text("video_url"),
    tags: jsonb("tags"),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: integer("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("physio_exlib_org_idx").on(t.orgId),
    regionIdx: index("physio_exlib_region_idx").on(t.bodyRegion),
  }),
);

/**
 * physio_rehab_protocols — Phase 9.
 *
 * Surgical / condition rehab protocols. `org_id IS NULL` =
 * system-wide template. `is_default` per (org_id, surgery_type)
 * is a UI hint, not a DB constraint.
 */
export const physioRehabProtocolsTable = pgTable(
  "physio_rehab_protocols",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id"),
    protocolName: varchar("protocol_name", { length: 200 }).notNull(),
    surgeryType: varchar("surgery_type", { length: 120 }),
    bodyRegion: varchar("body_region", { length: 60 }),
    protocolVersion: integer("protocol_version").notNull().default(1),
    isDefault: boolean("is_default").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: integer("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("physio_protocols_org_idx").on(t.orgId),
  }),
);

/** physio_protocol_phases — phase definitions for a rehab protocol. */
export const physioProtocolPhasesTable = pgTable(
  "physio_protocol_phases",
  {
    id: serial("id").primaryKey(),
    protocolId: integer("protocol_id").notNull(),
    phaseNumber: integer("phase_number").notNull(),
    phaseName: varchar("phase_name", { length: 120 }),
    phaseStartDay: integer("phase_start_day"),
    phaseEndDay: integer("phase_end_day"),
    goals: jsonb("goals"),
    progressionCriteria: jsonb("progression_criteria"),
    precautions: text("precautions"),
    defaultExercises: jsonb("default_exercises"),
    allowedInterventions: jsonb("allowed_interventions"),
    displayOrder: integer("display_order").notNull().default(0),
  },
  (t) => ({
    protocolIdx: index("physio_phases_protocol_idx").on(t.protocolId),
  }),
);

export const physioIpdRehabOrdersTable = pgTable(
  "physio_ipd_rehab_orders",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    ipdAdmissionId: integer("ipd_admission_id").notNull(),
    patientId: integer("patient_id").notNull(),
    orderingDoctorId: integer("ordering_doctor_id"),
    physioReferralId: integer("physio_referral_id"),
    surgeryType: varchar("surgery_type", { length: 120 }),
    surgeryDate: date("surgery_date"),
    postOpDay: integer("post_op_day"),
    protocolId: integer("protocol_id"),
    weightBearingStatus: varchar("weight_bearing_status", { length: 8 }),
    romRestrictions: jsonb("rom_restrictions"),
    dressingPrecautions: text("dressing_precautions"),
    dvtProphylaxisStatus: text("dvt_prophylaxis_status"),
    painManagementNotes: text("pain_management_notes"),
    surgeonPrecautions: text("surgeon_precautions"),
    /** physio | surgeon_approval | joint */
    phaseAdvancementAuth: varchar("phase_advancement_auth", { length: 20 }),
    /** active | completed | cancelled */
    orderStatus: varchar("order_status", { length: 15 }).notNull().default("active"),
    /** Phase 11 — current rehab protocol phase number (1-based). */
    currentPhaseNumber: integer("current_phase_number").notNull().default(1),
    /** Set when an advancement was requested but is awaiting surgeon sign-off. */
    pendingPhaseNumber: integer("pending_phase_number"),
    pendingPhaseRequestedAt: timestamp("pending_phase_requested_at", { withTimezone: true }),
    pendingPhaseRequestedBy: integer("pending_phase_requested_by"),
    lastPhaseAdvancedAt: timestamp("last_phase_advanced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    admissionIdx: index("physio_ipd_orders_admission_idx").on(t.ipdAdmissionId),
  }),
);

/**
 * physio_ipd_surgeon_alerts — Phase 11.
 *
 * Captures surgeon alerts raised against an IPD rehab order so the
 * IPD bed-record physio panel and the dedicated `PhysioIpdOrders`
 * page can render an order-scoped alert history (the per-episode
 * `physio_notifications_log` is too coarse for this view).
 */
export const physioIpdSurgeonAlertsTable = pgTable(
  "physio_ipd_surgeon_alerts",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    ipdOrderId: integer("ipd_order_id").notNull(),
    ipdAdmissionId: integer("ipd_admission_id").notNull(),
    patientId: integer("patient_id").notNull(),
    surgeonId: integer("surgeon_id"),
    raisedBy: integer("raised_by"),
    /** low | medium | high | critical */
    urgency: varchar("urgency", { length: 15 }).notNull().default("high"),
    concern: text("concern"),
    message: text("message"),
    aiGenerated: boolean("ai_generated").notNull().default(false),
    aiModelUsed: varchar("ai_model_used", { length: 40 }),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: integer("acknowledged_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orderIdx: index("physio_ipd_alerts_order_idx").on(t.ipdOrderId, t.createdAt),
    admissionIdx: index("physio_ipd_alerts_admission_idx").on(t.ipdAdmissionId),
  }),
);

export const physioAppointmentsTable = pgTable(
  "physio_appointments",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    episodeId: integer("episode_id"),
    patientId: integer("patient_id").notNull(),
    physioId: integer("physio_id"),
    /** initial_assessment | session | progress_review | discharge */
    appointmentType: varchar("appointment_type", { length: 30 }).notNull().default("session"),
    appointmentDate: date("appointment_date").notNull(),
    startTime: time("start_time").notNull(),
    endTime: time("end_time"),
    durationMinutes: integer("duration_minutes"),
    /** scheduled | completed | cancelled | no_show */
    appointmentStatus: varchar("appointment_status", { length: 15 }).notNull().default("scheduled"),
    sessionNoteId: integer("session_note_id"),
    billingInvoiceId: integer("billing_invoice_id"),
    cancellationReason: text("cancellation_reason"),
    noShowRiskScore: integer("no_show_risk_score"),
    /** Set when the patient self-confirms via the public portal. Feeds
     *  into the J2 no-show risk recalc — a patient who clicked "I'll be
     *  there" is materially less likely to skip. */
    patientConfirmedAt: timestamp("patient_confirmed_at", { withTimezone: true }),
    /** Set when the patient asks for a different slot via the portal.
     *  Coordinator queue picks this up via `physio_reschedule_requested`
     *  notification rows. */
    rescheduleRequestedAt: timestamp("reschedule_requested_at", { withTimezone: true }),
    rescheduleRequestReason: text("reschedule_request_reason"),
    /**
     * Task #1092 — derived late-check-in flag. Written when a session
     * note tied to this appointment is logged more than
     * `org_settings.physio_grace_period_minutes` after `start_time`.
     * NULL = on-time / no check-in yet; positive int = minutes late.
     */
    lateByMinutes: integer("late_by_minutes"),
    createdBy: integer("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    physioDateIdx: index("physio_appts_physio_date_idx").on(t.physioId, t.appointmentDate),
    patientIdx: index("physio_appts_patient_idx").on(t.patientId),
    statusIdx: index("physio_appts_status_idx").on(t.appointmentStatus),
  }),
);

export const physioNotificationsLogTable = pgTable(
  "physio_notifications_log",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    episodeId: integer("episode_id"),
    appointmentId: integer("appointment_id"),
    recipientType: varchar("recipient_type", { length: 20 }),
    recipientId: integer("recipient_id"),
    /** Resolved address (phone / email) used by the dispatcher. */
    recipient: varchar("recipient", { length: 255 }),
    notificationType: varchar("notification_type", { length: 40 }),
    channel: varchar("channel", { length: 20 }),
    message: text("message"),
    /** Free-form delivery payload (template variables). */
    payload: jsonb("payload"),
    /** queued | sending | sent | failed | skipped */
    // Default 'sent' matches the bootstrap DDL: legacy audit-only
    // rows (no dispatch wiring) are truthful as 'sent'. The
    // dispatcher pipeline always sets status explicitly when it
    // inserts a new row that needs delivery (queued / failed /
    // skipped), so this default never silently auto-queues a row.
    status: varchar("status", { length: 15 }).notNull().default("sent"),
    /** Provider-side message id (when the SMS/WhatsApp seam returns one). */
    providerMessageId: text("provider_message_id"),
    /** Last failure reason — written when status flips to `failed`. */
    errorMessage: text("error_message"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    delivered: boolean("delivered").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    episodeIdx: index("physio_notif_episode_idx").on(t.episodeId),
    statusIdx: index("physio_notif_status_idx").on(t.status, t.notificationType),
    orgCreatedIdx: index("physio_notif_org_created_idx").on(t.orgId, t.createdAt),
  }),
);

/**
 * physio_billing_packages — Section 11.
 *
 * Pre-paid bundle of N sessions (e.g. "10-session physio package").
 * `package_bill_id` links to the `patient_bills` row created when the
 * package was sold; signed sessions consuming the package set
 * `physio_session_notes.billing_package_id` to this row's id and
 * mirror that bill id into `billing_item_id` for parity with the
 * per-session billing path. CHECK constraints keep
 * sessions_used between 0 and total_sessions inclusive.
 */
export const physioBillingPackagesTable = pgTable(
  "physio_billing_packages",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    patientId: integer("patient_id").notNull(),
    episodeId: integer("episode_id"),
    packageName: varchar("package_name", { length: 120 }).notNull(),
    /** Default consumption category — usually `treatment_session`. */
    sessionType: varchar("session_type", { length: 30 }).notNull().default("treatment_session"),
    totalSessions: integer("total_sessions").notNull(),
    sessionsUsed: integer("sessions_used").notNull().default(0),
    priceAmount: numeric("price_amount", { precision: 12, scale: 2 }).notNull().default("0"),
    gstRate: numeric("gst_rate", { precision: 5, scale: 2 }).notNull().default("0"),
    currency: varchar("currency", { length: 8 }).notNull().default("INR"),
    /** active | consumed | cancelled | expired */
    status: varchar("status", { length: 15 }).notNull().default("active"),
    validUntil: date("valid_until"),
    /** patient_bills.id for the package purchase invoice. */
    packageBillId: integer("package_bill_id"),
    createdBy: integer("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgPatientIdx: index("physio_packages_org_patient_idx").on(t.orgId, t.patientId),
    episodeIdx: index("physio_packages_episode_idx").on(t.episodeId),
    statusIdx: index("physio_packages_status_idx").on(t.status),
  }),
);

export const physioAiLogsTable = pgTable(
  "physio_ai_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orgId: integer("org_id").default(1),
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
