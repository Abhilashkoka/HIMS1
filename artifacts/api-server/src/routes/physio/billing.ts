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
import { and, desc, eq, sql } from "drizzle-orm";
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

/**
 * GET /physio/packages/stats — manager rollup for the dashboard widget.
 *
 * Surfaces the operational value of the package records:
 *   • activePackages   — count of status='active' packages (org-scoped)
 *   • expiringSoon     — active packages whose valid_until lands in the
 *                        next 14 days (NULL expiry never counts)
 *   • sessionsOwed     — Σ(total_sessions − sessions_used) over active
 *                        packages (clamped at 0 so an over-consumed
 *                        package can't go negative)
 *   • revenueThisMonth — Σ net_amount of physio_session + physio_package
 *                        bills with bill_date in the current calendar
 *                        month (cancelled/draft bills excluded)
 *   • packages         — the active packages, soonest-expiring first
 *                        (NULL expiry sorts last) for the drill-down list
 *
 * Org-scoped only, matching the rest of this router (the package list
 * endpoint is not branch-scoped, so the stats stay consistent with the
 * data the same screen already shows).
 */
router.get(
  "/physio/packages/stats",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);

      const pkgAggRes = await db.execute(sql`
        SELECT
          COUNT(*) FILTER (WHERE status='active')                          AS active_packages,
          COUNT(*) FILTER (
            WHERE status='active' AND valid_until IS NOT NULL
              AND valid_until BETWEEN CURRENT_DATE AND CURRENT_DATE + 14
          )                                                                AS expiring_soon,
          COALESCE(
            SUM(GREATEST(total_sessions - sessions_used, 0))
              FILTER (WHERE status='active'),
            0
          )                                                                AS sessions_owed
        FROM physio_billing_packages
        WHERE org_id = ${orgId}
      `);
      const pkgAgg = (pkgAggRes.rows as Array<Record<string, unknown>>)[0] ?? {};

      const revAggRes = await db.execute(sql`
        SELECT COALESCE(SUM(net_amount), 0)::float AS revenue
        FROM patient_bills
        WHERE org_id = ${orgId}
          AND bill_type IN ('physio_session', 'physio_package')
          AND is_cancelled = FALSE
          AND is_draft = FALSE
          AND bill_date >= date_trunc('month', now())
          AND bill_date < date_trunc('month', now()) + interval '1 month'
      `);
      const revAgg = (revAggRes.rows as Array<Record<string, unknown>>)[0] ?? {};

      const packages = await db
        .select()
        .from(physioBillingPackagesTable)
        .where(
          and(
            eq(physioBillingPackagesTable.orgId, orgId),
            eq(physioBillingPackagesTable.status, "active"),
          ),
        )
        .orderBy(sql`${physioBillingPackagesTable.validUntil} ASC NULLS LAST`);

      res.json({
        activePackages: Number(pkgAgg.active_packages ?? 0),
        expiringSoon: Number(pkgAgg.expiring_soon ?? 0),
        sessionsOwed: Number(pkgAgg.sessions_owed ?? 0),
        revenueThisMonth: Number(revAgg.revenue ?? 0),
        packages,
      });
    } catch (err: any) {
      const status = err?.status ?? 500;
      if (status >= 500) req.log?.error?.({ err }, "physio package stats failed");
      res.status(status).json({ code: "PHYSIO_PACKAGE_STATS_FAILED" });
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

/**
 * Patient-scoped physio bill listing — Task #1071.
 *
 * Surfaces every `physio_session` and `physio_package` bill written for
 * a patient so front-desk / physio staff can review and reprint them
 * from inside the physio module instead of cross-navigating to the
 * general billing screen.
 *
 * Org isolation: `patient_bills.org_id` is unreliable (it defaults to 1
 * and `createPatientBillRow` never sets it), so we derive the eligible
 * bill ids from the physio tables that DO carry `org_id` — package rows
 * (`physio_billing_packages.package_bill_id`) and session notes
 * (`physio_session_notes.billing_item_id`). The `bill_type` IN-filter is
 * defensive belt-and-braces. Package rows are left-joined back so the UI
 * can show "X of Y sessions consumed" next to the originating bill.
 */
router.get(
  "/physio/billing/patient/:patientId",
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
      const result = await db.execute(sql`
        SELECT pb.id,
               pb.bill_number          AS "billNumber",
               pb.bill_type            AS "billType",
               pb.subtotal,
               pb.discount_amount      AS "discountAmount",
               pb.gst_amount           AS "gstAmount",
               pb.net_amount           AS "netAmount",
               pb.amount_paid          AS "amountPaid",
               pb.balance_due          AS "balanceDue",
               pb.payment_status       AS "paymentStatus",
               pb.is_cancelled         AS "isCancelled",
               pb.created_at           AS "createdAt",
               pb.items,
               pkg.id                  AS "packageId",
               pkg.package_name        AS "packageName",
               pkg.total_sessions      AS "packageTotalSessions",
               pkg.sessions_used       AS "packageSessionsUsed",
               pkg.status              AS "packageStatus"
          FROM patient_bills pb
          LEFT JOIN physio_billing_packages pkg
            ON pkg.package_bill_id = pb.id AND pkg.org_id = ${orgId}
         WHERE pb.patient_id = ${patientId}
           AND pb.bill_type IN ('physio_session', 'physio_package')
           AND pb.id IN (
             SELECT package_bill_id
               FROM physio_billing_packages
              WHERE org_id = ${orgId}
                AND patient_id = ${patientId}
                AND package_bill_id IS NOT NULL
             UNION
             SELECT billing_item_id
               FROM physio_session_notes
              WHERE org_id = ${orgId}
                AND patient_id = ${patientId}
                AND billing_item_id IS NOT NULL
           )
         ORDER BY pb.created_at DESC
      `);
      res.json({ bills: result.rows });
    } catch (err: any) {
      const status = err?.status ?? 500;
      if (status >= 500) req.log?.error?.({ err }, "physio patient bills list failed");
      res.status(status).json({ code: "PHYSIO_PATIENT_BILLS_LIST_FAILED" });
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
