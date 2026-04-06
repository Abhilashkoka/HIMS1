import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { authUsersTable, authSessionsTable, type UserRole, ROLE_PERMISSIONS } from "@workspace/db";
import { eq, and, gte } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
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
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "15m" });
}

export function generateRefreshToken(payload: { userId: number; sessionId: number }): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" });
}

export function verifyToken(token: string): AuthPayload {
  return jwt.verify(token, JWT_SECRET) as AuthPayload;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const token = authHeader.slice(7);
  try {
    const payload = verifyToken(token);
    const [session] = await db.select().from(authSessionsTable)
      .where(and(
        eq(authSessionsTable.id, payload.sessionId),
        eq(authSessionsTable.isActive, true),
      )).limit(1);

    if (!session) {
      res.status(401).json({ error: "Session expired or invalid" });
      return;
    }

    const inactiveFor = Date.now() - new Date(session.lastActiveAt).getTime();
    if (inactiveFor > SESSION_TIMEOUT_MS) {
      await db.update(authSessionsTable).set({ isActive: false }).where(eq(authSessionsTable.id, session.id));
      res.status(401).json({ error: "Session timed out due to inactivity" });
      return;
    }

    await db.update(authSessionsTable).set({ lastActiveAt: new Date() }).where(eq(authSessionsTable.id, session.id));

    req.user = payload;
    next();
  } catch (err: any) {
    if (err.name === "TokenExpiredError") {
      res.status(401).json({ error: "Token expired", code: "TOKEN_EXPIRED" });
      return;
    }
    res.status(401).json({ error: "Invalid token" });
  }
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (req.user.role === "org_admin") {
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

export function branchScope(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (req.user.role === "org_admin") {
    next();
    return;
  }
  if (!req.user.branchId) {
    res.status(403).json({ error: "No branch assigned" });
    return;
  }
  next();
}
