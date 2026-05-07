/**
 * Task #1178 — `/auth/permissions` must derive `orgId` from the caller's
 * JWT, not a hard-coded `ORG_ID = 1`.
 *
 * Two admin users are seeded into two distinct organisations. A
 * `module_toggles` row disables a non-required module in org B only.
 * The endpoint must report that module as disabled for the org-B admin
 * AND not as disabled for the org-A admin — proving the resolver looks
 * up toggles under the actual caller's org rather than always falling
 * back to org 1.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `__rbacmo__${process.pid}_${Date.now().toString(36)}`;
const TEST_MODULE = "patients"; // non-required, defaultEnabled: true
const ORG_A_ID = 991178;
const ORG_B_ID = 991179;

let app: any;
let request: any;

let orgAUserId = 0;
let orgBUserId = 0;
let orgASessionId = 0;
let orgBSessionId = 0;
let orgAToken = "";
let orgBToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Wipe any leftover rows from previous flaky runs.
  await exec(sql`DELETE FROM module_toggles WHERE org_id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await exec(sql`DELETE FROM auth_users WHERE org_id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await exec(sql`DELETE FROM auth_organizations WHERE id IN (${ORG_A_ID}, ${ORG_B_ID})`);

  await exec(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_A_ID}, ${`${TAG}-A`}, ${`t1178a`}, true)
    ON CONFLICT (id) DO UPDATE SET is_active = true
  `);
  await exec(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_B_ID}, ${`${TAG}-B`}, ${`t1178b`}, true)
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

  // Make sure the module_toggles table exists before we INSERT into it
  // — `/auth/permissions` does this lazily, but inserting up-front in
  // the test is more robust.
  const { ensureModuleTogglesTable } = await import("../services/module-toggles");
  await ensureModuleTogglesTable();

  // Disable TEST_MODULE org-wide for org B only. Org A keeps the
  // registry default (enabled).
  await exec(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled)
    VALUES (${ORG_B_ID}, NULL, ${TEST_MODULE}, false)
  `);
});

afterAll(async () => {
  const tryExec = async (q: ReturnType<typeof sql>) => {
    try { await exec(q); } catch { /* ignore */ }
  };
  await tryExec(sql`DELETE FROM module_toggles WHERE org_id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await tryExec(sql`DELETE FROM auth_sessions WHERE id IN (${orgASessionId}, ${orgBSessionId})`);
  await tryExec(sql`DELETE FROM auth_users WHERE id IN (${orgAUserId}, ${orgBUserId})`);
  await tryExec(sql`DELETE FROM auth_organizations WHERE id IN (${ORG_A_ID}, ${ORG_B_ID})`);
  await pool.end().catch(() => {});
});

describe("/auth/permissions resolves orgId from the caller (Task #1178)", () => {
  it("org A admin: TEST_MODULE is NOT in disabledModules (toggle row is org B only)", async () => {
    const r = await request()
      .get("/api/auth/permissions")
      .set("Authorization", `Bearer ${orgAToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.disabledModules)).toBe(true);
    expect(r.body.disabledModules).not.toContain(TEST_MODULE);
  });

  it("org B admin: TEST_MODULE IS in disabledModules (their own toggle row applies)", async () => {
    const r = await request()
      .get("/api/auth/permissions")
      .set("Authorization", `Bearer ${orgBToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.disabledModules)).toBe(true);
    expect(r.body.disabledModules).toContain(TEST_MODULE);
  });
});
