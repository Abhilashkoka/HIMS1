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
import { authenticateToken, requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  PHYSIO_NOTIFICATION_CHANNELS,
  PHYSIO_NOTIFICATION_TYPES,
  PHYSIO_RECIPIENT_TYPES,
  isPhysioNotificationType,
  type PhysioRecipientType,
} from "../../services/physio/notificationTypes";
import {
  dispatchPendingPhysioNotifications,
  dispatchPhysioNotificationById,
} from "../../services/physio/notifications-dispatcher";
import {
  clearReviewSnoozeForPhysio,
  listActiveSilencesForAdmin,
  setNotificationMute,
} from "../../services/physio/snoozes";
import emitter from "../../realtime/realtimeEmitter";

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
             notification_type, channel, message, payload,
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
        payload:
          row["payload"] == null
            ? null
            : (row["payload"] as Record<string, unknown>),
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

    // Task #1175 — surface snoozed / muted reminder skips that the
    // scheduler records in `physio_ai_logs` but never writes to
    // `physio_notifications_log` (because we never queued a row in
    // the first place). Without this, an admin investigating "why
    // didn't Dr. X get the nag?" can't tell snooze from a delivery
    // failure. The audit JSON already carries `skippedSnoozed`
    // (per-episode snooze for `physio_review_due`), `skippedMuted`
    // (per-physio mute for `physio_review_due`), and
    // `skippedSilenced` (J6 stale-episode sweep, where a single
    // counter rolls up both reasons because the silence query is
    // boolean). We split the response into snoozed / muted /
    // silenced buckets so the UI can render a tooltip telling the
    // admin whether the silence was per-episode or per-physio.
    let silencedSnoozed = 0;
    let silencedMuted = 0;
    let silencedRolled = 0;
    try {
      const auditRows = await db.execute(sql`
        SELECT response_preview
          FROM physio_ai_logs
         WHERE org_id = ${orgId}
           AND ai_function LIKE 'scheduler:%'
           AND created_at >= NOW() - (${lookbackHours}::int * INTERVAL '1 hour')
      `);
      const ar = (auditRows as unknown as {
        rows: Array<{ response_preview: string | null }>;
      }).rows;
      for (const a of ar) {
        if (!a.response_preview) continue;
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = JSON.parse(a.response_preview) as Record<string, unknown>;
        } catch {
          continue;
        }
        const s = Number(parsed["skippedSnoozed"]);
        const m = Number(parsed["skippedMuted"]);
        const r2 = Number(parsed["skippedSilenced"]);
        if (Number.isFinite(s)) silencedSnoozed += s;
        if (Number.isFinite(m)) silencedMuted += m;
        if (Number.isFinite(r2)) silencedRolled += r2;
      }
    } catch (e) {
      // Audit table isn't critical for the existing per-channel
      // chips — log and fall through with zeros so the dashboard
      // still renders if `physio_ai_logs` is unavailable.
      // eslint-disable-next-line no-console
      console.warn("[physio/notifications] silenced audit lookup failed", e);
    }

    res.json({
      lookbackHours,
      channels: byChannel,
      silenced: {
        total: silencedSnoozed + silencedMuted + silencedRolled,
        snoozed: silencedSnoozed,
        muted: silencedMuted,
        // J6 stale-episode silences are stored as a single counter
        // because the silence query is boolean. We surface the
        // bucket separately so the tooltip can be honest about not
        // knowing the per-row reason.
        silencedUnspecified: silencedRolled,
      },
    });
  },
);

/**
 * Task #1251 — admin drill-down into *which* physios / episodes are
 * currently silencing the J4 `physio_review_due` reminder.
 *
 *   GET /api/physio/notifications/silenced
 *     Lists every currently-active per-episode snooze and per-physio
 *     mute in the caller's org, with the physio name, episode context
 *     (episode number / patient / body region), the silence reason,
 *     and when a snooze expires. Lets an admin spot a stuck snooze or
 *     an over-aggressive mute behind the summary "silenced" chip.
 *
 *   DELETE /api/physio/notifications/silenced/snooze
 *     Clears one (physio, episode) snooze — body { physioId, episodeId }.
 *
 *   DELETE /api/physio/notifications/silenced/mute
 *     Clears one (physio, notificationType) mute — body
 *     { physioId, notificationType }.
 *
 * All three are gated through the same `physio_dashboard:view`
 * capability as the rest of this admin router and org-scoped via
 * `requireOrgScope`, so an admin can only see / clear silences inside
 * their own tenant. The clears reuse the snooze service's existing
 * mutating helpers (`clearReviewSnoozeForPhysio` /
 * `setNotificationMute`) rather than re-implementing the SQL.
 */
