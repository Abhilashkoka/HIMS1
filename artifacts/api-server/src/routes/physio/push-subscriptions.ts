/**
 * Push-notification subscription routes for therapists (Task #1209).
 *
 *   GET    /api/physio/push-subscriptions/vapid-public-key
 *     Returns the Web Push VAPID public key the browser passes to
 *     `PushManager.subscribe({ applicationServerKey })`. 404 with a
 *     clear message when the server is missing the VAPID env vars,
 *     so the UI can render a "not enabled by your admin" state
 *     instead of silently failing.
 *
 *   GET    /api/physio/push-subscriptions
 *     Lists the calling user's subscriptions. Used by the dashboard's
 *     opt-in card to detect whether *this* device already has a
 *     subscription so it can render "Push enabled" instead of the
 *     "Enable push" button on subsequent visits.
 *
 *   POST   /api/physio/push-subscriptions
 *     Idempotent register endpoint. Body matches the shape returned
 *     by `subscription.toJSON()` plus an optional userAgent so an
 *     admin can later see which device a sub came from.
 *
 *   DELETE /api/physio/push-subscriptions
 *     Body: { endpoint }. Removes the caller's sub for that endpoint.
 *     Used when the user disables push from the UI; the SW also
 *     calls this on `pushsubscriptionchange`.
 *
 * All routes use `requireAuth` only — the (org_id, user_id) pair on
 * the JWT is the security boundary. Any authenticated user can hold
 * push subscriptions; gating push *delivery* by role happens further
 * upstream (the dispatcher only addresses `recipient_type='physio'`
 * rows).
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import {
  deleteSubscriptionByEndpoint,
  listSubscriptionsForUser,
  upsertPushSubscription,
} from "../../services/physio/push-subscriptions";
import { getVapidConfig } from "../../services/physio/push-provider";

const router = Router();

function getOrgId(req: unknown): number | null {
  const r = req as { user?: { orgId?: number | string } };
  const id = Number(r.user?.orgId);
  return Number.isFinite(id) && id > 0 ? id : null;
}
function getUserId(req: unknown): number | null {
  const r = req as { user?: { userId?: number | string } };
  const id = Number(r.user?.userId);
  return Number.isFinite(id) && id > 0 ? id : null;
}

router.get(
  "/physio/push-subscriptions/vapid-public-key",
  requireAuth,
  (_req, res) => {
    const cfg = getVapidConfig();
    if (!cfg) {
      res.status(404).json({
        error:
          "Push notifications are not configured on this server. Ask your admin to set PHYSIO_PUSH_VAPID_PUBLIC_KEY + PHYSIO_PUSH_VAPID_PRIVATE_KEY.",
        code: "PUSH_NOT_CONFIGURED",
      });
      return;
    }
    res.json({ publicKey: cfg.publicKey });
  },
);

router.get("/physio/push-subscriptions", requireAuth, async (req, res) => {
  const orgId = getOrgId(req);
  const userId = getUserId(req);
  if (orgId == null || userId == null) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const subs = await listSubscriptionsForUser(orgId, userId);
  // Strip the cryptographic keys from the listing — the UI only
  // needs to know whether *this* endpoint is registered, never the
  // raw key material. Endpoints themselves are sensitive too but the
  // user is the legitimate owner here.
  res.json({
    subscriptions: subs.map((s) => ({
      id: s.id,
      kind: s.kind,
      endpoint: s.endpoint,
      userAgent: s.userAgent,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
    })),
  });
});

const subscribeSchema = z.object({
  // The shape returned by `PushSubscription.toJSON()`.
  endpoint: z.string().url().max(2048),
  keys: z
    .object({
      p256dh: z.string().min(1).max(200),
      auth: z.string().min(1).max(100),
    })
    .optional(),
  // Allow Expo tokens to ride the same endpoint later — flagged via
  // `kind` so the dispatcher knows which provider seam to use. Note
  // that today only `web` is actually delivered by the default
  // provider; `expo` rows are accepted and stored for forward-
  // compatibility but will land as `failed` ("unsupported
  // subscription kind: expo") at dispatch time until the mobile
  // rollout adds the Expo seam.
  kind: z.enum(["web", "expo"]).optional(),
  userAgent: z.string().max(500).optional(),
});

router.post("/physio/push-subscriptions", requireAuth, async (req, res) => {
  const orgId = getOrgId(req);
  const userId = getUserId(req);
  if (orgId == null || userId == null) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const parsed = subscribeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid subscription payload", issues: parsed.error.issues });
    return;
  }
  const { endpoint, keys, kind = "web", userAgent } = parsed.data;
  if (kind === "web" && (!keys?.p256dh || !keys?.auth)) {
    res.status(400).json({
      error: "Web push subscriptions require both keys.p256dh and keys.auth.",
    });
    return;
  }
  const sub = await upsertPushSubscription({
    orgId,
    userId,
    kind,
    endpoint,
    p256dhKey: keys?.p256dh ?? null,
    authKey: keys?.auth ?? null,
    userAgent: userAgent ?? null,
  });
  res.status(201).json({
    id: sub.id,
    kind: sub.kind,
    endpoint: sub.endpoint,
    createdAt: sub.createdAt,
    lastSeenAt: sub.lastSeenAt,
  });
});

const deleteSchema = z.object({ endpoint: z.string().url().max(2048) });

router.delete("/physio/push-subscriptions", requireAuth, async (req, res) => {
  const orgId = getOrgId(req);
  const userId = getUserId(req);
  if (orgId == null || userId == null) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const parsed = deleteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid delete payload" });
    return;
  }
  const removed = await deleteSubscriptionByEndpoint(
    orgId,
    userId,
    parsed.data.endpoint,
  );
  res.json({ removed });
});

export default router;
