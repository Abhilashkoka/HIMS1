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
