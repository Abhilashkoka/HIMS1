import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import {
  findModuleForPath,
  isRequiredModule,
} from "@workspace/shared";
import {
  ensureModuleTogglesTable,
  resolveModuleEnabled,
} from "../services/module-toggles";

const ORG_ID = 1;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

interface DecodedTokenLite {
  role?: string;
  branchId?: number | null;
}

/**
 * Global middleware that enforces module on/off toggles at the API edge.
 *
 * For any request whose path matches a known module prefix
 * (see `MODULE_PATH_MAP` in @workspace/shared/module-paths), the gate:
 *   1. Returns 403 `{ error: "MODULE_DISABLED", moduleKey, message }`
 *      when the module is disabled for the caller's org/branch.
 *   2. Lets the request through otherwise.
 *
 * It deliberately does NOT itself enforce authentication — if no
 * Authorization header is present (or the JWT can't be decoded), the
 * gate falls through and lets the per-route `requireAuth` middleware
 * issue the 401. This keeps the gate's responsibility narrow and avoids
 * double-rejection paths.
 *
 * Admins (`org_admin`, `super_admin`) always pass the gate so they can
 * still administer disabled modules from the Settings UI even when
 * those modules are off. Required modules (per the registry) also
 * always pass — they cannot be turned off.
 *
 * Mounted in `routes/index.ts` BEFORE the module routers but AFTER the
 * payments/auth/admin routers so toggle CRUD itself is never gated.
 */
export async function moduleGate(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  // Path here is relative to the `/api` mount, e.g. `/patients/123`.
  const moduleKey = findModuleForPath(req.path);
  if (!moduleKey) return next();
  if (isRequiredModule(moduleKey)) return next();

  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) return next();

  let payload: DecodedTokenLite | null = null;
  try {
    payload = jwt.verify(auth.slice("Bearer ".length), JWT_SECRET) as DecodedTokenLite;
  } catch {
    // Bad/expired token — let requireAuth on the actual route 401 it.
    return next();
  }
  if (!payload) return next();

  const role = payload.role;
  if (role === "org_admin" || role === "super_admin") return next();

  try {
    await ensureModuleTogglesTable();
    const enabled = await resolveModuleEnabled(
      ORG_ID,
      payload.branchId ?? null,
      moduleKey,
    );
    if (!enabled) {
      res.status(403).json({
        error: "MODULE_DISABLED",
        moduleKey,
        message: `The "${moduleKey}" module is disabled for your branch. Contact your Org Admin to enable it.`,
      });
      return;
    }
  } catch (err) {
    // Resolver failure shouldn't block the API — log and let the route run.
    console.error("[moduleGate] resolver error", err);
  }
  next();
}
