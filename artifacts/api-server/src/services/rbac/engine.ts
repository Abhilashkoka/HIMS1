import { db } from "@workspace/db";
import {
  rbacModulesTable, rbacScreensTable, rbacTabsTable, rbacActionsTable,
  rbacRolesTable, rbacPermissionsTable, rbacUserRolesTable, rbacAuditLogsTable,
} from "@workspace/db";
import { and, eq, gte, isNull, lte, or, inArray, desc } from "drizzle-orm";
import { getCacheAdapter } from "../../lib/cache";

const CACHE_TTL_MS = 5 * 60 * 1000;

// All cache keys live under these prefixes so per-user invalidation can be
// implemented as a prefix-scan (works for both Memory and Redis adapters).
const PERM_PREFIX = "rbac:perm";
const PERMMAP_PREFIX = "rbac:permmap";
const ROLES_PREFIX = "rbac:roles";
const BSCOPE_PREFIX = "rbac:bscope";

const cache = () => getCacheAdapter();

export interface PermResult {
  allowed: boolean;
  reason: string;
  conditions: any | null;
}

export async function invalidateUserCache(userId: number, orgId = 1): Promise<void> {
  const c = cache();
  await Promise.all([
    c.delByPrefix(`${PERM_PREFIX}:${userId}:${orgId}:`),
    c.del(`${PERMMAP_PREFIX}:${userId}:${orgId}`),
    c.del(`${ROLES_PREFIX}:${userId}:${orgId}`),
    c.del(`${BSCOPE_PREFIX}:${userId}:${orgId}`),
  ]);
}

export async function invalidateAllCaches(): Promise<void> {
  const c = cache();
  await Promise.all([
    c.delByPrefix(`${PERM_PREFIX}:`),
    c.delByPrefix(`${PERMMAP_PREFIX}:`),
    c.delByPrefix(`${ROLES_PREFIX}:`),
    c.delByPrefix(`${BSCOPE_PREFIX}:`),
  ]);
}

type ActiveUserRole = { roleId: number; branchId: number | null; branchIds: number[] | null };

async function getActiveUserRoles(userId: number, orgId: number): Promise<ActiveUserRole[]> {
  const cacheKey = `${ROLES_PREFIX}:${userId}:${orgId}`;
  const cached = await cache().get<ActiveUserRole[]>(cacheKey);
  if (cached) return cached;

  const today = new Date().toISOString().slice(0, 10);
  const rows = await db.select({
    roleId: rbacUserRolesTable.roleId,
    branchId: rbacUserRolesTable.branchId,
    branchIds: rbacUserRolesTable.branchIds,
  }).from(rbacUserRolesTable).where(and(
    eq(rbacUserRolesTable.userId, userId),
    eq(rbacUserRolesTable.orgId, orgId),
    eq(rbacUserRolesTable.isActive, true),
    or(isNull(rbacUserRolesTable.validUntil), gte(rbacUserRolesTable.validUntil, today)),
  ));
  await cache().set(cacheKey, rows, CACHE_TTL_MS);
  return rows;
}

/**
 * Returns the set of branch IDs the user is allowed to operate on.
 *   - `null`  → all branches (no restriction)
 *   - `[...]` → explicit list (may be empty if no scope is granted)
 *
 * Semantics across multiple user_roles rows:
 *   - If ANY active row has branchIds=NULL AND branchId=NULL  → all branches.
 *   - Else union of (branchIds[] ∪ {branchId}) across rows.
 *
 * Falls back to authUsersTable.branchId if the user has no rbac rows (legacy).
 *
 * NOTE on cache representation: `null` (all branches) is stored as the
 * string sentinel "__ALL__" because Redis JSON-encodes/decodes `null` and we
 * need to distinguish "cached: all branches" from "no cached value".
 */
type CachedBranchScope = number[] | "__ALL__";

