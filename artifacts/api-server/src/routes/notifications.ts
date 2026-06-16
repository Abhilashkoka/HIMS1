// SCOPE: per-user — push subscriptions are filtered by user_id; the
// admin-alerts SSE stream is org-wide and gated by admin RBAC.
import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { authenticateToken, requireAuth, requireRole } from "../middleware/auth";
import {
  ADMIN_ALERTS_CHANNEL,
  listActiveAdminAlerts,
  listRecentlyResolvedAdminAlerts,
  listResolvedAdminAlerts,
  reopenAdminAlert,
  resolveAdminAlert,
  resolveAdminAlertsBulk,
} from "../services/admin-alerts";
import { listAdminAlertDigestLog } from "../services/admin-alert-digest";
import { isEmailConfigured } from "../services/email";
import { publishUnassignedOtRoomsAlert } from "../services/ot-branch-bootstrap";
import emitter from "../realtime/realtimeEmitter";

const router = Router();

// SSE stream so the admin notification bell updates instantly when alerts are
// raised or resolved, instead of waiting for the once-a-minute REST poll.
// Token comes via query param because EventSource cannot send headers.
router.get("/notifications/admin-alerts/stream", async (req: Request, res: Response) => {
  const token =
    (req.query.token as string) ||
    req.headers.authorization?.replace("Bearer ", "");
  if (!token) {
    res.status(401).json({ error: "Auth required" });
    return;
  }

  // Reuse the same DB-backed session validation that requireAuth performs
  // (active session + inactivity timeout), since EventSource cannot send
  // headers and so cannot use the requireAuth middleware directly.
  const auth = await authenticateToken(token);
  if (!auth.ok) {
    const body: { error: string; code?: string } = { error: auth.error };
    if (auth.code) body.code = auth.code;
    res.status(auth.status).json(body);
    return;
  }

  const role = auth.payload.role;
  if (role !== "org_admin" && role !== "super_admin") {
    res.status(403).json({ error: "Insufficient permissions" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const send = (eventName: string, data: unknown) => {
    if (res.writableEnded) return;
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  send("ready", { ts: Date.now() });

  const handler = (payload: Record<string, unknown>) => {
    send("admin_alert_change", payload);
  };
  emitter.on(ADMIN_ALERTS_CHANNEL, handler);

  const heartbeat = setInterval(() => {
    if (res.writableEnded) {
      clearInterval(heartbeat);
      return;
    }
    res.write(`: heartbeat ${Date.now()}\n\n`);
  }, 30000);

  req.on("close", () => {
    clearInterval(heartbeat);
    emitter.off(ADMIN_ALERTS_CHANNEL, handler);
    if (!res.writableEnded) res.end();
  });
});

router.get("/notifications/vapid-public-key", (_req: Request, res: Response) => {
  const key = process.env["VAPID_PUBLIC_KEY"];
  if (!key) {
    res.status(404).json({ error: "VAPID public key not configured" });
    return;
  }
  res.json({ key });
});

router.use("/notifications", requireAuth);

router.post("/notifications/push-subscription", async (req: Request, res: Response) => {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id SERIAL PRIMARY KEY,
        endpoint TEXT NOT NULL UNIQUE,
        keys_p256dh TEXT,
        keys_auth TEXT,
        topics TEXT[] DEFAULT '{}',
        user_id INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const b = req.body;
    const userId = (req as unknown as Record<string, unknown>).user
      ? ((req as unknown as Record<string, unknown>).user as { id?: number }).id || null
      : null;
    const result = await db.execute(sql`
      INSERT INTO push_subscriptions (endpoint, keys_p256dh, keys_auth, topics, user_id)
      VALUES (${b.endpoint}, ${b.keys?.p256dh || null}, ${b.keys?.auth || null}, ${b.topics || []}, ${userId})
      ON CONFLICT (endpoint)
      DO UPDATE SET keys_p256dh = EXCLUDED.keys_p256dh, keys_auth = EXCLUDED.keys_auth, topics = EXCLUDED.topics, updated_at = NOW()
      RETURNING *
    `);
    res.json({ message: "Subscription registered", data: result.rows[0] });
  } catch (e: unknown) {
    const err = e as Error;
    res.status(500).json({ error: err.message });
  }
});

// Admin alert center: lists active in-app alerts surfaced by background
// services (e.g., OT rooms left without a branch after bootstrap). Restricted
// to org/super admins so branch-scoped users don't see infra warnings.
router.get(
  "/notifications/admin-alerts",
  requireRole("org_admin", "super_admin"),
  async (req: Request, res: Response) => {
    try {
      const refresh = req.query.refresh === "1" || req.query.refresh === "true";
      if (refresh) {
        await publishUnassignedOtRoomsAlert().catch(() => undefined);
      }
      // Scope alerts to the caller's tenant: org-tagged alerts (e.g. AP
      // invoice override) carry supplier/invoice details and would leak
      // across tenants if returned globally. We always pass `opts` (never
      // omit it) so the service uses its tenant-aware path; when the token
      // has no org context (legacy admin tokens) we pass `orgId: null`
      // which fail-closes to only untagged (org_id IS NULL) infra alerts.
      const u = (req as unknown as { user?: { orgId?: number; org_id?: number } }).user;
      const orgIdRaw = u?.orgId ?? u?.org_id;
      const orgId: number | null = typeof orgIdRaw === "number" && Number.isFinite(orgIdRaw) ? orgIdRaw : null;
      const alerts = await listActiveAdminAlerts({ orgId });
      res.json({ alerts });
    } catch (e: unknown) {
      const err = e as Error;
      res.status(500).json({ error: err.message });
    }
  },
);

// Admin alert digest log: shows admins recent digest sends and SMTP status so
// they can verify the digest is actually going out and troubleshoot when it
// isn't (most commonly: SMTP credentials missing).
router.get(
  "/notifications/admin-alerts/digest-log",
  requireRole("org_admin", "super_admin"),
  async (req: Request, res: Response) => {
    try {
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 20;
      const smtpConfigured = isEmailConfigured();
      const entries = await listAdminAlertDigestLog(limit);
      res.json({ smtpConfigured, entries });
    } catch (e: unknown) {
      const err = e as Error;
      res.status(500).json({ error: err.message });
    }
  },
);

// Acknowledged-alert history: lists resolved alerts (with who cleared them
// and when) so finance leadership can audit "who acknowledged what" — most
// usefully ap_invoice_override alerts — without raw SQL. Tenant-scoped the
// same way as the active list and dismiss endpoints.
router.get(
  "/notifications/admin-alerts/history",
  requireRole("org_admin", "super_admin"),
  async (req: Request, res: Response) => {
    try {
      const u = (req as unknown as { user?: { orgId?: number; org_id?: number } }).user;
      const orgIdRaw = u?.orgId ?? u?.org_id;
      const orgId: number | null = typeof orgIdRaw === "number" && Number.isFinite(orgIdRaw) ? orgIdRaw : null;

      const kind = typeof req.query.kind === "string" && req.query.kind.length > 0 ? req.query.kind : null;
      const search = typeof req.query.search === "string" && req.query.search.length > 0 ? req.query.search : null;
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 200) : 50;
      const offsetRaw = Number(req.query.offset);
      const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;

      // Fetch one extra row to cheaply signal whether another page exists.
      const rows = await listResolvedAdminAlerts({
        orgId,
        kind,
        search,
        limit: limit + 1,
        offset,
      });
      const hasMore = rows.length > limit;
      const entries = hasMore ? rows.slice(0, limit) : rows;
      res.json({ entries, limit, offset, hasMore });
    } catch (e: unknown) {
      const err = e as Error;
      res.status(500).json({ error: err.message });
    }
  },
);

// Resolve the caller's tenant from the JWT once for both dismiss
// endpoints. Org-tagged alerts (e.g. AP invoice overrides) carry
// supplier/invoice details, so dismissals must be tenant-scoped or one
// admin could clear another tenant's inbox by passing the code.
function callerScope(req: Request): {
  orgId: number | null;
  resolvedBy?: { userId: number; username: string | null };
} {
  const u = req.user;
  const orgIdRaw = (u as { orgId?: number; org_id?: number } | undefined)?.orgId
    ?? (u as { org_id?: number } | undefined)?.org_id;
  const orgId: number | null = typeof orgIdRaw === "number" && Number.isFinite(orgIdRaw) ? orgIdRaw : null;
  const resolvedBy = u?.userId
    ? { userId: u.userId, username: u.username ?? null }
    : undefined;
  return { orgId, resolvedBy };
}

router.post(
  "/notifications/admin-alerts/:code/dismiss",
  requireRole("org_admin", "super_admin"),
  async (req: Request, res: Response) => {
    try {
      const code = String(req.params.code ?? "");
      if (!code) {
        res.status(400).json({ error: "Alert code is required" });
        return;
      }
      const { orgId, resolvedBy } = callerScope(req);
      await resolveAdminAlert(code, { orgId, resolvedBy });
      res.json({ message: "Alert dismissed" });
    } catch (e: unknown) {
      const err = e as Error;
      res.status(500).json({ error: err.message });
    }
  },
);

// Bulk acknowledge: select by an explicit `codes` array, a `kind` filter
// (e.g. "ap_invoice_override"), or both. At least one is required so we
// never run an unconstrained mass UPDATE. Tenant scope is delegated to
// the service.
router.post(
  "/notifications/admin-alerts/bulk-dismiss",
  requireRole("org_admin", "super_admin"),
  async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as {
        codes?: unknown;
        kind?: unknown;
      };
      const rawCodes = Array.isArray(body.codes) ? body.codes : [];
      const codes = rawCodes
        .map(c => (typeof c === "string" ? c : ""))
        .filter(c => c.length > 0);
      const kind = typeof body.kind === "string" && body.kind.length > 0 ? body.kind : undefined;
      if (codes.length === 0 && !kind) {
        res.status(400).json({
          error: "Provide a non-empty `codes` array, a `kind` filter, or both",
        });
        return;
      }
      if (codes.length > 500) {
        res.status(400).json({ error: "Too many codes (max 500 per request)" });
        return;
      }

      const { orgId, resolvedBy } = callerScope(req);
      const dismissed = await resolveAdminAlertsBulk({
        codes: codes.length > 0 ? codes : undefined,
        kind,
        orgId,
        resolvedBy,
      });

      res.json({
        message: `Dismissed ${dismissed.length} alert${dismissed.length === 1 ? "" : "s"}`,
        dismissed,
        count: dismissed.length,
      });
    } catch (e: unknown) {
      const err = e as Error;
      res.status(500).json({ error: err.message });
    }
  },
);

