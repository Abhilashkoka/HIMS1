import { Router, type IRouter, type Request, type Response } from "express";
import { db, authBranchesTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { requireAuth, requirePermission } from "../middleware/auth";
import { crmAutoSeed } from "../middleware/crm-auto-seed";
import { seedCrmForOrg, _resetCrmSeedCache } from "../services/crm-seed";
import { requireUserOrgId } from "../lib/tenant-scope";
import { logger } from "../lib/logger";

const router: IRouter = Router();

/**
 * Every CRM route is auto-seeded on first touch (per org, per process).
 * `requireAuth` runs first so we have a JWT-derived orgId to scope to.
 */
router.use("/crm", requireAuth, crmAutoSeed);

/**
 * POST /api/crm/bootstrap
 *
 * Admin-only re-trigger of the CRM seed. Idempotent — safe to call any
 * number of times. Defaults to the caller's org, but org_admin / super_admin
 * may target a different org via `?orgId=` (handy for ops re-runs after a
 * partial migration). The `branchId` body field is optional and only
 * affects the default sales team's `branch_id`.
 */
router.post(
  "/crm/bootstrap",
  requirePermission("crm"),
  async (req: Request, res: Response) => {
    const callerOrgId = requireUserOrgId(req, res);
    if (callerOrgId === null) return;

    const role = req.user?.role;
    const isOrgWideAdmin = role === "org_admin" || role === "super_admin";

    let targetOrgId = callerOrgId;
    const rawTarget = req.query.orgId ?? req.body?.orgId;
    if (rawTarget !== undefined && rawTarget !== null && rawTarget !== "") {
      const parsed = Number(rawTarget);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ error: "Invalid orgId" });
        return;
      }
      if (parsed !== callerOrgId && !isOrgWideAdmin) {
        res.status(403).json({ error: "Cannot bootstrap CRM for another organisation" });
        return;
      }
      targetOrgId = parsed;
    }

    let branchId: number | null = null;
    const rawBranch = req.body?.branchId;
    if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
      const parsed = Number(rawBranch);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ error: "Invalid branchId" });
        return;
      }
      // Tenancy guard: the branch must belong to the org we're seeding —
      // otherwise we'd plant a default sales team that links a branch from
      // a different tenant, violating multi-tenant integrity.
      const [branch] = await db
        .select({ id: authBranchesTable.id, orgId: authBranchesTable.orgId })
        .from(authBranchesTable)
        .where(and(
          eq(authBranchesTable.id, parsed),
          eq(authBranchesTable.orgId, targetOrgId),
        ))
        .limit(1);
      if (!branch) {
        res.status(400).json({ error: "branchId does not belong to the target organisation" });
        return;
      }
      branchId = parsed;
    }

    try {
      // Force a re-run by clearing only this org's cache entry. We re-use
      // the test helper because it's the cheapest correct option (clearing
      // the whole map does no harm — it just means other orgs will re-run
      // their cheap idempotent seed on the next first-touch call).
      _resetCrmSeedCache();
      const result = await seedCrmForOrg(
        targetOrgId,
        branchId,
        req.user?.userId ?? null,
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      logger.error({ err, targetOrgId }, "[CRM Seed] Manual bootstrap failed");
      res.status(500).json({ error: "CRM bootstrap failed" });
    }
  },
);

export default router;
