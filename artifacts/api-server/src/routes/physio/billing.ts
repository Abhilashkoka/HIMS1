/**
 * Physiotherapy billing — Section 11 routes.
 *
 *   GET    /physio/packages                    — list packages (org-scoped)
 *   GET    /physio/packages/patient/:patientId — list packages for a patient
 *   GET    /physio/packages/:id                — fetch one
 *   POST   /physio/packages                    — sell a new package (creates a patient_bills row)
 *   PUT    /physio/packages/:id                — admin patch (status, valid_until)
 *
 * Sessions consume packages via `physio_session_notes.billing_package_id`
 * and the auto-bill helper in `services/physio/billing.ts`; this
 * router only handles package CRUD.
 *
 * RBAC: read on `physio.physio_settings.view`, write on
 * `physio.physio_settings.configure`. Packages are a settings-adjacent
 * concept (rate-card, pricing) so reuse the same screen permissions
 * rather than introducing a brand-new screen key.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { physioBillingPackagesTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { getPhysioSettings } from "../../services/physio/settings";
import { createPatientBillRow } from "../../services/billing/create-bill";
import { PHYSIO_SESSION_TYPES } from "../../services/physio/billing";

const router = Router();

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) {
    throw Object.assign(new Error("missing orgId"), { status: 401 });
  }
  return id;
}

function getBranchId(req: any): number | null {
  const b = req.user?.branchId;
  return typeof b === "number" && Number.isFinite(b) ? b : null;
}

const PACKAGE_STATUSES = ["active", "consumed", "cancelled", "expired"] as const;

router.get(
  "/physio/packages",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const rows = await db
        .select()
        .from(physioBillingPackagesTable)
        .where(eq(physioBillingPackagesTable.orgId, orgId))
        .orderBy(desc(physioBillingPackagesTable.createdAt));
      res.json({ packages: rows });
    } catch (err: any) {
      const status = err?.status ?? 500;
      if (status >= 500) req.log?.error?.({ err }, "physio packages list failed");
      res.status(status).json({ code: "PHYSIO_PACKAGES_LIST_FAILED" });
    }
  },
);

router.get(
  "/physio/packages/patient/:patientId",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const patientId = Number(req.params.patientId);
      if (!Number.isFinite(patientId) || patientId <= 0) {
        res.status(400).json({ code: "INVALID_PATIENT_ID" });
        return;
      }
      const rows = await db
        .select()
        .from(physioBillingPackagesTable)
        .where(
          and(
            eq(physioBillingPackagesTable.orgId, orgId),
            eq(physioBillingPackagesTable.patientId, patientId),
          ),
        )
        .orderBy(desc(physioBillingPackagesTable.createdAt));
      res.json({ packages: rows });
    } catch (err: any) {
      const status = err?.status ?? 500;
      if (status >= 500) req.log?.error?.({ err }, "physio packages by patient failed");
      res.status(status).json({ code: "PHYSIO_PACKAGES_LIST_FAILED" });
    }
  },
);

router.get(
  "/physio/packages/:id",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [row] = await db
        .select()
        .from(physioBillingPackagesTable)
        .where(
          and(
            eq(physioBillingPackagesTable.id, id),
            eq(physioBillingPackagesTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err: any) {
      const status = err?.status ?? 500;
      if (status >= 500) req.log?.error?.({ err }, "physio package fetch failed");
      res.status(status).json({ code: "PHYSIO_PACKAGE_GET_FAILED" });
    }
  },
);

const createBody = z
  .object({
    patientId: z.number().int().positive(),
    episodeId: z.number().int().positive().optional(),
    packageName: z.string().min(1).max(120),
    sessionType: z.enum(PHYSIO_SESSION_TYPES).optional(),
    totalSessions: z.number().int().positive().max(500),
    priceAmount: z.number().nonnegative(),
    /** Optional GST override; falls back to org physio_billing_gst_rate. */
    gstRate: z.number().min(0).max(100).optional(),
    currency: z.string().min(3).max(8).optional(),
    validUntil: z.string().optional(),
  })
  .strict();

router.post(
  "/physio/packages",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "configure"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const settings = await getPhysioSettings(orgId);
      const gstRate = parsed.data.gstRate ?? (Number(settings.physioBillingGstRate) || 0);
      const sessionType = parsed.data.sessionType ?? "treatment_session";
      const branchId = getBranchId(req);

      // 1. Create the package's purchase invoice first so we can stash
      //    its id on the package row. Doing it the other way around
      //    would force a follow-up UPDATE and leave a window where the
      //    package row points at NULL.
      const userId = req.user?.userId ?? null;
      const created = await createPatientBillRow({
        orgId,
        branchId,
        patientId: parsed.data.patientId,
        doctorId: null,
        billType: "physio_package",
        items: [
          {
            serviceName: `Physio Package — ${parsed.data.packageName} (${parsed.data.totalSessions} sessions)`,
            quantity: 1,
            unitRate: parsed.data.priceAmount,
            gstRate,
          },
        ],
        createdBy: userId,
      });

      const [row] = await db
        .insert(physioBillingPackagesTable)
        .values({
          orgId,
          branchId,
          patientId: parsed.data.patientId,
          episodeId: parsed.data.episodeId ?? null,
          packageName: parsed.data.packageName,
          sessionType,
          totalSessions: parsed.data.totalSessions,
          sessionsUsed: 0,
          priceAmount: String(parsed.data.priceAmount),
          gstRate: String(gstRate),
          currency: parsed.data.currency ?? "INR",
          status: "active",
          validUntil: parsed.data.validUntil ?? null,
          packageBillId: created.id,
          createdBy: userId,
        })
        .returning();
      res.status(201).json({ ...row, packageBill: { id: created.id, billNumber: created.bill_number } });
    } catch (err: any) {
      const status = err?.status ?? 500;
      if (status >= 500) req.log?.error?.({ err }, "physio package create failed");
      res.status(status).json({ code: err?.code ?? "PHYSIO_PACKAGE_CREATE_FAILED" });
    }
  },
);

const updateBody = z
  .object({
    status: z.enum(PACKAGE_STATUSES).optional(),
    validUntil: z.string().optional(),
    packageName: z.string().min(1).max(120).optional(),
  })
  .strict();

router.put(
  "/physio/packages/:id",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "configure"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      // Drizzle's `.set()` accepts a partial of the table's
      // inferred update shape; we build it incrementally so absent
      // fields aren't overwritten with undefined.
      const patch: Partial<typeof physioBillingPackagesTable.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (parsed.data.status !== undefined) patch.status = parsed.data.status;
      if (parsed.data.validUntil !== undefined) patch.validUntil = parsed.data.validUntil;
      if (parsed.data.packageName !== undefined) patch.packageName = parsed.data.packageName;
      const [row] = await db
        .update(physioBillingPackagesTable)
        .set(patch)
        .where(
          and(
            eq(physioBillingPackagesTable.id, id),
            eq(physioBillingPackagesTable.orgId, orgId),
          ),
        )
        .returning();
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err: any) {
      const status = err?.status ?? 500;
      if (status >= 500) req.log?.error?.({ err }, "physio package update failed");
      res.status(status).json({ code: "PHYSIO_PACKAGE_UPDATE_FAILED" });
    }
  },
);

export default router;
