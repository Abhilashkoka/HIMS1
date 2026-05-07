import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import { resolvePhysioGate } from "../services/physio/settings";

/**
 * Strict Physiotherapy addon gate.
 *
 * Mounted on `/api/physio/*` BEFORE the physio routers. Differs from
 * the generic `moduleGate`:
 *
 *   1. Admins are NOT exempted — physio is an addon, so orgs that
 *      haven't enabled it are blocked at the API edge regardless of
 *      caller role. Admins instead see a "Subscribe" entry in
 *      Settings → Modules.
 *
 *   2. Error envelope uses physio-specific codes:
 *        - PHYSIO_MODULE_DISABLED  : org has the module turned off
 *        - BRANCH_PHYSIO_DISABLED  : org has it on but the caller's
 *                                    branch is not in
 *                                    physio_enabled_branches
 *
 * Auth itself is enforced by per-route `requireAuth`; this gate does
 * not 401, it only 403s when the toggle is off. If the JWT is missing
 * or undecodable we fall through and let `requireAuth` handle the 401.
 */
function jwtSecret(): string {
  return process.env.SESSION_SECRET || "fallback-dev-secret";
}

interface DecodedTokenLite {
  role?: string;
  branchId?: number | null;
  orgId?: number | null;
}

export async function physioFeatureGuard(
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
    const { orgEnabled, branchEnabled } = await resolvePhysioGate(orgId, branchId);
    if (!orgEnabled) {
      res.status(403).json({
        code: "PHYSIO_MODULE_DISABLED",
        moduleKey: "physio",
        message:
          "The Physiotherapy module is not enabled for your organisation. An Org Admin can enable it from Settings → Modules.",
      });
      return;
    }
    if (!branchEnabled) {
      res.status(403).json({
        code: "BRANCH_PHYSIO_DISABLED",
        moduleKey: "physio",
        message:
          "The Physiotherapy module is disabled for your branch. Contact your Org Admin to enable it from Settings → Modules.",
      });
      return;
    }
  } catch (err) {
    // Fail closed. Physio is a strict addon gate: if the resolver
    // can't tell us whether the org/branch is entitled, we must NOT
    // wave traffic through. A 503 is safer than a silent 200 that
    // would mask the next schema regression (Task #1180).
    req.log?.error?.({ err }, "[physioFeatureGuard] resolver error");
    res.status(503).json({
      code: "PHYSIO_GATE_UNAVAILABLE",
      moduleKey: "physio",
      message:
        "The Physiotherapy module entitlement check is temporarily unavailable. Please retry shortly.",
    });
    return;
  }
  next();
}
