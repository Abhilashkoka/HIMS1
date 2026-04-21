import type { Request, Response, NextFunction } from "express";
import { hasPermission, logPermissionCheck, getUserBranchScope } from "../services/rbac/engine";
import { isBranchAllowed, type BranchScope } from "../lib/branch-scope";

const ORG_ID_DEFAULT = 1;

/**
 * Standalone middleware that ONLY populates req.allowedBranchIds without performing
 * a permission check. Use on routes that need branch scope but don't map cleanly to
 * a single rbac module/action.
 */
function readBranchHeader(req: Request): number | null {
  const raw = req.headers["x-branch-id"];
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v || v === "all" || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function attachBranchScope() {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) { res.status(401).json({ error: "Authentication required" }); return; }
    try {
      const isOrgAdmin = req.user.role === "super_admin" || req.user.role === "org_admin";
      let scope: BranchScope = isOrgAdmin ? null : await getUserBranchScope(req.user.userId, ORG_ID_DEFAULT);
      const header = readBranchHeader(req);
      if (header != null) {
        if (isOrgAdmin) scope = [header];
        else if (Array.isArray(scope) && scope.includes(header)) scope = [header];
      }
      req.allowedBranchIds = scope;
      next();
    } catch (e: any) {
      console.error("[attachBranchScope] error:", e);
      res.status(500).json({ error: "Branch scope load failed" });
    }
  };
}

declare global {
  namespace Express {
    interface Request {
      allowedBranchIds?: BranchScope;
      permissionConditions?: any;
    }
  }
}

export function requireRbac(
  moduleKey: string,
  screenKey: string | null = null,
  tabKey: string | null = null,
  actionKey = "view",
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) { res.status(401).json({ error: "Authentication required" }); return; }
    try {
      const userId = req.user.userId;
      const orgId = ORG_ID_DEFAULT;

      // Always populate branch scope. Org/super admins get null (all branches),
      // unless they explicitly narrow their view via the X-Branch-Id header.
      const isOrgAdmin = req.user.role === "super_admin" || req.user.role === "org_admin";
      let scope: BranchScope = isOrgAdmin ? null : await getUserBranchScope(userId, orgId);
      const header = readBranchHeader(req);
      if (header != null) {
        if (isOrgAdmin) scope = [header];
        else if (Array.isArray(scope) && scope.includes(header)) scope = [header];
      }
      req.allowedBranchIds = scope;

      // Bypass permission check for super_admin / org_admin (legacy roles in JWT)
      if (isOrgAdmin) {
        next();
        return;
      }

      const result = await hasPermission(userId, orgId, moduleKey, screenKey, tabKey, actionKey);

      logPermissionCheck({
        userId, orgId, userName: req.user.username, roleIds: [],
        moduleKey, screenKey, tabKey, actionKey,
        result: result.allowed ? "allowed" : "denied",
        denyReason: result.allowed ? undefined : result.reason,
        ipAddress: req.ip,
        userAgent: req.headers["user-agent"] as string | undefined,
        apiEndpoint: req.originalUrl,
        httpMethod: req.method,
        branchId: req.user.branchId ?? null,
      }).catch(() => {});

      if (!result.allowed) {
        res.status(403).json({
          error: "Access denied", reason: result.reason,
          required: { module: moduleKey, screen: screenKey, tab: tabKey, action: actionKey },
        });
        return;
      }

      req.permissionConditions = result.conditions;
      next();
    } catch (e: any) {
      console.error("[requireRbac] error:", e);
      res.status(500).json({ error: "Permission check failed" });
    }
  };
}

/**
 * Validate that the target branchId is within the caller's allowed branch scope.
 * - org/super admin → always allowed.
 * - allowedBranchIds === null → allowed (all branches).
 * - branchId required (non-null) for non-admins on a write that has a branch dimension.
 *
 * Returns true if allowed; otherwise sends a 403 response and returns false.
 */
export function assertBranchAllowed(
  req: Request, res: Response, branchId: number | null | undefined,
  opts: { allowNull?: boolean } = {},
): boolean {
  if (!req.user) { res.status(401).json({ error: "Authentication required" }); return false; }
  if (req.user.role === "super_admin" || req.user.role === "org_admin") return true;

  const scope = req.allowedBranchIds;
  // Fail-closed: if branch-scope middleware was not run, require the JWT to carry a
  // concrete branchId and treat that as the only allowed branch. A null JWT branchId
  // for a non-admin without scope middleware is treated as deny-all (not allow-all),
  // so legacy routes can't accidentally widen access.
  let effectiveScope: BranchScope;
  if (scope !== undefined) {
    effectiveScope = scope;
  } else if (req.user.branchId) {
    effectiveScope = [req.user.branchId];
  } else {
    res.status(403).json({ error: "Branch scope unavailable for this user; route requires branch-scope middleware" });
    return false;
  }

  const writeAuditDeny = (reason: string) => {
    logPermissionCheck({
      userId: req.user!.userId, orgId: ORG_ID_DEFAULT, userName: req.user!.username, roleIds: [],
      moduleKey: "branch_scope", screenKey: null, tabKey: null, actionKey: "write",
      result: "denied", denyReason: reason,
      ipAddress: req.ip, userAgent: req.headers["user-agent"] as string | undefined,
      apiEndpoint: req.originalUrl, httpMethod: req.method,
      branchId: typeof branchId === "number" ? branchId : null,
    }).catch(() => {});
  };

  if (branchId == null) {
    if (opts.allowNull) return true;
    if (effectiveScope === null) return true;
    writeAuditDeny("missing_branch_for_scoped_user");
    res.status(403).json({ error: "branchId is required for users with branch-scoped roles" });
    return false;
  }

  if (isBranchAllowed(effectiveScope, branchId)) return true;
  writeAuditDeny(`branch_${branchId}_not_in_scope`);
  res.status(403).json({
    error: "Access to this branch is not permitted",
    branchId,
    allowedBranchIds: effectiveScope,
  });
  return false;
}
