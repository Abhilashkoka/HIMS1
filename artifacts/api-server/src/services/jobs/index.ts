/**
 * Job-handler registry (Phase 2 batch 2b).
 *
 * `initJobHandlers()` is called once at server boot (after telemetry / cache
 * are ready) and registers every background-job handler with the queue
 * adapter. Type-safe `enqueueXxx()` helpers below are the only thing
 * application code should import — they hide the queue adapter and the job
 * name string from callers.
 */

import { getQueueAdapter, JOB_NAMES, type JobOptions } from "../../lib/queue";
import { sendMail, type MailMessage } from "../email";
import { runLabReportPdfJob, type LabReportPdfJobPayload } from "./labReportPdfJob";
import {
  runWebhookExportDeliveriesJob,
  type WebhookExportDeliveriesJobPayload,
} from "./webhookExportDeliveriesJob";
import { runHiDeliveryJob, type DeliverHiPayload } from "../abdm/deliver";
import {
  dispatchNotificationById,
} from "../vc/booking-notifications-dispatcher";
import { enqueueIfNotSent } from "../vc/notifications";
import { dispatchPhysioNotificationById } from "../physio/notifications-dispatcher";
import { db, vcAppointmentsTable, patientsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

export interface VcNotificationDispatchPayload {
  logId: number;
}
export interface VcReminder15MinPayload {
  appointmentId: number;
}
export interface PhysioNotificationDispatchPayload {
  logId: number;
}

let initialised = false;

export function initJobHandlers(): void {
  if (initialised) return;
  initialised = true;
  const q = getQueueAdapter();

  q.registerHandler<MailMessage>(
    JOB_NAMES.EMAIL_SEND,
    async (payload) => {
      const sent = await sendMail(payload);
      if (!sent) {
        // sendMail returns false when SMTP is not configured. Treat that as
        // a successful no-op so we don't endlessly retry on misconfigured
        // deployments — the underlying configuration check already logs.
        return { skipped: true };
      }
      return { delivered: true };
    },
    /* concurrency */ 4
  );

  q.registerHandler<LabReportPdfJobPayload>(
    JOB_NAMES.PDF_LAB_REPORT,
    runLabReportPdfJob,
    /* concurrency */ 2
  );

  q.registerHandler<DeliverHiPayload>(
    JOB_NAMES.ABDM_DELIVER_HI,
    runHiDeliveryJob,
    /* concurrency */ 2
  );

  // Task #796 — render a heavy webhook deliveries CSV export to App
  // Storage and email the requesting admin a signed download link.
  q.registerHandler<WebhookExportDeliveriesJobPayload>(
    JOB_NAMES.WEBHOOK_EXPORT_DELIVERIES,
    runWebhookExportDeliveriesJob,
    /* concurrency */ 2
  );

  // Task #979 — drain a single vc_notifications_log row.
  q.registerHandler<VcNotificationDispatchPayload>(
    JOB_NAMES.VC_NOTIFICATION_DISPATCH,
    async ({ logId }) => {
      const r = await dispatchNotificationById(logId);
      if (r.sent) return { sent: true };
      if (r.reason === "not_queued") return { skipped: true, status: r.status };
      // Reset the row back to `queued` so the queue's automatic retry
      // (with backoff) picks it up again. dispatchOne already wrote
      // the latest error_message + failed_at for the coordinator's
      // visibility log. After the queue exhausts its retries the row
      // stays in its last `failed` state.
      const { db } = await import("@workspace/db");
      const { sql } = await import("drizzle-orm");
      await db.execute(sql`
        UPDATE vc_notifications_log
           SET status = 'queued', updated_at = NOW()
         WHERE id = ${logId} AND status = 'failed'
      `);
      throw new Error(`vc dispatch failed (logId=${logId}): ${r.error}`);
    },
    /* concurrency */ 4
  );

  // Task #979 — delayed 15-minute reminder. At fire time, look up the
  // appointment + patient contact, insert vc_ready_15min log rows for
  // SMS + email (idempotent via the partial unique index), and the
  // dispatch job chain handles the actual send.
  q.registerHandler<VcReminder15MinPayload>(
    JOB_NAMES.VC_REMINDER_15MIN,
    async ({ appointmentId }) => {
      const [appt] = await db
        .select({
          id: vcAppointmentsTable.id,
          orgId: vcAppointmentsTable.orgId,
          branchId: vcAppointmentsTable.branchId,
          patientId: vcAppointmentsTable.patientId,
          status: vcAppointmentsTable.status,
          scheduledAt: vcAppointmentsTable.scheduledAt,
        })
        .from(vcAppointmentsTable)
        .where(eq(vcAppointmentsTable.id, appointmentId))
        .limit(1);
      if (!appt) return { skipped: "appointment_missing" };
      if (appt.status !== "scheduled") {
        return { skipped: `status=${appt.status}` };
      }
      const [pat] = await db
        .select({ email: patientsTable.email, phone: patientsTable.phone })
        .from(patientsTable)
        .where(eq(patientsTable.id, appt.patientId))
        .limit(1);
      const payload = {
        appointmentId: appt.id,
        scheduledAt: appt.scheduledAt.toISOString(),
        leadMinutes: 15,
      };
      let inserted = 0;
      if (pat?.phone) {
        const id = await enqueueIfNotSent({
          orgId: appt.orgId,
          branchId: appt.branchId ?? null,
          appointmentId: appt.id,
          patientId: appt.patientId,
          notificationType: "vc_ready_15min",
          channel: "sms",
          recipient: pat.phone,
          payload,
        });
        if (id != null) inserted += 1;
      }
      if (pat?.email) {
        const id = await enqueueIfNotSent({
          orgId: appt.orgId,
          branchId: appt.branchId ?? null,
          appointmentId: appt.id,
          patientId: appt.patientId,
          notificationType: "vc_ready_15min",
          channel: "email",
          recipient: pat.email,
          payload,
        });
        if (id != null) inserted += 1;
      }
      return { inserted };
    },
    /* concurrency */ 2
  );

  // Task #1080 — drain a single physio_notifications_log row.
  // The dispatcher writes the terminal status (`sent` / `failed` with
  // error_message + failed_at) directly on the row. We deliberately do
  // NOT reset failed rows back to `queued` and re-throw for queue
  // retry — that pattern is unsafe because, if all queue attempts
  // are exhausted between resets, the row can be left perpetually
  // `queued` instead of reflecting the real terminal failure. Admins
  // can re-attempt a failed row via the manual "Run dispatch" action
  // or by calling `dispatchPhysioNotificationById` directly after
  // re-queueing it; that keeps the row's `status` column the single
  // authoritative record of delivery outcome.
  q.registerHandler<PhysioNotificationDispatchPayload>(
    JOB_NAMES.PHYSIO_NOTIFICATION_DISPATCH,
    async ({ logId }) => {
      const r = await dispatchPhysioNotificationById(logId);
      if (r.sent) return { sent: true };
      if (r.reason === "not_queued") return { skipped: true, status: r.status };
      return { sent: false, error: r.error };
    },
    /* concurrency */ 4
  );

  console.log(
    `[Jobs] Handlers registered: ${q.listQueues().join(", ")} (backend=${q.kind})`
  );
}

/* ------------------------------------------------------------------ */
/* Typed enqueue helpers                                              */
/* ------------------------------------------------------------------ */

export async function enqueueEmail(
  msg: MailMessage,
  opts?: JobOptions
): Promise<string> {
  return getQueueAdapter().enqueue(JOB_NAMES.EMAIL_SEND, msg, opts);
}

export async function enqueueLabReportPdf(
  payload: LabReportPdfJobPayload,
  opts?: JobOptions
): Promise<string> {
  return getQueueAdapter().enqueue(JOB_NAMES.PDF_LAB_REPORT, payload, opts);
}

export async function enqueueAbdmHiDelivery(
  payload: DeliverHiPayload,
  opts?: JobOptions
): Promise<string> {
  return getQueueAdapter().enqueue(JOB_NAMES.ABDM_DELIVER_HI, payload, opts);
}

export async function enqueueWebhookExportDeliveries(
  payload: WebhookExportDeliveriesJobPayload,
  opts?: JobOptions
): Promise<string> {
  return getQueueAdapter().enqueue(
    JOB_NAMES.WEBHOOK_EXPORT_DELIVERIES,
    payload,
    opts,
  );
}

export async function enqueueVcNotificationDispatch(
  payload: VcNotificationDispatchPayload,
  opts?: JobOptions
): Promise<string> {
  return getQueueAdapter().enqueue(
    JOB_NAMES.VC_NOTIFICATION_DISPATCH,
    payload,
    opts,
  );
}

export async function enqueueVcReminder15Min(
  payload: VcReminder15MinPayload,
  opts?: JobOptions
): Promise<string> {
  return getQueueAdapter().enqueue(JOB_NAMES.VC_REMINDER_15MIN, payload, opts);
}

export async function enqueuePhysioNotificationDispatch(
  payload: PhysioNotificationDispatchPayload,
  opts?: JobOptions
): Promise<string> {
  return getQueueAdapter().enqueue(
    JOB_NAMES.PHYSIO_NOTIFICATION_DISPATCH,
    payload,
    opts,
  );
}
