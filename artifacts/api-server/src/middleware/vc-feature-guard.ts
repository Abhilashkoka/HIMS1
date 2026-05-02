import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import {
  ensureModuleTogglesTable,
  resolveModuleEnabled,
} from "../services/module-toggles";

// Single-tenant fallback for legacy tokens that pre-date the orgId
// claim (matches the `?? 1` pattern used in middleware/auth.ts and
// every other module gate in this codebase).
const ORG_ID_FALLBACK = 1;
const VC_MODULE_KEY = "vc";

/**
 * Read the JWT signing secret per request rather than at module load.
 * Otherwise tests that set `process.env.SESSION_SECRET` in `beforeAll`
 * silently pick up the captured-at-import default and verify with the
 * wrong key, causing the gate to fall through (200 instead of 403).
 */
function jwtSecret(): string {
  return process.env.SESSION_SECRET || "fallback-dev-secret";
}

interface DecodedTokenLite {
  role?: string;
  branchId?: number | null;
  orgId?: number | null;
}

/**
 * Strict VC addon gate.
 *
 * Mounted on `/api/vc/*` BEFORE the VC routers. Differs from the generic
 * `moduleGate` middleware in two important ways:
 *
 *   1. Admins (`org_admin`, `super_admin`) are NOT exempted. The generic
 *      gate lets admins through so they can administer disabled modules,
 *      but VC is a paid addon — orgs that haven't bought it must be
 *      blocked at the API edge regardless of caller role. Admins of
 *      orgs without VC enabled simply don't see the sidebar entry; they
 *      cannot reach the API by typing the URL.
 *
 *   2. The error envelope uses VC-specific codes so the React client can
 *      route the user to the addon-purchase flow rather than the generic
 *      "module disabled" screen:
 *        - `VC_MODULE_DISABLED`  : org has VC turned off entirely
 *        - `BRANCH_VC_DISABLED`  : org has VC on but the caller's branch
 *                                  has it off via per-branch override
 *
 * Auth itself is enforced by per-route `requireAuth`; this gate does not
 * 401, it only 403s when the toggle is off. If the JWT is missing or
 * un-decodable we fall through and let `requireAuth` handle the 401.
 */
export async function vcFeatureGuard(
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
    await ensureModuleTogglesTable();
    const orgId = typeof payload.orgId === "number" ? payload.orgId : ORG_ID_FALLBACK;
    const branchId = payload.branchId ?? null;
    // Two-pass resolve so we can issue the granular error code.
    const orgEnabled = await resolveModuleEnabled(orgId, null, VC_MODULE_KEY);
    if (!orgEnabled) {
      // Spec §4 mandates `{ code: "VC_MODULE_DISABLED" }` exactly so the
      // React client can route the user to the addon-purchase flow.
      res.status(403).json({
        code: "VC_MODULE_DISABLED",
        moduleKey: VC_MODULE_KEY,
        message: "Virtual Consultation is not enabled for your organisation. Contact your account manager to add the addon.",
      });
      return;
    }
    if (branchId != null) {
      const branchEnabled = await resolveModuleEnabled(orgId, branchId, VC_MODULE_KEY);
      if (!branchEnabled) {
        res.status(403).json({
          code: "BRANCH_VC_DISABLED",
          moduleKey: VC_MODULE_KEY,
          message: "Virtual Consultation is disabled for your branch. Contact your Org Admin to enable it from Settings → Modules.",
        });
        return;
      }
    }
  } catch (err) {
    // Resolver outage shouldn't permanently lock VC out — fall through
    // and let the route's own auth/role checks decide. The error is
    // still logged so operators notice the toggle resolver is broken.
    console.error("[vcFeatureGuard] resolver error", err);
  }
  next();
}
