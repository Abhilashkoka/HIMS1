/**
 * Task #670 — End-to-end coverage for the `/admin/rbac/audit-logs` route
 * and its `moduleKey` filter. Pins down: (a) admin-only access,
 * (b) default behaviour returns all rows for the caller's org,
 * (c) `?moduleKey=crm_health` narrows to that module, (d) malformed
 * `moduleKey` (non-alphanumeric) is silently ignored.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `__t670__${process.pid}_${Date.now().toString(36)}`;
const ORG_ID = 996701;

let app: any;
let request: any;

let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";
let staffUserId = 0;
let staffSessionId = 0;
let staffToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Clean any leftovers from prior flaky runs (in PID order matters
  // for FKs but these are independent tables).
  await exec(sql`DELETE FROM rbac_audit_logs WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM auth_users WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM auth_organizations WHERE id = ${ORG_ID}`);

  await exec(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-org`}, ${`t670`}, true)
    ON CONFLICT (id) DO UPDATE SET is_active = true
  `);

  // Admin
  const a = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-admin`}, 'x', ${`${TAG} admin`}, 'org_admin', true)
    RETURNING id
  `);
  adminUserId = Number((a.rows[0] as { id: number }).id);
  const aSess = await exec(sql`
    INSERT INTO auth_sessions (user_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((aSess.rows[0] as { id: number }).id);
  adminToken = jwt.sign(
    { userId: adminUserId, username: `${TAG}-admin`, role: "org_admin", branchId: null, sessionId: adminSessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Non-admin
  const s = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-staff`}, 'x', ${`${TAG} staff`}, 'staff', true)
    RETURNING id
  `);
  staffUserId = Number((s.rows[0] as { id: number }).id);
  const sSess = await exec(sql`
    INSERT INTO auth_sessions (user_id, last_active_at, expires_at, is_active)
    VALUES (${staffUserId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  staffSessionId = Number((sSess.rows[0] as { id: number }).id);
  staffToken = jwt.sign(
    { userId: staffUserId, username: `${TAG}-staff`, role: "staff", branchId: null, sessionId: staffSessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Seed audit rows: 2 for crm_health, 1 for some other module.
  await exec(sql`
    INSERT INTO rbac_audit_logs (org_id, user_id, user_name, module_key, action_key, result, deny_reason)
    VALUES
      (${ORG_ID}, ${adminUserId}, ${`${TAG}-admin`}, 'crm_health', 'recompute_all', 'allowed', '[manual] ok=12 failed=1 total=13'),
      (${ORG_ID}, ${adminUserId}, ${`${TAG}-admin`}, 'crm_health', 'recompute_all', 'denied', '[manual] rate_limited'),
      (${ORG_ID}, ${adminUserId}, ${`${TAG}-admin`}, 'billing', 'configure', 'allowed', null)
  `);
});

afterAll(async () => {
  const tryExec = async (q: ReturnType<typeof sql>) => {
    try { await exec(q); } catch { /* ignore */ }
  };
  await tryExec(sql`DELETE FROM rbac_audit_logs WHERE org_id = ${ORG_ID}`);
  await tryExec(sql`DELETE FROM auth_sessions WHERE id IN (${adminSessionId}, ${staffSessionId})`);
  await tryExec(sql`DELETE FROM auth_users WHERE id IN (${adminUserId}, ${staffUserId})`);
  await tryExec(sql`DELETE FROM auth_organizations WHERE id = ${ORG_ID}`);
  await pool.end().catch(() => {});
});

describe("/admin/rbac/audit-logs (Task #670)", () => {
  it("rejects non-admin callers with 403", async () => {
    const r = await request()
      .get("/api/admin/rbac/audit-logs")
      .set("Authorization", `Bearer ${staffToken}`);
    expect(r.status).toBe(403);
  });

  it("default (no filter) returns all rows for the caller's org", async () => {
    const r = await request()
      .get("/api/admin/rbac/audit-logs")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const logs: Array<{ moduleKey: string | null }> = r.body.logs;
    const mineOnly = logs.filter(l =>
      // Restrict assertion to the rows we just seeded — the org may
      // accumulate other rows from earlier setup steps.
      l.moduleKey === "crm_health" || l.moduleKey === "billing",
    );
    const modules = new Set(mineOnly.map(l => l.moduleKey));
    expect(modules.has("crm_health")).toBe(true);
    expect(modules.has("billing")).toBe(true);
  });

  it("?moduleKey=crm_health narrows to that module only", async () => {
    const r = await request()
      .get("/api/admin/rbac/audit-logs?moduleKey=crm_health")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const logs: Array<{ moduleKey: string | null }> = r.body.logs;
    expect(logs.length).toBeGreaterThanOrEqual(2);
    for (const l of logs) {
      expect(l.moduleKey).toBe("crm_health");
    }
  });

  it("malformed moduleKey (non-alphanumeric) is silently ignored, not echoed into the query", async () => {
    const r = await request()
      .get("/api/admin/rbac/audit-logs?moduleKey=" + encodeURIComponent("crm_health; DROP TABLE"))
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const logs: Array<{ moduleKey: string | null }> = r.body.logs;
    // With the filter ignored, the response is equivalent to the
    // default call: it includes the seeded `billing` row alongside
    // the `crm_health` rows.
    const modules = new Set(
      logs
        .filter(l => l.moduleKey === "crm_health" || l.moduleKey === "billing")
        .map(l => l.moduleKey),
    );
    expect(modules.has("crm_health")).toBe(true);
    expect(modules.has("billing")).toBe(true);
  });
});
