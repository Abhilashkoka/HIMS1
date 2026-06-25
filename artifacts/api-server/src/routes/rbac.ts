import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import {
  rbacModulesTable, rbacScreensTable, rbacTabsTable, rbacActionsTable,
  rbacRolesTable, rbacPermissionsTable, rbacUserRolesTable,
  authUsersTable,
} from "@workspace/db";
import { and, eq, asc, sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { authBranchesTable } from "@workspace/db";
import {
  getUserPermissionMap, invalidateUserCache, invalidateAllCaches,
  getRecentAuditLogs, logAdminMutation, getUserBranchScope,
} from "../services/rbac/engine";
import { disabledModulesForCaller, ensureModuleTogglesTable } from "../services/module-toggles";
import { getMchSettings, mchScopesForSpecialty } from "../services/mch/settings";
import { getUserOrgId, requireUserOrgId } from "../lib/tenant-scope";

/**
 * Legacy fallback used only by GET handlers when the JWT predates
 * Phase-2b and carries no `orgId`. Writes are guarded by
 * `requireUserOrgId` (which also matches the fail-closed gate in
 * `requireAuth` for non-GET methods), so legacy callers can still
 * read but can never accidentally mutate org 1's data.
 */
const LEGACY_ORG_ID = 1; // tenant-leak-guard:allow read-only legacy-JWT fallback (Task #1178); writes use requireUserOrgId

function readOrgId(req: Request): number {
  return getUserOrgId(req) ?? LEGACY_ORG_ID;
}

const router: IRouter = Router();

function isAdmin(req: Request) {
  return req.user?.role === "super_admin" || req.user?.role === "org_admin";
}

function requireAdmin(req: Request, res: Response, next: any) {
  if (!isAdmin(req)) { res.status(403).json({ error: "Admin access required" }); return; }
  next();
}

function auditCtx(req: Request, orgId: number) {
  return {
    orgId,
    userId: req.user!.userId,
    userName: req.user!.username,
    ipAddress: req.ip,
    userAgent: req.headers["user-agent"]?.toString(),
    apiEndpoint: req.originalUrl,
    httpMethod: req.method,
  };
}

// ── PUBLIC (authed) ─────────────────────────────
router.get("/auth/permissions", requireAuth, async (req: Request, res: Response) => {
  try {
    if (!req.user) { res.status(401).json({ error: "Auth required" }); return; }
    const orgId = readOrgId(req);
    const allBranches = await db.select({ id: authBranchesTable.id, name: authBranchesTable.name })
      .from(authBranchesTable).where(eq(authBranchesTable.isActive, true)).orderBy(asc(authBranchesTable.name));
    await ensureModuleTogglesTable();
    let mchScopes: string[] | undefined;
    try {
      const mchSettings = await getMchSettings(orgId);
      if (mchSettings.mchModuleEnabled && mchSettings.mchAutoActivateBySpecialty) {
        const empRow = await db.execute(
          sql`SELECT d.specialization
              FROM auth_users au
              LEFT JOIN hr_employees he ON he.id = au.employee_id
              LEFT JOIN doctors d ON d.id = he.doctor_id
              WHERE au.id = ${req.user.userId} LIMIT 1`,
        );
        const spec = (empRow as any).rows?.[0]?.specialization as string | null;
        if (spec) {
          const userRole = req.user.role;
          const scopes = mchScopesForSpecialty(spec, userRole);
          if (scopes.length > 0) mchScopes = scopes;
        }
      }
    } catch (_e) { /* non-fatal */ }

    if (isAdmin(req)) {
      const disabledModules = await disabledModulesForCaller(orgId, allBranches.map(b => b.id));
      res.json({
        admin: true, permissions: {},
        allowedBranchIds: null,
        branches: allBranches,
        disabledModules,
        ...(mchScopes ? { mchScopes } : {}),
      });
      return;
    }
    const perms = await getUserPermissionMap(req.user.userId, orgId);
    const scope = await getUserBranchScope(req.user.userId, orgId);
    const visibleBranches = scope === null ? allBranches : allBranches.filter(b => scope.includes(b.id));
    const disabledModules = await disabledModulesForCaller(
      orgId,
      scope === null ? null : scope,
    );
    res.json({
      admin: false, permissions: perms,
      allowedBranchIds: scope,
      branches: visibleBranches,
      disabledModules,
      ...(mchScopes ? { mchScopes } : {}),
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Lightweight module list for any authenticated user. Used by the appearance
// settings to populate the per-module tab-style picker so newly-added modules
// show up automatically without redeploys.
router.get("/rbac/modules", requireAuth, async (_req, res) => {
  try {
    const rows = await db
      .select({
        moduleKey: rbacModulesTable.moduleKey,
        moduleName: rbacModulesTable.moduleName,
        icon: rbacModulesTable.icon,
        displayOrder: rbacModulesTable.displayOrder,
        isActive: rbacModulesTable.isActive,
      })
      .from(rbacModulesTable)
      .where(eq(rbacModulesTable.isActive, true))
      .orderBy(asc(rbacModulesTable.displayOrder));
    res.json({ modules: rows });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ── ADMIN: structure ────────────────────────────
router.get("/admin/rbac/structure", requireAuth, requireAdmin, async (_req, res) => {
  try {
    const [modules, screens, tabs, actions] = await Promise.all([
      db.select().from(rbacModulesTable).orderBy(asc(rbacModulesTable.displayOrder)),
      db.select().from(rbacScreensTable).orderBy(asc(rbacScreensTable.displayOrder)),
      db.select().from(rbacTabsTable).orderBy(asc(rbacTabsTable.displayOrder)),
      db.select().from(rbacActionsTable).orderBy(asc(rbacActionsTable.displayOrder)),
    ]);
    const tabsByScreen: Record<number, typeof tabs> = {};
    for (const t of tabs) (tabsByScreen[t.screenId] ||= []).push(t);
    const screensByModule: Record<number, any[]> = {};
    for (const s of screens) (screensByModule[s.moduleId] ||= []).push({ ...s, tabs: tabsByScreen[s.id] || [] });
    const out = modules.map(m => ({ ...m, screens: screensByModule[m.id] || [] }));
    res.json({ modules: out, actions });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── ADMIN: roles CRUD (org-scoped) ──────────────
router.get("/admin/rbac/roles", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = readOrgId(req);
    const roles = await db.select().from(rbacRolesTable)
      .where(eq(rbacRolesTable.orgId, orgId))
      .orderBy(asc(rbacRolesTable.roleName));
    res.json({ roles });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/admin/rbac/roles", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const { roleKey, roleName, description, color, parentRoleId } = req.body;
    if (!roleKey || !roleName) { res.status(400).json({ error: "roleKey and roleName required" }); return; }
    const [role] = await db.insert(rbacRolesTable).values({
      orgId, roleKey, roleName, description, color: color || "#6B7280",
      parentRoleId: parentRoleId || null, isSystemRole: false, isActive: true,
      createdBy: req.user!.userId,
    }).returning();
    await logAdminMutation({ ...auditCtx(req, orgId), actionKey: "role_create", resourceId: role.id, reason: roleKey });
    res.json({ role });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.put("/admin/rbac/roles/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const id = Number(req.params.id);
    const { roleName, description, color, parentRoleId, isActive } = req.body;
    const [existing] = await db.select().from(rbacRolesTable)
      .where(and(eq(rbacRolesTable.id, id), eq(rbacRolesTable.orgId, orgId))).limit(1);
    if (!existing) { res.status(404).json({ error: "Role not found" }); return; }
    if (existing.isSystemRole) { res.status(403).json({ error: "Cannot edit system role" }); return; }
    const [role] = await db.update(rbacRolesTable).set({
      roleName: roleName ?? existing.roleName,
      description: description ?? existing.description,
      color: color ?? existing.color,
      parentRoleId: parentRoleId === undefined ? existing.parentRoleId : parentRoleId,
      isActive: isActive ?? existing.isActive,
      updatedBy: req.user!.userId, updatedAt: new Date(),
    }).where(and(eq(rbacRolesTable.id, id), eq(rbacRolesTable.orgId, orgId))).returning();
    await invalidateAllCaches();
    await logAdminMutation({ ...auditCtx(req, orgId), actionKey: "role_update", resourceId: id, reason: existing.roleKey });
    res.json({ role });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.delete("/admin/rbac/roles/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const id = Number(req.params.id);
    const [existing] = await db.select().from(rbacRolesTable)
      .where(and(eq(rbacRolesTable.id, id), eq(rbacRolesTable.orgId, orgId))).limit(1);
    if (!existing) { res.status(404).json({ error: "Role not found" }); return; }
    if (existing.isSystemRole) { res.status(403).json({ error: "Cannot delete system role" }); return; }
    await db.delete(rbacRolesTable).where(and(eq(rbacRolesTable.id, id), eq(rbacRolesTable.orgId, orgId)));
    await invalidateAllCaches();
    await logAdminMutation({ ...auditCtx(req, orgId), actionKey: "role_delete", resourceId: id, reason: existing.roleKey });
    res.json({ success: true });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── ADMIN: role permissions ─────────────────────
router.get("/admin/rbac/roles/:id/permissions", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = readOrgId(req);
    const id = Number(req.params.id);
    const [role] = await db.select().from(rbacRolesTable)
      .where(and(eq(rbacRolesTable.id, id), eq(rbacRolesTable.orgId, orgId))).limit(1);
    if (!role) { res.status(404).json({ error: "Role not found" }); return; }
    const perms = await db.select().from(rbacPermissionsTable).where(eq(rbacPermissionsTable.roleId, id));
    res.json({ permissions: perms });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.put("/admin/rbac/roles/:id/permissions", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const id = Number(req.params.id);
    const { permissions } = req.body as { permissions: { moduleId: number; screenId: number | null; tabId: number | null; actionId: number; isAllowed: boolean }[] };
    if (!Array.isArray(permissions)) { res.status(400).json({ error: "permissions array required" }); return; }
    const [role] = await db.select().from(rbacRolesTable)
      .where(and(eq(rbacRolesTable.id, id), eq(rbacRolesTable.orgId, orgId))).limit(1);
    if (!role) { res.status(404).json({ error: "Role not found" }); return; }
    if (role.roleKey === "super_admin") { res.status(403).json({ error: "Cannot modify super_admin permissions" }); return; }

    // Atomic replace: delete + insert in single transaction.
    await db.transaction(async (tx) => {
      await tx.delete(rbacPermissionsTable).where(eq(rbacPermissionsTable.roleId, id));
      if (permissions.length) {
        const rows = permissions.map(p => ({
          roleId: id, moduleId: p.moduleId, screenId: p.screenId || null, tabId: p.tabId || null,
          actionId: p.actionId, isAllowed: p.isAllowed, createdBy: req.user!.userId,
        }));
        for (let i = 0; i < rows.length; i += 200) {
          await tx.insert(rbacPermissionsTable).values(rows.slice(i, i + 200));
        }
      }
    });
    await invalidateAllCaches();
    await logAdminMutation({ ...auditCtx(req, orgId), actionKey: "permissions_write", resourceId: id, reason: `${role.roleKey} (${permissions.length} entries)` });
    res.json({ success: true, count: permissions.length });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── ADMIN: user-role assignment ─────────────────
router.get("/admin/rbac/users", requireAuth, requireAdmin, async (_req, res) => {
  try {
    const users = await db.select({
      id: authUsersTable.id, username: authUsersTable.username, fullName: authUsersTable.fullName,
      email: authUsersTable.email, role: authUsersTable.role, isActive: authUsersTable.isActive,
    }).from(authUsersTable).orderBy(asc(authUsersTable.username));
    res.json({ users });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/admin/rbac/users/:userId/roles", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = readOrgId(req);
    const userId = Number(req.params.userId);
    const rows = await db.select({
      id: rbacUserRolesTable.id, roleId: rbacUserRolesTable.roleId, isPrimary: rbacUserRolesTable.isPrimary,
      branchId: rbacUserRolesTable.branchId, branchIds: rbacUserRolesTable.branchIds,
      validFrom: rbacUserRolesTable.validFrom,
      validUntil: rbacUserRolesTable.validUntil, isActive: rbacUserRolesTable.isActive,
      roleKey: rbacRolesTable.roleKey, roleName: rbacRolesTable.roleName, color: rbacRolesTable.color,
    }).from(rbacUserRolesTable)
      .leftJoin(rbacRolesTable, eq(rbacRolesTable.id, rbacUserRolesTable.roleId))
      .where(and(eq(rbacUserRolesTable.userId, userId), eq(rbacUserRolesTable.orgId, orgId)));
    res.json({ assignments: rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/admin/rbac/branches", requireAuth, requireAdmin, async (_req, res) => {
  try {
    const branches = await db.select({
      id: authBranchesTable.id, name: authBranchesTable.name, isActive: authBranchesTable.isActive,
    }).from(authBranchesTable).orderBy(asc(authBranchesTable.name));
    res.json({ branches });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/admin/rbac/users/:userId/roles", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const userId = Number(req.params.userId);
    const { roleId, branchId, branchIds, validUntil, isPrimary } = req.body as {
      roleId: number; branchId?: number | null; branchIds?: number[] | null;
      validUntil?: string | null; isPrimary?: boolean;
    };
    if (!roleId) { res.status(400).json({ error: "roleId required" }); return; }
    // Validate role belongs to org
    const [role] = await db.select().from(rbacRolesTable)
      .where(and(eq(rbacRolesTable.id, roleId), eq(rbacRolesTable.orgId, orgId))).limit(1);
    if (!role) { res.status(404).json({ error: "Role not found in this org" }); return; }

    // Normalize branch payload.
    // - branchIds === null (explicit) OR omitted with no branchId → all branches (org-wide)
    // - branchIds === [] → REJECTED (would be a footgun: empty list previously fell back to "all branches",
    //   creating a privilege-escalation path where unchecking everything granted org-wide access).
    // - branchIds = [n,...] → explicit allow list
    let normalizedBranchIds: number[] | null = null;
    let normalizedBranchId: number | null = null;
    if (Array.isArray(branchIds)) {
      const cleaned = branchIds.map(n => Number(n)).filter(n => Number.isFinite(n) && n > 0);
      if (cleaned.length === 0) {
        res.status(400).json({ error: "branchIds cannot be an empty array. Send null for org-wide scope, or include at least one branchId." });
        return;
      }
      normalizedBranchIds = cleaned;
      // Also pin the single branchId for legacy callers if the list has one item.
      if (cleaned.length === 1) normalizedBranchId = cleaned[0];
    } else if (branchId != null) {
      normalizedBranchId = Number(branchId);
      normalizedBranchIds = [Number(branchId)];
    }

    const [existing] = await db.select().from(rbacUserRolesTable).where(and(
      eq(rbacUserRolesTable.userId, userId), eq(rbacUserRolesTable.roleId, roleId), eq(rbacUserRolesTable.orgId, orgId),
    )).limit(1);
    if (existing) {
      await db.update(rbacUserRolesTable).set({
        branchId: normalizedBranchId, branchIds: normalizedBranchIds,
        validUntil: validUntil ?? null,
        isPrimary: !!isPrimary, isActive: true,
      }).where(eq(rbacUserRolesTable.id, existing.id));
    } else {
      await db.insert(rbacUserRolesTable).values({
        userId, roleId, orgId,
        branchId: normalizedBranchId, branchIds: normalizedBranchIds,
        validUntil: validUntil ?? null, isPrimary: !!isPrimary,
        assignedBy: req.user!.userId, isActive: true,
      });
    }
    await invalidateUserCache(userId, orgId);
    const scopeDesc = normalizedBranchIds === null ? "all branches" : `branches=[${normalizedBranchIds.join(",")}]`;
    await logAdminMutation({ ...auditCtx(req, orgId), actionKey: "user_role_assign", resourceId: userId, reason: `role=${role.roleKey} (${scopeDesc})` });
    res.json({ success: true });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.delete("/admin/rbac/users/:userId/roles/:roleId", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const userId = Number(req.params.userId);
    const roleId = Number(req.params.roleId);
    await db.delete(rbacUserRolesTable).where(and(
      eq(rbacUserRolesTable.userId, userId), eq(rbacUserRolesTable.roleId, roleId), eq(rbacUserRolesTable.orgId, orgId),
    ));
    await invalidateUserCache(userId, orgId);
    await logAdminMutation({ ...auditCtx(req, orgId), actionKey: "user_role_revoke", resourceId: userId, reason: `roleId=${roleId}` });
    res.json({ success: true });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── ADMIN: audit log ────────────────────────────
const SAFE_KEY = /^[a-z0-9_]{1,64}$/i;
function safeKey(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return SAFE_KEY.test(t) ? t : undefined;
}

function parseIsoTs(v: unknown): Date | undefined {
  if (typeof v !== "string" || !v.trim()) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

router.get("/admin/rbac/audit-logs", requireAuth, requireAdmin, async (req, res) => {
  try {
    const orgId = readOrgId(req);
    const limit = Math.min(Number(req.query.limit) || 200, 500);
    const moduleKey = safeKey(req.query.moduleKey);
    const actionKey = safeKey(req.query.actionKey);
    const from = parseIsoTs(req.query.from);
    const to = parseIsoTs(req.query.to);
    const logs = await getRecentAuditLogs(orgId, limit, { moduleKey, actionKey, from, to });
    res.json({ logs });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

export default router;
