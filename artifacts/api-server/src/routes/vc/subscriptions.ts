/**
 * VC patient-subscription routes.
 *
 * Two consumer surfaces:
 *   - Staff/admin (authenticated): list & manage subscriptions for any
 *     patient in the org; mark subscriptions cancelled; add/remove
 *     family members; manually flip a draft → active when paid offline.
 *   - Patient (in-app, authenticated as today's HMS user): list own
 *     subscriptions, list available plans, subscribe (creates a draft
 *     row + payment intent and returns the gateway checkout URL).
 *
 * Webhook activation lives in the payments service, not here — see
 * `services/payments/service.ts` `applyWebhookToIntent`.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireStaffOrPatientPortal } from "../../middleware/patient-portal-auth";
import { requireRbac } from "../../middleware/require-permission";
import { hasPermission } from "../../services/rbac/engine";
import {
  activateSubscription,
  addFamilyMember,
  cancelSubscription,
  getSubscriptionById,
  listFamilyMembers,
  listPlans,
  listSubscriptionsForOrg,
  lookupActiveSubscription,
  removeFamilyMember,
  subscribePatient,
} from "../../services/vc/subscriptions";

/**
 * Helper: returns true when the caller holds any of the given RBAC
 * action keys for the VC subscriptions surface. Replaces the old
 * `req.user.permissions?.some(...)` checks which never matched because
 * `AuthPayload` does not carry a permissions array.
 */
async function callerCanManageVcSubs(
  req: import("express").Request,
): Promise<boolean> {
  const userId = req.user?.userId;
  if (!userId) return false;
  // org_admin / super_admin bypass — same fast-path requireRbac uses.
  if (req.user?.role === "super_admin" || req.user?.role === "org_admin") {
    return true;
  }
  const orgId = req.user?.orgId ?? 1;
  const checks = await Promise.all([
    hasPermission(userId, orgId, "vc", "vc_settings", null, "view"),
    hasPermission(userId, orgId, "vc", "vc_settings", null, "configure"),
  ]);
  return checks.some((c) => c.allowed);
}

const router = Router();

/**
 * Active plans list for the patient picker. Authenticated callers from
 * the same org can read; the addon-level vcFeatureGuard already gates
 * the VC module. `requireRbac` is intentionally NOT applied — patients
 * (whose JWTs do not carry the staff-side `vc.vc_settings:view` grant)
 * must be able to see the plan catalog before they subscribe.
 */
router.get(
  "/vc/plans",
  requireStaffOrPatientPortal,
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const rows = await listPlans(orgId, { includeInactive: false });
    res.json({ rows });
  },
);

/** Staff-side list, filterable by patient. */
router.get(
  "/vc/subscriptions",
  requireAuth,
  requireRbac("vc", "vc_settings", null, "view"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const patientId = req.query["patientId"]
      ? Number(req.query["patientId"])
      : undefined;
    const rows = await listSubscriptionsForOrg(orgId, { patientId });
    res.json({ rows });
  },
);

/**
 * Patient-self lookup. Returns the active sub (if any) + remaining
 * visits. Authorisation:
 *   - When the caller is a patient (`req.user.patientId` is set or the
 *     role is the patient-portal role), we ignore any `patientId` query
 *     param and only return the caller's own row to prevent IDOR.
 *   - When the caller is staff (any other authenticated role), we
 *     additionally require the `vc.vc_settings:view` RBAC scope on top
 *     of `requireAuth` so a logged-in patient can't escalate by
 *     supplying ?patientId=...
 */
router.get(
  "/vc/subscriptions/me",
  requireStaffOrPatientPortal,
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const u = (req.user ?? {}) as { patientId?: number; role?: string };
    const callerPatientId = Number(u.patientId ?? 0);
    const isPatientCaller = callerPatientId > 0 || u.role === "patient";
    let patientId: number;
    if (isPatientCaller) {
      // Hard-pin to the caller's own patient_id; ignore any query param.
      if (!(callerPatientId > 0)) {
        res.status(403).json({ code: "PATIENT_ID_NOT_BOUND" });
        return;
      }
      patientId = callerPatientId;
    } else {
      // Staff lookup of someone else: require the staff RBAC scope via
      // the rbac engine (AuthPayload doesn't carry a permissions[]).
      const staffOk = await callerCanManageVcSubs(req);
      if (!staffOk) {
        res.status(403).json({ code: "FORBIDDEN" });
        return;
      }
      patientId = Number(req.query["patientId"]);
      if (!Number.isFinite(patientId) || patientId <= 0) {
        res.status(400).json({ code: "PATIENT_ID_REQUIRED" });
        return;
      }
    }
    const info = await lookupActiveSubscription(orgId, patientId);
    res.json(info);
  },
);

const subscribeBody = z.object({
  // Optional in the wire schema: patient self-subscribe omits it (the
  // server pins to req.user.patientId). Staff-on-behalf calls must
  // include it — that constraint is enforced below in the handler so
  // the staff path returns a clearer 400 than a generic INVALID_BODY.
  patientId: z.number().int().positive().optional(),
  planId: z.number().int().positive(),
  autoRenew: z.boolean().optional(),
  successUrl: z.string().url().optional(),
  failureUrl: z.string().url().optional(),
});

/**
 * Patient self-subscribe / staff-on-behalf subscribe.
 *
 * Authorisation: a patient caller (auth row carries a patient_id, or
 * the role is the patient-portal role) is *pinned* to their own
 * patient_id — any `patientId` in the request body is ignored. Staff
 * callers may subscribe any patient in the org provided they hold the
 * `vc.vc_settings:view` (or higher) RBAC scope.
 */
