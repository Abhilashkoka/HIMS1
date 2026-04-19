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
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS admin_alerts_status_idx
          ON admin_alerts(status)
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
}

export async function upsertAdminAlert(input: AdminAlertInput): Promise<void> {
  await ensureTable();
  const severity = input.severity ?? "warning";
  const payload = JSON.stringify(input.payload ?? {});
  await db.execute(sql`
    INSERT INTO admin_alerts (code, title, severity, payload, status, first_raised_at, last_seen_at, resolved_at)
    VALUES (${input.code}, ${input.title}, ${severity}, ${payload}::jsonb, 'active', NOW(), NOW(), NULL)
    ON CONFLICT (code) DO UPDATE SET
      title           = EXCLUDED.title,
      severity        = EXCLUDED.severity,
      payload         = EXCLUDED.payload,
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
  });
}

export async function resolveAdminAlert(code: string): Promise<void> {
  await ensureTable();
  const r = await db.execute(sql`
    UPDATE admin_alerts
       SET status = 'resolved', resolved_at = NOW()
     WHERE code = ${code} AND status = 'active'
  `);
  if ((r.rowCount ?? 0) > 0) {
    emitter.emitChange(ADMIN_ALERTS_CHANNEL, {
      action: "resolve",
      code,
    });
  }
}

export interface AdminAlertRow {
  code: string;
  title: string;
  severity: string;
  payload: Record<string, unknown>;
  status: string;
  firstRaisedAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
}

export async function listActiveAdminAlerts(): Promise<AdminAlertRow[]> {
  await ensureTable();
  const r = await db.execute(sql`
    SELECT code, title, severity, payload, status,
           first_raised_at, last_seen_at, resolved_at
      FROM admin_alerts
     WHERE status = 'active'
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
      firstRaisedAt: new Date(x.first_raised_at as string | Date).toISOString(),
      lastSeenAt: new Date(x.last_seen_at as string | Date).toISOString(),
      resolvedAt: x.resolved_at ? new Date(x.resolved_at as string | Date).toISOString() : null,
    };
  });
}
