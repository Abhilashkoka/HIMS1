/**
 * Service layer for background webhook delivery CSV export jobs
 * (Task #796).
 *
 * Heavy `deliveries.csv` exports for very large / slow tenants are
 * promoted to the background job runner instead of streaming over a
 * single HTTP request that can time out at the proxy. This module owns
 * the `webhook_export_jobs` table lifecycle:
 *
 *   queued  -> running -> ready   (CSV uploaded, admin emailed)
 *                      -> failed  (render / upload error)
 *           ... ready  -> expired (signed URL / object TTL elapsed)
 *
 * RBAC / branch scoping is enforced by the route layer (it verifies the
 * subscription is in scope via `getSubscription` before creating or
 * listing jobs). Listing additionally filters by the requesting admin's
 * user id so the "Recent exports" panel only surfaces that admin's own
 * jobs.
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { bootstrapWebhooks } from "./webhooks";
import { deleteWebhookExport } from "../webhook-export-storage";
import { logger } from "../../lib/logger";

export type WebhookExportJobStatus =
  | "queued"
  | "running"
  | "ready"
  | "failed"
  | "expired";

/** Filters captured at job-creation time and replayed inside the worker. */
export interface WebhookExportFilters {
  status?: string;
  eventType?: string;
  since?: string;
  until?: string;
  dateField?: string;
}

export interface WebhookExportJob {
  id: number;
  orgId: number;
  branchId: number | null;
  subscriptionId: number;
  requestedByUserId: number | null;
  requestedByEmail: string | null;
  filters: WebhookExportFilters;
  status: WebhookExportJobStatus;
  rowCount: number | null;
  byteSize: number | null;
  objectKey: string | null;
  downloadUrl: string | null;
  expiresAt: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

type JobDbRow = {
  id: number | string;
  org_id: number | string;
  branch_id: number | string | null;
  subscription_id: number | string;
  requested_by_user_id: number | string | null;
  requested_by_email: string | null;
  filters: WebhookExportFilters | string | null;
  status: string;
  row_count: number | string | null;
  byte_size: number | string | null;
  object_key: string | null;
  download_url: string | null;
  expires_at: string | Date | null;
  error: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  started_at: string | Date | null;
  completed_at: string | Date | null;
};

function toIso(v: string | Date | null): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function numOrNull(v: number | string | null): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mapRow(row: JobDbRow): WebhookExportJob {
  let filters: WebhookExportFilters = {};
  if (row.filters != null) {
    filters =
      typeof row.filters === "string"
        ? (JSON.parse(row.filters) as WebhookExportFilters)
        : row.filters;
  }
  return {
    id: Number(row.id),
    orgId: Number(row.org_id),
    branchId: numOrNull(row.branch_id),
    subscriptionId: Number(row.subscription_id),
    requestedByUserId: numOrNull(row.requested_by_user_id),
    requestedByEmail: row.requested_by_email ?? null,
    filters,
    status: row.status as WebhookExportJobStatus,
    rowCount: numOrNull(row.row_count),
    byteSize: numOrNull(row.byte_size),
    objectKey: row.object_key ?? null,
    downloadUrl: row.download_url ?? null,
    expiresAt: toIso(row.expires_at),
    error: row.error ?? null,
    createdAt: toIso(row.created_at)!,
    updatedAt: toIso(row.updated_at)!,
    startedAt: toIso(row.started_at),
    completedAt: toIso(row.completed_at),
  };
}

/** Drop undefined / empty-string filter fields so the stored JSON is tidy. */
function normaliseFilters(f: WebhookExportFilters): WebhookExportFilters {
  const out: WebhookExportFilters = {};
  if (f.status) out.status = f.status;
  if (f.eventType) out.eventType = f.eventType;
  if (f.since) out.since = f.since;
  if (f.until) out.until = f.until;
  if (f.dateField) out.dateField = f.dateField;
  return out;
}

/**
 * Insert a new queued export job and return it. The caller MUST have
 * already verified the subscription is in the requesting admin's scope.
 */
export async function createExportJob(opts: {
  orgId: number;
  branchId: number | null;
  subscriptionId: number;
  requestedByUserId: number | null;
  requestedByEmail: string | null;
  filters: WebhookExportFilters;
}): Promise<WebhookExportJob> {
  await bootstrapWebhooks();
  const filters = normaliseFilters(opts.filters);
  const r = (await db.execute(sql`
    INSERT INTO webhook_export_jobs
      (org_id, branch_id, subscription_id, requested_by_user_id,
       requested_by_email, filters, status)
    VALUES
      (${opts.orgId}, ${opts.branchId}, ${opts.subscriptionId},
       ${opts.requestedByUserId}, ${opts.requestedByEmail},
       ${JSON.stringify(filters)}::jsonb, 'queued')
    RETURNING *
  `)) as unknown as { rows: JobDbRow[] };
  return mapRow(r.rows[0]!);
}

/**
 * Load one job by id, scoped to its org (and optionally subscription).
 * Returns `null` when the job doesn't exist or is out of org scope.
 */
export async function getExportJob(
  orgId: number,
  jobId: number,
  subscriptionId?: number,
): Promise<WebhookExportJob | null> {
  await bootstrapWebhooks();
  if (!Number.isInteger(jobId) || jobId <= 0) return null;
  const subClause = subscriptionId != null
    ? sql`AND subscription_id = ${subscriptionId}`
    : sql``;
  const r = (await db.execute(sql`
    SELECT * FROM webhook_export_jobs
    WHERE id = ${jobId} AND org_id = ${orgId} ${subClause}
    LIMIT 1
  `)) as unknown as { rows: JobDbRow[] };
  return r.rows[0] ? mapRow(r.rows[0]) : null;
}

/** Load a job by id with no scoping — for the worker, which trusts its payload. */
export async function getExportJobUnscoped(
  jobId: number,
): Promise<WebhookExportJob | null> {
  await bootstrapWebhooks();
  const r = (await db.execute(sql`
    SELECT * FROM webhook_export_jobs WHERE id = ${jobId} LIMIT 1
  `)) as unknown as { rows: JobDbRow[] };
  return r.rows[0] ? mapRow(r.rows[0]) : null;
}

/**
 * List the most recent export jobs for one subscription requested by one
 * admin, newest first. Lazily flips `ready` rows whose signed URL has
 * elapsed to `expired` so the panel never offers a dead link.
 */
export async function listExportJobsForSubscription(opts: {
  orgId: number;
  subscriptionId: number;
  requestedByUserId: number | null;
  limit?: number;
}): Promise<WebhookExportJob[]> {
  await bootstrapWebhooks();
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50);
  // Expire stale ready rows up-front so the listing is accurate.
  await db.execute(sql`
    UPDATE webhook_export_jobs
       SET status = 'expired', updated_at = NOW()
     WHERE subscription_id = ${opts.subscriptionId}
       AND org_id = ${opts.orgId}
       AND status = 'ready'
       AND expires_at IS NOT NULL
       AND expires_at < NOW()
  `);
  const userClause = opts.requestedByUserId != null
    ? sql`AND requested_by_user_id = ${opts.requestedByUserId}`
    : sql`AND requested_by_user_id IS NULL`;
  const r = (await db.execute(sql`
    SELECT * FROM webhook_export_jobs
    WHERE subscription_id = ${opts.subscriptionId}
      AND org_id = ${opts.orgId}
      ${userClause}
    ORDER BY id DESC
    LIMIT ${limit}
  `)) as unknown as { rows: JobDbRow[] };
  return r.rows.map(mapRow);
}

