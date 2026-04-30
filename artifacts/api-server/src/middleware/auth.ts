import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { db } from "@workspace/db";
import { authUsersTable, authSessionsTable, authUserEntityRolesTable, type UserRole, ROLE_PERMISSIONS } from "@workspace/db";
import { eq, and, gte } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
if (JWT_SECRET === "fallback-dev-secret") {
  console.warn("[SECURITY] Using fallback JWT secret. Set SESSION_SECRET to a strong value.");
}
const SESSION_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Per-entity grant carried in the JWT. branchIds === null means "all branches
 * the entity operates in"; otherwise restricts to the listed branch IDs.
 */
export interface EntityRoleGrant {
  entityId: number;
  role: UserRole;
  branchIds: number[] | null;
}

export interface AuthPayload {
  userId: number;
  username: string;
  role: UserRole;
  branchId: number | null;
  sessionId: number;
  /**
   * Phase 2 multi-tenancy fields. Optional on the type so legacy tokens
   * (issued before Phase 2b) continue to verify; routes must use the
   * `requireUserOrgId` / `resolveRequestEntityScope` helpers in
   * `lib/tenant-scope.ts` rather than reading these directly so the
   * fall-back behavior is consistent.
   */
  orgId?: number;
  entityRoles?: EntityRoleGrant[];
  tokenVersion?: number;
}

/**
 * Load the multi-tenancy context for a user from the DB.
 * Returns the user's home org_id and the list of (entity, role, branchIds)
 * grants from `auth_user_entity_roles`. Used at login / refresh time to
 * embed the context in newly issued JWTs.
 */
export async function loadUserAuthContext(userId: number): Promise<{ orgId: number | null; entityRoles: EntityRoleGrant[]; tokenVersion: number }> {
  const [user] = await db.select({
    orgId: authUsersTable.orgId,
    tokenVersion: authUsersTable.tokenVersion,
  }).from(authUsersTable).where(eq(authUsersTable.id, userId)).limit(1);
  if (!user) return { orgId: null, entityRoles: [], tokenVersion: 0 };
  const grants = await db.select({
    entityId: authUserEntityRolesTable.entityId,
    role: authUserEntityRolesTable.role,
    branchIds: authUserEntityRolesTable.branchIds,
  }).from(authUserEntityRolesTable)
    .where(and(eq(authUserEntityRolesTable.userId, userId), eq(authUserEntityRolesTable.isActive, true)));
  return {
    orgId: user.orgId ?? null,
    tokenVersion: user.tokenVersion ?? 0,
    entityRoles: grants.map(g => ({
      entityId: g.entityId,
      role: g.role as UserRole,
      branchIds: g.branchIds ?? null,
    })),
  };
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

  // Token-version rotation check: if the token carries a tokenVersion, it must
  // match the user's current tokenVersion in the DB. Bumping the user's
  // tokenVersion forces re-login. Legacy tokens (no tokenVersion field) are
  // accepted during the Phase 2b grace period.
  if (typeof payload.tokenVersion === "number") {
    const [u] = await db.select({ tokenVersion: authUsersTable.tokenVersion })
      .from(authUsersTable).where(eq(authUsersTable.id, payload.userId)).limit(1);
    if (!u) {
      return { ok: false, status: 401, error: "User not found" };
    }
    if ((u.tokenVersion ?? 0) !== payload.tokenVersion) {
      return { ok: false, status: 401, error: "Session invalidated, please log in again", code: "TOKEN_REVOKED" };
    }
  }

  await db.update(authSessionsTable).set({ lastActiveAt: new Date() }).where(eq(authSessionsTable.id, session.id));

  return { ok: true, payload };
}

/**
 * Task #708: parse the `X-Act-As-Org` header into an orgId override
 * for super-admin sessions, or `null` to keep the JWT's orgId. The
 * header is honoured only for `super_admin` and only when the value
 * is a positive integer; any other input yields `null`.
 */
export function resolveActAsOrgId(
  headerValue: string | string[] | undefined,
  role: UserRole | string | undefined,
): number | null {
  if (!headerValue || role !== "super_admin") return null;
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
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

  // Task #708: super-admin cross-org act-as via X-Act-As-Org header.
  const overrideOrgId = resolveActAsOrgId(
    req.headers["x-act-as-org"],
    req.user?.role,
  );
  if (overrideOrgId != null) {
    (req.user as { orgId?: number }).orgId = overrideOrgId;
  }

  // Phase 2c fail-closed: any write method (POST/PUT/PATCH/DELETE) requires
  // a token that carries an orgId. Legacy pre-Phase-2b tokens may still read
  // (for the grace period) but cannot write. This single gate prevents the
  // entire `org_id ?? 1` family of bugs in route helpers from leaking data
  // into org 1, regardless of how careful individual route code is.
  const method = req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    if (typeof (req.user as any)?.orgId !== "number") {
      res.status(401).json({
        error: "Token missing organization assignment; please sign in again.",
        code: "TOKEN_MISSING_ORG",
      });
      return;
    }
  }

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
