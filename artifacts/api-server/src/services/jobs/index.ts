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
import { runHiDeliveryJob, type DeliverHiPayload } from "../abdm/deliver";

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
