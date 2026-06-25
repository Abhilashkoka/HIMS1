/**
 * Task #1261 — the RBAC admin endpoints must scope to the caller's org.
 *
 * Task #1178 switched `/admin/rbac/roles`, `/admin/rbac/users/:userId/roles`
 * and `/admin/rbac/audit-logs` off a hard-coded `ORG_ID = 1` and onto the
 * caller's JWT `orgId`. This is the regression guard for that change: two
 * admins are seeded into two distinct organisations, each org gets its own
 * role and audit-log entry, and we assert each admin only ever sees its own
 * org's rows — never the other org's.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `__rbacadmin__${process.pid}_${Date.now().toString(36)}`;
const ORG_A_ID = 991261;
const ORG_B_ID = 991262;

let app: any;
let request: any;

let orgAUserId = 0;
let orgBUserId = 0;
let orgASessionId = 0;
let orgBSessionId = 0;
let orgAToken = "";
let orgBToken = "";

let orgARoleId = 0;
let orgBRoleId = 0;

const ORG_A_ROLE_KEY = `${TAG}_role_a`;
const ORG_B_ROLE_KEY = `${TAG}_role_b`;
const ORG_A_AUDIT_REASON = `${TAG}-audit-a`;
const ORG_B_AUDIT_REASON = `${TAG}-audit-b`;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Wipe any leftover rows from previous flaky runs.
  await exec(sql`DELETE FROM rbac_audit_logs WHERE org_id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await exec(sql`DELETE FROM roles WHERE org_id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await exec(sql`DELETE FROM auth_users WHERE org_id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await exec(sql`DELETE FROM auth_organizations WHERE id IN (${ORG_A_ID}, ${ORG_B_ID})`);

  await exec(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_A_ID}, ${`${TAG}-A`}, ${`t1261a`}, true)
    ON CONFLICT (id) DO UPDATE SET is_active = true
  `);
  await exec(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_B_ID}, ${`${TAG}-B`}, ${`t1261b`}, true)
    ON CONFLICT (id) DO UPDATE SET is_active = true
  `);

  const a = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, is_active)
    VALUES (${ORG_A_ID}, ${`${TAG}-a`}, 'x', ${`${TAG} A admin`}, 'org_admin', true)
    RETURNING id
  `);
  orgAUserId = Number((a.rows[0] as { id: number }).id);
  const aSess = await exec(sql`
    INSERT INTO auth_sessions (user_id, last_active_at, expires_at, is_active)
    VALUES (${orgAUserId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  orgASessionId = Number((aSess.rows[0] as { id: number }).id);
  orgAToken = jwt.sign(
    { userId: orgAUserId, username: `${TAG}-a`, role: "org_admin", branchId: null, sessionId: orgASessionId, orgId: ORG_A_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const b = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, is_active)
    VALUES (${ORG_B_ID}, ${`${TAG}-b`}, 'x', ${`${TAG} B admin`}, 'org_admin', true)
    RETURNING id
  `);
  orgBUserId = Number((b.rows[0] as { id: number }).id);
  const bSess = await exec(sql`
    INSERT INTO auth_sessions (user_id, last_active_at, expires_at, is_active)
    VALUES (${orgBUserId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  orgBSessionId = Number((bSess.rows[0] as { id: number }).id);
  orgBToken = jwt.sign(
    { userId: orgBUserId, username: `${TAG}-b`, role: "org_admin", branchId: null, sessionId: orgBSessionId, orgId: ORG_B_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Each org gets its own (non-system) role.
  const ra = await exec(sql`
    INSERT INTO roles (org_id, role_key, role_name, is_system_role, is_active)
    VALUES (${ORG_A_ID}, ${ORG_A_ROLE_KEY}, ${`${TAG} role A`}, false, true)
    RETURNING id
  `);
  orgARoleId = Number((ra.rows[0] as { id: number }).id);
  const rb = await exec(sql`
    INSERT INTO roles (org_id, role_key, role_name, is_system_role, is_active)
    VALUES (${ORG_B_ID}, ${ORG_B_ROLE_KEY}, ${`${TAG} role B`}, false, true)
    RETURNING id
  `);
  orgBRoleId = Number((rb.rows[0] as { id: number }).id);

  // Each org gets its own audit-log entry.
  await exec(sql`
    INSERT INTO rbac_audit_logs (org_id, user_id, user_name, module_key, action_key, result, deny_reason)
    VALUES (${ORG_A_ID}, ${orgAUserId}, ${`${TAG}-a`}, 'rbac_admin', 'role_create', 'allowed', ${ORG_A_AUDIT_REASON})
  `);
  await exec(sql`
    INSERT INTO rbac_audit_logs (org_id, user_id, user_name, module_key, action_key, result, deny_reason)
    VALUES (${ORG_B_ID}, ${orgBUserId}, ${`${TAG}-b`}, 'rbac_admin', 'role_create', 'allowed', ${ORG_B_AUDIT_REASON})
  `);
});

afterAll(async () => {
  const tryExec = async (q: ReturnType<typeof sql>) => {
    try { await exec(q); } catch { /* ignore */ }
  };
  await tryExec(sql`DELETE FROM rbac_audit_logs WHERE org_id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await tryExec(sql`DELETE FROM roles WHERE org_id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await tryExec(sql`DELETE FROM auth_sessions WHERE id IN (${orgASessionId}, ${orgBSessionId})`);
  await tryExec(sql`DELETE FROM auth_users WHERE id IN (${orgAUserId}, ${orgBUserId})`);
  await tryExec(sql`DELETE FROM auth_organizations WHERE id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await pool.end().catch(() => {});
});

describe("RBAC admin endpoints scope to the caller's org (Task #1261)", () => {
  it("GET /admin/rbac/roles: org A admin sees only org A's role", async () => {
    const r = await request()
      .get("/api/admin/rbac/roles")
      .set("Authorization", `Bearer ${orgAToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.roles)).toBe(true);
    const ids = r.body.roles.map((x: { id: number }) => Number(x.id));
    expect(ids).toContain(orgARoleId);
    expect(ids).not.toContain(orgBRoleId);
    // Belt-and-braces: every returned role belongs to org A.
    for (const role of r.body.roles) {
      expect(Number(role.orgId)).toBe(ORG_A_ID);
    }
  });

  it("GET /admin/rbac/roles: org B admin sees only org B's role", async () => {
    const r = await request()
      .get("/api/admin/rbac/roles")
      .set("Authorization", `Bearer ${orgBToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.roles)).toBe(true);
    const ids = r.body.roles.map((x: { id: number }) => Number(x.id));
    expect(ids).toContain(orgBRoleId);
    expect(ids).not.toContain(orgARoleId);
    for (const role of r.body.roles) {
      expect(Number(role.orgId)).toBe(ORG_B_ID);
    }
  });

  it("GET /admin/rbac/audit-logs: org A admin sees only org A's audit entry", async () => {
    const r = await request()
      .get("/api/admin/rbac/audit-logs")
      .set("Authorization", `Bearer ${orgAToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.logs)).toBe(true);
    const reasons = r.body.logs.map((x: { denyReason: string | null }) => x.denyReason);
    expect(reasons).toContain(ORG_A_AUDIT_REASON);
    expect(reasons).not.toContain(ORG_B_AUDIT_REASON);
    // Belt-and-braces: every returned log belongs to org A.
    for (const log of r.body.logs) {
      expect(Number(log.orgId)).toBe(ORG_A_ID);
    }
  });

  it("GET /admin/rbac/audit-logs: org B admin sees only org B's audit entry", async () => {
    const r = await request()
      .get("/api/admin/rbac/audit-logs")
      .set("Authorization", `Bearer ${orgBToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.logs)).toBe(true);
    const reasons = r.body.logs.map((x: { denyReason: string | null }) => x.denyReason);
    expect(reasons).toContain(ORG_B_AUDIT_REASON);
    expect(reasons).not.toContain(ORG_A_AUDIT_REASON);
    for (const log of r.body.logs) {
      expect(Number(log.orgId)).toBe(ORG_B_ID);
    }
  });
});
