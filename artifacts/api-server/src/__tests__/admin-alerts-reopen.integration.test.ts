import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Integration tests for re-opening a dismissed admin alert:
 *   - GET  /api/notifications/admin-alerts/resolved
 *   - POST /api/notifications/admin-alerts/:code/reopen
 *
 * Covers the recovery flow an admin uses when an alert was cleared by
 * mistake (e.g. via the bulk "select all" dismiss):
 *   - Re-open flips a resolved alert back to status='active'.
 *   - The re-open is audited (reopened_by / reopened_by_username / reopened_at).
 *   - The resolved list surfaces recently dismissed alerts to re-open.
 *   - Both endpoints are tenant-scoped the same way bulk-dismiss is.
 *   - RBAC: non-admin callers are rejected.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__reopen__${process.pid}`;
const orgA = 92_001;
const orgB = 92_002;

let app: any;
let request: any;

let adminAUserId = 0;
let adminAToken = "";
let adminBUserId = 0;
let adminBToken = "";
let nonAdminToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function seedResolvedAlert(opts: {
  code: string;
  orgId: number | null;
  kind?: string;
  resolvedBy?: number;
  resolvedByUsername?: string;
}) {
  const { upsertAdminAlert, resolveAdminAlert } = await import("../services/admin-alerts");
  await upsertAdminAlert({
    code: opts.code,
    title: `${opts.code} title`,
    severity: "warning",
    orgId: opts.orgId,
    payload: opts.kind ? { kind: opts.kind } : {},
  });
  await resolveAdminAlert(opts.code, {
    orgId: opts.orgId,
    resolvedBy:
      opts.resolvedBy != null
        ? { userId: opts.resolvedBy, username: opts.resolvedByUsername ?? null }
        : undefined,
  });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Ensure the admin_alerts table (and lazy-added columns) exists.
  const { upsertAdminAlert } = await import("../services/admin-alerts");
  await upsertAdminAlert({ code: `${TAG}-bootstrap`, title: "bootstrap", orgId: orgA });
  await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [`${TAG}-bootstrap`]);

  const uA = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-A-adm`}, 'x', ${`${TAG}-A-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminAUserId = Number((uA.rows[0] as { id: number }).id);
  const sA = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminAUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminAToken = jwt.sign(
    {
      userId: adminAUserId,
      username: `${TAG}-A-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: Number((sA.rows[0] as { id: number }).id),
      orgId: orgA,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const uB = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-B-adm`}, 'x', ${`${TAG}-B-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminBUserId = Number((uB.rows[0] as { id: number }).id);
  const sB = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminBUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminBToken = jwt.sign(
    {
      userId: adminBUserId,
      username: `${TAG}-B-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: Number((sB.rows[0] as { id: number }).id),
      orgId: orgB,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const uN = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-fin`}, 'x', ${`${TAG}-fin`}, 'finance_user', NULL, true) RETURNING id
  `);
  const nonAdminUserId = Number((uN.rows[0] as { id: number }).id);
  const sN = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${nonAdminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  nonAdminToken = jwt.sign(
    {
      userId: nonAdminUserId,
      username: `${TAG}-fin`,
      role: "finance_user",
      branchId: null,
      sessionId: Number((sN.rows[0] as { id: number }).id),
      orgId: orgA,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

describe("POST /api/notifications/admin-alerts/:code/reopen", () => {
  it("re-opens a resolved alert and records the re-opener", async () => {
    const code = `${TAG}-reopen-1`;
    await seedResolvedAlert({
      code,
      orgId: orgA,
      resolvedBy: adminAUserId,
      resolvedByUsername: `${TAG}-A-adm`,
    });

    const r = await request()
      .post(`/api/notifications/admin-alerts/${encodeURIComponent(code)}/reopen`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send();
    expect(r.status).toBe(200);
    expect(r.body.reopened).toBe(true);

    const row = await pool.query(
      `SELECT status, resolved_by, reopened_by, reopened_by_username, reopened_at
         FROM admin_alerts WHERE code = $1`,
      [code],
    );
    expect(row.rows[0].status).toBe("active");
    // Dismissal audit is preserved while the re-open audit is recorded.
    expect(Number(row.rows[0].resolved_by)).toBe(adminAUserId);
    expect(Number(row.rows[0].reopened_by)).toBe(adminAUserId);
    expect(row.rows[0].reopened_by_username).toBe(`${TAG}-A-adm`);
    expect(row.rows[0].reopened_at).not.toBeNull();

    // Idempotent: re-opening an already-active alert is a no-op.
    const again = await request()
      .post(`/api/notifications/admin-alerts/${encodeURIComponent(code)}/reopen`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send();
    expect(again.status).toBe(200);
    expect(again.body.reopened).toBe(false);

    await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [code]);
  });

  it("cannot re-open another tenant's alert by guessing the code", async () => {
    const orgBCode = `${TAG}-reopen-iso-B`;
    await seedResolvedAlert({ code: orgBCode, orgId: orgB, resolvedBy: adminBUserId });

    // Org A admin attempts to re-open org B's resolved alert.
    const r = await request()
      .post(`/api/notifications/admin-alerts/${encodeURIComponent(orgBCode)}/reopen`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send();
    expect(r.status).toBe(200);
    expect(r.body.reopened).toBe(false);

    const row = await pool.query(`SELECT status FROM admin_alerts WHERE code = $1`, [orgBCode]);
    expect(row.rows[0].status).toBe("resolved");

    // Org B admin can re-open their own alert.
    const r2 = await request()
      .post(`/api/notifications/admin-alerts/${encodeURIComponent(orgBCode)}/reopen`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send();
    expect(r2.status).toBe(200);
    expect(r2.body.reopened).toBe(true);

    await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [orgBCode]);
  });

  it("non-admin callers are rejected with 403", async () => {
    const code = `${TAG}-reopen-rbac`;
    await seedResolvedAlert({ code, orgId: orgA, resolvedBy: adminAUserId });
    const r = await request()
      .post(`/api/notifications/admin-alerts/${encodeURIComponent(code)}/reopen`)
      .set("Authorization", `Bearer ${nonAdminToken}`)
      .send();
    expect(r.status).toBe(403);
    const row = await pool.query(`SELECT status FROM admin_alerts WHERE code = $1`, [code]);
    expect(row.rows[0].status).toBe("resolved");
    await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [code]);
  });
});

describe("GET /api/notifications/admin-alerts/resolved", () => {
  it("lists recently resolved alerts for the caller's tenant only", async () => {
    const orgACode = `${TAG}-list-A`;
    const orgBCode = `${TAG}-list-B`;
    await seedResolvedAlert({
      code: orgACode,
      orgId: orgA,
      resolvedBy: adminAUserId,
      resolvedByUsername: `${TAG}-A-adm`,
    });
    await seedResolvedAlert({ code: orgBCode, orgId: orgB, resolvedBy: adminBUserId });

    const r = await request()
      .get(`/api/notifications/admin-alerts/resolved`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(r.status).toBe(200);
    const codes = (r.body.alerts as Array<{ code: string }>).map(a => a.code);
    expect(codes).toContain(orgACode);
    expect(codes).not.toContain(orgBCode);

    const orgARow = (r.body.alerts as Array<{ code: string; resolvedByUsername: string | null }>).find(
      a => a.code === orgACode,
    );
    expect(orgARow?.resolvedByUsername).toBe(`${TAG}-A-adm`);

    await pool.query(
      `DELETE FROM admin_alerts WHERE code = ANY($1::text[])`,
      [[orgACode, orgBCode]],
    );
  });

  it("does not list alerts that are still active", async () => {
    const activeCode = `${TAG}-list-active`;
    const { upsertAdminAlert } = await import("../services/admin-alerts");
    await upsertAdminAlert({ code: activeCode, title: "active one", orgId: orgA });

    const r = await request()
      .get(`/api/notifications/admin-alerts/resolved`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(r.status).toBe(200);
    const codes = (r.body.alerts as Array<{ code: string }>).map(a => a.code);
    expect(codes).not.toContain(activeCode);

    await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [activeCode]);
  });

  it("non-admin callers are rejected with 403", async () => {
    const r = await request()
      .get(`/api/notifications/admin-alerts/resolved`)
      .set("Authorization", `Bearer ${nonAdminToken}`);
    expect(r.status).toBe(403);
  });
});