/** Transition a queued job to running; returns false if it wasn't queued. */
export async function markExportJobRunning(jobId: number): Promise<boolean> {
  await bootstrapWebhooks();
  const r = (await db.execute(sql`
    UPDATE webhook_export_jobs
       SET status = 'running', started_at = NOW(), updated_at = NOW()
     WHERE id = ${jobId} AND status = 'queued'
    RETURNING id
  `)) as unknown as { rows: Array<{ id: number | string }> };
  return r.rows.length > 0;
}

/** Mark a job ready with its uploaded object + signed URL + row count. */
export async function markExportJobReady(opts: {
  jobId: number;
  rowCount: number;
  byteSize: number;
  objectKey: string;
  downloadUrl: string;
  expiresAt: string;
}): Promise<void> {
  await bootstrapWebhooks();
  await db.execute(sql`
    UPDATE webhook_export_jobs
       SET status = 'ready',
           row_count = ${opts.rowCount},
           byte_size = ${opts.byteSize},
           object_key = ${opts.objectKey},
           download_url = ${opts.downloadUrl},
           expires_at = ${opts.expiresAt}::timestamptz,
           error = NULL,
           completed_at = NOW(),
           updated_at = NOW()
     WHERE id = ${opts.jobId}
  `);
}

/** Mark a job failed with a short error reason. */
export async function markExportJobFailed(
  jobId: number,
  error: string,
): Promise<void> {
  await bootstrapWebhooks();
  await db.execute(sql`
    UPDATE webhook_export_jobs
       SET status = 'failed',
           error = ${error.slice(0, 500)},
           completed_at = NOW(),
           updated_at = NOW()
     WHERE id = ${jobId}
  `);
}

