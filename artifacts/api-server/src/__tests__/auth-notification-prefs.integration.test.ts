/**
 * HTTP integration test for GET/PATCH /auth/me/notification-prefs.
 * Verifies the new health-drop digest fields round-trip and that
 * partial updates preserve other field values.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `__nprefs__${process.pid}_${Date.now().toString(36)}`;

let app: any;
let request: any;

let userId = 0;
let sessionId = 0;
let token = "";

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const u = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, is_active)
    VALUES (${`${TAG}-u`}, 'x', ${`${TAG}-u`}, 'doctor', true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);
  const s = await db.execute(sql`
    INSERT INTO auth_sessions (user_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);
  token = jwt.sign(
    { userId, username: `${TAG}-u`, role: "doctor", branchId: null, sessionId, orgId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterAll(async () => {
  const tryExec = async (q: ReturnType<typeof sql>) => {
    try { await db.execute(q); } catch { /* ignore */ }
  };
  await tryExec(sql`DELETE FROM user_notification_prefs WHERE user_id = ${userId}`);
  await tryExec(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`);
  await tryExec(sql`DELETE FROM auth_users WHERE id = ${userId}`);
  await pool.end().catch(() => {});
});

describe("GET/PATCH /auth/me/notification-prefs", () => {
  it("GET returns all four fields with sane defaults for a fresh user", async () => {
    const res = await request()
      .get("/api/auth/me/notification-prefs")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      followupDigestEmail: true,
      healthDropDigestEmail: true,
      healthDropThreshold: null,
    });
    expect(typeof res.body.healthDropThresholdDefault).toBe("number");
    expect(res.body.healthDropThresholdDefault).toBeGreaterThan(0);
  });

  it("PATCH accepts and persists all three settable fields", async () => {
    const res = await request()
      .patch("/api/auth/me/notification-prefs")
      .set("Authorization", `Bearer ${token}`)
      .send({
        followupDigestEmail: false,
        healthDropDigestEmail: false,
        healthDropThreshold: 25,
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      followupDigestEmail: false,
      healthDropDigestEmail: false,
      healthDropThreshold: 25,
    });

    const reread = await request()
      .get("/api/auth/me/notification-prefs")
      .set("Authorization", `Bearer ${token}`);
    expect(reread.body).toMatchObject({
      followupDigestEmail: false,
      healthDropDigestEmail: false,
      healthDropThreshold: 25,
    });
  });

  it("PATCH with only one field preserves the other two", async () => {
    const res = await request()
      .patch("/api/auth/me/notification-prefs")
      .set("Authorization", `Bearer ${token}`)
      .send({ followupDigestEmail: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      followupDigestEmail: true,
      healthDropDigestEmail: false,
      healthDropThreshold: 25,
    });
  });

  it("PATCH with healthDropThreshold: null clears the override", async () => {
    const res = await request()
      .patch("/api/auth/me/notification-prefs")
      .set("Authorization", `Bearer ${token}`)
      .send({ healthDropThreshold: null });
    expect(res.status).toBe(200);
    expect(res.body.healthDropThreshold).toBe(null);
    // The other fields are still preserved.
    expect(res.body).toMatchObject({
      followupDigestEmail: true,
      healthDropDigestEmail: false,
    });
  });

  it("PATCH with an out-of-range threshold is rejected", async () => {
    const tooLow = await request()
      .patch("/api/auth/me/notification-prefs")
      .set("Authorization", `Bearer ${token}`)
      .send({ healthDropThreshold: 0 });
    expect(tooLow.status).toBe(400);

    const tooHigh = await request()
      .patch("/api/auth/me/notification-prefs")
      .set("Authorization", `Bearer ${token}`)
      .send({ healthDropThreshold: 999 });
    expect(tooHigh.status).toBe(400);
  });

  it("PATCH with no supported fields is rejected", async () => {
    const res = await request()
      .patch("/api/auth/me/notification-prefs")
      .set("Authorization", `Bearer ${token}`)
      .send({ unrelated: true });
    expect(res.status).toBe(400);
  });
});