export async function getUserBranchScope(userId: number, orgId = 1): Promise<number[] | null> {
  const cacheKey = `${BSCOPE_PREFIX}:${userId}:${orgId}`;
  const cached = await cache().get<CachedBranchScope>(cacheKey);
  if (cached !== undefined) return cached === "__ALL__" ? null : cached;

  const rows = await getActiveUserRoles(userId, orgId);
  if (!rows.length) {
    const { authUsersTable } = await import("@workspace/db");
    const [u] = await db.select({ branchId: authUsersTable.branchId })
      .from(authUsersTable).where(eq(authUsersTable.id, userId)).limit(1);
    const scope: number[] | null = u?.branchId ? [u.branchId] : null;
    await cache().set<CachedBranchScope>(cacheKey, scope === null ? "__ALL__" : scope, CACHE_TTL_MS);
    return scope;
  }

  const union = new Set<number>();
  for (const r of rows) {
    const ids = r.branchIds ?? null;
    const single = r.branchId;
    if ((ids == null || ids.length === 0) && single == null) {
      await cache().set<CachedBranchScope>(cacheKey, "__ALL__", CACHE_TTL_MS);
      return null;
    }
    if (ids && ids.length) for (const b of ids) union.add(Number(b));
    if (single != null) union.add(Number(single));
  }
  const scope = [...union].sort((a, b) => a - b);
  await cache().set<CachedBranchScope>(cacheKey, scope, CACHE_TTL_MS);
  return scope;
}

async function resolveRoleChain(roleIds: number[]): Promise<number[]> {
  const resolved = new Set<number>(roleIds);
  const queue = [...roleIds];
  while (queue.length) {
    const id = queue.pop()!;
    const [r] = await db.select({ parentRoleId: rbacRolesTable.parentRoleId })
      .from(rbacRolesTable).where(eq(rbacRolesTable.id, id)).limit(1);
    if (r?.parentRoleId && !resolved.has(r.parentRoleId)) {
      resolved.add(r.parentRoleId);
      queue.push(r.parentRoleId);
    }
  }
  return [...resolved];
}

export async function hasPermission(
  userId: number, orgId: number,
  moduleKey: string, screenKey: string | null, tabKey: string | null, actionKey: string,
): Promise<PermResult> {
  const cacheKey = `${PERM_PREFIX}:${userId}:${orgId}:${moduleKey}:${screenKey || ""}:${tabKey || ""}:${actionKey}`;
  const cached = await cache().get<PermResult>(cacheKey);
  if (cached) return cached;

  const userRoles = await getActiveUserRoles(userId, orgId);
  if (!userRoles.length) {
    const r: PermResult = { allowed: false, reason: "No roles assigned", conditions: null };
    await cache().set(cacheKey, r, CACHE_TTL_MS); return r;
  }
  const allRoleIds = await resolveRoleChain(userRoles.map(u => u.roleId));

  const [moduleRow] = await db.select().from(rbacModulesTable).where(eq(rbacModulesTable.moduleKey, moduleKey)).limit(1);
  const [actionRow] = await db.select().from(rbacActionsTable).where(eq(rbacActionsTable.actionKey, actionKey)).limit(1);
  if (!moduleRow || !actionRow) {
    const r: PermResult = { allowed: false, reason: "Unknown module or action", conditions: null };
    await cache().set(cacheKey, r, CACHE_TTL_MS); return r;
  }
  let screenRow: { id: number } | undefined;
  if (screenKey) {
    [screenRow] = await db.select({ id: rbacScreensTable.id }).from(rbacScreensTable)
      .where(and(eq(rbacScreensTable.moduleId, moduleRow.id), eq(rbacScreensTable.screenKey, screenKey))).limit(1);
  }
  let tabRow: { id: number } | undefined;
  if (tabKey && screenRow) {
    [tabRow] = await db.select({ id: rbacTabsTable.id }).from(rbacTabsTable)
      .where(and(eq(rbacTabsTable.screenId, screenRow.id), eq(rbacTabsTable.tabKey, tabKey))).limit(1);
  }

  const perms = await db.select().from(rbacPermissionsTable).where(and(
    inArray(rbacPermissionsTable.roleId, allRoleIds),
    eq(rbacPermissionsTable.moduleId, moduleRow.id),
    eq(rbacPermissionsTable.actionId, actionRow.id),
  ));

  const relevant = perms.filter(p => {
    if (p.screenId == null && p.tabId == null) return true;
    if (screenRow && p.screenId === screenRow.id && p.tabId == null) return true;
    if (tabRow && p.tabId === tabRow.id) return true;
    return false;
  });

  let result: PermResult = { allowed: false, reason: "No permission found", conditions: null };
  for (const p of relevant) {
    if (!p.isAllowed) {
      result = { allowed: false, reason: "Explicitly denied", conditions: null };
      break;
    }
    result = { allowed: true, reason: "Permitted", conditions: p.conditions || null };
  }
  await cache().set(cacheKey, result, CACHE_TTL_MS);
  return result;
}