/** Persist a freshly re-signed download URL + expiry for a ready job. */
export async function updateExportJobDownloadUrl(opts: {
  jobId: number;
  downloadUrl: string;
  expiresAt: string;
}): Promise<void> {
  await bootstrapWebhooks();
  await db.execute(sql`
    UPDATE webhook_export_jobs
       SET download_url = ${opts.downloadUrl},
           expires_at = ${opts.expiresAt}::timestamptz,
           status = 'ready',
           updated_at = NOW()
     WHERE id = ${opts.jobId}
  `);
}

/**
 * Enforce the export retention window by deleting the App Storage object
 * for every job whose TTL has elapsed, then flipping the row to `expired`
 * and clearing its object pointer + signed URL. The lazy expiry in
 * `listExportJobsForSubscription` only flips the DB status when an admin
 * happens to open the panel and never deletes the underlying file — so on
 * its own it would leave expired CSVs sitting in the bucket forever. This
 * purger closes that gap on a schedule and is the actual enforcement of
 * the ~7-day storage TTL.
 *
 * `deleteObject` is injected (the storage helper's `deleteWebhookExport`)
 * to keep this module free of a storage import cycle. Rows are processed
 * in bounded batches so one tick can't run unboundedly.
 */
export async function purgeExpiredExportObjects(
  deleteObject: (objectKey: string) => Promise<boolean>,
  limit = 500,
): Promise<{ deleted: number; scanned: number }> {
  await bootstrapWebhooks();
  const r = (await db.execute(sql`
    SELECT id, object_key FROM webhook_export_jobs
     WHERE object_key IS NOT NULL
       AND expires_at IS NOT NULL
       AND expires_at < NOW()
     ORDER BY id ASC
     LIMIT ${Math.min(Math.max(limit, 1), 2000)}
  `)) as unknown as { rows: Array<{ id: number | string; object_key: string }> };

  let deleted = 0;
  for (const row of r.rows) {
    const ok = await deleteObject(row.object_key);
    if (!ok) continue;
    await db.execute(sql`
      UPDATE webhook_export_jobs
         SET status = 'expired',
             object_key = NULL,
             download_url = NULL,
             updated_at = NOW()
       WHERE id = ${Number(row.id)}
    `);
    deleted++;
  }
  return { deleted, scanned: r.rows.length };
}

function readExportPurgeIntervalMs(): number {
  const raw = process.env["WEBHOOK_EXPORT_PURGE_INTERVAL_MS"];
  if (raw == null || raw === "") return 3_600_000; // hourly by default
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 3_600_000;
}

let exportPurgeTimer: NodeJS.Timeout | null = null;

/**
 * Arm the periodic export-retention purger. Each tick deletes the App
 * Storage object for every job past its TTL and flips the row to
 * `expired`. Runs hourly by default; override via
 * `WEBHOOK_EXPORT_PURGE_INTERVAL_MS`, or set it to `0` to disarm on this
 * replica. No-op if already running. The timer is unref'd so it never
 * blocks shutdown.
 */
export function startWebhookExportPurger(intervalMs?: number): void {
  if (exportPurgeTimer) return;
  const iv = intervalMs ?? readExportPurgeIntervalMs();
  if (iv <= 0) {
    console.log(
      "[Webhooks] export-retention purger disarmed (WEBHOOK_EXPORT_PURGE_INTERVAL_MS=0)",
    );
    return;
  }
  exportPurgeTimer = setInterval(() => {
    void purgeExpiredExportObjects(deleteWebhookExport)
      .then((res) => {
        if (res.deleted > 0) {
          console.log(
            `[Webhooks] export-retention purge deleted ${res.deleted} expired export object(s)`,
          );
        }
      })
      .catch((e) =>
        logger.error({ err: e }, "[Webhooks] export-retention purge error"),
      );
  }, iv);
  if (typeof exportPurgeTimer.unref === "function") exportPurgeTimer.unref();
  console.log(`[Webhooks] export-retention purger armed (every ${iv}ms)`);
}

export function stopWebhookExportPurger(): void {
  if (exportPurgeTimer) {
    clearInterval(exportPurgeTimer);
    exportPurgeTimer = null;
  }
}
