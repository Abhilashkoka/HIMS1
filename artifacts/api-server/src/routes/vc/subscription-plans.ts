/**
 * VC subscription PLAN admin routes.
 *
 * The Org Admin curates the catalogue of plans patients can subscribe
 * to. Plans are read-only for everyone else — the patient-facing
 * portal lists active plans via the public route in
 * `routes/vc/subscriptions.ts`.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  createPlan,
  deactivatePlan,
  getPlan,
  listPlans,
  updatePlan,
} from "../../services/vc/subscriptions";

const router = Router();

// Accept both the persisted spelling (`yearly`) and the spec spelling
// (`annual`); `normaliseCycle` in the service layer collapses them.
const cycleEnum = z.enum(["monthly", "quarterly", "yearly", "annual"]);
const planTypeEnum = z.enum(["individual", "family", "corporate"]);

const planBody = z.object({
  planCode: z.string().min(1).max(50),
  planName: z.string().min(1).max(150),
  description: z.string().max(2000).nullable().optional(),
  planType: planTypeEnum,
  cycle: cycleEnum,
  visitsPerCycle: z.number().int().nonnegative().nullable(),
  maxMembers: z.number().int().min(1).max(20),
  priceAmount: z.number().nonnegative(),
  currency: z.string().length(3).optional(),
  overageFee: z.number().nonnegative().nullable().optional(),
  doctorWhitelist: z.array(z.number().int().positive()).nullable().optional(),
  specialtiesAllowed: z.array(z.string()).nullable().optional(),
  priorityQueue: z.boolean().optional(),
  carryForward: z.boolean().optional(),
  carryForwardMax: z.number().int().nonnegative().nullable().optional(),
  isActive: z.boolean().optional(),
  displayOrder: z.number().int().optional(),
  meta: z.record(z.unknown()).nullable().optional(),
});

router.get(
  "/vc/subscription-plans",
  requireAuth,
  requireRbac("vc", "vc_settings", null, "view"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const includeInactive = String(req.query["includeInactive"] ?? "") === "1";
    const rows = await listPlans(orgId, { includeInactive });
    res.json({ rows });
  },
);

router.get(
  "/vc/subscription-plans/:id",
  requireAuth,
  requireRbac("vc", "vc_settings", null, "view"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const row = await getPlan(orgId, id);
    if (!row) {
      res.status(404).json({ code: "PLAN_NOT_FOUND" });
      return;
    }
    res.json(row);
  },
);

router.post(
  "/vc/subscription-plans",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    const parsed = planBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    try {
      const row = await createPlan(orgId, parsed.data);
      res.status(201).json(row);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("vc_plan_code_uq")) {
        res.status(409).json({ code: "PLAN_CODE_TAKEN" });
        return;
      }
      console.error("[vc-subscription-plans POST]", e);
      res.status(500).json({ code: "PLAN_CREATE_FAILED" });
    }
  },
);

router.put(
  "/vc/subscription-plans/:id",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const parsed = planBody.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const row = await updatePlan(orgId, id, parsed.data);
    if (!row) {
      res.status(404).json({ code: "PLAN_NOT_FOUND" });
      return;
    }
    res.json(row);
  },
);

router.delete(
  "/vc/subscription-plans/:id",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const row = await deactivatePlan(orgId, id);
    if (!row) {
      res.status(404).json({ code: "PLAN_NOT_FOUND" });
      return;
    }
    res.json({ ok: true });
  },
);

export default router;