export async function getUserPermissionMap(userId: number, orgId = 1): Promise<Record<string, boolean>> {
  const cacheKey = `${PERMMAP_PREFIX}:${userId}:${orgId}`;
  const cached = await cache().get<Record<string, boolean>>(cacheKey);
  if (cached) return cached;

  const userRoles = await getActiveUserRoles(userId, orgId);
  if (!userRoles.length) { await cache().set(cacheKey, {}, CACHE_TTL_MS); return {}; }
  const allRoleIds = await resolveRoleChain(userRoles.map(u => u.roleId));

  const perms = await db.select().from(rbacPermissionsTable).where(inArray(rbacPermissionsTable.roleId, allRoleIds));

  const [modules, screens, tabs, actions] = await Promise.all([
    db.select().from(rbacModulesTable),
    db.select().from(rbacScreensTable),
    db.select().from(rbacTabsTable),
    db.select().from(rbacActionsTable),
  ]);

  const modById = new Map(modules.map(m => [m.id, m]));
  const scrById = new Map(screens.map(s => [s.id, s]));
  const tabById = new Map(tabs.map(t => [t.id, t]));
  const actById = new Map(actions.map(a => [a.id, a]));

  type Cell = { moduleKey: string; screenKey: string | null; tabKey: string | null; actionKey: string; isAllowed: boolean };
  const merged = new Map<string, { allow: boolean; deny: boolean; cell: Cell }>();
  for (const p of perms) {
    const m = modById.get(p.moduleId); if (!m) continue;
    const a = actById.get(p.actionId); if (!a) continue;
    const sc = p.screenId ? scrById.get(p.screenId) : null;
    const tb = p.tabId ? tabById.get(p.tabId) : null;
    const cell: Cell = {
      moduleKey: m.moduleKey, screenKey: sc?.screenKey || null, tabKey: tb?.tabKey || null,
      actionKey: a.actionKey, isAllowed: p.isAllowed,
    };
    const key = `${cell.moduleKey}:${cell.screenKey || "*"}:${cell.tabKey || "*"}:${cell.actionKey}`;
    const cur = merged.get(key) || { allow: false, deny: false, cell };
    if (p.isAllowed) cur.allow = true; else cur.deny = true;
    merged.set(key, cur);
  }

  const flat: Record<string, boolean> = {};
  for (const [key, v] of merged) {
    flat[key] = v.deny ? false : v.allow;
  }

  await cache().set(cacheKey, flat, CACHE_TTL_MS);
  return flat;
}