router.get(
  "/physio/notifications/silenced",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;
    try {
      const { snoozes, mutes } = await listActiveSilencesForAdmin({ orgId });
      res.json({ snoozes, mutes });
    } catch (err) {
      req.log?.error?.({ err }, "physio silenced drill-down list failed");
      res.status(500).json({ code: "PHYSIO_SILENCED_LIST_FAILED" });
    }
  },
);

router.delete(
  "/physio/notifications/silenced/snooze",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;
    const body = (req.body ?? {}) as { physioId?: unknown; episodeId?: unknown };
    const physioId = Number(body.physioId);
    const episodeId = Number(body.episodeId);
    if (!Number.isFinite(physioId) || physioId <= 0) {
      res.status(400).json({ code: "INVALID_PHYSIO_ID" });
      return;
    }
    if (!Number.isFinite(episodeId) || episodeId <= 0) {
      res.status(400).json({ code: "INVALID_EPISODE_ID" });
      return;
    }
    try {
      await clearReviewSnoozeForPhysio({ orgId, physioId, episodeId });
      res.json({ ok: true });
    } catch (err) {
      req.log?.error?.({ err }, "physio silenced snooze clear failed");
      res.status(500).json({ code: "PHYSIO_SILENCED_SNOOZE_CLEAR_FAILED" });
    }
  },
);

router.delete(
  "/physio/notifications/silenced/mute",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;
    const body = (req.body ?? {}) as {
      physioId?: unknown;
      notificationType?: unknown;
    };
    const physioId = Number(body.physioId);
    if (!Number.isFinite(physioId) || physioId <= 0) {
      res.status(400).json({ code: "INVALID_PHYSIO_ID" });
      return;
    }
    const notificationType =
      typeof body.notificationType === "string" ? body.notificationType : "";
    if (!isPhysioNotificationType(notificationType)) {
      res.status(400).json({ code: "INVALID_NOTIFICATION_TYPE" });
      return;
    }
    try {
      await setNotificationMute({
        orgId,
        physioId,
        notificationType,
        muted: false,
      });
      res.json({ ok: true });
    } catch (err) {
      req.log?.error?.({ err }, "physio silenced mute clear failed");
      res.status(500).json({ code: "PHYSIO_SILENCED_MUTE_CLEAR_FAILED" });
    }
  },
);

/**
 * Task #1147 — In-app notification inbox for the assigned therapist.
 *
 * Returns the rows in `physio_notifications_log` that are addressed
 * to the calling user as their personal in-app feed:
 *
 *   - `org_id = caller.orgId`             (tenant scope)
 *   - `recipient_type = 'physio'`         (only therapist-targeted rows)
 *   - `recipient_id   = caller.userId`    (only this therapist's rows)
 *   - `channel        = 'in_app'`         (the bell feed, not SMS)
 *   - `read_at IS NULL`                   (default; pass unread=false to include all)
 *
 * The shape is intentionally generic — `physio_late_arrival` is the
 * first notification type that actually needs the bell, but the same
 * endpoint also surfaces `physio_hep_alert`, `physio_review_due`,
 * `physio_ai_soap_ready` etc. which all flow through the same audit
 * row.
 *
 * `unreadCount` is included alongside `rows` so the bell badge can
 * stay accurate even if the list is paginated. The count is always
 * "unread", regardless of the `unread` query flag.
 *
 * Auth scope: only `requireAuth` is needed because the
 * `recipient_id = userId` clause is the security boundary — a
 * therapist physically cannot read another therapist's inbox via
 * this endpoint, and admins reading the full audit trail use the
 * existing `GET /physio/notifications` viewer instead.
 *
 * Task #1220 — receptionists and clinic admins also need an inbox
 * bell in their headers. They never own personal `recipient_id`
 * rows; the dispatcher addresses their alerts to organisational
 * inboxes (`coordinator` for reception staff, `department` for
 * admins). The `?recipientType=` query param widens the scope to
 * those org-wide buckets, with role-gating to prevent a therapist
 * from peeking at the reception inbox (or vice versa).
 */
