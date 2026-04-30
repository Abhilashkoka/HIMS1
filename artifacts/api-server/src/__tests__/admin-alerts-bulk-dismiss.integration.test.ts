import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Integration tests for POST /api/notifications/admin-alerts/bulk-dismiss.
 *
 * Covers the new bulk-acknowledge flow that finance leads use to clear
 * the per-AP-invoice override alerts in a single request:
 *   - Resolves multiple alerts in one call by `codes`.
 *   - Resolves alerts by `kind` filter (e.g. all ap_invoice_override).
 *   - Records who acknowledged the alerts (resolved_by / resolved_by_username).
 *   - Refuses requests with an empty body (no unconstrained mass-update).
 *   - Tenant scope: a caller from one org cannot dismiss another org's
 *     org-tagged alerts even by passing the explicit codes.
 *   - RBAC: non-admin callers are rejected.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__bulkdismiss__${process.pid}`;
const orgA = 91_001;
const orgB = 91_002;

let app: any;
let request: any;

let adminAUserId = 0;
let adminASessionId = 0;
let adminAToken = "";

let adminBUserId = 0;
let adminBSessionId = 0;
let adminBToken = "";

let nonAdminUserId = 0;
let nonAdminSessionId = 0;
let nonAdminToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function seedAlert(opts: {
  code: string;
  orgId: number | null;
  kind?: string;
  title?: string;
}) {
  const { upsertAdminAlert } = await import("../services/admin-alerts");
  await upsertAdminAlert({
    code: opts.code,
    title: opts.title ?? `${opts.code} title`,
    severity: "warning",
    orgId: opts.orgId,
    payload: opts.kind ? { kind: opts.kind } : {},
  });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Ensure the admin_alerts table (and lazy-added columns) exists so the
  // raw SQL assertions below can SELECT resolved_by without surprises.
  const { upsertAdminAlert } = await import("../services/admin-alerts");
  await upsertAdminAlert({ code: `${TAG}-bootstrap`, title: "bootstrap", orgId: orgA });
  await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [`${TAG}-bootstrap`]);

  // Org A admin
  const uA = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-A-adm`}, 'x', ${`${TAG}-A-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminAUserId = Number((uA.rows[0] as { id: number }).id);
  const sA = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminAUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminASessionId = Number((sA.rows[0] as { id: number }).id);
  adminAToken = jwt.sign(
    {
      userId: adminAUserId,
      username: `${TAG}-A-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminASessionId,
      orgId: orgA,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Org B admin (used to verify cross-tenant dismiss is blocked)
  const uB = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-B-adm`}, 'x', ${`${TAG}-B-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminBUserId = Number((uB.rows[0] as { id: number }).id);
  const sB = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminBUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminBSessionId = Number((sB.rows[0] as { id: number }).id);
  adminBToken = jwt.sign(
    {
      userId: adminBUserId,
      username: `${TAG}-B-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminBSessionId,
      orgId: orgB,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Non-admin (finance_user) — must be rejected by requireRole
  const uN = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-fin`}, 'x', ${`${TAG}-fin`}, 'finance_user', NULL, true) RETURNING id
  `);
  nonAdminUserId = Number((uN.rows[0] as { id: number }).id);
  const sN = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${nonAdminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  nonAdminSessionId = Number((sN.rows[0] as { id: number }).id);
  nonAdminToken = jwt.sign(
    {
      userId: nonAdminUserId,
      username: `${TAG}-fin`,
      role: "finance_user",
      branchId: null,
      sessionId: nonAdminSessionId,
      orgId: orgA,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

describe("POST /api/notifications/admin-alerts/bulk-dismiss", () => {
  it("dismisses many alerts in one request and records the acknowledger", async () => {
    const codes = [`${TAG}-codes-1`, `${TAG}-codes-2`, `${TAG}-codes-3`];
    for (const c of codes) {
      await seedAlert({ code: c, orgId: orgA, kind: "ap_invoice_override" });
    }

    const r = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ codes });
    expect(r.status).toBe(200);
    expect(r.body.count).toBe(3);
    expect(new Set(r.body.dismissed)).toEqual(new Set(codes));

    const rows = await pool.query(
      `SELECT code, status, resolved_by, resolved_by_username
         FROM admin_alerts
        WHERE code = ANY($1::text[])
        ORDER BY code`,
      [codes],
    );
    expect(rows.rows.length).toBe(3);
    for (const row of rows.rows as Array<{
      code: string;
      status: string;
      resolved_by: number | null;
      resolved_by_username: string | null;
    }>) {
      expect(row.status).toBe("resolved");
      expect(Number(row.resolved_by)).toBe(adminAUserId);
      expect(row.resolved_by_username).toBe(`${TAG}-A-adm`);
    }

    // Idempotent: re-dismissing already-resolved codes returns count 0.
    const again = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ codes });
    expect(again.status).toBe(200);
    expect(again.body.count).toBe(0);

    await pool.query(`DELETE FROM admin_alerts WHERE code = ANY($1::text[])`, [codes]);
  });

  it("dismisses by `kind` filter — clears every active ap_invoice_override for the org", async () => {
    const overrideCodes = [`${TAG}-ov-1`, `${TAG}-ov-2`, `${TAG}-ov-3`];
    const otherCode = `${TAG}-other-1`;
    for (const c of overrideCodes) {
      await seedAlert({ code: c, orgId: orgA, kind: "ap_invoice_override" });
    }
    // Same org, different kind — must be left alone.
    await seedAlert({ code: otherCode, orgId: orgA, kind: "webhook_purger_failure" });

    const r = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ kind: "ap_invoice_override" });
    expect(r.status).toBe(200);
    expect(new Set(r.body.dismissed)).toEqual(new Set(overrideCodes));

    const other = await pool.query(
      `SELECT status FROM admin_alerts WHERE code = $1`,
      [otherCode],
    );
    expect(other.rows[0].status).toBe("active");

    await pool.query(
      `DELETE FROM admin_alerts WHERE code = ANY($1::text[])`,
      [[...overrideCodes, otherCode]],
    );
  });

  it("rejects requests with neither `codes` nor `kind` (no unconstrained mass update)", async () => {
    const r = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({});
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/codes|kind/i);
  });

  it("ignores codes belonging to another tenant — cannot dismiss across orgs", async () => {
    const orgACode = `${TAG}-isolation-A`;
    const orgBCode = `${TAG}-isolation-B`;
    await seedAlert({ code: orgACode, orgId: orgA, kind: "ap_invoice_override" });
    await seedAlert({ code: orgBCode, orgId: orgB, kind: "ap_invoice_override" });

    // Org A admin asks to dismiss BOTH codes — only their own should flip.
    const r = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ codes: [orgACode, orgBCode] });
    expect(r.status).toBe(200);
    expect(r.body.dismissed).toEqual([orgACode]);

    const orgBRow = await pool.query(
      `SELECT status, resolved_by FROM admin_alerts WHERE code = $1`,
      [orgBCode],
    );
    expect(orgBRow.rows[0].status).toBe("active");
    expect(orgBRow.rows[0].resolved_by).toBeNull();

    // Org B admin can still resolve their own alert.
    const r2 = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ codes: [orgBCode] });
    expect(r2.status).toBe(200);
    expect(r2.body.dismissed).toEqual([orgBCode]);

    await pool.query(
      `DELETE FROM admin_alerts WHERE code = ANY($1::text[])`,
      [[orgACode, orgBCode]],
    );
  });

  it("kind filter is also tenant-scoped (org A's bulk dismiss does not touch org B's overrides)", async () => {
    const orgACode = `${TAG}-kindiso-A`;
    const orgBCode = `${TAG}-kindiso-B`;
    await seedAlert({ code: orgACode, orgId: orgA, kind: "ap_invoice_override" });
    await seedAlert({ code: orgBCode, orgId: orgB, kind: "ap_invoice_override" });

    const r = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ kind: "ap_invoice_override" });
    expect(r.status).toBe(200);
    expect(r.body.dismissed).toContain(orgACode);
    expect(r.body.dismissed).not.toContain(orgBCode);

    const orgBRow = await pool.query(
      `SELECT status FROM admin_alerts WHERE code = $1`,
      [orgBCode],
    );
    expect(orgBRow.rows[0].status).toBe("active");

    await pool.query(
      `DELETE FROM admin_alerts WHERE code = ANY($1::text[])`,
      [[orgACode, orgBCode]],
    );
  });

  it("non-admin callers are rejected with 403", async () => {
    const code = `${TAG}-rbac-1`;
    await seedAlert({ code, orgId: orgA, kind: "ap_invoice_override" });
    const r = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${nonAdminToken}`)
      .send({ codes: [code] });
    expect(r.status).toBe(403);
    const row = await pool.query(`SELECT status FROM admin_alerts WHERE code = $1`, [code]);
    expect(row.rows[0].status).toBe("active");
    await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [code]);
  });

  it("single-dismiss endpoint is also tenant-scoped (cannot acknowledge another org's alert by code)", async () => {
    const orgBCode = `${TAG}-single-iso-B`;
    await seedAlert({ code: orgBCode, orgId: orgB, kind: "ap_invoice_override" });

    // Org A admin attempts to dismiss org B's alert by guessing/sniffing the code.
    const r = await request()
      .post(`/api/notifications/admin-alerts/${encodeURIComponent(orgBCode)}/dismiss`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send();
    expect(r.status).toBe(200);

    const row = await pool.query(
      `SELECT status, resolved_by FROM admin_alerts WHERE code = $1`,
      [orgBCode],
    );
    expect(row.rows[0].status).toBe("active");
    expect(row.rows[0].resolved_by).toBeNull();

    // Org B admin can still resolve it themselves.
    const r2 = await request()
      .post(`/api/notifications/admin-alerts/${encodeURIComponent(orgBCode)}/dismiss`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send();
    expect(r2.status).toBe(200);
    const row2 = await pool.query(
      `SELECT status, resolved_by FROM admin_alerts WHERE code = $1`,
      [orgBCode],
    );
    expect(row2.rows[0].status).toBe("resolved");
    expect(Number(row2.rows[0].resolved_by)).toBe(adminBUserId);

    await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [orgBCode]);
  });

  it("rejects payloads with too many codes", async () => {
    const codes = Array.from({ length: 501 }, (_, i) => `${TAG}-bulk-overflow-${i}`);
    const r = await request()
      .post(`/api/notifications/admin-alerts/bulk-dismiss`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ codes });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/Too many|max/i);
  });
});
