import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { moduleTogglesTable, authBranchesTable } from "@workspace/db";
import { and, eq, isNull, asc } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import {
  MODULE_REGISTRY,
  isKnownModuleKey,
  isRequiredModule,
} from "@workspace/shared";
import {
  ensureModuleTogglesTable,
  loadAllToggles,
  resolveAllForOrg,
  emitModuleToggleChange,
} from "../services/module-toggles";
import { requireUserOrgId } from "../lib/tenant-scope";

const router: IRouter = Router();

/**
 * RBAC gate for module-toggle CRUD. Per Task #943, only ORG Admin and
 * Super Admin may read or mutate. Branch admins, billing managers, etc.
 * are all denied — a stricter rule than the generic /admin RBAC gate that
 * lets through anyone with the `admin` permission, because flipping a
 * module off for a whole branch is an org-level governance action.
 */
function requireOrgOrSuperAdmin(req: Request, res: Response, next: () => void) {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (req.user.role !== "org_admin" && req.user.role !== "super_admin") {
    res.status(403).json({
      error: "Only Org Admin and Super Admin may manage module toggles",
    });
    return;
  }
  next();
}

/**
 * GET /api/admin/module-toggles
 *
 * Returns the registry, all stored org/branch overrides, and the resolved
 * effective state used by the Settings → Modules picker. Also returns the
 * tenant's branch list so the UI can render one column per branch.
 */
router.get(
  "/admin/module-toggles",
  requireAuth,
  requireOrgOrSuperAdmin,
  async (req: Request, res: Response) => {
    try {
      const orgId = requireUserOrgId(req, res);
      if (orgId === null) return;
      await ensureModuleTogglesTable();
      const branches = await db
        .select({ id: authBranchesTable.id, name: authBranchesTable.name })
        .from(authBranchesTable)
        .where(eq(authBranchesTable.isActive, true))
        .orderBy(asc(authBranchesTable.name));
      const branchIds = branches.map((b) => b.id);
      const resolved = await resolveAllForOrg(orgId, branchIds);
      res.json({
        modules: MODULE_REGISTRY,
        branches,
        orgOverrides: resolved.orgRows,
        branchOverrides: resolved.branchRows,
        effective: resolved.effective,
      });
    } catch (err: unknown) {
      console.error("[module-toggles GET]", err);
      res.status(500).json({ error: "Failed to load module toggles" });
    }
  },
);

const putSchema = z.object({
  moduleKey: z.string().min(1).max(50),
  /** null = org-level toggle; positive int = branch-level override. */
  branchId: z.number().int().positive().nullable(),
  isEnabled: z.boolean(),
}).strict();

/**
 * PUT /api/admin/module-toggles
 *
 * Upsert one (org, branch?, module) row. Required modules cannot be
 * disabled; the route returns 400 if a caller tries.
 */
