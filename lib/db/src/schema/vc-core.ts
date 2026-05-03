/**
 * Virtual Consultation (VC) — core scheduling/session tables.
 *
 * Powers the VC booking + live-room experience: doctor-side slots, the
 * patient-doctor appointment record, the live session row that backs the
 * WebRTC room, and the doctor-side waiting-room queue. Each row is
 * org_id + branch_id scoped (single-tenant today, but every query is
 * already keyed for the future).
 *
 * Lazy table creation lives in
 * `artifacts/api-server/src/services/vc/bootstrap.ts` — these Drizzle
 * declarations exist for type-safety + IDE hints in services and routes.
 */
import { pgTable, serial, varchar, text, boolean, timestamp, integer, jsonb, date, time, numeric, uniqueIndex, index, customType } from "drizzle-orm/pg-core";

/** Postgres BYTEA <→ Node Buffer adapter for chunk-style binary columns. */
const bytea = customType<{ data: Buffer; default: false }>({
  dataType() {
    return "bytea";
  },
});

/**
 * Doctor-published availability windows. A patient's booking flow filters
 * on (status='open', start_at >= now()) and atomically claims a slot via
 * compare-and-swap on `status`.
 */
export const vcSlotsTable = pgTable("vc_slots", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  doctorId: integer("doctor_id").notNull(),
  /** ISO date for the slot (used for daily calendar queries). */
  slotDate: date("slot_date").notNull(),
  startAt: timestamp("start_at", { withTimezone: true }).notNull(),
  endAt: timestamp("end_at", { withTimezone: true }).notNull(),
  durationMins: integer("duration_mins").notNull().default(15),
  /** open | reserved | booked | cancelled | blocked */
  status: varchar("status", { length: 20 }).notNull().default("open"),
  /** Slot fee snapshotted at publish time (subscription redemptions override). */
  feeAmount: numeric("fee_amount", { precision: 10, scale: 2 }),
  currency: varchar("currency", { length: 5 }).notNull().default("INR"),
  /** Doctor's recurring rule that produced this slot, for bulk cancel. */
  recurrenceKey: varchar("recurrence_key", { length: 80 }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgBranchIdx: index("vc_slots_org_branch_idx").on(t.orgId, t.branchId),
  doctorDateIdx: index("vc_slots_doctor_date_idx").on(t.doctorId, t.slotDate),
  statusStartIdx: index("vc_slots_status_start_idx").on(t.status, t.startAt),
}));

/**
 * Patient-facing booked appointment. Created when a slot is claimed; the
 * authoritative source for "is this patient expected today" queries.
 */
