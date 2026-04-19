import { db } from "@workspace/db";
import {
  rbacModulesTable, rbacScreensTable, rbacTabsTable, rbacActionsTable,
  rbacRolesTable, rbacPermissionsTable, rbacUserRolesTable, rbacAuditLogsTable,
} from "@workspace/db";
import { and, eq, gte, isNull, or, inArray, desc } from "drizzle-orm";

const CACHE_TTL_MS = 5 * 60 * 1000;

type CacheEntry<T> = { value: T; expiresAt: number };
const permCache = new Map<string, CacheEntry<PermResult>>();
const mapCache = new Map<string, CacheEntry<Record<string, boolean>>>();
const userRolesCache = new Map<string, CacheEntry<{ roleId: number; branchId: number | null; branchIds: number[] | null }[]>>();
const branchScopeCache = new Map<string, CacheEntry<number[] | null>>();

export interface PermResult {
  allowed: boolean;
  reason: string;
  conditions: any | null;
}

function nowMs() { return Date.now(); }
function setCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T) {
  map.set(key, { value, expiresAt: nowMs() + CACHE_TTL_MS });
}
function getCache<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const e = map.get(key);
  if (!e) return undefined;
  if (e.expiresAt < nowMs()) { map.delete(key); return undefined; }
  return e.value;
}

export function invalidateUserCache(userId: number, orgId = 1) {
  const prefixes = [`perm:${userId}:${orgId}:`, `permmap:${userId}:${orgId}`, `roles:${userId}:${orgId}`, `bscope:${userId}:${orgId}`];
  for (const k of [...permCache.keys()]) if (k.startsWith(prefixes[0])) permCache.delete(k);
  mapCache.delete(prefixes[1]);
  userRolesCache.delete(prefixes[2]);
  branchScopeCache.delete(prefixes[3]);
}

export function invalidateAllCaches() {
  permCache.clear(); mapCache.clear(); userRolesCache.clear(); branchScopeCache.clear();
}

async function getActiveUserRoles(userId: number, orgId: number) {
  const cacheKey = `roles:${userId}:${orgId}`;
  const cached = getCache(userRolesCache, cacheKey);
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
  setCache(userRolesCache, cacheKey, rows);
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
 */
export async function getUserBranchScope(userId: number, orgId = 1): Promise<number[] | null> {
  const cacheKey = `bscope:${userId}:${orgId}`;
  const cached = getCache(branchScopeCache, cacheKey);
  if (cached !== undefined) return cached;

  const rows = await getActiveUserRoles(userId, orgId);
  if (!rows.length) {
    // Legacy fallback — read auth_users.branch_id directly.
    const { authUsersTable } = await import("@workspace/db");
    const [u] = await db.select({ branchId: authUsersTable.branchId })
      .from(authUsersTable).where(eq(authUsersTable.id, userId)).limit(1);
    const scope: number[] | null = u?.branchId ? [u.branchId] : null;
    setCache(branchScopeCache, cacheKey, scope);
    return scope;
  }

  const union = new Set<number>();
  for (const r of rows) {
    const ids = r.branchIds ?? null;
    const single = r.branchId;
    // A row is "all branches" when both branchIds and branchId are NULL.
    if ((ids == null || ids.length === 0) && single == null) {
      setCache(branchScopeCache, cacheKey, null);
      return null;
    }
    if (ids && ids.length) for (const b of ids) union.add(Number(b));
    if (single != null) union.add(Number(single));
  }
  const scope = [...union].sort((a, b) => a - b);
  setCache(branchScopeCache, cacheKey, scope);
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
  const cacheKey = `perm:${userId}:${orgId}:${moduleKey}:${screenKey || ""}:${tabKey || ""}:${actionKey}`;
  const cached = getCache(permCache, cacheKey);
  if (cached) return cached;

  const userRoles = await getActiveUserRoles(userId, orgId);
  if (!userRoles.length) {
    const r: PermResult = { allowed: false, reason: "No roles assigned", conditions: null };
    setCache(permCache, cacheKey, r); return r;
  }
  const allRoleIds = await resolveRoleChain(userRoles.map(u => u.roleId));

  const [moduleRow] = await db.select().from(rbacModulesTable).where(eq(rbacModulesTable.moduleKey, moduleKey)).limit(1);
  const [actionRow] = await db.select().from(rbacActionsTable).where(eq(rbacActionsTable.actionKey, actionKey)).limit(1);
  if (!moduleRow || !actionRow) {
    const r: PermResult = { allowed: false, reason: "Unknown module or action", conditions: null };
    setCache(permCache, cacheKey, r); return r;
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

  // Filter to relevant rows
  const relevant = perms.filter(p => {
    if (p.screenId == null && p.tabId == null) return true; // module-level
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
  setCache(permCache, cacheKey, result);
  return result;
}

export async function getUserPermissionMap(userId: number, orgId = 1): Promise<Record<string, boolean>> {
  const cacheKey = `permmap:${userId}:${orgId}`;
  const cached = getCache(mapCache, cacheKey);
  if (cached) return cached;

  const userRoles = await getActiveUserRoles(userId, orgId);
  if (!userRoles.length) { setCache(mapCache, cacheKey, {}); return {}; }
  const allRoleIds = await resolveRoleChain(userRoles.map(u => u.roleId));

  // Bulk-load permissions for these roles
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

  // We compute resolution per (module, screen?, tab?, action) cell where any permission exists.
  // Build a map keyed at perm-row level.
  type Cell = { moduleKey: string; screenKey: string | null; tabKey: string | null; actionKey: string; isAllowed: boolean };
  // Combine multiple role rows: any allow -> true unless any explicit deny -> false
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

  // Build flat map. Tabs/screens fall back to module-level when not explicitly set.
  const flat: Record<string, boolean> = {};
  for (const [key, v] of merged) {
    flat[key] = v.deny ? false : v.allow;
  }

  setCache(mapCache, cacheKey, flat);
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

export async function getRecentAuditLogs(orgId: number, limit = 200) {
  return db.select().from(rbacAuditLogsTable)
    .where(eq(rbacAuditLogsTable.orgId, orgId))
    .orderBy(desc(rbacAuditLogsTable.checkedAt)).limit(limit);
}

// Log admin RBAC mutations (create/update/delete role, permission write, role assignment, etc.)
export async function logAdminMutation(opts: {
  orgId: number; userId: number; userName?: string;
  actionKey: string; // e.g. "role_create" | "role_update" | "role_delete" | "permissions_write" | "user_role_assign" | "user_role_revoke"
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