router.post(
  "/vc/subscriptions/subscribe",
  requireStaffOrPatientPortal,
  async (req, res) => {
    const parsed = subscribeBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const branchId = req.user?.branchId ?? null;
    const u = (req.user ?? {}) as { patientId?: number; role?: string };
    const callerPatientId = Number(u.patientId ?? 0);
    const isPatientCaller = callerPatientId > 0 || u.role === "patient";
    let effectivePatientId: number;
    if (isPatientCaller) {
      if (!(callerPatientId > 0)) {
        res.status(403).json({ code: "PATIENT_ID_NOT_BOUND" });
        return;
      }
      // Hard-pin: ignore body.patientId and only ever subscribe self.
      effectivePatientId = callerPatientId;
    } else {
      const staffOk = await callerCanManageVcSubs(req);
      if (!staffOk) {
        res.status(403).json({ code: "FORBIDDEN" });
        return;
      }
      if (parsed.data.patientId == null) {
        res.status(400).json({ code: "PATIENT_ID_REQUIRED" });
        return;
      }
      effectivePatientId = parsed.data.patientId;
    }
    try {
      const result = await subscribePatient({
        orgId,
        branchId,
        patientId: effectivePatientId,
        planId: parsed.data.planId,
        autoRenew: parsed.data.autoRenew,
        returnUrls: {
          successUrl: parsed.data.successUrl,
          failureUrl: parsed.data.failureUrl,
        },
        createdBy: req.user?.userId ?? null,
      });
      res.status(201).json(result);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[vc-subscriptions subscribe]", e);
      res.status(400).json({ code: "SUBSCRIBE_FAILED", message: msg });
    }
  },
);

router.post(
  "/vc/subscriptions/:id/activate",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const sub = await getSubscriptionById(orgId, id);
    if (!sub) {
      res.status(404).json({ code: "SUB_NOT_FOUND" });
      return;
    }
    const row = await activateSubscription(id, { paymentRef: "manual" });
    res.json({ ok: true, subscription: row ?? sub });
  },
);

router.post(
  "/vc/subscriptions/:id/cancel",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const reason = String(req.body?.reason ?? "user_cancelled").slice(0, 500);
    const orgId = req.user?.orgId ?? 1;
    const sub = await getSubscriptionById(orgId, id);
    if (!sub) {
      res.status(404).json({ code: "SUB_NOT_FOUND" });
      return;
    }
    const row = await cancelSubscription(id, reason);
    res.json({ ok: true, subscription: row });
  },
);

const memberBody = z.object({
  patientId: z.number().int().positive(),
  relation: z.enum(["spouse", "child", "parent", "other"]),
});

/**
 * Authorise a family-member mutation: the subscription's primary
 * patient (self-service) OR a staff caller with `vc.vc_settings:view`
 * (or higher) RBAC scope. Returns the resolved subscription row, or
 * sends a 4xx and returns null.
 */
async function authorizeFamilyMemberAccess(
  req: import("express").Request,
  res: import("express").Response,
  id: number,
): Promise<{ orgId: number; sub: NonNullable<Awaited<ReturnType<typeof getSubscriptionById>>> } | null> {
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ code: "INVALID_ID" });
    return null;
  }
  const orgId = req.user?.orgId ?? 1;
  const sub = await getSubscriptionById(orgId, id);
  if (!sub) {
    res.status(404).json({ code: "SUB_NOT_FOUND" });
    return null;
  }
  const u = (req.user ?? {}) as { patientId?: number; role?: string };
  const callerPatientId = Number(u.patientId ?? 0);
  const isOwner = callerPatientId > 0 && callerPatientId === sub.patientId;
  const isStaff = isOwner ? false : await callerCanManageVcSubs(req);
  if (!isOwner && !isStaff) {
    res.status(403).json({ code: "FORBIDDEN" });
    return null;
  }
  return { orgId, sub };
}

router.get(
  "/vc/subscriptions/:id/family-members",
  requireAuth,
  async (req, res) => {
    const id = Number(req.params["id"]);
    const ctx = await authorizeFamilyMemberAccess(req, res, id);
    if (!ctx) return;
    const rows = await listFamilyMembers(id);
    res.json({ rows });
  },
);

router.post(
  "/vc/subscriptions/:id/family-members",
  requireAuth,
  async (req, res) => {
    const id = Number(req.params["id"]);
    const parsed = memberBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const ctx = await authorizeFamilyMemberAccess(req, res, id);
    if (!ctx) return;
    try {
      const row = await addFamilyMember(id, parsed.data.patientId, parsed.data.relation);
      res.status(201).json(row);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      res.status(400).json({ code: "ADD_MEMBER_FAILED", message: msg });
    }
  },
);

router.delete(
  "/vc/subscriptions/:id/family-members/:memberId",
  requireAuth,
  async (req, res) => {
    const id = Number(req.params["id"]);
    const memberId = Number(req.params["memberId"]);
    if (!Number.isFinite(memberId) || memberId <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const ctx = await authorizeFamilyMemberAccess(req, res, id);
    if (!ctx) return;
    const row = await removeFamilyMember(id, memberId);
    if (!row) {
      res.status(404).json({ code: "MEMBER_NOT_FOUND" });
      return;
    }
    res.json({ ok: true });
  },
);

export default router;