const RECEPTION_ROLES = new Set([
  "receptionist",
  "front_desk",
  "vc_coordinator",
  "branch_manager",
]);
const ADMIN_ROLES = new Set([
  "org_admin",
  "super_admin",
  "branch_admin",
]);

function callerCanUseRecipientType(role: string, t: PhysioRecipientType): boolean {
  if (t === "physio") return true; // every authenticated user can ask for their own
  if (t === "coordinator") return RECEPTION_ROLES.has(role) || ADMIN_ROLES.has(role);
  if (t === "department") return ADMIN_ROLES.has(role);
  return false;
}

function isOrgWideRecipient(t: PhysioRecipientType): boolean {
  // coordinator + department are organisational inboxes — the
  // dispatcher never assigns them to a specific user, so we filter
  // by org+recipient_type only and skip the recipient_id clause.
  return t === "coordinator" || t === "department";
}

function parseRecipientType(req: unknown): PhysioRecipientType {
  const raw = (req as { query?: Record<string, unknown> }).query?.["recipientType"];
  if (typeof raw !== "string" || raw === "") return "physio";
  if ((PHYSIO_RECIPIENT_TYPES as readonly string[]).includes(raw)) {
    return raw as PhysioRecipientType;
  }
  return "physio";
}

router.get("/physio/notifications/inbox", requireAuth, async (req, res) => {
  const orgId = requireOrgScope(req, res);
  if (orgId == null) return;
  const authUser = (req as unknown as { user?: { userId?: number; role?: string } }).user;
  const userId = Number(authUser?.userId);
  if (!Number.isFinite(userId) || userId <= 0) {
    res.status(401).json({
      error: "Token missing user id; please sign in again.",
      code: "TOKEN_MISSING_USER",
    });
    return;
  }
  const recipientType = parseRecipientType(req);
  const role = authUser?.role ?? "";
  if (!callerCanUseRecipientType(role, recipientType)) {
    res.status(403).json({
      error: "You don't have access to that notification inbox.",
      code: "INBOX_FORBIDDEN_FOR_ROLE",
    });
    return;
  }
  const unreadOnlyRaw = req.query["unread"];
  const unreadOnly =
    unreadOnlyRaw === undefined || unreadOnlyRaw === "true" || unreadOnlyRaw === "1";
  const limit = clampInt(req.query["limit"], 20, 1, 100);
  const typeFilter =
    typeof req.query["type"] === "string" ? (req.query["type"] as string) : "";

  const orgWide = isOrgWideRecipient(recipientType);
  const filters: ReturnType<typeof sql>[] = [
    sql`org_id = ${orgId}`,
    sql`recipient_type = ${recipientType}`,
    sql`channel = 'in_app'`,
  ];
  if (!orgWide) filters.push(sql`recipient_id = ${userId}`);
  if (unreadOnly) filters.push(sql`read_at IS NULL`);
  if (
    typeFilter &&
    (PHYSIO_NOTIFICATION_TYPES as readonly string[]).includes(typeFilter)
  ) {
    filters.push(sql`notification_type = ${typeFilter}`);
  }
  const where = sql.join(filters, sql` AND `);

  const r = await db.execute(sql`
    SELECT id, episode_id, appointment_id, notification_type,
           message, payload, sent_at, created_at, read_at
      FROM physio_notifications_log
     WHERE ${where}
     ORDER BY id DESC
     LIMIT ${limit}
  `);
  const unreadFilters: ReturnType<typeof sql>[] = [
    sql`org_id = ${orgId}`,
    sql`recipient_type = ${recipientType}`,
    sql`channel = 'in_app'`,
    sql`read_at IS NULL`,
  ];
  if (!orgWide) unreadFilters.push(sql`recipient_id = ${userId}`);
  const unread = await db.execute(sql`
    SELECT COUNT(*)::int AS n
      FROM physio_notifications_log
     WHERE ${sql.join(unreadFilters, sql` AND `)}
  `);
  const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
  const unreadRow = (unread as unknown as { rows: Array<{ n: number }> }).rows[0];

  res.json({
    rows: rows.map((row) => ({
      id: Number(row["id"]),
      episodeId: row["episode_id"] == null ? null : Number(row["episode_id"]),
      appointmentId:
        row["appointment_id"] == null ? null : Number(row["appointment_id"]),
      notificationType: row["notification_type"] as string,
      message: (row["message"] as string | null) ?? null,
      payload:
        row["payload"] == null
          ? null
          : (row["payload"] as Record<string, unknown>),
      sentAt:
        row["sent_at"] instanceof Date
          ? (row["sent_at"] as Date).toISOString()
          : (row["sent_at"] as string | null) ?? null,
      createdAt:
        row["created_at"] instanceof Date
          ? (row["created_at"] as Date).toISOString()
          : (row["created_at"] as string | null) ?? null,
      readAt:
        row["read_at"] instanceof Date
          ? (row["read_at"] as Date).toISOString()
          : (row["read_at"] as string | null) ?? null,
    })),
    unreadCount: unreadRow?.n ?? 0,
    limit,
  });
});

