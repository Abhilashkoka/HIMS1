/**
 * Physiotherapy & Rehab addon — notification event-type registry
 * (spec §10).
 *
 * REGISTRATION PATTERN (matches the existing VC addon)
 * ----------------------------------------------------
 * This monorepo intentionally has **no shared HMIS notification
 * registry table**. Each addon owns the canonical list of its event
 * types as a local constant array, and the in-app bell + dispatcher
 * surfaces consume those arrays directly. This file is the physio
 * equivalent of `vc/notifications.ts`:
 *
 *   - VC owns `VC_NOTIFICATION_TYPES`        (8 events)
 *   - Physio owns `PHYSIO_NOTIFICATION_TYPES` (17 events — this file)
 *
 * Both share the same dispatcher provider seams (SMS / WhatsApp /
 * email / in_app / push), and both use a per-addon
 * `*_notifications_log` table for the audit trail.
 *
 * REGISTRATION CONTRACT (what "registering a type" means here)
 * ------------------------------------------------------------
 *   1. Add the string key to `PHYSIO_NOTIFICATION_TYPES` (single
 *      source of truth — referenced by `PhysioNotificationType` type
 *      union).
 *   2. Add a row to `PHYSIO_NOTIFICATION_REGISTRY` mapping the type
 *      to its delivery channels and recipient role; this is what
 *      `recordPhysioEvent()` consults to fan out one audit row per
 *      channel into `physio_notifications_log`.
 *   3. Callers (routes, scheduler) only ever pass a type *symbol*,
 *      so adding/removing a type is a compile-time-checked change.
 *
 * `recordPhysioNotification()` writes one audit row per dispatch
 * attempt. Schedulers use it so the cron's "we tried to ping these
 * 14 patients about their HEP" intent is durable even when the SMS
 * provider is offline.
 *
 * INTROSPECTION
 * -------------
 * `getPhysioNotificationRegistry()` exposes the full list (with
 * channels + recipient role + label) so admin UI / preference
 * screens can render the same set the dispatcher actually honours.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensurePhysioTables } from "./bootstrap";

export const PHYSIO_NOTIFICATION_TYPES = [
  "physio_referral_created",
  "physio_appointment_booked",
  "physio_reminder_24h",
  "physio_reminder_1h",
  "physio_session_cancelled",
  "physio_hep_sent",
  "physio_hep_noncompliance",
  "physio_hep_alert",
  "physio_review_due",
  "physio_discharge_letter_sent",
  "physio_ai_soap_ready",
  "physio_noshow_risk_high",
  "physio_ipd_surgeon_alert",
  "physio_ipd_phase_approval",
  "physio_ipd_to_opd_transition",
  "physio_progress_report",
  "physio_plan_consent_required",
] as const;

export type PhysioNotificationType = (typeof PHYSIO_NOTIFICATION_TYPES)[number];

export const PHYSIO_NOTIFICATION_CHANNELS = [
  "in_app",
  "sms",
  "whatsapp",
  "email",
  "push",
] as const;
export type PhysioNotificationChannel = (typeof PHYSIO_NOTIFICATION_CHANNELS)[number];

export const PHYSIO_RECIPIENT_TYPES = [
  "patient",
  "physio",
  "coordinator",
  "surgeon",
  "doctor",
  "department",
] as const;
export type PhysioRecipientType = (typeof PHYSIO_RECIPIENT_TYPES)[number];

export interface PhysioNotificationRegistration {
  type: PhysioNotificationType;
  channels: ReadonlyArray<PhysioNotificationChannel>;
  recipient: PhysioRecipientType;
  /** Short human label for prefs UIs and digests. */
  label: string;
}

/**
 * The registry — exactly the 17 events listed in Section 10. The
 * dispatcher reads this to know which provider seams to call when a
 * row in `physio_notifications_log` becomes ready to ship.
 */