export const vcAppointmentsTable = pgTable("vc_appointments", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  slotId: integer("slot_id").notNull(),
  patientId: integer("patient_id").notNull(),
  doctorId: integer("doctor_id").notNull(),
  /** scheduled | checked_in | in_consultation | completed | cancelled | no_show */
  status: varchar("status", { length: 25 }).notNull().default("scheduled"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  /** Reason given by patient at booking. */
  reasonText: text("reason_text"),
  /** Snapshot of triage_form_id once the patient submits it. */
  triageFormId: integer("triage_form_id"),
  /** Snapshot of consent_id once the patient signs. */
  consentId: integer("consent_id"),
  paymentStatus: varchar("payment_status", { length: 20 }).notNull().default("pending"),
  paymentRef: varchar("payment_ref", { length: 80 }),
  /** Subscription redemption row id when paid via plan. */
  subscriptionUsageId: integer("subscription_usage_id"),
  /** Snapshot of vc_patient_subscriptions.id when redeeming a plan. Mirrored
   * from vc_subscription_usage so the appointments-list view can colour-code
   * subscription rows without a JOIN. */
  subscriptionId: integer("subscription_id"),
  /** True when this appointment is fully covered by an active subscription;
   * the billing service writes a ₹0 plan-covered invoice in that case. */
  subscriptionCovered: boolean("subscription_covered").notNull().default(false),
  /** Corporate employee link id when paid via corporate plan. */
  corporateEmployeeId: integer("corporate_employee_id"),
  feeChargedAmount: numeric("fee_charged_amount", { precision: 10, scale: 2 }),
  currency: varchar("currency", { length: 5 }).notNull().default("INR"),
  /** Public token for the patient join link; never log this. */
  joinToken: varchar("join_token", { length: 80 }).notNull(),
  joinTokenExpiresAt: timestamp("join_token_expires_at", { withTimezone: true }),
  /**
   * Set when the patient successfully passes through OTP + consent and
   * lands in the waiting room. Once set the join_token is "burned" and
   * the public portal endpoints (other than the waiting-room itself
   * and the post-consult feedback form) reject further use of the
   * same token. Pre-waiting-room steps (triage, consent, OTP) do NOT
   * burn the token so the patient can navigate back/forward freely.
   * Owned by the public patient portal (Task #958) / live-room task;
   * the booking flow (Task #957) only writes the token, never burns it.
   */
  joinTokenUsedAt: timestamp("join_token_used_at", { withTimezone: true }),
  /**
   * AI triage urgency mirrored from vc_triage_forms.ai_urgency so the
   * admin appointment list can colour-code without a JOIN. Written
   * asynchronously by vcAiService.analyseTriageRisk after the patient
   * submits the triage form. Null until the AI call completes.
   * Values: low | medium | high | redirect_in_person.
   */
  aiTriageFlag: varchar("ai_triage_flag", { length: 25 }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelReason: text("cancel_reason"),
  cancelledBy: integer("cancelled_by"),
  noShowMarkedAt: timestamp("no_show_marked_at", { withTimezone: true }),
  /** ML-predicted no-show probability captured at scheduling. */
  noShowProbability: numeric("no_show_probability", { precision: 4, scale: 3 }),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgBranchIdx: index("vc_appt_org_branch_idx").on(t.orgId, t.branchId),
  patientIdx: index("vc_appt_patient_idx").on(t.patientId),
  doctorScheduledIdx: index("vc_appt_doctor_sched_idx").on(t.doctorId, t.scheduledAt),
  statusIdx: index("vc_appt_status_idx").on(t.status),
  joinTokenUq: uniqueIndex("vc_appt_join_token_uq").on(t.joinToken),
  slotIdx: index("vc_appt_slot_idx").on(t.slotId),
}));

/**
 * Live WebRTC session row. One row per actually-started consultation
 * (not per appointment) — keeps "scheduled but never joined" out of
 * session analytics. Joined to appointments via appointmentId.
 *
 * Lifecycle (Task #959 §5): scheduled → waiting → active →
 * completed | dropped | no_show. The legacy `ended`/`failed` strings
 * remain accepted by the bootstrap DDL for back-compat with rows
 * predating Task #959, but new transitions only ever write the
 * canonical four-state set above.
 */
