import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import emitter from "../realtime/realtimeEmitter";

export const ADMIN_ALERTS_CHANNEL = "admin_alerts";

/**
 * Lightweight in-app alert center for org/super admins.
 *
 * Alerts are keyed by a stable `code` so a recurring producer can call
 * `upsertAdminAlert` repeatedly without creating duplicate rows. When the
 * underlying condition clears, callers should call `resolveAdminAlert` so
 * the alert disappears from the notification list.
 *
 * Storage is intentionally simple — a single table created on first use so
 * this service can be dropped in without a separate Drizzle migration.
 */

let tableReady: Promise<void> | null = null;

function ensureTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS admin_alerts (
          code            TEXT PRIMARY KEY,
          title           TEXT NOT NULL,
          severity        TEXT NOT NULL DEFAULT 'warning',
          payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
          status          TEXT NOT NULL DEFAULT 'active',
          first_raised_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          resolved_at     TIMESTAMPTZ
        )
      `);
      // Lazy migration: add nullable org_id so org-scoped alerts (e.g. AP
      // invoice override) can be filtered to their tenant by read paths.
      // NULL means "global" (legacy alerts produced before multi-tenant
      // tagging existed continue to surface to all admins).
      await db.execute(sql`
        ALTER TABLE admin_alerts ADD COLUMN IF NOT EXISTS org_id INTEGER
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS admin_alerts_status_idx
          ON admin_alerts(status)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS admin_alerts_org_idx
          ON admin_alerts(org_id)
      `);
    })().catch(err => {
      tableReady = null;
      throw err;
    });
  }
  return tableReady;
}

export interface AdminAlertInput {
  code: string;
  title: string;
  severity?: "info" | "warning" | "critical";
  payload?: Record<string, unknown>;
  /**
   * Tenant scope for the alert. Pass the caller's `orgId` when the alert
   * carries org-scoped data (supplier names, invoice details, etc.) so read
   * paths can filter it to that tenant. Omit (NULL) only for genuinely
   * cross-tenant infra alerts.
   */
  orgId?: number | null;
}

export async function upsertAdminAlert(input: AdminAlertInput): Promise<void> {
  await ensureTable();
  const severity = input.severity ?? "warning";
  const payload = JSON.stringify(input.payload ?? {});
  const orgId = input.orgId ?? null;
  await db.execute(sql`
    INSERT INTO admin_alerts (code, title, severity, payload, status, org_id, first_raised_at, last_seen_at, resolved_at)
    VALUES (${input.code}, ${input.title}, ${severity}, ${payload}::jsonb, 'active', ${orgId}, NOW(), NOW(), NULL)
    ON CONFLICT (code) DO UPDATE SET
      title           = EXCLUDED.title,
      severity        = EXCLUDED.severity,
      payload         = EXCLUDED.payload,
      org_id          = EXCLUDED.org_id,
      status          = 'active',
      last_seen_at    = NOW(),
      resolved_at     = NULL,
      first_raised_at = CASE
        WHEN admin_alerts.status = 'active' THEN admin_alerts.first_raised_at
        ELSE NOW()
      END
  `);
  emitter.emitChange(ADMIN_ALERTS_CHANNEL, {
    action: "upsert",
    code: input.code,
    severity,
    orgId,
  });
}

/**
 * Resolve an active alert by code.
 *
 * Returns `true` when an active row was flipped to resolved, `false`
 * when no matching active row existed (idempotent no-op). Callers that
 * need to count "real" resolutions for metrics/logging can switch on the
 * return value; legacy callers that ignore it remain correct.
 */
export async function resolveAdminAlert(code: string): Promise<boolean> {
  await ensureTable();
  const r = await db.execute(sql`
    UPDATE admin_alerts
       SET status = 'resolved', resolved_at = NOW()
     WHERE code = ${code} AND status = 'active'
  `);
  const resolved = (r.rowCount ?? 0) > 0;
  if (resolved) {
    emitter.emitChange(ADMIN_ALERTS_CHANNEL, {
      action: "resolve",
      code,
    });
  }
  return resolved;
}

export interface AdminAlertRow {
  code: string;
  title: string;
  severity: string;
  payload: Record<string, unknown>;
  status: string;
  orgId: number | null;
  firstRaisedAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
}

/**
 * List active admin alerts.
 *
 * Scoping rules (fail-closed for request paths):
 * - `listActiveAdminAlerts()` — no `opts` at all: returns EVERY active alert
 *   regardless of tenant. Reserved for background tasks that have no request
 *   context (e.g. the email digest scheduler).
 * - `listActiveAdminAlerts({ orgId: number })` — returns alerts whose
 *   `org_id IS NULL` (genuinely cross-tenant infra alerts) OR whose
 *   `org_id` matches the caller's tenant.
 * - `listActiveAdminAlerts({ orgId: null })` — returns ONLY untagged
 *   (`org_id IS NULL`) alerts. Use this when a request reaches the inbox
 *   without an org context (legacy tokens) so org-scoped finance/HR data
 *   never leaks to a caller whose tenant cannot be determined.
 */
export async function listActiveAdminAlerts(opts?: {
  orgId: number | null;
}): Promise<AdminAlertRow[]> {
  await ensureTable();
  const r = opts === undefined
    ? await db.execute(sql`
        SELECT code, title, severity, payload, status, org_id,
               first_raised_at, last_seen_at, resolved_at
          FROM admin_alerts
         WHERE status = 'active'
         ORDER BY first_raised_at DESC
      `)
    : opts.orgId === null
      ? await db.execute(sql`
          SELECT code, title, severity, payload, status, org_id,
                 first_raised_at, last_seen_at, resolved_at
            FROM admin_alerts
           WHERE status = 'active' AND org_id IS NULL
           ORDER BY first_raised_at DESC
        `)
      : await db.execute(sql`
          SELECT code, title, severity, payload, status, org_id,
                 first_raised_at, last_seen_at, resolved_at
            FROM admin_alerts
           WHERE status = 'active' AND (org_id IS NULL OR org_id = ${opts.orgId})
           ORDER BY first_raised_at DESC
        `);
  return r.rows.map(row => {
    const x = row as Record<string, unknown>;
    return {
      code: String(x.code),
      title: String(x.title),
      severity: String(x.severity),
      payload: (x.payload as Record<string, unknown>) ?? {},
      status: String(x.status),
      orgId: x.org_id == null ? null : Number(x.org_id),
      firstRaisedAt: new Date(x.first_raised_at as string | Date).toISOString(),
      lastSeenAt: new Date(x.last_seen_at as string | Date).toISOString(),
      resolvedAt: x.resolved_at ? new Date(x.resolved_at as string | Date).toISOString() : null,
    };
  });
}
