/**
 * Admin viewer for the physio notifications log (Task #1080).
 *
 * Two read-only endpoints — both gated through the existing
 * `physio_dashboard:view` RBAC capability that already controls the
 * physio module's admin pages:
 *
 *   GET /api/physio/notifications
 *     Recent attempts list with status / channel / type filters and
 *     pagination. Returns the resolved recipient + last error message
 *     so an admin can immediately see why a row didn't ship.
 *
 *   GET /api/physio/notifications/summary
 *     Counts grouped by (channel, status) over the last `lookbackHours`
 *     (default 24h) so the viewer can render a header with
 *     "12 sent, 1 failed" style chips per channel.
 *
 * There is also a hidden POST /run-dispatch endpoint behind the same
 * capability that drains queued rows on demand — handy for testing
 * the dispatcher without waiting for the cron tick. We intentionally
 * keep this here (not in the cron file) so all admin-facing
 * notification surface area lives in one router.
 */
import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import {
  PHYSIO_NOTIFICATION_CHANNELS,
  PHYSIO_NOTIFICATION_TYPES,
} from "../../services/physio/notificationTypes";
import { dispatchPendingPhysioNotifications } from "../../services/physio/notifications-dispatcher";

const router = Router();

const STATUSES = ["queued", "sending", "sent", "failed", "skipped"] as const;

function clampInt(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === "string" ? parseInt(v, 10) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function getOrgId(req: unknown): number | null {
  const r = req as { user?: { orgId?: number | string } };
  const id = Number(r.user?.orgId);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/**
 * Tenant-scope guard for the notifications viewer. Every authenticated
 * caller MUST present an `orgId` on their JWT — otherwise the query
 * would run unscoped and leak rows across organizations. Returns the
 * org id, or sends 401 and returns `null` if the token has no orgId.
 */
function requireOrgScope(req: unknown, res: import("express").Response): number | null {
  const orgId = getOrgId(req);
  if (orgId == null) {
    res.status(401).json({
      error: "Token missing organization assignment; please sign in again.",
      code: "TOKEN_MISSING_ORG",
    });
    return null;
  }
  return orgId;
}

router.get(
  "/physio/notifications",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    await ensurePhysioTables();
    const status = typeof req.query["status"] === "string" ? req.query["status"] : "";
    const channel = typeof req.query["channel"] === "string" ? req.query["channel"] : "";
    const type = typeof req.query["type"] === "string" ? req.query["type"] : "";
    const limit = clampInt(req.query["limit"], 50, 1, 200);
    const offset = clampInt(req.query["offset"], 0, 0, 100_000);

    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;

    const filters: ReturnType<typeof sql>[] = [sql`org_id = ${orgId}`];
    if (status && (STATUSES as readonly string[]).includes(status)) {
      filters.push(sql`status = ${status}`);
    }
    if (
      channel &&
      (PHYSIO_NOTIFICATION_CHANNELS as readonly string[]).includes(channel)
    ) {
      filters.push(sql`channel = ${channel}`);
    }
    if (
      type &&
      (PHYSIO_NOTIFICATION_TYPES as readonly string[]).includes(type)
    ) {
      filters.push(sql`notification_type = ${type}`);
    }
    const where = sql.join(filters, sql` AND `);

    const r = await db.execute(sql`
      SELECT id, org_id, episode_id, appointment_id,
             recipient_type, recipient_id, recipient,
             notification_type, channel, message,
             status, provider_message_id, error_message,
             sent_at, failed_at, created_at, updated_at
        FROM physio_notifications_log
       WHERE ${where}
       ORDER BY id DESC
       LIMIT ${limit} OFFSET ${offset}
    `);
    const total = await db.execute(sql`
      SELECT COUNT(*)::int AS n
        FROM physio_notifications_log
       WHERE ${where}
    `);
    const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
    const totalRow = (total as unknown as { rows: Array<{ n: number }> }).rows[0];

    res.json({
      rows: rows.map((row) => ({
        id: Number(row["id"]),
        orgId: row["org_id"] == null ? null : Number(row["org_id"]),
        episodeId: row["episode_id"] == null ? null : Number(row["episode_id"]),
        appointmentId:
          row["appointment_id"] == null ? null : Number(row["appointment_id"]),
        recipientType: (row["recipient_type"] as string | null) ?? null,
        recipientId:
          row["recipient_id"] == null ? null : Number(row["recipient_id"]),
        recipient: (row["recipient"] as string | null) ?? null,
        notificationType: row["notification_type"] as string,
        channel: row["channel"] as string,
        message: (row["message"] as string | null) ?? null,
        status: row["status"] as string,
        providerMessageId:
          (row["provider_message_id"] as string | null) ?? null,
        errorMessage: (row["error_message"] as string | null) ?? null,
        sentAt:
          row["sent_at"] instanceof Date
            ? (row["sent_at"] as Date).toISOString()
            : (row["sent_at"] as string | null) ?? null,
        failedAt:
          row["failed_at"] instanceof Date
            ? (row["failed_at"] as Date).toISOString()
            : (row["failed_at"] as string | null) ?? null,
        createdAt:
          row["created_at"] instanceof Date
            ? (row["created_at"] as Date).toISOString()
            : (row["created_at"] as string | null) ?? null,
        updatedAt:
          row["updated_at"] instanceof Date
            ? (row["updated_at"] as Date).toISOString()
            : (row["updated_at"] as string | null) ?? null,
      })),
      total: totalRow?.n ?? 0,
      limit,
      offset,
    });
  },
);

router.get(
  "/physio/notifications/summary",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    await ensurePhysioTables();
    const lookbackHours = clampInt(req.query["lookbackHours"], 24, 1, 24 * 30);
    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;

    const orgFilter = sql`org_id = ${orgId}`;

    const r = await db.execute(sql`
      SELECT channel, status, COUNT(*)::int AS n
        FROM physio_notifications_log
       WHERE created_at >= NOW() - (${lookbackHours}::int * INTERVAL '1 hour')
         AND ${orgFilter}
       GROUP BY channel, status
       ORDER BY channel, status
    `);
    const rows = (r as unknown as {
      rows: Array<{ channel: string; status: string; n: number }>;
    }).rows;

    // Roll up into a stable shape so the UI doesn't need to handle
    // missing channel/status combinations.
    type Counts = Record<(typeof STATUSES)[number], number>;
    const empty: Counts = {
      queued: 0,
      sending: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
    };
    const byChannel: Record<string, Counts> = {};
    for (const ch of PHYSIO_NOTIFICATION_CHANNELS) {
      byChannel[ch] = { ...empty };
    }
    for (const row of rows) {
      const ch = row.channel ?? "unknown";
      if (!byChannel[ch]) byChannel[ch] = { ...empty };
      const s = row.status as (typeof STATUSES)[number];
      if (s in byChannel[ch]!) byChannel[ch]![s] = row.n;
    }
    res.json({ lookbackHours, channels: byChannel });
  },
);

router.post(
  "/physio/notifications/run-dispatch",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    await ensurePhysioTables();
    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;
    const body = (req.body ?? {}) as { limit?: number };
    const limit = clampInt(body.limit, 50, 1, 500);
    // Tenant-scope the drain — org admins can only trigger dispatch
    // for their own queued rows, never for other orgs'.
    const result = await dispatchPendingPhysioNotifications({ limit, orgId });
    res.json(result);
  },
);

export default router;