export const vcSessionsTable = pgTable("vc_sessions", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  appointmentId: integer("appointment_id").notNull(),
  /** Socket.IO room id (also used to scope WebRTC signalling). */
  roomId: varchar("room_id", { length: 80 }).notNull(),
  /** scheduled | waiting | active | completed | dropped | no_show */
  status: varchar("status", { length: 20 }).notNull().default("waiting"),
  patientJoinedAt: timestamp("patient_joined_at", { withTimezone: true }),
  doctorJoinedAt: timestamp("doctor_joined_at", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  durationSecs: integer("duration_secs"),
  /** Failure reason if status='failed' (network, browser_perm, doctor_no_show). */
  failureReason: varchar("failure_reason", { length: 60 }),
  /** Network quality stats snapshot at session end (rtt, jitter, packet_loss). */
  qualityStats: jsonb("quality_stats"),
  /** Object storage URL for the recorded MP4. Null until upload completes. */
  recordingUrl: text("recording_url"),
  /** SHA-256 of the upload, set when recording finalises. */
  recordingSha256: varchar("recording_sha256", { length: 64 }),
  recordingDurationSecs: integer("recording_duration_secs"),
  /** Append-only log of fallback events (video→audio→chat). */
  technicalIssues: jsonb("technical_issues").notNull().default([]),
  /** Local path of finalised 16 kHz mono WAV; null until finalised. */
  audioFilePath: text("audio_file_path"),
  audioFileSha256: varchar("audio_file_sha256", { length: 64 }),
  audioDurationSecs: integer("audio_duration_secs"),
  /** MedASR worker (Task #982) state: pending|processing|done|failed. */
  medasrTranscriptStatus: varchar("medasr_transcript_status", { length: 20 }),
  /** Plain-text transcript produced by the MedASR worker. */
  transcriptText: text("transcript_text"),
  /** ISO-639-1 language tag of the transcript (e.g. "en"). */
  transcriptLanguage: varchar("transcript_language", { length: 10 }),
  /** Editable AI clinical summary (SOAP shape) produced from the transcript. */
  clinicalSummary: jsonb("clinical_summary"),
  /** When the MedASR worker finished its run for this session. */
  medasrProcessedAt: timestamp("medasr_processed_at", { withTimezone: true }),
  /** Failure message when medasr_transcript_status='failed'. */
  medasrError: text("medasr_error"),
  /** Currently-negotiated modality: video | audio | chat. */
  activeModality: varchar("active_modality", { length: 10 }).notNull().default("video"),
  /** Reconnect grace deadline; once past, dropped peers cannot rejoin. */
  reconnectUntilAt: timestamp("reconnect_until_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgBranchIdx: index("vc_sess_org_branch_idx").on(t.orgId, t.branchId),
  appointmentIdx: index("vc_sess_appt_idx").on(t.appointmentId),
  roomUq: uniqueIndex("vc_sess_room_uq").on(t.roomId),
  statusIdx: index("vc_sess_status_idx").on(t.status),
}));

/**
 * Per-session WAV chunk staging (Task #959 §6).
 *
 * Each chunk is persisted to object storage; `storageUri` holds a
 * `gs://bucket/key` reference. `data` (BYTEA) is a dev/test fallback
 * for environments without an object-storage bucket configured.
 */
export const vcRecordingChunksTable = pgTable("vc_recording_chunks", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  mime: varchar("mime", { length: 40 }).notNull().default("audio/wav"),
  byteSize: integer("byte_size").notNull(),
  /** Object-storage URI (gs://...) when bucket is configured. */
  storageUri: text("storage_uri"),
  /** BYTEA fallback used in tests / dev when no bucket is wired. */
  data: bytea("data"),
  uploadedBy: varchar("uploaded_by", { length: 20 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  sessionChunkUq: uniqueIndex("vc_rec_chunk_session_index_uq").on(t.sessionId, t.chunkIndex),
  sessionIdx: index("vc_rec_chunk_session_idx").on(t.sessionId),
}));

/**
 * Doctor-side queue of patients who have checked in and are waiting for
 * the doctor to admit them. The doctor UI live-subscribes to this list
 * via a Socket.IO channel; rows transition to admitted/expired.
 */
export const vcWaitingRoomTable = pgTable("vc_waiting_room", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  appointmentId: integer("appointment_id").notNull(),
  doctorId: integer("doctor_id").notNull(),
  patientId: integer("patient_id").notNull(),
  /** waiting | admitted | left | expired */
  status: varchar("status", { length: 20 }).notNull().default("waiting"),
  enteredAt: timestamp("entered_at", { withTimezone: true }).notNull().defaultNow(),
  admittedAt: timestamp("admitted_at", { withTimezone: true }),
  leftAt: timestamp("left_at", { withTimezone: true }),
  /** Estimated wait minutes shown to the patient at entry time. */
  estimatedWaitMins: integer("estimated_wait_mins"),
  /** Position in queue at entry time (informational only). */
  queuePosition: integer("queue_position"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  doctorStatusIdx: index("vc_wait_doctor_status_idx").on(t.doctorId, t.status),
  appointmentIdx: index("vc_wait_appt_idx").on(t.appointmentId),
  orgBranchIdx: index("vc_wait_org_branch_idx").on(t.orgId, t.branchId),
}));