/**
 * Task #1221 — Server-Sent Events stream for the in-app inbox.
 *
 * The bell badge used to lag up to ~30 s behind reality because the
 * client polled `/inbox` on a timer. This stream pushes a row the
 * instant the dispatcher writes it to `physio_notifications_log`
 * (see `recordPhysioNotification` in `notificationTypes.ts`), so the
 * clinician sees "patient is running late" within ~1 s of the row
 * landing. The client keeps the polling loop as a thin fallback for
 * the few seconds between losing the socket and the browser's
 * automatic EventSource reconnect.
 *
 * Auth: EventSource cannot send headers, so the access token comes
 * in via `?token=` like the dashboards SSE router. Each connection
 * subscribes to exactly one channel — `physio_inbox:{orgId}:{userId}`
 * — which is also the security boundary: a session physically cannot
 * subscribe to another user's inbox stream because the channel name
 * is derived from the verified JWT, not from query input.
 */
router.get(
  "/physio/notifications/inbox/stream",
  async (req, res) => {
    const token =
      (typeof req.query["token"] === "string" ? req.query["token"] : "") ||
      req.headers.authorization?.replace(/^Bearer\s+/i, "") ||
      "";
    if (!token) {
      res.status(401).json({ error: "Auth required" });
      return;
    }
    const auth = await authenticateToken(token);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error, code: auth.code });
      return;
    }
    const orgId = Number(auth.payload.orgId);
    const userId = Number(auth.payload.userId);
    if (!Number.isFinite(orgId) || orgId <= 0) {
      res.status(401).json({
        error: "Token missing organization assignment; please sign in again.",
        code: "TOKEN_MISSING_ORG",
      });
      return;
    }
    if (!Number.isFinite(userId) || userId <= 0) {
      res.status(401).json({
        error: "Token missing user id; please sign in again.",
        code: "TOKEN_MISSING_USER",
      });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const sendEvent = (eventName: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    // Initial "ready" frame so the client knows the channel is open
    // and can stop the fallback poll immediately. Carries the current
    // unread count so the badge converges even if the very first
    // poll hadn't landed yet.
    try {
      const r = await db.execute(sql`
        SELECT COUNT(*)::int AS n
          FROM physio_notifications_log
         WHERE org_id = ${orgId}
           AND recipient_type = 'physio'
           AND recipient_id = ${userId}
           AND channel = 'in_app'
           AND read_at IS NULL
      `);
      const n =
        (r as unknown as { rows: Array<{ n: number }> }).rows[0]?.n ?? 0;
      sendEvent("inbox_ready", { unreadCount: n });
    } catch {
      sendEvent("inbox_ready", { unreadCount: null });
    }

    const channel = `physio_inbox:${orgId}:${userId}`;
    const handler = (payload: { row?: Record<string, unknown> }) => {
      if (res.writableEnded) return;
      sendEvent("inbox_new", payload);
    };
    emitter.on(channel, handler);

    // Heartbeat — both to keep proxies from severing idle SSE
    // connections and to surface a server crash to the client (the
    // gap in `:` comments triggers EventSource's reconnect path).
    const heartbeat = setInterval(() => {
      if (res.writableEnded) {
        clearInterval(heartbeat);
        return;
      }
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 25_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      emitter.off(channel, handler);
      if (!res.writableEnded) res.end();
    });
  },
);

