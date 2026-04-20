import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { db } from "@workspace/db";
import { authUsersTable, authSessionsTable, type UserRole, ROLE_PERMISSIONS } from "@workspace/db";
import { eq, and, gte } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
if (JWT_SECRET === "fallback-dev-secret") {
  console.warn("[SECURITY] Using fallback JWT secret. Set SESSION_SECRET to a strong value.");
}
const SESSION_TIMEOUT_MS = 30 * 60 * 1000;

export interface AuthPayload {
  userId: number;
  username: string;
  role: UserRole;
  branchId: number | null;
  sessionId: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export function generateAccessToken(payload: Omit<AuthPayload, "sessionId"> & { sessionId: number }): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "8h" });
}

export function generateRefreshToken(payload: { userId: number; sessionId: number }): string {
  return jwt.sign({ ...payload, jti: crypto.randomUUID() }, JWT_SECRET, { expiresIn: "7d" });
}

export function verifyToken(token: string): AuthPayload {
  return jwt.verify(token, JWT_SECRET) as AuthPayload;
}

export type AuthenticateTokenResult =
  | { ok: true; payload: AuthPayload }
  | { ok: false; status: number; error: string; code?: string };

/**
 * Verifies a JWT and enforces the same active-session + inactivity-timeout
 * checks as `requireAuth`. Used by transports that cannot run Express
 * middleware directly (e.g., SSE endpoints that authenticate via a query
 * token because EventSource cannot send headers).
 */
export async function authenticateToken(token: string): Promise<AuthenticateTokenResult> {
  let payload: AuthPayload;
  try {
    payload = verifyToken(token);
  } catch (err: any) {
    if (err?.name === "TokenExpiredError") {
      return { ok: false, status: 401, error: "Token expired", code: "TOKEN_EXPIRED" };
    }
    return { ok: false, status: 401, error: "Invalid token" };
  }

  const [session] = await db.select().from(authSessionsTable)
    .where(and(
      eq(authSessionsTable.id, payload.sessionId),
      eq(authSessionsTable.isActive, true),
    )).limit(1);

  if (!session) {
    return { ok: false, status: 401, error: "Session expired or invalid" };
  }

  const inactiveFor = Date.now() - new Date(session.lastActiveAt).getTime();
  if (inactiveFor > SESSION_TIMEOUT_MS) {
    await db.update(authSessionsTable).set({ isActive: false }).where(eq(authSessionsTable.id, session.id));
    return { ok: false, status: 401, error: "Session timed out due to inactivity" };
  }

  await db.update(authSessionsTable).set({ lastActiveAt: new Date() }).where(eq(authSessionsTable.id, session.id));

  return { ok: true, payload };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const token = authHeader.slice(7);
  const result = await authenticateToken(token);
  if (!result.ok) {
    const body: { error: string; code?: string } = { error: result.error };
    if (result.code) body.code = result.code;
    res.status(result.status).json(body);
    return;
  }
  req.user = result.payload;
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (req.user.role === "org_admin" || req.user.role === "super_admin") {
      next();
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  };
}

export function requirePermission(...modules: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const perms = ROLE_PERMISSIONS[req.user.role];
    if (!perms) {
      res.status(403).json({ error: "Role not configured" });
      return;
    }
    if (perms.includes("*")) {
      next();
      return;
    }
    const hasAccess = modules.some(m => perms.includes(m));
    if (!hasAccess) {
      res.status(403).json({ error: "Access denied to this module" });
      return;
    }
    next();
  };
}

export function readOnly(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (req.user.role === "auditor" && req.method !== "GET") {
    res.status(403).json({ error: "Auditor role has read-only access" });
    return;
  }
  next();
}

export const WRITE_ROLES: Record<string, string[]> = {
  tpa_master: ["org_admin", "super_admin", "branch_admin"],
  tpa_preauth: ["org_admin", "super_admin", "branch_admin", "billing_manager", "tpa_coordinator", "doctor"],
  tpa_claims: ["org_admin", "super_admin", "branch_admin", "billing_manager", "tpa_coordinator"],
  tpa_billing: ["org_admin", "super_admin", "branch_admin", "billing_manager", "billing_executive"],
  tpa_reconciliation: ["org_admin", "super_admin", "branch_admin", "billing_manager", "accounts_executive"],
  tpa_reports: ["org_admin", "super_admin", "branch_admin", "billing_manager"],
  tpa_fraud: ["org_admin", "super_admin", "branch_admin", "billing_manager", "medical_director", "compliance_officer"],
  tpa_registration: ["org_admin", "super_admin", "branch_admin", "tpa_coordinator", "front_desk"],
  fleet: ["org_admin", "super_admin", "branch_admin", "fleet_manager", "fleet_dispatcher", "driver"],
  fleet_dispatch: ["org_admin", "super_admin", "branch_admin", "fleet_manager", "fleet_dispatcher"],
  fleet_admin: ["org_admin", "super_admin", "branch_admin", "fleet_manager"],
  fleet_billing: ["org_admin", "super_admin", "branch_admin", "fleet_manager", "billing_manager"],
  fleet_maintenance: ["org_admin", "super_admin", "branch_admin", "fleet_manager"],
  fleet_fuel: ["org_admin", "super_admin", "branch_admin", "fleet_manager", "driver"],
  fleet_analytics: ["org_admin", "super_admin", "branch_admin", "fleet_manager"],
  radiology: ["org_admin", "super_admin", "branch_admin", "radiology_admin", "radiology_technician", "doctor"],
  radiology_admin: ["org_admin", "super_admin", "branch_admin", "radiology_admin"],
  duty_roster: ["org_admin", "super_admin", "branch_admin", "branch_manager", "fleet_manager"],
};

export function requireWriteRole(module: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (req.method === "GET") {
      next();
      return;
    }
    const allowed = WRITE_ROLES[module];
    if (!allowed || !allowed.includes(req.user.role)) {
      res.status(403).json({ error: "Write access denied for this module" });
      return;
    }
    next();
  };
}

export function branchScope(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (req.user.role === "org_admin" || req.user.role === "super_admin") {
    next();
    return;
  }
  if (!req.user.branchId) {
    res.status(403).json({ error: "No branch assigned" });
    return;
  }
  next();
}

export function getBranchFilter(req: Request, tableAlias?: string): { clause: string; params: any[] } {
  if (!req.user) return { clause: "", params: [] };
  if (req.user.role === "org_admin" || req.user.role === "super_admin") return { clause: "", params: [] };
  const col = tableAlias ? `${tableAlias}.branch_id` : "branch_id";
  if (req.user.branchId) return { clause: ` AND ${col} = `, params: [req.user.branchId] };
  return { clause: "", params: [] };
}

export function appendBranchScope(req: Request, query: string, params: any[], tableAlias?: string): { query: string; params: any[] } {
  const bf = getBranchFilter(req, tableAlias);
  if (bf.clause && bf.params.length > 0) {
    const idx = params.length + 1;
    return { query: query + bf.clause + `$${idx}`, params: [...params, ...bf.params] };
  }
  return { query, params };
}
