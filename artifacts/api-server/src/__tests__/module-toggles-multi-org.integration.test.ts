/**
 * Task #1260 — the admin module-toggles API must derive `orgId` from the
 * caller's JWT, never a hard-coded `org_id = 1`.
 *
 * This mirrors `rbac-permissions-multi-org.integration.test.ts` (Task #1178)
 * for the `/api/admin/module-toggles` surface, which previously pinned the
 * org to 1 via a module-level `const ORG_ID = 1`.
 *
 * Two org_admin users are seeded into two distinct organisations.
 *
 *  - READ scoping: a `module_toggles` row disables a non-required module in
 *    org B only. The GET endpoint must report that override for the org-B
 *    admin AND NOT for the org-A admin — proving the resolver reads under
 *    the actual caller's org rather than always falling back to org 1.
 *
 *  - WRITE scoping: when the org-A admin PUTs an org-level toggle, the row
 *    must be persisted under org A's id — proving the upsert writes under
 *    the caller's org, not org 1.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `__mtmo__${process.pid}_${Date.now().toString(36)}`;
const READ_MODULE = "patients"; // non-required, defaultEnabled: true
const WRITE_MODULE = "pharmacy"; // non-required, defaultEnabled: true
const ORG_A_ID = 991260;
const ORG_B_ID = 991261;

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
    VALUES (${ORG_A_ID}, ${`${TAG}-A`}, ${`t1260a`}, true)
    ON CONFLICT (id) DO UPDATE SET is_active = true
  `);
  await exec(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_B_ID}, ${`${TAG}-B`}, ${`t1260b`}, true)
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

  const { ensureModuleTogglesTable } = await import("../services/module-toggles");
  await ensureModuleTogglesTable();

  // Disable READ_MODULE org-wide for org B only. Org A keeps the registry
  // default (enabled).
  await exec(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled)
    VALUES (${ORG_B_ID}, NULL, ${READ_MODULE}, false)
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

describe("GET /api/admin/module-toggles resolves orgId from the caller (Task #1260)", () => {
  it("org A admin: orgOverrides does NOT contain READ_MODULE (toggle row is org B only)", async () => {
    const r = await request()
      .get("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${orgAToken}`);
    expect(r.status).toBe(200);
    expect(r.body.orgOverrides).toBeTruthy();
    // No org-level override stored for org A → key absent.
    expect(r.body.orgOverrides[READ_MODULE]).toBeUndefined();
  });

  it("org B admin: orgOverrides contains READ_MODULE = false (their own toggle row applies)", async () => {
    const r = await request()
      .get("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${orgBToken}`);
    expect(r.status).toBe(200);
    expect(r.body.orgOverrides).toBeTruthy();
    expect(r.body.orgOverrides[READ_MODULE]).toBe(false);
    // The effective state for the caller's own org reflects the override.
    expect(r.body.effective[READ_MODULE]).toBe(false);
  });
});

describe("PUT /api/admin/module-toggles writes under the caller's org (Task #1260)", () => {
  it("org A admin's org-level toggle is persisted under org A, not org 1", async () => {
    const r = await request()
      .put("/api/admin/module-toggles")
      .set("Authorization", `Bearer ${orgAToken}`)
      .send({ moduleKey: WRITE_MODULE, branchId: null, isEnabled: false });
    expect(r.status).toBe(200);

    const rows = await exec(sql`
      SELECT org_id, is_enabled FROM module_toggles
      WHERE module_key = ${WRITE_MODULE} AND branch_id IS NULL AND org_id = ${ORG_A_ID}
    `);
    expect(rows.rows.length).toBe(1);
    expect(Number((rows.rows[0] as { org_id: number }).org_id)).toBe(ORG_A_ID);
    expect((rows.rows[0] as { is_enabled: boolean }).is_enabled).toBe(false);
  });
});