router.put(
  "/admin/module-toggles",
  requireAuth,
  requireOrgOrSuperAdmin,
  async (req: Request, res: Response) => {
    const parsed = putSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
      return;
    }
    const { moduleKey, branchId, isEnabled } = parsed.data;
    if (!isKnownModuleKey(moduleKey)) {
      res.status(400).json({ error: `Unknown module: ${moduleKey}` });
      return;
    }
    if (!isEnabled && isRequiredModule(moduleKey)) {
      res.status(400).json({
        error: `Module '${moduleKey}' is required and cannot be disabled.`,
      });
      return;
    }
    try {
      const orgId = requireUserOrgId(req, res);
      if (orgId === null) return;
      await ensureModuleTogglesTable();
      // Validate branch belongs to org when provided.
      if (branchId != null) {
        const [b] = await db
          .select({ id: authBranchesTable.id })
          .from(authBranchesTable)
          .where(eq(authBranchesTable.id, branchId))
          .limit(1);
        if (!b) {
          res.status(404).json({ error: `Branch ${branchId} not found` });
          return;
        }
      }
      // Snapshot the pre-update state at the same scope so the
      // listener registry can short-circuit no-op flips and so
      // pause/resume helpers know whether to fire.
      const [prevRow] = await db
        .select({ isEnabled: moduleTogglesTable.isEnabled })
        .from(moduleTogglesTable)
        .where(and(
          eq(moduleTogglesTable.orgId, orgId),
          eq(moduleTogglesTable.moduleKey, moduleKey),
          branchId == null
            ? isNull(moduleTogglesTable.branchId)
            : eq(moduleTogglesTable.branchId, branchId),
        ))
        .limit(1);
      const prevEnabled = prevRow?.isEnabled ?? true; // default-on if no row
      // Race-safe upsert: try update first (matching the partial unique
      // index), then insert if no row was touched. We use two statements
      // rather than ON CONFLICT because the unique index is partial
      // (branchId NULL vs NOT NULL) and PostgreSQL won't let us reference
      // both partial indexes in a single ON CONFLICT clause. Two concurrent
      // first-writes for the same key would race (both updates miss, both
      // try to insert, second hits the partial-unique 23505); we catch that
      // and retry with a single update so the request still succeeds.
      const doUpdate = () =>
        db
          .update(moduleTogglesTable)
          .set({
            isEnabled,
            updatedBy: req.user!.userId,
            updatedAt: new Date(),
          })
          .where(and(
            eq(moduleTogglesTable.orgId, orgId),
            eq(moduleTogglesTable.moduleKey, moduleKey),
            branchId == null
              ? isNull(moduleTogglesTable.branchId)
              : eq(moduleTogglesTable.branchId, branchId),
          ))
          .returning({ id: moduleTogglesTable.id });

      const updated = await doUpdate();
      if (updated.length === 0) {
        try {
          await db.insert(moduleTogglesTable).values({
            orgId,
            branchId,
            moduleKey,
            isEnabled,
            updatedBy: req.user!.userId,
          });
        } catch (insertErr: unknown) {
          // Postgres unique_violation — a concurrent writer beat us to the
          // insert. Re-run the update so the caller's value still wins.
          const code = (insertErr as { code?: string } | null)?.code;
          if (code !== "23505") throw insertErr;
          await doUpdate();
        }
      }
      // Fire change listeners (e.g. VC subscription pause/resume).
      // Best-effort: failures inside listeners must not turn a
      // successful upsert into a 500.
      void emitModuleToggleChange({
        orgId,
        branchId,
        moduleKey,
        isEnabled,
        prevEnabled,
      });
      res.json({ ok: true, moduleKey, branchId, isEnabled });
    } catch (err: unknown) {
      console.error("[module-toggles PUT]", err);
      res.status(500).json({ error: "Failed to save toggle" });
    }
  },
);

const deleteSchema = z.object({
  moduleKey: z.string().min(1).max(50),
  branchId: z.coerce.number().int().positive().optional(),
});

/**
 * DELETE /api/admin/module-toggles?moduleKey=…&branchId=…
 *
 * Clears an explicit override row so the resolver falls back to the next
 * level (branch override → org default → registry default).
 */
router.delete(
  "/admin/module-toggles",
  requireAuth,
  requireOrgOrSuperAdmin,
  async (req: Request, res: Response) => {
    const parsed = deleteSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid query", details: parsed.error.flatten() });
      return;
    }
    const { moduleKey, branchId } = parsed.data;
    if (!isKnownModuleKey(moduleKey)) {
      res.status(400).json({ error: `Unknown module: ${moduleKey}` });
      return;
    }
    try {
      const orgId = requireUserOrgId(req, res);
      if (orgId === null) return;
      await ensureModuleTogglesTable();
      const removed = await db
        .delete(moduleTogglesTable)
        .where(and(
          eq(moduleTogglesTable.orgId, orgId),
          eq(moduleTogglesTable.moduleKey, moduleKey),
          branchId == null
            ? isNull(moduleTogglesTable.branchId)
            : eq(moduleTogglesTable.branchId, branchId),
        ))
        .returning({ id: moduleTogglesTable.id });
      res.json({ ok: true, removed: removed.length });
    } catch (err: unknown) {
      console.error("[module-toggles DELETE]", err);
      res.status(500).json({ error: "Failed to clear toggle" });
    }
  },
);

export default router;
export { loadAllToggles };
