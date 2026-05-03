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
import { pgTable, serial, varchar, text, boolean, timestamp, integer, jsonb, date, time, numeric, uniqueIndex, index } from "drizzle-orm/pg-core";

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
 */
export const vcSessionsTable = pgTable("vc_sessions", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  appointmentId: integer("appointment_id").notNull(),
  /** Socket.IO room id (also used to scope WebRTC signalling). */
  roomId: varchar("room_id", { length: 80 }).notNull(),
  /** waiting | active | ended | failed */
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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgBranchIdx: index("vc_sess_org_branch_idx").on(t.orgId, t.branchId),
  appointmentIdx: index("vc_sess_appt_idx").on(t.appointmentId),
  roomUq: uniqueIndex("vc_sess_room_uq").on(t.roomId),
  statusIdx: index("vc_sess_status_idx").on(t.status),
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
