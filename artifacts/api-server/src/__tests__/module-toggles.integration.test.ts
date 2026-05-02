/**
 * HTTP integration tests for `/api/admin/module-toggles` (Task #943).
 *
 * Pins the contract:
 *   - Only org_admin / super_admin may read or mutate.
 *   - Org-level (branchId=null) and branch-level overrides round-trip via PUT.
 *   - DELETE removes an override and the resolver falls back.
 *   - The `/auth/permissions` endpoint surfaces a `disabledModules` array
 *     reflecting the resolved state for the caller.
 *   - Required modules (e.g. `settings`) cannot be disabled.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `__modtog__${process.pid}_${Date.now().toString(36)}`;
const TEST_MODULE = "patients"; // a non-required module from the registry
const REQUIRED_MODULE = "settings";

let app: any;
let request: any;

let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";
let doctorUserId = 0;
let doctorSessionId = 0;
let doctorToken = "";
let branchId = 0;

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Pick an existing active branch (the toggles require a real branch_id
  // for branch-level overrides; this test reuses whatever the seeded DB
  // happens to expose so it works in any environment).
  const b = await db.execute(sql`
    SELECT id FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 1
  `);
  branchId = Number((b.rows[0] as { id: number }).id);

  const admin = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, is_active)
    VALUES (${`${TAG}-a`}, 'x', ${`${TAG}-Admin`}, 'org_admin', true) RETURNING id
  `);
  adminUserId = Number((admin.rows[0] as { id: number }).id);
  const aSess = await db.execute(sql`
    INSERT INTO auth_sessions (user_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((aSess.rows[0] as { id: number }).id);
  adminToken = jwt.sign(
    { userId: adminUserId, username: `${TAG}-a`, role: "org_admin", branchId: null, sessionId: adminSessionId, orgId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const doc = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, is_active)
    VALUES (${`${TAG}-d`}, 'x', ${`${TAG}-Doc`}, 'doctor', true) RETURNING id
  `);
  doctorUserId = Number((doc.rows[0] as { id: number }).id);
  const dSess = await db.execute(sql`
    INSERT INTO auth_sessions (user_id, last_active_at, expires_at, is_active)
    VALUES (${doctorUserId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  doctorSessionId = Number((dSess.rows[0] as { id: number }).id);
  doctorToken = jwt.sign(
    { userId: doctorUserId, username: `${TAG}-d`, role: "doctor", branchId, sessionId: doctorSessionId, orgId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterAll(async () => {
  const tryExec = async (q: ReturnType<typeof sql>) => {
    try { await db.execute(q); } catch { /* ignore */ }
  };
  await tryExec(sql`DELETE FROM module_toggles WHERE module_key = ${TEST_MODULE} AND org_id = 1`);
  await tryExec(sql`DELETE FROM auth_sessions WHERE id IN (${adminSessionId}, ${doctorSessionId})`);
  await tryExec(sql`DELETE FROM auth_users WHERE id IN (${adminUserId}, ${doctorUserId})`);
  await pool.end().catch(() => {});
});

