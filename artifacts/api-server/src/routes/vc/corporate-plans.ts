/**
 * Admin VC corporate-plan routes. Permission `vc.vc_corporate.manage`
 * gates create/update/delete/rotate/generate-invoice; reads only need
 * the `vc_settings` view permission.
 */
import { Router } from "express";
import { z } from "zod";
import { db, vcCorporateInvoicesTable, vcCorporateEmployeesTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  archiveCorporatePlan,
  createCorporatePlan,
  generateConsolidatedInvoice,
  getCorporatePlan,
  listCorporatePlans,
  rotateHrPortalToken,
  updateCorporatePlan,
} from "../../services/vc/corporate";

const router = Router();

const planBody = z.object({
  contractCode: z.string().min(1).max(50),
  corporateName: z.string().min(1).max(200),
  contactName: z.string().max(150).nullable().optional(),
  contactEmail: z.string().email().max(200).nullable().optional(),
  contactPhone: z.string().max(30).nullable().optional(),
  gstin: z.string().max(20).nullable().optional(),
  billingAddress: z.string().nullable().optional(),
  billingModel: z.enum(["prepaid", "postpaid"]).optional(),
  visitsPerEmployeePerMonth: z.number().int().nonnegative().nullable().optional(),
  maxEmployees: z.number().int().nonnegative().nullable().optional(),
  perVisitRate: z.number().nonnegative().nullable().optional(),
  monthlyBaseFee: z.number().nonnegative().nullable().optional(),
  perSeatPrice: z.number().nonnegative().nullable().optional(),
  seatsPurchased: z.number().int().nonnegative().optional(),
  gstPercent: z.number().nonnegative().max(100).optional(),
  currency: z.string().min(3).max(5).optional(),
  startDate: z.string(),
  endDate: z.string().nullable().optional(),
  hrPortalAdminEmail: z.string().email().nullable().optional(),
  crmAccountId: z.number().int().positive().nullable().optional(),
  notes: z.string().nullable().optional(),
});

router.get(
  "/vc/corporate/plans",
  requireAuth,
  requireRbac("vc", "vc_settings", null, "view"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const rows = await listCorporatePlans(orgId);
    res.json({ rows });
  },
);

router.post(
  "/vc/corporate/plans",
  requireAuth,
  requireRbac("vc", "vc_corporate", null, "manage"),
  async (req, res) => {
    const parsed = planBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    try {
      const row = await createCorporatePlan(orgId, parsed.data);
      res.status(201).json(row);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "INVALID_CRM_ACCOUNT") {
        res.status(400).json({ code: msg });
        return;
      }
      res.status(400).json({ code: "CREATE_FAILED", message: msg });
    }
  },
);

router.get(
  "/vc/corporate/plans/:id",
  requireAuth,
  requireRbac("vc", "vc_settings", null, "view"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const row = await getCorporatePlan(orgId, id);
    if (!row) {
      res.status(404).json({ code: "PLAN_NOT_FOUND" });
      return;
    }
    res.json(row);
  },
);

router.patch(
  "/vc/corporate/plans/:id",
  requireAuth,
  requireRbac("vc", "vc_corporate", null, "manage"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const patch = planBody.partial().extend({ status: z.string().optional() }).safeParse(req.body);
    if (!patch.success) {
      res.status(400).json({ code: "INVALID_BODY", details: patch.error.format() });
      return;
    }
    try {
      const row = await updateCorporatePlan(orgId, id, patch.data);
      if (!row) {
        res.status(404).json({ code: "PLAN_NOT_FOUND" });
        return;
      }
      res.json(row);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "INVALID_CRM_ACCOUNT") {
        res.status(400).json({ code: msg });
        return;
      }
      throw e;
    }
  },
);

router.delete(
  "/vc/corporate/plans/:id",
  requireAuth,
  requireRbac("vc", "vc_corporate", null, "manage"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const row = await archiveCorporatePlan(orgId, id);
    if (!row) {
      res.status(404).json({ code: "PLAN_NOT_FOUND" });
      return;
    }
    res.json({ ok: true });
  },
);

router.post(
  "/vc/corporate/plans/:id/rotate-token",
  requireAuth,
  requireRbac("vc", "vc_corporate", null, "manage"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const row = await rotateHrPortalToken(orgId, id);
    if (!row) {
      res.status(404).json({ code: "PLAN_NOT_FOUND" });
      return;
    }
    res.json({ hrPortalToken: row.hrPortalToken });
  },
);

const generateInvoiceBody = z.object({
  billingMonth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
router.post(
  "/vc/corporate/plans/:id/generate-invoice",
  requireAuth,
  requireRbac("vc", "vc_corporate", null, "manage"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const plan = await getCorporatePlan(orgId, id);
    if (!plan) {
      res.status(404).json({ code: "PLAN_NOT_FOUND" });
      return;
    }
    const parsed = generateInvoiceBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY" });
      return;
    }
    const result = await generateConsolidatedInvoice(id, new Date(parsed.data.billingMonth));
    res.json(result);
  },
);

router.get(
  "/vc/corporate/plans/:id/invoices",
  requireAuth,
  requireRbac("vc", "vc_settings", null, "view"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const rows = await db
      .select()
      .from(vcCorporateInvoicesTable)
      .where(
        and(
          eq(vcCorporateInvoicesTable.orgId, orgId),
          eq(vcCorporateInvoicesTable.corporatePlanId, id),
        ),
      )
      .orderBy(desc(vcCorporateInvoicesTable.billingMonth));
    res.json({ rows });
  },
);

router.get(
  "/vc/corporate/plans/:id/employees",
  requireAuth,
  requireRbac("vc", "vc_settings", null, "view"),
  async (req, res) => {
    const orgId = req.user?.orgId ?? 1;
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const rows = await db
      .select()
      .from(vcCorporateEmployeesTable)
      .where(
        and(
          eq(vcCorporateEmployeesTable.orgId, orgId),
          eq(vcCorporateEmployeesTable.corporatePlanId, id),
        ),
      )
      .orderBy(desc(vcCorporateEmployeesTable.id))
      .limit(500);
    res.json({ rows });
  },
);

export default router;
