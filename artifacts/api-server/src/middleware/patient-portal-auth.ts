/**
 * Hybrid auth gate for endpoints reachable by both staff JWTs (managing
 * subscriptions on a patient's behalf) and direct patient logins
 * (subscribing themselves through the portal).
 *
 * Demux strategy: peek at the JWT's `kind` claim.
 *   - `kind: "patient_portal"` → trust as a patient session, validate
 *     the patient is still active and pinned to the token's org, then
 *     populate `req.user` with the patient principal so the existing
 *     IDOR guards in `routes/vc/subscriptions.ts` (which key off
 *     `u.role === "patient"` and `u.patientId`) bind the request to
 *     the caller's own id.
 *   - anything else → defer to staff `requireAuth` (full DB session
 *     check, inactivity timeout, etc.).
 */
import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import { requireAuth } from "./auth";
import type { AuthPayload } from "./auth";
import {
  assertPatientStillActive,
  verifyPatientPortalToken,
} from "../services/vc/patient-portal-auth";

/**
 * Patient principal shape stored on `req.user` for portal callers.
 * Distinct from staff `AuthPayload` (which carries a strict staff role
 * union) but structurally compatible with the read sites — the
 * downstream IDOR guard reads `role` and `patientId` only.
 */
export interface PortalPrincipal {
  userId: 0;
  username: string;
  role: "patient";
  branchId: number | null;
  sessionId: 0;
  orgId: number;
  patientId: number;
}

declare global {
  namespace Express {
    interface Request {
      patientPortal?: {
        patientId: number;
        orgId: number;
        branchId: number | null;
      };
    }
  }
}

function decodeKindLite(token: string): string | null {
  // Untrusted decode just to route to the right verifier — the actual
  // signature check happens inside `verifyPatientPortalToken` for
  // portal tokens, or inside `requireAuth` for staff tokens.
  try {
    const decoded = jwt.decode(token);
    if (decoded && typeof decoded === "object" && "kind" in decoded) {
      const k = (decoded as { kind?: unknown }).kind;
      return typeof k === "string" ? k : null;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function requireStaffOrPatientPortal(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith("Bearer ")) {
    const token = auth.slice(7);
    if (decodeKindLite(token) === "patient_portal") {
      const claims = verifyPatientPortalToken(token);
      if (!claims) {
        res.status(401).json({ error: "Invalid or expired portal token", code: "PATIENT_PORTAL_TOKEN_INVALID" });
        return;
      }
      // Re-check the patient row at request time so a deactivated /
      // transferred patient cannot keep using a previously issued JWT
      // for the rest of its 1h TTL.
      const stillActive = await assertPatientStillActive(claims.patientId, claims.orgId);
      if (!stillActive) {
        res.status(401).json({ error: "Patient session no longer valid", code: "PATIENT_PORTAL_SESSION_REVOKED" });
        return;
      }
      req.patientPortal = {
        patientId: claims.patientId,
        orgId: claims.orgId,
        branchId: claims.branchId,
      };
      const principal: PortalPrincipal = {
        userId: 0,
        username: `patient:${claims.patientId}`,
        role: "patient",
        branchId: claims.branchId,
        sessionId: 0,
        orgId: claims.orgId,
        patientId: claims.patientId,
      };
      // The Express `req.user` is typed as the staff `AuthPayload`.
      // Patient portal sessions reuse the same field via an explicit,
      // named principal type so downstream guards can read role/
      // patientId without each site repeating an ad-hoc cast.
      req.user = principal as unknown as AuthPayload;
      next();
      return;
    }
  }
  await requireAuth(req, res, next);
}
