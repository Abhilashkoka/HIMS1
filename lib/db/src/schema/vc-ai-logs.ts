/**
 * Virtual Consultation (VC) — AI invocation, compliance, and notification logs.
 *
 * Three append-only-ish journals:
 *   - vc_ai_logs        : every call to one of the 16 AI functions, with
 *                         model, latency, token counts, and a redacted
 *                         input/output snapshot for debugging + cost rollup.
 *   - vc_compliance_log : VC-relevant events (consent signed, recording
 *                         downloaded, prescription accessed) for the
 *                         compliance dashboard + audit export.
 *   - vc_notifications_log : email/SMS/WhatsApp sends triggered by the
 *                         VC system (booking confirmation, reminders,
 *                         post-session summary).
 */
import { pgTable, serial, varchar, text, boolean, timestamp, integer, jsonb, numeric, index } from "drizzle-orm/pg-core";

export const vcAiLogsTable = pgTable("vc_ai_logs", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  /** Which of the 16 AI functions was invoked (smart_triage, soap_summary, ...). */
  functionKey: varchar("function_key", { length: 50 }).notNull(),
  /** Backing model name (gpt-4o-mini, gemini-2.0-flash, deepgram-nova, etc.). */
  modelName: varchar("model_name", { length: 60 }),
  /** local_llm | local_vision | local_ml | external. */
  modelTier: varchar("model_tier", { length: 20 }),
  appointmentId: integer("appointment_id"),
  sessionId: integer("session_id"),
  patientId: integer("patient_id"),
  doctorId: integer("doctor_id"),
  invokedBy: integer("invoked_by"),
  /** ok | error | rate_limited | disabled. */
  status: varchar("status", { length: 20 }).notNull().default("ok"),
  /** Boolean projection of `status` for the admin/report filters and
   *  the AI-usage dashboard. `true` iff status='ok'; `false` for every
   *  other value (error, rate_limited, disabled). Stored alongside
   *  `status` so the existing categorical filter still works. */
  success: boolean("success").notNull().default(true),
  /** Full URL path the api-server hit for this call (e.g.
   *  `/medasr/summarize-consultation`, `/ai/triage-risk`). Lets the
   *  AI-usage report group by endpoint without joining function_key
   *  to a static map. */
  endpointCalled: varchar("endpoint_called", { length: 200 }),
  /** PHI-redacted, length-capped (≤500 chars) string projection of the
   *  response payload (or the failure message). Read by the admin AI
   *  Logs view as the at-a-glance "what happened" column without
   *  needing to expand the full output_snapshot JSONB. */
  responsePreview: text("response_preview"),
  errorMessage: text("error_message"),
  latencyMs: integer("latency_ms"),
  promptTokens: integer("prompt_tokens"),
  completionTokens: integer("completion_tokens"),
  /** USD cost estimate for accounting; cents-precise so use 4 decimals. */
  costUsd: numeric("cost_usd", { precision: 10, scale: 4 }),
  /** Redacted (no PHI) snapshot of inputs for debugging + reproducibility. */
  inputSnapshot: jsonb("input_snapshot"),
  outputSnapshot: jsonb("output_snapshot"),
  invokedAt: timestamp("invoked_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Append-only by design, but kept for baseline-column-contract
  // consistency with the rest of the vc_* schema.
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  fnIdx: index("vc_ailog_fn_idx").on(t.functionKey, t.invokedAt),
  appointmentIdx: index("vc_ailog_appt_idx").on(t.appointmentId),
  orgBranchIdx: index("vc_ailog_org_branch_idx").on(t.orgId, t.branchId),
  invokedAtIdx: index("vc_ailog_invoked_at_idx").on(t.invokedAt),
}));

export const vcComplianceLogTable = pgTable("vc_compliance_log", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  /** consent_signed | recording_downloaded | rx_accessed | toggle_changed | ... */
  eventType: varchar("event_type", { length: 50 }).notNull(),
  /** Severity for the compliance dashboard sort order: info | warn | critical. */
  severity: varchar("severity", { length: 15 }).notNull().default("info"),
  appointmentId: integer("appointment_id"),
  sessionId: integer("session_id"),
  patientId: integer("patient_id"),
  doctorId: integer("doctor_id"),
  actorUserId: integer("actor_user_id"),
  actorRole: varchar("actor_role", { length: 50 }),
  /** Subject of the event (e.g. "vc_prescriptions:1234"). */
  subject: varchar("subject", { length: 100 }),
  description: text("description"),
  ipAddress: varchar("ip_address", { length: 50 }),
  userAgent: text("user_agent"),
  meta: jsonb("meta"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Append-only by design, but kept for baseline-column-contract
  // consistency with the rest of the vc_* schema.
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgEventIdx: index("vc_clog_org_event_idx").on(t.orgId, t.eventType, t.occurredAt),
  appointmentIdx: index("vc_clog_appt_idx").on(t.appointmentId),
  patientIdx: index("vc_clog_patient_idx").on(t.patientId),
  occurredAtIdx: index("vc_clog_occurred_at_idx").on(t.occurredAt),
}));

export const vcNotificationsLogTable = pgTable("vc_notifications_log", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  appointmentId: integer("appointment_id"),
  patientId: integer("patient_id"),
  /** booking_confirmed | reminder_24h | reminder_15m | summary | rx_issued | ... */
  notificationType: varchar("notification_type", { length: 50 }).notNull(),
  /** email | sms | whatsapp | push. */
  channel: varchar("channel", { length: 15 }).notNull(),
  /** queued | sent | delivered | failed | bounced. */
  status: varchar("status", { length: 15 }).notNull().default("queued"),
  recipient: varchar("recipient", { length: 200 }).notNull(),
  templateKey: varchar("template_key", { length: 80 }),
  /** Payload that was rendered into the template (no PHI in here). */
  payload: jsonb("payload"),
  providerMessageId: varchar("provider_message_id", { length: 150 }),
  errorMessage: text("error_message"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  failedAt: timestamp("failed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  appointmentIdx: index("vc_nlog_appt_idx").on(t.appointmentId),
  patientIdx: index("vc_nlog_patient_idx").on(t.patientId),
  statusIdx: index("vc_nlog_status_idx").on(t.status),
  typeIdx: index("vc_nlog_type_idx").on(t.notificationType),
  orgBranchIdx: index("vc_nlog_org_branch_idx").on(t.orgId, t.branchId),
}));
