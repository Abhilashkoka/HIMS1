/**
 * HTTP integration test for the Task #713 admin notification-prefs
 * endpoints: an org admin can read and write another user's
 * `followup_digest_email` (and friends), the write is persisted, the
 * actor is recorded as `updated_by`, and an audit row is left behind.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `__anprefs__${process.pid}_${Date.now().toString(36)}`;

let app: any;
let request: any;

let adminId = 0;
let adminSession = 0;
let adminToken = "";
let targetId = 0;

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const a = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, is_active)
    VALUES (${`${TAG}-a`}, 'x', ${`${TAG}-a`}, 'org_admin', true) RETURNING id
  `);
  adminId = Number((a.rows[0] as any).id);
  const s = await db.execute(sql`
    INSERT INTO auth_sessions (user_id, last_active_at, expires_at, is_active)
    VALUES (${adminId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSession = Number((s.rows[0] as any).id);
  adminToken = jwt.sign(
    { userId: adminId, username: `${TAG}-a`, role: "org_admin", branchId: null, sessionId: adminSession, orgId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const t = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, is_active)
    VALUES (${`${TAG}-t`}, 'x', ${`${TAG}-t`}, 'doctor', true) RETURNING id
  `);
  targetId = Number((t.rows[0] as any).id);
});

afterAll(async () => {
  const tryExec = async (q: ReturnType<typeof sql>) => {
    try { await db.execute(q); } catch { /* ignore */ }
  };
  await tryExec(sql`DELETE FROM user_notification_prefs WHERE user_id IN (${adminId}, ${targetId})`);
  await tryExec(sql`DELETE FROM auth_sessions WHERE id = ${adminSession}`);
  await tryExec(sql`DELETE FROM auth_users WHERE id IN (${adminId}, ${targetId})`);
  await pool.end().catch(() => {});
});

describe("Admin notification-prefs endpoints (Task #713)", () => {
  it("GET returns defaults for a target user with no row", async () => {
    const res = await request()
      .get(`/api/admin/users/${targetId}/notification-prefs`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      userId: targetId,
      followupDigestEmail: true,
      updatedBy: null,
    });
  });

  it("PATCH flips the target user's followup flag and records the admin as updated_by", async () => {
    const res = await request()
      .patch(`/api/admin/users/${targetId}/notification-prefs`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ followupDigestEmail: false });
    expect(res.status).toBe(200);
    expect(res.body.followupDigestEmail).toBe(false);

    const row = await db.execute(sql`
      SELECT followup_digest_email, updated_by
        FROM user_notification_prefs WHERE user_id = ${targetId}
    `);
    expect((row.rows[0] as any).followup_digest_email).toBe(false);
    expect(Number((row.rows[0] as any).updated_by)).toBe(adminId);

    const back = await request()
      .get(`/api/admin/users/${targetId}/notification-prefs`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(back.body.updatedBy).toMatchObject({ userId: adminId });
  });

  it("rejects an empty PATCH body with 400", async () => {
    const res = await request()
      .patch(`/api/admin/users/${targetId}/notification-prefs`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({});
    expect(res.status).toBe(400);
  });

  it("writes an audit row when an admin flips the flag", async () => {
    await request()
      .patch(`/api/admin/users/${targetId}/notification-prefs`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ followupDigestEmail: true });
    const row = await db.execute(sql`
      SELECT user_id, module_key, action_key, deny_reason
        FROM rbac_audit_logs
       WHERE user_id = ${adminId}
         AND module_key = 'admin_users'
         AND action_key = 'notification_prefs_update'
       ORDER BY id DESC LIMIT 1
    `);
    expect(row.rows.length).toBe(1);
    const r = row.rows[0] as any;
    expect(String(r.deny_reason)).toContain(`id=${targetId}`);
    expect(String(r.deny_reason)).toContain("followup=true");
  });

  it("returns 404 for an unknown user id", async () => {
    const res = await request()
      .get(`/api/admin/users/999999999/notification-prefs`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(404);
  });
});