/**
 * Mark a single inbox row as read. Tenant- AND recipient-scoped so a
 * caller cannot flip the read flag on someone else's notification.
 * Returns 404 (not 403) when the id is unknown / not addressed to
 * this caller so we don't leak whether the row exists in another org.
 */
router.post(
  "/physio/notifications/inbox/:id/read",
  requireAuth,
  async (req, res) => {
    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;
    const authUser = (req as unknown as { user?: { userId?: number; role?: string } }).user;
    const userId = Number(authUser?.userId);
    if (!Number.isFinite(userId) || userId <= 0) {
      res.status(401).json({
        error: "Token missing user id; please sign in again.",
        code: "TOKEN_MISSING_USER",
      });
      return;
    }
    const recipientType = parseRecipientType(req);
    const role = authUser?.role ?? "";
    if (!callerCanUseRecipientType(role, recipientType)) {
      res.status(403).json({
        error: "You don't have access to that notification inbox.",
        code: "INBOX_FORBIDDEN_FOR_ROLE",
      });
      return;
    }
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: "Invalid notification id" });
      return;
    }
    const orgWide = isOrgWideRecipient(recipientType);
    const updateFilters: ReturnType<typeof sql>[] = [
      sql`id = ${id}`,
      sql`org_id = ${orgId}`,
      sql`recipient_type = ${recipientType}`,
      sql`channel = 'in_app'`,
    ];
    if (!orgWide) updateFilters.push(sql`recipient_id = ${userId}`);
    const r = await db.execute(sql`
      UPDATE physio_notifications_log
         SET read_at = COALESCE(read_at, NOW()),
             updated_at = NOW()
       WHERE ${sql.join(updateFilters, sql` AND `)}
       RETURNING id, read_at
    `);
    const rows = (r as unknown as {
      rows: Array<{ id: number; read_at: Date | string | null }>;
    }).rows;
    if (rows.length === 0) {
      res.status(404).json({ error: "Notification not found" });
      return;
    }
    const readAt = rows[0]!.read_at;
    res.json({
      id: rows[0]!.id,
      readAt:
        readAt instanceof Date
          ? readAt.toISOString()
          : (readAt as string | null) ?? null,
    });
  },
);

/**
 * Mark every unread inbox row for the caller as read in one call.
 * Used by the bell's "Mark all as read" affordance so a therapist
 * can clear a backlog without clicking each row. Returns the number
 * of rows updated so the UI can show "5 cleared".
 */
router.post(
  "/physio/notifications/inbox/read-all",
  requireAuth,
  async (req, res) => {
    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;
    const authUser = (req as unknown as { user?: { userId?: number; role?: string } }).user;
    const userId = Number(authUser?.userId);
    if (!Number.isFinite(userId) || userId <= 0) {
      res.status(401).json({
        error: "Token missing user id; please sign in again.",
        code: "TOKEN_MISSING_USER",
      });
      return;
    }
    const recipientType = parseRecipientType(req);
    const role = authUser?.role ?? "";
    if (!callerCanUseRecipientType(role, recipientType)) {
      res.status(403).json({
        error: "You don't have access to that notification inbox.",
        code: "INBOX_FORBIDDEN_FOR_ROLE",
      });
      return;
    }
    const orgWide = isOrgWideRecipient(recipientType);
    const updateFilters: ReturnType<typeof sql>[] = [
      sql`org_id = ${orgId}`,
      sql`recipient_type = ${recipientType}`,
      sql`channel = 'in_app'`,
      sql`read_at IS NULL`,
    ];
    if (!orgWide) updateFilters.push(sql`recipient_id = ${userId}`);
    const r = await db.execute(sql`
      UPDATE physio_notifications_log
         SET read_at = NOW(),
             updated_at = NOW()
       WHERE ${sql.join(updateFilters, sql` AND `)}
       RETURNING id
    `);
    const rows = (r as unknown as { rows: Array<{ id: number }> }).rows;
    res.json({ updated: rows.length });
  },
);

