import { Router, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requireRole } from "../middleware/auth";
import {
  listActiveAdminAlerts,
  resolveAdminAlert,
} from "../services/admin-alerts";
import { publishUnassignedOtRoomsAlert } from "../services/ot-branch-bootstrap";

const router = Router();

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
    const userId = (req as Record<string, unknown>).user
      ? ((req as Record<string, unknown>).user as { id?: number }).id || null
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
      const alerts = await listActiveAdminAlerts();
      res.json({ alerts });
    } catch (e: unknown) {
      const err = e as Error;
      res.status(500).json({ error: err.message });
    }
  },
);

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
      await resolveAdminAlert(code);
      res.json({ message: "Alert dismissed" });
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