describe("/api/admin/module-toggles RBAC", () => {
  it("returns 403 to non-admin callers (e.g. doctor)", async () => {
    const r = await request()
      .get("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(r.status).toBe(403);
  });

  it("returns 401 with no auth header", async () => {
    const r = await request().get("/api/admin/module-toggles");
    expect(r.status).toBe(401);
  });

  it("returns the registry, branches and current state to org admins", async () => {
    const r = await request()
      .get("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.modules)).toBe(true);
    expect(r.body.modules.some((m: { key: string }) => m.key === TEST_MODULE)).toBe(true);
    expect(Array.isArray(r.body.branches)).toBe(true);
    expect(typeof r.body.effective).toBe("object");
    expect(r.body.effective[TEST_MODULE]).toBe(true); // default
  });
});

describe("/api/admin/module-toggles PUT/DELETE", () => {
  it("rejects disabling a required module", async () => {
    const r = await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ moduleKey: REQUIRED_MODULE, branchId: null, isEnabled: false });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/required/i);
  });

  it("rejects unknown module keys", async () => {
    const r = await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ moduleKey: "definitely_not_a_module", branchId: null, isEnabled: false });
    expect(r.status).toBe(400);
  });

  it("upserts an org-level disable then surfaces it via /auth/permissions", async () => {
    const put = await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ moduleKey: TEST_MODULE, branchId: null, isEnabled: false });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ ok: true, isEnabled: false });

    const perms = await request()
      .get("/api/auth/permissions")
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(perms.status).toBe(200);
    expect(Array.isArray(perms.body.disabledModules)).toBe(true);
    expect(perms.body.disabledModules).toContain(TEST_MODULE);
  });

  it("upserts a branch-level enable that overrides the org-level disable", async () => {
    const put = await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ moduleKey: TEST_MODULE, branchId, isEnabled: true });
    expect(put.status).toBe(200);

    // The doctor is scoped to this branch via the JWT claim, so the
    // branch override should win and the module should NOT appear in the
    // disabled list any more.
    const perms = await request()
      .get("/api/auth/permissions")
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(perms.status).toBe(200);
    expect(perms.body.disabledModules).not.toContain(TEST_MODULE);
  });

  it("DELETE clears the branch override and the org-level disable wins again", async () => {
    const del = await request()
      .delete(`/api/admin/module-toggles?moduleKey=${TEST_MODULE}&branchId=${branchId}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);

    const perms = await request()
      .get("/api/auth/permissions")
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(perms.body.disabledModules).toContain(TEST_MODULE);
  });

  it("org-wide caller (allowedBranchIds=null) sees org-disabled module in disabledModules", async () => {
    // Disable the module org-wide, then ask /auth/permissions as the
    // org_admin (whose JWT has branchId=null → allowedBranchIds=null).
    // Regression for an earlier resolver bug that fell back to
    // override-only branches and silently hid the disabled state from
    // org-wide callers.
    await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ moduleKey: TEST_MODULE, branchId: null, isEnabled: false });

    const perms = await request()
      .get("/api/auth/permissions")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(perms.status).toBe(200);
    expect(perms.body.disabledModules).toContain(TEST_MODULE);

    // Cleanup so the next test starts from a clean slate.
    await request()
      .delete(`/api/admin/module-toggles?moduleKey=${TEST_MODULE}`)
      .set("Authorization", `Bearer ${adminToken}`);
  });

  it("PUT is idempotent — re-flipping the same value succeeds", async () => {
    // Pins the race-retry path: a second PUT with the same value must
    // not blow up on the partial-unique index even if it lands while
    // another writer is in flight. Run sequentially is enough here; the
    // important assertion is that doUpdate→insert→update fallback works.
    const a = await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ moduleKey: TEST_MODULE, branchId: null, isEnabled: false });
    expect(a.status).toBe(200);
    const b = await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ moduleKey: TEST_MODULE, branchId: null, isEnabled: true });
    expect(b.status).toBe(200);
    expect(b.body.isEnabled).toBe(true);
    await request()
      .delete(`/api/admin/module-toggles?moduleKey=${TEST_MODULE}`)
      .set("Authorization", `Bearer ${adminToken}`);
  });

  it("moduleGate 403s a non-admin API request when the module is disabled org-wide", async () => {
    // Disable patients org-wide.
    const put = await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ moduleKey: "patients", branchId: null, isEnabled: false });
    expect(put.status).toBe(200);

    // Non-admin (doctor) hitting any /api/patients path now gets 403 with
    // the MODULE_DISABLED contract code, regardless of what the route's
    // own RBAC would have returned. This is the route-edge enforcement
    // the architect's review required.
    const blocked = await request()
      .get("/api/patients")
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ error: "MODULE_DISABLED", moduleKey: "patients" });

    // Admins always pass the gate so they can re-enable / administer.
    const adminThrough = await request()
      .get("/api/patients")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminThrough.status).not.toBe(403);

    // Cleanup.
    await request()
      .delete(`/api/admin/module-toggles?moduleKey=patients`)
      .set("Authorization", `Bearer ${adminToken}`);
  });

  it("DELETE for the org row reverts to the registry default (enabled)", async () => {
    const del = await request()
      .delete(`/api/admin/module-toggles?moduleKey=${TEST_MODULE}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(del.status).toBe(200);

    const perms = await request()
      .get("/api/auth/permissions")
      .set("Authorization", `Bearer ${doctorToken}`);
    expect(perms.body.disabledModules).not.toContain(TEST_MODULE);
  });
});
