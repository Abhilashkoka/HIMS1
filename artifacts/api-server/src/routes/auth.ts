import { Router } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { db } from "@workspace/db";
import { eq, and, desc, sql } from "drizzle-orm";
import {
  authUsersTable, authBranchesTable, authRefreshTokensTable, authSessionsTable,
  ROLES, ROLE_PERMISSIONS,
} from "@workspace/db";
import jwt from "jsonwebtoken";
import { authenticator } from "@otplib/preset-default";
import QRCode from "qrcode";
import { generateAccessToken, generateRefreshToken, verifyToken, requireAuth, loadUserAuthContext } from "../middleware/auth";
import {
  hashRefreshToken, isLocked, LOCKOUT_POLICY,
  encryptSecret, decryptSecret, generateBackupCodes, hashBackupCode,
} from "../lib/security";
import { loginLimiter } from "../middleware/rate-limit";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
authenticator.options = { window: 1 }; // accept ±30s drift

const router = Router();

router.post("/auth/login", loginLimiter, async (req, res) => {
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

    if (isLocked(user.lockedUntil)) {
      const mins = Math.ceil((new Date(user.lockedUntil!).getTime() - Date.now()) / 60000);
      res.status(423).json({ error: `Account locked. Try again in ${mins} minute(s).`, code: "ACCOUNT_LOCKED" });
      return;
    }

    const valid = await bcrypt.compare(body.data.password, user.passwordHash);
    if (!valid) {
      // Atomic increment + conditional lock to avoid TOCTOU under concurrency.
      const [updated] = await db.execute<{ failed_login_attempts: number; locked_until: Date | null }>(sql`
        UPDATE auth_users
           SET failed_login_attempts = CASE
                 WHEN failed_login_attempts + 1 >= ${LOCKOUT_POLICY.maxAttempts} THEN 0
                 ELSE failed_login_attempts + 1
               END,
               locked_until = CASE
                 WHEN failed_login_attempts + 1 >= ${LOCKOUT_POLICY.maxAttempts}
                   THEN NOW() + (${LOCKOUT_POLICY.lockMinutes} || ' minutes')::interval
                 ELSE NULL
               END
         WHERE id = ${user.id}
        RETURNING failed_login_attempts, locked_until
      `).then(r => (r as any).rows ?? r);
      if (updated?.locked_until) {
        console.warn(`[SECURITY] Account locked: user=${user.username}`);
        res.status(423).json({ error: `Account locked for ${LOCKOUT_POLICY.lockMinutes} minutes due to repeated failed logins.`, code: "ACCOUNT_LOCKED" });
        return;
      }
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }

    if ((user.failedLoginAttempts ?? 0) > 0 || user.lockedUntil) {
      await db.update(authUsersTable).set({ failedLoginAttempts: 0, lockedUntil: null }).where(eq(authUsersTable.id, user.id));
    }

    // If MFA is enabled, return a short-lived challenge token instead of a full session.
    if (user.mfaEnabled) {
      const mfaToken = jwt.sign(
        { userId: user.id, purpose: "mfa-challenge" },
        JWT_SECRET,
        { expiresIn: "5m" },
      );
      res.json({ mfaRequired: true, mfaToken });
      return;
    }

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

    const ctx = await loadUserAuthContext(user.id);
    const accessToken = generateAccessToken({
      userId: user.id,
      username: user.username,
      role: user.role as any,
      branchId: user.branchId,
      sessionId: session.id,
      orgId: ctx.orgId ?? undefined,
      entityRoles: ctx.entityRoles,
      tokenVersion: ctx.tokenVersion,
    });

    const refreshTokenValue = generateRefreshToken({ userId: user.id, sessionId: session.id });

    await db.insert(authRefreshTokensTable).values({
      userId: user.id,
      token: hashRefreshToken(refreshTokenValue),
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
        orgId: ctx.orgId,
        entityRoles: ctx.entityRoles,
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

    const tokenHash = hashRefreshToken(body.data.refreshToken);
    // Atomically revoke the old token. If 0 rows returned, this token was
    // already used (replay) or never existed -> reject.
    const [stored] = await db.update(authRefreshTokensTable)
      .set({ isRevoked: true })
      .where(and(
        eq(authRefreshTokensTable.token, tokenHash),
        eq(authRefreshTokensTable.isRevoked, false),
      ))
      .returning();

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

    const ctx = await loadUserAuthContext(user.id);
    const newAccessToken = generateAccessToken({
      userId: user.id,
      username: user.username,
      role: user.role as any,
      branchId: user.branchId,
      sessionId: session.id,
      orgId: ctx.orgId ?? undefined,
      entityRoles: ctx.entityRoles,
      tokenVersion: ctx.tokenVersion,
    });

    const newRefreshToken = generateRefreshToken({ userId: user.id, sessionId: session.id });
    await db.insert(authRefreshTokensTable).values({
      userId: user.id,
      token: hashRefreshToken(newRefreshToken),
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

    // Phase 2 multi-tenancy: surface org, available entities, and available branches
    const { authOrganizationsTable, authEntitiesTable, authBranchEntityLinksTable, authUserEntityRolesTable } = await import("@workspace/db");
    let organization: { id: number; name: string } | null = null;
    let availableEntities: Array<{ id: number; name: string; shortCode: string; role: string; isPrimary: boolean }> = [];
    let availableBranches: Array<{ id: number; name: string; code: string }> = [];

    if (user.orgId) {
      const [org] = await db.select().from(authOrganizationsTable).where(eq(authOrganizationsTable.id, user.orgId)).limit(1);
      if (org) organization = { id: org.id, name: org.name };
    }

    const isOrgAdmin = user.role === "org_admin" || user.role === "super_admin";
    if (isOrgAdmin) {
      // Org admin: all entities + branches in the org
      if (user.orgId) {
        const ents = await db.select().from(authEntitiesTable)
          .where(and(eq(authEntitiesTable.orgId, user.orgId), eq(authEntitiesTable.isActive, true)));
        availableEntities = ents.map((e, i) => ({ id: e.id, name: e.name, shortCode: e.shortCode, role: user.role, isPrimary: i === 0 }));
        const bs = await db.select().from(authBranchesTable)
          .where(and(eq(authBranchesTable.orgId, user.orgId), eq(authBranchesTable.isActive, true)));
        availableBranches = bs.map(b => ({ id: b.id, name: b.name, code: b.code }));
      }
    } else {
      // Regular user: entities granted via auth_user_entity_roles, branches via the user's home branch + entity links
      const grants = await db
        .select({
          entityId: authUserEntityRolesTable.entityId,
          role: authUserEntityRolesTable.role,
          name: authEntitiesTable.name,
          shortCode: authEntitiesTable.shortCode,
        })
        .from(authUserEntityRolesTable)
        .leftJoin(authEntitiesTable, eq(authEntitiesTable.id, authUserEntityRolesTable.entityId))
        .where(and(eq(authUserEntityRolesTable.userId, user.id), eq(authUserEntityRolesTable.isActive, true)));
      availableEntities = grants
        .filter(g => g.name)
        .map((g, i) => ({ id: g.entityId, name: g.name as string, shortCode: g.shortCode as string, role: g.role, isPrimary: i === 0 }));
      // Branches: user's home branch only (single-branch users)
      if (user.branchId) {
        const [b] = await db.select().from(authBranchesTable).where(eq(authBranchesTable.id, user.branchId)).limit(1);
        if (b) availableBranches = [{ id: b.id, name: b.name, code: b.code }];
      }
    }

    res.json({
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      branchId: user.branchId,
      branchName,
      orgId: user.orgId,
      organization,
      availableEntities,
      availableBranches,
      permissions: ROLE_PERMISSIONS[user.role as keyof typeof ROLE_PERMISSIONS] || [],
    });
  } catch (err) { console.error(err); res.status(500).json({ error: "Failed to fetch user" }); }
});

/* ------------------------------------------------------------------ */
/* Per-user notification preferences (Task #629)                       */
/* ------------------------------------------------------------------ */

/**
 * Reads the caller's notification opt-out flags. Missing rows fall
 * back to the column defaults (everything on) so existing users keep
 * their current behaviour without a backfill.
 */
router.get("/auth/me/notification-prefs", requireAuth, async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  try {
    const { ensureNotificationPrefsTable } = await import("../services/crm/followupDigestService");
    const { ensureHealthDropPrefsColumns, DEFAULT_DROP_THRESHOLD } = await import(
      "../services/crm/healthDropDigestService"
    );
    await ensureNotificationPrefsTable();
    // Make sure the Task #678 columns exist before we SELECT them, so
    // a deployment that has never opened the health-drop digest
    // settings still gets a clean read.
    await ensureHealthDropPrefsColumns();
    const r = await db.execute(sql`
      SELECT p.followup_digest_email,
             p.health_drop_digest_email,
             p.health_drop_threshold,
             p.override_digest_email,
             p.alert_digest_email,
             p.purger_activity_baseline,
             p.updated_at,
             p.updated_by,
             u.username  AS updated_by_username,
             u.full_name AS updated_by_full_name
        FROM user_notification_prefs p
        LEFT JOIN auth_users u ON u.id = p.updated_by
       WHERE p.user_id = ${req.user.userId}
       LIMIT 1
    `);
    const row = r.rows[0] as {
      followup_digest_email?: boolean;
      health_drop_digest_email?: boolean;
      health_drop_threshold?: number | null;
      override_digest_email?: boolean;
      alert_digest_email?: boolean;
      purger_activity_baseline?: string | null;
      updated_at?: string | Date | null;
      updated_by?: number | null;
      updated_by_username?: string | null;
      updated_by_full_name?: string | null;
    } | undefined;
    const rawThreshold = row?.health_drop_threshold;
    const rawUpdatedAt = row?.updated_at;
    const updatedById = row?.updated_by == null ? null : Number(row.updated_by);
    res.json({
      followupDigestEmail: row ? row.followup_digest_email !== false : true,
      healthDropDigestEmail: row ? row.health_drop_digest_email !== false : true,
      healthDropThreshold:
        rawThreshold == null ? null : Number(rawThreshold),
      healthDropThresholdDefault: DEFAULT_DROP_THRESHOLD,
      overrideDigestEmail: row ? row.override_digest_email !== false : true,
      alertDigestEmail: row ? row.alert_digest_email !== false : true,
      purgerActivityBaseline:
        row?.purger_activity_baseline === "avg7d" ? "avg7d" : "prev24h",
      updatedAt:
        rawUpdatedAt == null
          ? null
          : rawUpdatedAt instanceof Date
            ? rawUpdatedAt.toISOString()
            : new Date(rawUpdatedAt).toISOString(),
      updatedBy:
        updatedById == null
          ? null
          : {
              userId: updatedById,
              username: row?.updated_by_username ?? null,
              fullName: row?.updated_by_full_name ?? null,
              isSelf: updatedById === req.user.userId,
            },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to fetch notification preferences" });
  }
});

router.patch("/auth/me/notification-prefs", requireAuth, async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  const body = z.object({
    followupDigestEmail: z.boolean().optional(),
    healthDropDigestEmail: z.boolean().optional(),
    // `null` clears the override (use the system default). A positive
    // integer 1–100 sets a per-CSM threshold.
    healthDropThreshold: z
      .union([z.number().int().min(1).max(100), z.null()])
      .optional(),
    overrideDigestEmail: z.boolean().optional(),
    alertDigestEmail: z.boolean().optional(),
    // Per-admin comparison-window choice for the purger activity card
    // (Task #1315). Only the two known selector values are accepted.
    purgerActivityBaseline: z.enum(["prev24h", "avg7d"]).optional(),
  }).safeParse(req.body);
  if (
    !body.success ||
    (body.data.followupDigestEmail === undefined &&
      body.data.healthDropDigestEmail === undefined &&
      body.data.healthDropThreshold === undefined &&
      body.data.overrideDigestEmail === undefined &&
      body.data.alertDigestEmail === undefined &&
      body.data.purgerActivityBaseline === undefined)
  ) {
    res.status(400).json({ error: "No supported preference fields supplied" });
    return;
  }
  try {
    const { ensureNotificationPrefsTable } = await import("../services/crm/followupDigestService");
    const { ensureHealthDropPrefsColumns, DEFAULT_DROP_THRESHOLD } = await import(
      "../services/crm/healthDropDigestService"
    );
    await ensureNotificationPrefsTable();
    await ensureHealthDropPrefsColumns();

    // Read existing row (if any) so partial updates preserve the
    // other field values rather than resetting them to defaults.
    const existing = await db.execute(sql`
      SELECT followup_digest_email,
             health_drop_digest_email,
             health_drop_threshold,
             override_digest_email,
             alert_digest_email,
             purger_activity_baseline
        FROM user_notification_prefs
       WHERE user_id = ${req.user.userId}
       LIMIT 1
    `);
    const cur = existing.rows[0] as {
      followup_digest_email?: boolean;
      health_drop_digest_email?: boolean;
      health_drop_threshold?: number | null;
      override_digest_email?: boolean;
      alert_digest_email?: boolean;
      purger_activity_baseline?: string | null;
    } | undefined;

    const followupEnabled =
      body.data.followupDigestEmail !== undefined
        ? body.data.followupDigestEmail
        : cur
          ? cur.followup_digest_email !== false
          : true;
    const healthDropEnabled =
      body.data.healthDropDigestEmail !== undefined
        ? body.data.healthDropDigestEmail
        : cur
          ? cur.health_drop_digest_email !== false
          : true;
    const healthDropThreshold: number | null =
      body.data.healthDropThreshold !== undefined
        ? body.data.healthDropThreshold
        : cur && cur.health_drop_threshold != null
          ? Number(cur.health_drop_threshold)
          : null;
    const overrideDigestEnabled =
      body.data.overrideDigestEmail !== undefined
        ? body.data.overrideDigestEmail
        : cur
          ? cur.override_digest_email !== false
          : true;
    const alertDigestEnabled =
      body.data.alertDigestEmail !== undefined
        ? body.data.alertDigestEmail
        : cur
          ? cur.alert_digest_email !== false
          : true;
    const purgerActivityBaseline: "prev24h" | "avg7d" =
      body.data.purgerActivityBaseline !== undefined
        ? body.data.purgerActivityBaseline
        : cur && cur.purger_activity_baseline === "avg7d"
          ? "avg7d"
          : "prev24h";

    const upserted = await db.execute(sql`
      INSERT INTO user_notification_prefs
        (user_id, followup_digest_email, health_drop_digest_email,
         health_drop_threshold, override_digest_email, alert_digest_email,
         purger_activity_baseline, updated_at, updated_by)
      VALUES (${req.user.userId}, ${followupEnabled}, ${healthDropEnabled},
              ${healthDropThreshold}, ${overrideDigestEnabled},
              ${alertDigestEnabled}, ${purgerActivityBaseline}, NOW(),
              ${req.user.userId})
      ON CONFLICT (user_id) DO UPDATE
         SET followup_digest_email = EXCLUDED.followup_digest_email,
             health_drop_digest_email = EXCLUDED.health_drop_digest_email,
             health_drop_threshold = EXCLUDED.health_drop_threshold,
             override_digest_email = EXCLUDED.override_digest_email,
             alert_digest_email = EXCLUDED.alert_digest_email,
             purger_activity_baseline = EXCLUDED.purger_activity_baseline,
             updated_at = NOW(),
             updated_by = EXCLUDED.updated_by
      RETURNING updated_at
    `);
    const upsertedRow = upserted.rows[0] as
      | { updated_at?: string | Date | null }
      | undefined;
    const rawUpdatedAt = upsertedRow?.updated_at;
    res.json({
      followupDigestEmail: followupEnabled,
      healthDropDigestEmail: healthDropEnabled,
      healthDropThreshold,
      healthDropThresholdDefault: DEFAULT_DROP_THRESHOLD,
      overrideDigestEmail: overrideDigestEnabled,
      alertDigestEmail: alertDigestEnabled,
      purgerActivityBaseline,
      updatedAt:
        rawUpdatedAt == null
          ? null
          : rawUpdatedAt instanceof Date
            ? rawUpdatedAt.toISOString()
            : new Date(rawUpdatedAt).toISOString(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to update notification preferences" });
  }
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

/* ------------------------------------------------------------------ */
/* MFA (TOTP) — opt-in two-factor authentication                       */
/* ------------------------------------------------------------------ */

async function buildSessionResponse(user: typeof authUsersTable.$inferSelect, req: any) {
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

  const ctx = await loadUserAuthContext(user.id);
  const accessToken = generateAccessToken({
    userId: user.id, username: user.username, role: user.role as any,
    branchId: user.branchId, sessionId: session.id,
    orgId: ctx.orgId ?? undefined,
    entityRoles: ctx.entityRoles,
    tokenVersion: ctx.tokenVersion,
  });
  const refreshTokenValue = generateRefreshToken({ userId: user.id, sessionId: session.id });
  await db.insert(authRefreshTokensTable).values({
    userId: user.id,
    token: hashRefreshToken(refreshTokenValue),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });
  await db.update(authUsersTable).set({ lastLoginAt: new Date() }).where(eq(authUsersTable.id, user.id));

  return {
    accessToken,
    refreshToken: refreshTokenValue,
    user: {
      id: user.id, username: user.username, fullName: user.fullName, email: user.email,
      role: user.role, branchId: user.branchId, branchName,
      orgId: ctx.orgId,
      entityRoles: ctx.entityRoles,
      permissions: ROLE_PERMISSIONS[user.role as keyof typeof ROLE_PERMISSIONS] || [],
      mfaEnabled: user.mfaEnabled,
    },
    sessionId: session.id,
  };
}

// Status: is MFA enabled for the current user?
router.get("/auth/mfa/status", requireAuth, async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  const [user] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, req.user.userId)).limit(1);
  if (!user) { res.status(404).json({ error: "Not found" }); return; }
  res.json({
    mfaEnabled: !!user.mfaEnabled,
    mfaEnrolledAt: user.mfaEnrolledAt,
    backupCodesRemaining: Array.isArray(user.mfaBackupCodes) ? user.mfaBackupCodes.length : 0,
  });
});

// Step 1 — generate a pending secret + QR code (does NOT enable yet)
router.post("/auth/mfa/setup", requireAuth, async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  try {
    const [user] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, req.user.userId)).limit(1);
    if (!user) { res.status(404).json({ error: "User not found" }); return; }
    if (user.mfaEnabled) { res.status(400).json({ error: "MFA already enabled. Disable first to re-enrol." }); return; }

    const secret = authenticator.generateSecret();
    const issuer = process.env.MFA_ISSUER || "HIMS";
    const label = user.email || user.username;
    const otpauthUrl = authenticator.keyuri(label, issuer, secret);
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

    await db.update(authUsersTable)
      .set({ mfaPendingSecret: encryptSecret(secret) })
      .where(eq(authUsersTable.id, user.id));

    res.json({ secret, otpauthUrl, qrDataUrl, issuer });
  } catch (err) { console.error(err); res.status(500).json({ error: "MFA setup failed" }); }
});

// Step 2 — verify the TOTP code, persist secret, enable MFA, return backup codes
router.post("/auth/mfa/enable", requireAuth, async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  const body = z.object({ code: z.string().min(6).max(8) }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "6-digit code required" }); return; }

  try {
    const [user] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, req.user.userId)).limit(1);
    if (!user) { res.status(404).json({ error: "User not found" }); return; }
    if (user.mfaEnabled) { res.status(400).json({ error: "MFA already enabled" }); return; }
    if (!user.mfaPendingSecret) { res.status(400).json({ error: "No pending setup. Call /mfa/setup first." }); return; }

    const secret = decryptSecret(user.mfaPendingSecret);
    if (!authenticator.check(body.data.code, secret)) {
      res.status(400).json({ error: "Invalid verification code" });
      return;
    }

    const backupCodes = generateBackupCodes(8);
    const hashedCodes = backupCodes.map(hashBackupCode);

    await db.update(authUsersTable).set({
      mfaEnabled: true,
      mfaSecret: encryptSecret(secret),
      mfaPendingSecret: null,
      mfaBackupCodes: hashedCodes,
      mfaEnrolledAt: new Date(),
    }).where(eq(authUsersTable.id, user.id));

    console.warn(`[SECURITY] MFA enabled for user=${user.username}`);
    res.json({ ok: true, backupCodes, message: "Save these one-time backup codes somewhere safe — they will not be shown again." });
  } catch (err) { console.error(err); res.status(500).json({ error: "MFA enable failed" }); }
});

