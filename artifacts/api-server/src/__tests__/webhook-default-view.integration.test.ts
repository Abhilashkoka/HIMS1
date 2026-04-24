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
    // Task #310 added updatedAt + deviceLabel siblings to `view`.
    // When the row doesn't exist, all three are null.
    expect(r.body).toEqual({
      view: null,
      updatedAt: null,
      deviceLabel: null,
    });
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
    expect(r.body).toEqual({
      view: null,
      updatedAt: null,
      deviceLabel: null,
    });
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
    expect(get.body).toEqual({
      view: null,
      updatedAt: null,
      deviceLabel: null,
    });
  });

  it("DELETE is idempotent (no 404 on already-empty)", async () => {
    const del = await request()
      .delete("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
  });

  it("Task #310: PUT records updatedAt + a friendly device label parsed from the User-Agent", async () => {
    // Use a fresh user so prior tests don't pollute the assertions.
    const ua = await exec(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-c`}, 'x', ${`${TAG}-c`}, 'org_admin', NULL, true) RETURNING id
    `);
    const userCId = Number((ua.rows[0] as any).id);
    const sa = await exec(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${userCId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const userCToken = makeToken(userCId, Number((sa.rows[0] as any).id), `${TAG}-c`);

    // Mac Chrome UA → "Chrome on Mac"; the route should record both
    // updated_at (within the test window) and the parsed label.
    const before = Date.now();
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userCToken}`)
      .set(
        "User-Agent",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      )
      .send({
        subSort: "bytes_desc",
        minMb: "10",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      });
    expect(put.status).toBe(200);
    expect(put.body.deviceLabel).toBe("Chrome on Mac");
    expect(typeof put.body.updatedAt).toBe("string");
    const putAt = new Date(put.body.updatedAt).getTime();
    expect(putAt).toBeGreaterThanOrEqual(before - 1000);
    expect(putAt).toBeLessThanOrEqual(Date.now() + 1000);

    // GET surfaces the same metadata so a second device can render the
    // "Set N hours ago from <device>" tooltip on the chip.
    const get = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userCToken}`);
    expect(get.body.deviceLabel).toBe("Chrome on Mac");
    expect(get.body.updatedAt).toBe(put.body.updatedAt);

    // Overwriting from another device updates the label and bumps
    // updated_at, which is the whole point of the feature.
    const put2 = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userCToken}`)
      .set(
        "User-Agent",
        "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      )
      .send({
        subSort: "rows_desc",
        minMb: "",
        minRows: "5",
        subUrlQuery: "",
        pageSize: 50,
      });
    expect(put2.status).toBe(200);
    expect(put2.body.deviceLabel).toBe("Safari on iPad");
    expect(new Date(put2.body.updatedAt).getTime())
      .toBeGreaterThanOrEqual(putAt);
  });

  it("Task #310: stores null deviceLabel when the User-Agent is missing or unparseable", async () => {
    const ua = await exec(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-d`}, 'x', ${`${TAG}-d`}, 'org_admin', NULL, true) RETURNING id
    `);
    const userDId = Number((ua.rows[0] as any).id);
    const sa = await exec(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${userDId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const userDToken = makeToken(userDId, Number((sa.rows[0] as any).id), `${TAG}-d`);

    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userDToken}`)
      .set("User-Agent", "totally-opaque-cli/1.2.3")
      .send({
        subSort: "bytes_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      });
    expect(put.status).toBe(200);
    expect(put.body.deviceLabel).toBeNull();
    expect(typeof put.body.updatedAt).toBe("string");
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
