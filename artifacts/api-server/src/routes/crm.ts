import { Router, type IRouter, type Request, type Response } from "express";
import { db, authBranchesTable, crmAccountsTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { requireAuth, requirePermission } from "../middleware/auth";
import { crmAutoSeed } from "../middleware/crm-auto-seed";
import { crmHealthRecomputeLimiter } from "../middleware/rate-limit";
import { seedCrmForOrg, _resetCrmSeedCache } from "../services/crm-seed";
import {
  getAccountHealthSnapshot,
  recomputeAccountHealthScore,
} from "../services/crm/healthScoreService";
import type { CrmActor } from "../services/crm/types";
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

/**
 * GET /api/crm/accounts/:id/health
 *
 * Latest customer-health snapshot for a single account, scoped to the
 * caller's org and branch visibility. Powers the Account 360 customer-
 * health card (see `artifacts/hims/src/pages/crm/components/HealthSlot.tsx`).
 *
 * Response contract:
 *   - 200 with the snapshot object when one exists.
 *   - 200 with `null` body when the account is in scope but has no snapshot
 *     yet (customer-success module not deployed / never run). The UI hides
 *     the card silently in this case — never raises a toast.
 *   - 200 with `null` body when the account does not exist or is outside
 *     the actor's scope. We deliberately conflate "not found" with "no
 *     snapshot" so the endpoint cannot be used to probe for which account
 *     ids exist in another org.
 *   - 400 when the id parameter is not a positive integer.
 *   - 401 / 403 when auth or RBAC fails (handled by upstream middleware).
 */
router.get(
  "/crm/accounts/:id/health",
  requirePermission("crm"),
  async (req: Request, res: Response) => {
    const callerOrgId = requireUserOrgId(req, res);
    if (callerOrgId === null) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid account id" });
      return;
    }

    const actor: CrmActor = {
      userId: req.user!.userId,
      orgId: callerOrgId,
      branchId: req.user!.branchId ?? null,
      role: req.user!.role ?? null,
    };

    try {
      const snapshot = await getAccountHealthSnapshot(actor, id);
      res.json(snapshot);
    } catch (err) {
      logger.error(
        { err, accountId: id, orgId: callerOrgId },
        "[CRM] account health fetch failed",
      );
      res.status(500).json({ error: "Failed to load account health" });
    }
  },
);

/**
 * POST /api/crm/accounts/:id/health/recompute
 *
 * On-demand health-score refresh for a single account. Health scores are
 * normally recomputed nightly by the scheduler, but reps viewing the
 * Account 360 page often want a fresh number after a save / escalation.
 *
 * Authorization
 * -------------
 * Restricted to the account's owner (`assigned_to`) or org-wide admins
 * (`org_admin` / `super_admin`). Branch admins do NOT get blanket access:
 * the visibility model already lets them view the account, but recomputes
 * cost AI calls so we keep the trigger surface narrow.
 *
 * Rate limiting
 * -------------
 * Per (user, account) via `crmHealthRecomputeLimiter` — five refreshes per
 * five-minute window. The nightly scheduler still owns the bulk recompute,
 * so this is purely a manual-refresh affordance.
 */
router.post(
  "/crm/accounts/:id/health/recompute",
  crmHealthRecomputeLimiter,
  async (req: Request, res: Response) => {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;

    const accountId = Number(req.params.id);
    if (!Number.isInteger(accountId) || accountId <= 0) {
      res.status(400).json({ error: "Invalid account id" });
      return;
    }

    // Fetch the account scoped to the caller's org. The orgId filter is the
    // tenancy guard — even an org_admin from another org cannot recompute.
    const [account] = await db
      .select()
      .from(crmAccountsTable)
      .where(
        and(
          eq(crmAccountsTable.id, accountId),
          eq(crmAccountsTable.orgId, orgId),
          isNull(crmAccountsTable.deletedAt),
        ),
      )
      .limit(1);

    if (!account) {
      res.status(404).json({ error: "Account not found" });
      return;
    }

    const role = req.user?.role;
    const userId = req.user?.userId;
    const isOrgAdmin = role === "org_admin" || role === "super_admin";
    const isOwner = !!userId && account.assignedTo === userId;
    if (!isOrgAdmin && !isOwner) {
      res.status(403).json({
        error: "Only the account owner or an org admin can recompute the health score",
      });
      return;
    }

    try {
      const result = await recomputeAccountHealthScore(account);
      res.json({ ok: true, ...result });
    } catch (err) {
      logger.error(
        { err, accountId, orgId },
        "[CRM HealthScore] Manual recompute failed",
      );
      res.status(500).json({ error: "Health score recompute failed" });
    }
  },
);

export default router;