// Disable MFA — requires current password + valid TOTP/backup code
router.post("/auth/mfa/disable", requireAuth, async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  const body = z.object({ password: z.string().min(1), code: z.string().min(6).max(10) }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Password and current code required" }); return; }

  try {
    const [user] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, req.user.userId)).limit(1);
    if (!user || !user.mfaEnabled || !user.mfaSecret) { res.status(400).json({ error: "MFA not enabled" }); return; }

    const passOk = await bcrypt.compare(body.data.password, user.passwordHash);
    if (!passOk) { res.status(401).json({ error: "Invalid password" }); return; }

    const secret = decryptSecret(user.mfaSecret);
    const codeOk = authenticator.check(body.data.code, secret) ||
      (Array.isArray(user.mfaBackupCodes) && user.mfaBackupCodes.includes(hashBackupCode(body.data.code)));
    if (!codeOk) { res.status(401).json({ error: "Invalid MFA code" }); return; }

    await db.update(authUsersTable).set({
      mfaEnabled: false,
      mfaSecret: null,
      mfaPendingSecret: null,
      mfaBackupCodes: null,
      mfaEnrolledAt: null,
    }).where(eq(authUsersTable.id, user.id));

    console.warn(`[SECURITY] MFA disabled for user=${user.username}`);
    res.json({ ok: true });
  } catch (err) { console.error(err); res.status(500).json({ error: "MFA disable failed" }); }
});

