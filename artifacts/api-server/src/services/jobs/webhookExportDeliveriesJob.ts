/**
 * Background job: render a webhook subscription's filtered delivery feed
 * to CSV, upload it to App Storage with a 7-day TTL, and email the
 * requesting admin a signed one-click download link (Task #796).
 *
 * The synchronous streaming endpoint
 * (`GET /public-api/webhooks/:id/deliveries.csv`) stays for small / fast
 * exports. Very large or slow tenants opt into this path instead so the
 * heavy work happens out-of-band and the HTTP request can't time out at
 * the proxy / load balancer mid-stream.
 *
 * The payload carries only the job id — every piece of data (org,
 * subscription, filters, requesting admin) is re-read from
 * `webhook_export_jobs` when the worker runs. This keeps the queue
 * payload small and tolerant of replay (BullMQ retries): the
 * `markExportJobRunning` guard makes the worker a no-op for any job not
 * still in `queued` state, so a redelivered message never re-uploads.
 */

import {
  WEBHOOK_DELIVERY_CSV_HEADER,
  webhookDeliveryCsvLine,
  streamDeliveriesForSubscription,
} from "../public-api/webhooks";
import {
  getExportJobUnscoped,
  markExportJobRunning,
  markExportJobReady,
  markExportJobFailed,
  type WebhookExportFilters,
} from "../public-api/webhook-export-jobs";
import {
  uploadWebhookExport,
  isWebhookExportStorageConfigured,
} from "../webhook-export-storage";
import { enqueueEmail } from "./index";
import { logger } from "../../lib/logger";

export interface WebhookExportDeliveriesJobPayload {
  jobId: number;
}

export interface WebhookExportDeliveriesJobResult {
  status: "ready" | "failed" | "skipped";
  rowCount?: number;
  reason?: string;
}

/**
 * Yield the CSV body one chunk at a time (UTF-8 BOM + header first, then
 * one chunk per delivery batch) so the upload can stream straight to App
 * Storage without ever holding the whole file in memory. `counter.rows`
 * is incremented as batches flow through and reflects the final row count
 * once the generator is exhausted.
 */
async function* csvChunks(
  orgId: number,
  subscriptionId: number,
  filters: WebhookExportFilters,
  counter: { rows: number },
): AsyncGenerator<string> {
  yield "\uFEFF" + WEBHOOK_DELIVERY_CSV_HEADER + "\n";
  for await (const batch of streamDeliveriesForSubscription(orgId, subscriptionId, {
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.eventType ? { eventType: filters.eventType } : {}),
    ...(filters.since ? { since: filters.since } : {}),
    ...(filters.until ? { until: filters.until } : {}),
    ...(filters.dateField ? { dateField: filters.dateField } : {}),
  })) {
    if (batch.length === 0) continue;
    counter.rows += batch.length;
    yield batch.map((row) => webhookDeliveryCsvLine(row)).join("\n") + "\n";
  }
}

export async function runWebhookExportDeliveriesJob(
  payload: WebhookExportDeliveriesJobPayload,
): Promise<WebhookExportDeliveriesJobResult> {
  const job = await getExportJobUnscoped(payload.jobId);
  if (!job) return { status: "skipped", reason: "job_missing" };

  // Idempotency guard: only a still-queued job is claimed. A replayed
  // queue message (or a duplicate enqueue) finds the row already running
  // / ready / failed and no-ops.
  const claimed = await markExportJobRunning(job.id);
  if (!claimed) {
    return { status: "skipped", reason: `not_queued(${job.status})` };
  }

  try {
    if (!isWebhookExportStorageConfigured()) {
      await markExportJobFailed(
        job.id,
        "App Storage is not configured; cannot persist the export file.",
      );
      return { status: "failed", reason: "storage_unconfigured" };
    }

    const counter = { rows: 0 };
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `webhook-${job.subscriptionId}-deliveries-${stamp}-job${job.id}.csv`;
    const uploaded = await uploadWebhookExport(
      filename,
      csvChunks(job.orgId, job.subscriptionId, job.filters, counter),
    );
    if (!uploaded) {
      await markExportJobFailed(
        job.id,
        "App Storage upload returned no result; export not saved.",
      );
      return { status: "failed", reason: "upload_failed" };
    }
    const rowCount = counter.rows;

    await markExportJobReady({
      jobId: job.id,
      rowCount,
      byteSize: uploaded.byteSize,
      objectKey: uploaded.key,
      downloadUrl: uploaded.url,
      expiresAt: uploaded.expiresAt,
    });

    // Email the requesting admin a one-click download link. Best-effort:
    // a missing recipient or unconfigured SMTP doesn't fail the job — the
    // file is already saved and visible in the "Recent exports" panel.
    if (job.requestedByEmail) {
      try {
        await enqueueEmail({
          to: job.requestedByEmail,
          subject: `Your webhook deliveries export is ready (${rowCount.toLocaleString()} rows)`,
          text: buildEmailText(rowCount, uploaded.url, uploaded.expiresAt),
          html: buildEmailHtml(rowCount, uploaded.url, uploaded.expiresAt),
        });
      } catch (e) {
        logger.warn(
          { err: e, jobId: job.id },
          "[Job webhooks:export-deliveries] Failed to enqueue ready email",
        );
      }
    }

    return { status: "ready", rowCount };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await markExportJobFailed(job.id, msg);
    logger.error(
      { err: e, jobId: job.id },
      "[Job webhooks:export-deliveries] Export failed",
    );
    return { status: "failed", reason: msg };
  }
}

function fmtExpiry(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} `
    + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

function buildEmailText(rowCount: number, url: string, expiresAt: string): string {
  return [
    `Your webhook deliveries CSV export is ready.`,
    ``,
    `Rows: ${rowCount.toLocaleString()}`,
    `Download (link expires ${fmtExpiry(expiresAt)}):`,
    url,
    ``,
    `This link is private — anyone with it can download the file until it expires.`,
  ].join("\n");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildEmailHtml(rowCount: number, url: string, expiresAt: string): string {
  return [
    `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:14px;color:#0f172a">`,
    `<p>Your webhook deliveries CSV export is ready.</p>`,
    `<p style="margin:8px 0"><strong>${rowCount.toLocaleString()}</strong> rows.</p>`,
    `<p style="margin:16px 0"><a href="${escapeHtml(url)}" `,
    `style="display:inline-block;background:#2563EB;color:#fff;padding:10px 16px;`,
    `border-radius:6px;text-decoration:none">Download CSV &darr;</a></p>`,
    `<p style="font-size:12px;color:#64748b">Link expires ${escapeHtml(fmtExpiry(expiresAt))}. `,
    `Anyone with the link can download the file until then.</p>`,
    `</div>`,
  ].join("");
}