/**
 * Task #1106 — re-queue a single FAILED notification row and try to
 * dispatch it again.
 *
 * The bulk "Run dispatch" action only drains rows still in `queued`
 * state, so once a row fails (carrier rejection, missing SMTP, no
 * recipient on file) an admin had no way to recover it from the UI.
 * This per-row Retry:
 *   1. clears the failure (`status='queued'`, `error_message=NULL`,
 *      `failed_at=NULL`) for a row that is currently `failed` AND owned
 *      by the caller's org (tenant scope is the security boundary);
 *   2. optionally overwrites `recipient` first — handy when the row
 *      failed because no recipient was on file and the admin has since
 *      found the correct address;
 *   3. immediately dispatches that one row via
 *      `dispatchPhysioNotificationById` so the admin gets the new
 *      outcome in the same response (sent / failed-again).
 *
 * Gated through the same `physio_dashboard:view` capability as the
 * rest of the admin viewer. Every retry is audit-logged (who retried
 * which row, and whether the recipient was edited) to `physio_ai_logs`
 * — the same audit sink the scheduler uses.
 */
async function auditRetry(
  orgId: number,
  detail: Record<string, unknown>,
): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO physio_ai_logs
        (org_id, ai_function, model_used, endpoint_called, latency_ms, success, response_preview)
      VALUES
        (${orgId}, 'admin:notification-retry', 'admin', 'inproc:notification-retry', 0, TRUE,
         ${JSON.stringify(detail).slice(0, 400)})
    `);
  } catch (e) {
    // Audit is best-effort — never block the retry on a failed audit write.
    // eslint-disable-next-line no-console
    console.warn("[physio/notifications] retry audit write failed", e);
  }
}

router.post(
  "/physio/notifications/:id/retry",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    const orgId = requireOrgScope(req, res);
    if (orgId == null) return;
    const userId = Number(
      (req as unknown as { user?: { userId?: number } }).user?.userId,
    );

    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: "Invalid notification id" });
      return;
    }

    // Optional inline recipient edit — used when the original row
    // failed with "no recipient address resolved". Trimmed; an empty
    // string is treated as "leave the existing recipient untouched".
    const body = (req.body ?? {}) as { recipient?: unknown };
    const newRecipient =
      typeof body.recipient === "string" && body.recipient.trim().length > 0
        ? body.recipient.trim()
        : null;
    if (newRecipient != null && newRecipient.length > 320) {
      res.status(400).json({ error: "Recipient address is too long" });
      return;
    }

    const sets: ReturnType<typeof sql>[] = [
      sql`status = 'queued'`,
      sql`error_message = NULL`,
      sql`failed_at = NULL`,
      sql`updated_at = NOW()`,
    ];
    if (newRecipient != null) sets.push(sql`recipient = ${newRecipient}`);

    // Only a row that is currently `failed` and owned by this org can
    // be re-queued. Anything else (already queued/sent, or another
    // org's row) returns 0 rows → 404 below.
    const upd = await db.execute(sql`
      UPDATE physio_notifications_log
         SET ${sql.join(sets, sql`, `)}
       WHERE id = ${id}
         AND org_id = ${orgId}
         AND status = 'failed'
       RETURNING id
    `);
    const updated = (upd as unknown as { rows: Array<{ id: number }> }).rows;
    if (updated.length === 0) {
      // Distinguish "doesn't exist / not yours" from "not in failed
      // state" so the admin gets an actionable message without leaking
      // cross-org existence.
      const cur = await db.execute(sql`
        SELECT status FROM physio_notifications_log
         WHERE id = ${id} AND org_id = ${orgId}
      `);
      const curRow = (cur as unknown as {
        rows: Array<{ status: string }>;
      }).rows[0];
      if (!curRow) {
        res.status(404).json({ error: "Notification not found" });
        return;
      }
      res.status(409).json({
        error: `Only failed notifications can be retried (this row is '${curRow.status}').`,
        code: "NOT_FAILED",
        status: curRow.status,
      });
      return;
    }

    await auditRetry(orgId, {
      notificationId: id,
      retriedBy: Number.isFinite(userId) && userId > 0 ? userId : null,
      recipientEdited: newRecipient != null,
    });

    const result = await dispatchPhysioNotificationById(id);
    res.json({ id, ...result });
  },
);

router.post(
  "/physio/notifications/run-dispatch",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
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
