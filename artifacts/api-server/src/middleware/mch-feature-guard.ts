import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import { resolveMchGate } from "../services/mch/settings";

/**
 * Mother & Child Care (MCH) feature gate.
 *
 * Mounted on `/api/mch/*` BEFORE the MCH routers. Unlike the physio
 * gate, MCH defaults to ENABLED (`mch_module_enabled = TRUE`) and
 * relies on RBAC screens for fine-grained scope (fertility vs
 * neonatal/pediatrics). The gate exists so an Org Admin can hard-off
 * the entire module if needed.
 */
function jwtSecret(): string {
  return process.env.SESSION_SECRET || "fallback-dev-secret";
}

interface DecodedTokenLite {
  role?: string;
  branchId?: number | null;
  orgId?: number | null;
}

export async function mchFeatureGuard(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) return next();

  let payload: DecodedTokenLite | null = null;
  try {
    payload = jwt.verify(auth.slice("Bearer ".length), jwtSecret()) as DecodedTokenLite;
  } catch {
    return next();
  }
  if (!payload) return next();

  try {
    const orgId = typeof payload.orgId === "number" ? payload.orgId : 1;
    const branchId = payload.branchId ?? null;
    const { orgEnabled, branchEnabled } = await resolveMchGate(orgId, branchId);
    if (!orgEnabled) {
      res.status(403).json({
        code: "MCH_MODULE_DISABLED",
        moduleKey: "mch",
        message:
          "The Mother & Child Care module is not enabled for your organisation. An Org Admin can enable it from Settings → Modules.",
      });
      return;
    }
    if (!branchEnabled) {
      res.status(403).json({
        code: "BRANCH_MCH_DISABLED",
        moduleKey: "mch",
        message:
          "The Mother & Child Care module is disabled for your branch. Contact your Org Admin.",
      });
      return;
    }
  } catch (err) {
    console.error("[mchFeatureGuard] resolver error", err);
  }
  next();
}