export async function logPermissionCheck(opts: {
  userId: number; orgId: number; userName: string; roleIds: number[];
  moduleKey: string; screenKey: string | null; tabKey: string | null; actionKey: string;
  result: "allowed" | "denied"; denyReason?: string;
  ipAddress?: string; userAgent?: string; apiEndpoint?: string; httpMethod?: string;
  branchId?: number | null;
}) {
  const sensitive = ["approve", "disburse", "delete", "void", "configure"];
  if (opts.result !== "denied" && !sensitive.includes(opts.actionKey)) return;
  try {
    await db.insert(rbacAuditLogsTable).values({
      orgId: opts.orgId, userId: opts.userId, userName: opts.userName, roleIds: opts.roleIds,
      moduleKey: opts.moduleKey, screenKey: opts.screenKey, tabKey: opts.tabKey, actionKey: opts.actionKey,
      result: opts.result, denyReason: opts.denyReason, ipAddress: opts.ipAddress,
      userAgent: opts.userAgent?.slice(0, 300), apiEndpoint: opts.apiEndpoint?.slice(0, 200),
      httpMethod: opts.httpMethod,
      branchId: opts.branchId ?? null,
    });
  } catch (e) {
    console.error("[RBAC audit] insert failed:", e);
  }
}

// Module/action filter combinations whose audit stream legitimately
// contains cross-tenant system-actor rows (orgId IS NULL). Currently
// only the CRM bulk health-score recompute fits this — its scheduler
// run is org-wide and writes one global row via SCHEDULER_ACTOR. New
// entries here must be deliberate: each one widens what an org admin
// can see beyond their own tenant.
const GLOBAL_SCHEDULER_FILTERS: ReadonlySet<string> = new Set([
  "crm_health:recompute_all",
]);

export async function getRecentAuditLogs(
  orgId: number,
  limit = 200,
  filter?: { moduleKey?: string; actionKey?: string; from?: Date; to?: Date },
) {
  const allowGlobal =
    !!filter?.moduleKey &&
    !!filter?.actionKey &&
    GLOBAL_SCHEDULER_FILTERS.has(`${filter.moduleKey}:${filter.actionKey}`);
  const tenantWhere = allowGlobal
    ? or(eq(rbacAuditLogsTable.orgId, orgId), isNull(rbacAuditLogsTable.orgId))
    : eq(rbacAuditLogsTable.orgId, orgId);
  const clauses = [tenantWhere];
  if (filter?.moduleKey) clauses.push(eq(rbacAuditLogsTable.moduleKey, filter.moduleKey));
  if (filter?.actionKey) clauses.push(eq(rbacAuditLogsTable.actionKey, filter.actionKey));
  if (filter?.from) clauses.push(gte(rbacAuditLogsTable.checkedAt, filter.from));
  if (filter?.to) clauses.push(lte(rbacAuditLogsTable.checkedAt, filter.to));
  return db.select().from(rbacAuditLogsTable)
    .where(clauses.length === 1 ? clauses[0] : and(...clauses))
    .orderBy(desc(rbacAuditLogsTable.checkedAt)).limit(limit);
}

export async function logAdminMutation(opts: {
  orgId: number; userId: number; userName?: string;
  actionKey: string;
  moduleKey?: string;
  resourceId?: string | number;
  ipAddress?: string; userAgent?: string; apiEndpoint?: string; httpMethod?: string;
  reason?: string;
}) {
  try {
    await db.insert(rbacAuditLogsTable).values({
      orgId: opts.orgId, userId: opts.userId, userName: opts.userName,
      moduleKey: opts.moduleKey || "rbac_admin",
      actionKey: opts.actionKey,
      result: "allowed",
      denyReason: opts.reason ? `${opts.reason}${opts.resourceId ? ` (id=${opts.resourceId})` : ""}` : (opts.resourceId ? `id=${opts.resourceId}` : null),
      ipAddress: opts.ipAddress,
      userAgent: opts.userAgent?.slice(0, 300),
      apiEndpoint: opts.apiEndpoint?.slice(0, 200),
      httpMethod: opts.httpMethod,
    });
  } catch (e) { console.error("[RBAC admin audit] insert failed:", e); }
}