// Step 2 of login — exchange the mfaToken + TOTP/backup code for a real session
router.post("/auth/mfa/login", loginLimiter, async (req, res) => {
  const body = z.object({
    mfaToken: z.string().min(1),
    code: z.string().min(6).max(10),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "mfaToken and code are required" }); return; }

  try {
    let payload: any;
    try { payload = jwt.verify(body.data.mfaToken, JWT_SECRET); }
    catch { res.status(401).json({ error: "Invalid or expired MFA challenge" }); return; }
    if (payload?.purpose !== "mfa-challenge" || !payload.userId) {
      res.status(401).json({ error: "Invalid MFA challenge" }); return;
    }

    const [user] = await db.select().from(authUsersTable)
      .where(and(eq(authUsersTable.id, payload.userId), eq(authUsersTable.isActive, true)))
      .limit(1);
    if (!user || !user.mfaEnabled || !user.mfaSecret) {
      res.status(401).json({ error: "MFA not configured" }); return;
    }

    const secret = decryptSecret(user.mfaSecret);
    const submitted = body.data.code.trim();
    const isTotp = authenticator.check(submitted, secret);
    const backupHash = hashBackupCode(submitted);
    const backupCodes = Array.isArray(user.mfaBackupCodes) ? user.mfaBackupCodes : [];
    const isBackup = backupCodes.includes(backupHash);

    if (!isTotp && !isBackup) {
      res.status(401).json({ error: "Invalid verification code" });
      return;
    }

    if (isBackup) {
      const remaining = backupCodes.filter(c => c !== backupHash);
      await db.update(authUsersTable).set({ mfaBackupCodes: remaining }).where(eq(authUsersTable.id, user.id));
      console.warn(`[SECURITY] Backup code consumed for user=${user.username} (${remaining.length} left)`);
    }

    const out = await buildSessionResponse(user, req);
    res.json(out);
  } catch (err) { console.error(err); res.status(500).json({ error: "MFA login failed" }); }
});

router.get("/auth/branches", async (_req, res) => {
  try {
    const branches = await db.select().from(authBranchesTable).where(eq(authBranchesTable.isActive, true));
    res.json(branches);
  } catch (err) { console.error(err); res.status(500).json({ error: "Failed to fetch branches" }); }
});

export default router;