// Recently resolved alerts: lets an admin find an alert that was cleared by
// mistake (e.g. via the "select all" bulk dismiss) so they can re-open it.
// Tenant-scoped exactly like the active list so org-tagged finance data
// never leaks across tenants.
router.get(
  "/notifications/admin-alerts/resolved",
  requireRole("org_admin", "super_admin"),
  async (req: Request, res: Response) => {
    try {
      const { orgId } = callerScope(req);
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined;
      const hoursRaw = Number(req.query.withinHours);
      const withinHours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? hoursRaw : undefined;
      const alerts = await listRecentlyResolvedAdminAlerts({ orgId, limit, withinHours });
      res.json({ alerts });
    } catch (e: unknown) {
      const err = e as Error;
      res.status(500).json({ error: err.message });
    }
  },
);

// Re-open a resolved alert that was acknowledged by mistake, flipping it
// back to active so it returns to the inbox. Tenant scope mirrors the
// dismiss endpoints — an admin can only re-open their own tenant's (or
// untagged) alerts.
router.post(
  "/notifications/admin-alerts/:code/reopen",
  requireRole("org_admin", "super_admin"),
  async (req: Request, res: Response) => {
    try {
      const code = String(req.params.code ?? "");
      if (!code) {
        res.status(400).json({ error: "Alert code is required" });
        return;
      }
      const { orgId, resolvedBy } = callerScope(req);
      const reopened = await reopenAdminAlert(code, {
        orgId,
        reopenedBy: resolvedBy,
      });
      res.json({ message: reopened ? "Alert re-opened" : "No resolved alert to re-open", reopened });
    } catch (e: unknown) {
      const err = e as Error;
      res.status(500).json({ error: err.message });
    }
  },
);

router.delete("/notifications/push-subscription", async (req: Request, res: Response) => {
  try {
    const { endpoint } = req.body;
    if (endpoint) {
      await db.execute(sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint}`);
    }
    res.json({ message: "Unsubscribed" });
  } catch (e: unknown) {
    const err = e as Error;
    res.status(500).json({ error: err.message });
  }
});

export default router;
