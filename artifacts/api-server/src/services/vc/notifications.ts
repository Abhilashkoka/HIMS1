/**
 * VC notifications dispatcher.
 *
 * Writes one row per outbound notification into `vc_notifications_log`.
 * The five Task #957 notification types are registered via the
 * `VC_NOTIFICATION_TYPES` constant so the cron reminder scheduler
 * (`reminders.ts`) and the booking/cancel flows agree on the same
 * canonical type keys.
 *
 * Idempotency contract: callers that may run repeatedly (the reminder
 * scheduler) MUST use `enqueueIfNotSent` which checks for an existing
 * row of the same `(appointmentId, notificationType, channel)` before
 * inserting. Booking-time confirmations + cancellations write directly
 * via `enqueueNotification` because they fire exactly once per booking
 * lifecycle event.
 *
 * Status starts as `queued` — actual provider dispatch (SMS/email/
 * WhatsApp) is owned by the existing notifications worker and is out
 * of scope for the booking task.
 */
import { db, vcNotificationsLogTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { getQueueAdapter, JOB_NAMES } from "../../lib/queue";

/**
 * Enqueue a `vc:notification-dispatch` background job for a freshly
 * inserted log row. Failures are swallowed — the row stays `queued` and
 * the polling reminder tick will pick it up on the next pass, so a
 * Redis outage does NOT break the booking HTTP request.
 */
async function enqueueDispatchJob(logId: number): Promise<void> {
  try {
    await getQueueAdapter().enqueue(
      JOB_NAMES.VC_NOTIFICATION_DISPATCH,
      { logId },
      { attempts: 3, backoffMs: 2000 },
    );
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(
      `[VC] failed to enqueue dispatch job for notifications_log id=${logId}:`,
      (e as Error)?.message ?? e,
    );
  }
}

export const VC_NOTIFICATION_TYPES = [
  "vc_booking_confirmed",
  "vc_reminder_24h",
  "vc_reminder_1h",
  "vc_ready_15min",
  "vc_cancelled",
  // Task #960 — post-session AI deliverables. Distinct types so they
  // don't collide with the booking-confirmation row on the
  // `(appointment_id, notification_type, channel)` unique index.
  "vc_patient_summary",
  "vc_followup_letter",
  // High-risk no-show extra confirmation. Distinct from the standard
  // 24h reminder so the `(appointment_id, type, channel)` unique
  // index does not swallow it when the normal reminder has already
  // been queued.
  "vc_high_risk_confirm",
] as const;

export type VcNotificationType = (typeof VC_NOTIFICATION_TYPES)[number];

export const VC_NOTIFICATION_CHANNELS = ["email", "sms", "whatsapp", "push"] as const;
export type VcNotificationChannel = (typeof VC_NOTIFICATION_CHANNELS)[number];

export interface EnqueueVcNotificationInput {
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  patientId: number;
  notificationType: VcNotificationType;
  channel: VcNotificationChannel;
  recipient: string;
  templateKey?: string;
  payload?: Record<string, unknown>;
}

/**
 * Insert a notification row unconditionally. Use for one-shot booking
 * lifecycle events (`vc_booking_confirmed`, `vc_cancelled`) where the
 * caller is guaranteed not to fire twice.
 */
export async function enqueueNotification(input: EnqueueVcNotificationInput): Promise<number> {
  const [row] = await db
    .insert(vcNotificationsLogTable)
    .values({
      orgId: input.orgId,
      branchId: input.branchId ?? null,
      appointmentId: input.appointmentId,
      patientId: input.patientId,
      notificationType: input.notificationType,
      channel: input.channel,
      status: "queued",
      recipient: input.recipient,
      templateKey: input.templateKey ?? input.notificationType,
      payload: input.payload ?? {},
    })
    .returning({ id: vcNotificationsLogTable.id });
  const id = row!.id;
  await enqueueDispatchJob(id);
  return id;
}

/**
 * Insert a notification row only if no row of the same
 * `(appointmentId, notificationType, channel)` already exists. Used by
 * the reminder cron so re-running the same tick window is a no-op.
 *
 * The dedup is implemented as a single atomic
 *   INSERT ... ON CONFLICT (appointment_id, notification_type, channel)
 *   DO NOTHING
 * against the partial unique index
 * `vc_notifications_log_appt_type_channel_uq` (created at
 * bootstrap). This is race-safe across multiple concurrent
 * scheduler workers — a read-then-insert check would not be.
 *
 * Returns the inserted id, or `null` when a duplicate was already
 * present.
 */
export async function enqueueIfNotSent(input: EnqueueVcNotificationInput): Promise<number | null> {
  const r = await db.execute(sql`
    INSERT INTO vc_notifications_log
      (org_id, branch_id, appointment_id, patient_id,
       notification_type, channel, status, recipient,
       template_key, payload)
    VALUES
      (${input.orgId}, ${input.branchId ?? null},
       ${input.appointmentId}, ${input.patientId},
       ${input.notificationType}, ${input.channel},
       'queued', ${input.recipient},
       ${input.templateKey ?? input.notificationType},
       ${JSON.stringify(input.payload ?? {})}::jsonb)
    ON CONFLICT ON CONSTRAINT vc_notifications_log_appt_type_channel_uq
      DO NOTHING
    RETURNING id
  `);
  const rows = (r as unknown as { rows: Array<{ id: number }> }).rows;
  if (rows.length === 0) return null;
  const id = rows[0]!.id;
  await enqueueDispatchJob(id);
  return id;
}

/**
 * Stable list of types the reminder scheduler is responsible for, with
 * their lead-time anchors. Exported so the scheduler and tests share
 * the same source of truth.
 */
export const VC_REMINDER_RULES: ReadonlyArray<{
  type: VcNotificationType;
  /** Minutes before `scheduled_at`. */
  leadMinutes: number;
  /** Channels this rule fans out to. Mirrors Task #957 §3 spec:
   *   24h before → SMS + WhatsApp
   *   1h  before → WhatsApp
   *   15m before → WhatsApp                                            */
  channels: ReadonlyArray<VcNotificationChannel>;
}> = [
  { type: "vc_reminder_24h", leadMinutes: 24 * 60, channels: ["sms", "whatsapp"] },
  { type: "vc_reminder_1h", leadMinutes: 60, channels: ["whatsapp"] },
  { type: "vc_ready_15min", leadMinutes: 15, channels: ["whatsapp"] },
];