export const PHYSIO_NOTIFICATION_REGISTRY: ReadonlyArray<PhysioNotificationRegistration> = [
  { type: "physio_referral_created",      channels: ["in_app"],            recipient: "department", label: "New physio referral" },
  { type: "physio_appointment_booked",    channels: ["sms", "whatsapp"],   recipient: "patient",    label: "Appointment booked" },
  { type: "physio_reminder_24h",          channels: ["whatsapp"],          recipient: "patient",    label: "Appointment reminder (24h)" },
  { type: "physio_reminder_1h",           channels: ["whatsapp"],          recipient: "patient",    label: "Appointment reminder (1h)" },
  { type: "physio_session_cancelled",     channels: ["sms"],               recipient: "patient",    label: "Session cancelled" },
  { type: "physio_hep_sent",              channels: ["whatsapp"],          recipient: "patient",    label: "Home exercise programme sent" },
  { type: "physio_hep_noncompliance",     channels: ["whatsapp"],          recipient: "patient",    label: "HEP non-compliance reminder" },
  { type: "physio_hep_alert",             channels: ["in_app"],            recipient: "physio",     label: "HEP non-compliance alert" },
  { type: "physio_review_due",            channels: ["in_app"],            recipient: "physio",     label: "Progress review due" },
  { type: "physio_discharge_letter_sent", channels: ["email"],             recipient: "doctor",     label: "Discharge letter sent" },
  { type: "physio_ai_soap_ready",         channels: ["in_app"],            recipient: "physio",     label: "AI SOAP draft ready" },
  { type: "physio_noshow_risk_high",      channels: ["in_app"],            recipient: "coordinator",label: "High no-show risk patient" },
  { type: "physio_ipd_surgeon_alert",     channels: ["in_app", "sms"],     recipient: "surgeon",    label: "IPD physio alert" },
  { type: "physio_ipd_phase_approval",    channels: ["in_app"],            recipient: "surgeon",    label: "IPD phase approval needed" },
  { type: "physio_ipd_to_opd_transition", channels: ["whatsapp", "email"], recipient: "patient",    label: "IPD → OPD physio transition" },
  { type: "physio_progress_report",       channels: ["email"],             recipient: "doctor",     label: "Progress report" },
  { type: "physio_plan_consent_required", channels: ["whatsapp"],          recipient: "patient",    label: "Plan consent required" },
];

export function isPhysioNotificationType(t: string): t is PhysioNotificationType {
  return (PHYSIO_NOTIFICATION_TYPES as readonly string[]).includes(t);
}

export function getPhysioNotificationRegistration(
  t: PhysioNotificationType,
): PhysioNotificationRegistration {
  const reg = PHYSIO_NOTIFICATION_REGISTRY.find((r) => r.type === t);
  if (!reg) {
    // Defensive — the registry is exhaustive and the union is exact,
    // but throw clearly if a future edit drops an entry.
    throw new Error(`Unregistered physio notification type: ${t}`);
  }
  return reg;
}

/**
 * Public introspection helper. Returns a readonly copy of the full
 * registry so admin UIs / preference screens can render the same set
 * the dispatcher actually honours, without importing the constant
 * directly (and without callers being able to mutate it).
 */
export function getPhysioNotificationRegistry(): ReadonlyArray<PhysioNotificationRegistration> {
  return PHYSIO_NOTIFICATION_REGISTRY;
}

export interface PhysioNotificationRecord {
  orgId: number | null;
  episodeId?: number | null;
  appointmentId?: number | null;
  recipientType?: PhysioRecipientType | null;
  recipientId?: number | null;
  notificationType: PhysioNotificationType;
  channel: PhysioNotificationChannel;
  message?: string | null;
  /** When the provider seam acknowledged delivery; leave null when
   * the row is still queued. */
  sentAt?: Date | null;
  delivered?: boolean;
}

/**
 * Append one audit-log row per attempted notification. Failures are
 * swallowed — the caller has already done the user-visible work
 * (booked the appointment, signed the SOAP). Losing an audit row
 * must never break a clinical write.
 */
export async function recordPhysioNotification(
  rec: PhysioNotificationRecord,
): Promise<void> {
  try {
    await ensurePhysioTables();
    await db.execute(sql`
      INSERT INTO physio_notifications_log
        (org_id, episode_id, appointment_id, recipient_type, recipient_id,
         notification_type, channel, message, sent_at, delivered)
      VALUES
        (${rec.orgId}, ${rec.episodeId ?? null}, ${rec.appointmentId ?? null},
         ${rec.recipientType ?? null}, ${rec.recipientId ?? null},
         ${rec.notificationType}, ${rec.channel}, ${rec.message ?? null},
         ${rec.sentAt ?? null}, ${rec.delivered ?? false})
    `);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[physio/notifications] record write failed", e);
  }
}

/**
 * Convenience helper that fans an event out to all of its registered
 * channels and records one audit row per channel. Used by the cron
 * jobs and inline routes that don't need fine-grained channel
 * control.
 */
export async function recordPhysioEvent(
  type: PhysioNotificationType,
  base: Omit<PhysioNotificationRecord, "notificationType" | "channel">,
): Promise<void> {
  const reg = getPhysioNotificationRegistration(type);
  await Promise.all(
    reg.channels.map((channel) =>
      recordPhysioNotification({
        ...base,
        recipientType: base.recipientType ?? reg.recipient,
        notificationType: type,
        channel,
      }),
    ),
  );
}
