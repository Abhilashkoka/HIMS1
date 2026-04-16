import type { Request, Response, NextFunction } from "express";
import { hasPermission, logPermissionCheck } from "../services/rbac/engine";

const ORG_ID_DEFAULT = 1;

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

      // Bypass for super_admin / org_admin (legacy roles in JWT)
      if (req.user.role === "super_admin" || req.user.role === "org_admin") {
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
      }).catch(() => {});

      if (!result.allowed) {
        res.status(403).json({
          error: "Access denied", reason: result.reason,
          required: { module: moduleKey, screen: screenKey, tab: tabKey, action: actionKey },
        });
        return;
      }

      (req as any).permissionConditions = result.conditions;
      next();
    } catch (e: any) {
      console.error("[requireRbac] error:", e);
      res.status(500).json({ error: "Permission check failed" });
    }
  };
}
