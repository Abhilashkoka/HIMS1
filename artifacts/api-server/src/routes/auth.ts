import { Router } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { db } from "@workspace/db";
import { eq, and, desc } from "drizzle-orm";
import {
  authUsersTable, authBranchesTable, authRefreshTokensTable, authSessionsTable,
  ROLES, ROLE_PERMISSIONS,
} from "@workspace/db";
import { generateAccessToken, generateRefreshToken, verifyToken, requireAuth } from "../middleware/auth";

const router = Router();

router.post("/auth/login", async (req, res) => {
  const body = z.object({
    username: z.string().min(1),
    password: z.string().min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Username and password are required" }); return; }

  try {
    const [user] = await db.select().from(authUsersTable)
      .where(and(eq(authUsersTable.username, body.data.username), eq(authUsersTable.isActive, true)))
      .limit(1);

    if (!user) { res.status(401).json({ error: "Invalid credentials" }); return; }

    const valid = await bcrypt.compare(body.data.password, user.passwordHash);
    if (!valid) { res.status(401).json({ error: "Invalid credentials" }); return; }

    let branchName: string | null = null;
    if (user.branchId) {
      const [branch] = await db.select().from(authBranchesTable).where(eq(authBranchesTable.id, user.branchId)).limit(1);
      branchName = branch?.name || null;
    }

    const [session] = await db.insert(authSessionsTable).values({
      userId: user.id,
      branchId: user.branchId,
      ipAddress: (req.headers["x-forwarded-for"] as string)?.split(",")[0] || req.ip || null,
      userAgent: req.headers["user-agent"] || null,
      lastActiveAt: new Date(),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    }).returning();

    const accessToken = generateAccessToken({
      userId: user.id,
      username: user.username,
      role: user.role as any,
      branchId: user.branchId,
      sessionId: session.id,
    });

    const refreshTokenValue = generateRefreshToken({ userId: user.id, sessionId: session.id });

    await db.insert(authRefreshTokensTable).values({
      userId: user.id,
      token: refreshTokenValue,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    await db.update(authUsersTable).set({ lastLoginAt: new Date() }).where(eq(authUsersTable.id, user.id));

    res.json({
      accessToken,
      refreshToken: refreshTokenValue,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        branchId: user.branchId,
        branchName,
        permissions: ROLE_PERMISSIONS[user.role as keyof typeof ROLE_PERMISSIONS] || [],
      },
      sessionId: session.id,
    });
  } catch (err) { console.error(err); res.status(500).json({ error: "Login failed" }); }
});

router.post("/auth/heartbeat", requireAuth, async (req, res) => {
  res.json({ ok: true });
});

router.post("/auth/refresh", async (req, res) => {
  const body = z.object({ refreshToken: z.string() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Refresh token required" }); return; }

  try {
    const payload = verifyToken(body.data.refreshToken);

    const [stored] = await db.select().from(authRefreshTokensTable)
      .where(and(
        eq(authRefreshTokensTable.token, body.data.refreshToken),
        eq(authRefreshTokensTable.isRevoked, false),
      )).limit(1);

    if (!stored || new Date(stored.expiresAt) < new Date()) {
      res.status(401).json({ error: "Invalid or expired refresh token" });
      return;
    }

    const [user] = await db.select().from(authUsersTable)
      .where(and(eq(authUsersTable.id, payload.userId), eq(authUsersTable.isActive, true)))
      .limit(1);
    if (!user) { res.status(401).json({ error: "User not found or inactive" }); return; }

    const [session] = await db.select().from(authSessionsTable)
      .where(eq(authSessionsTable.id, payload.sessionId))
      .limit(1);
    if (!session) { res.status(401).json({ error: "Session invalid" }); return; }

    if (!session.isActive) {
      const inactiveSince = Date.now() - new Date(session.lastActiveAt).getTime();
      const MAX_REACTIVATION_MS = 24 * 60 * 60 * 1000;
      if (inactiveSince > MAX_REACTIVATION_MS) {
        res.status(401).json({ error: "Session expired, please log in again" });
        return;
      }
    }

    await db.update(authRefreshTokensTable).set({ isRevoked: true }).where(eq(authRefreshTokensTable.id, stored.id));

    const newAccessToken = generateAccessToken({
      userId: user.id,
      username: user.username,
      role: user.role as any,
      branchId: user.branchId,
      sessionId: session.id,
    });

    const newRefreshToken = generateRefreshToken({ userId: user.id, sessionId: session.id });
    await db.insert(authRefreshTokensTable).values({
      userId: user.id,
      token: newRefreshToken,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    await db.update(authSessionsTable).set({ lastActiveAt: new Date(), isActive: true }).where(eq(authSessionsTable.id, session.id));

    res.json({ accessToken: newAccessToken, refreshToken: newRefreshToken });
  } catch (err: any) {
    if (err.name === "TokenExpiredError" || err.name === "JsonWebTokenError") {
      res.status(401).json({ error: "Invalid refresh token" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Refresh failed" });
  }
});

router.post("/auth/logout", requireAuth, async (req, res) => {
  try {
    if (req.user) {
      await db.update(authSessionsTable).set({ isActive: false }).where(eq(authSessionsTable.id, req.user.sessionId));
      await db.update(authRefreshTokensTable).set({ isRevoked: true }).where(eq(authRefreshTokensTable.userId, req.user.userId));
    }
    res.json({ message: "Logged out successfully" });
  } catch (err) { console.error(err); res.status(500).json({ error: "Logout failed" }); }
});

router.get("/auth/me", requireAuth, async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  try {
    const [user] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, req.user.userId)).limit(1);
    if (!user) { res.status(404).json({ error: "User not found" }); return; }

    let branchName: string | null = null;
    if (user.branchId) {
      const [branch] = await db.select().from(authBranchesTable).where(eq(authBranchesTable.id, user.branchId)).limit(1);
      branchName = branch?.name || null;
    }

    res.json({
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      branchId: user.branchId,
      branchName,
      permissions: ROLE_PERMISSIONS[user.role as keyof typeof ROLE_PERMISSIONS] || [],
    });
  } catch (err) { console.error(err); res.status(500).json({ error: "Failed to fetch user" }); }
});

router.get("/auth/sessions", requireAuth, async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  try {
    const sessions = await db.select().from(authSessionsTable)
      .where(and(eq(authSessionsTable.userId, req.user.userId), eq(authSessionsTable.isActive, true)))
      .orderBy(desc(authSessionsTable.lastActiveAt));
    res.json(sessions.map(s => ({
      id: s.id,
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
      lastActiveAt: s.lastActiveAt,
      createdAt: s.createdAt,
      isCurrent: s.id === req.user!.sessionId,
    })));
  } catch (err) { console.error(err); res.status(500).json({ error: "Failed to fetch sessions" }); }
});

router.get("/auth/branches", async (_req, res) => {
  try {
    const branches = await db.select().from(authBranchesTable).where(eq(authBranchesTable.isActive, true));
    res.json(branches);
  } catch (err) { console.error(err); res.status(500).json({ error: "Failed to fetch branches" }); }
});

export default router;
