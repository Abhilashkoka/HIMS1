import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #306: Per-user "Default view" baseline is now persisted on the
 * server so an admin who sets a default on a laptop also sees it on
 * their tablet. This integration test exercises the live HTTP routes
 * against real Postgres:
 *
 *   GET    /api/public-api/webhooks/default-view
 *   PUT    /api/public-api/webhooks/default-view
 *   DELETE /api/public-api/webhooks/default-view
 *
 * It also asserts the per-user keying (userA cannot read userB's
 * default even within the same org).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__dvdv__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_306;

let userAId = 0;
let userBId = 0;
let userATokenLaptop = "";
let userATokenTablet = "";
let userBToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

function makeToken(userId: number, sessionId: number, username: string) {
  return jwt.sign(
    {
      userId,
      username,
      role: "org_admin",
      branchId: null,
      sessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const { bootstrapDefaultView } = await import(
    "../services/public-api/default-view"
  );
  await bootstrapDefaultView();

  const ua = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-a`}, 'x', ${`${TAG}-a`}, 'org_admin', NULL, true) RETURNING id
  `);
  userAId = Number((ua.rows[0] as any).id);
  const ub = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-b`}, 'x', ${`${TAG}-b`}, 'org_admin', NULL, true) RETURNING id
  `);
  userBId = Number((ub.rows[0] as any).id);

  const sa1 = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sa2 = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sb = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userBId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  userATokenLaptop = makeToken(userAId, Number((sa1.rows[0] as any).id), `${TAG}-a`);
  userATokenTablet = makeToken(userAId, Number((sa2.rows[0] as any).id), `${TAG}-a`);
  userBToken = makeToken(userBId, Number((sb.rows[0] as any).id), `${TAG}-b`);

  await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
  } catch {}
});

describe("Task #306: per-user webhook default view", () => {
  it("starts with no default for a fresh user", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ view: null });
  });

  it("PUTs a default on the laptop and re-reads it from the tablet for the same admin", async () => {
    const view = {
      subSort: "bytes_desc",
      minMb: "50",
      minRows: "100",
      subUrlQuery: "acme.com",
      pageSize: 50,
    };
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send(view);
    expect(put.status).toBe(200);
    expect(put.body.view).toMatchObject(view);

    const tablet = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenTablet}`);
    expect(tablet.status).toBe(200);
    expect(tablet.body.view).toMatchObject(view);
  });

  it("upserts (overwrites) on a second PUT instead of creating a duplicate", async () => {
    const next = {
      subSort: "rows_asc",
      minMb: "",
      minRows: "10",
      subUrlQuery: "",
      pageSize: 25,
    };
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send(next);
    expect(put.status).toBe(200);
    expect(put.body.view).toMatchObject(next);

    const get = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(get.body.view).toMatchObject(next);
  });

  it("does not leak userA's default to userB in the same org", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userBToken}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ view: null });
  });

  it("sanitises an invalid sort / page size to safe defaults", async () => {
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({
        subSort: "nonsense_sort",
        minMb: "not-a-number",
        minRows: "-5",
        subUrlQuery: 12345,
        pageSize: 7,
      });
    expect(put.status).toBe(200);
    expect(put.body.view).toEqual({
      subSort: null,
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      pageSize: 25,
    });
  });

  it("DELETEs the default and reads back null", async () => {
    const del = await request()
      .delete("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });

    const get = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(get.body).toEqual({ view: null });
  });

  it("DELETE is idempotent (no 404 on already-empty)", async () => {
    const del = await request()
      .delete("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
  });

  it("rejects unauthenticated requests", async () => {
    const r1 = await request().get("/api/public-api/webhooks/default-view");
    expect([401, 403]).toContain(r1.status);
    const r2 = await request()
      .put("/api/public-api/webhooks/default-view")
      .send({ subSort: null, minMb: "", minRows: "", subUrlQuery: "", pageSize: 25 });
    expect([401, 403]).toContain(r2.status);
    const r3 = await request().delete("/api/public-api/webhooks/default-view");
    expect([401, 403]).toContain(r3.status);
  });
});
