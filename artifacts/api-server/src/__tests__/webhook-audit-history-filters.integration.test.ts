import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #417 — per-user audit-history filter set is now persisted on
 * the server so an admin who narrows the audit panel to "deletes by
 * Priya" on their laptop sees the same selection on a tablet too.
 * This test exercises the live HTTP routes against real Postgres:
 *
 *   GET    /api/public-api/webhooks/audit-history/filters
 *   PUT    /api/public-api/webhooks/audit-history/filters
 *   DELETE /api/public-api/webhooks/audit-history/filters
 *
 * It also asserts the per-user keying (userA cannot read userB's
 * filters even within the same org) and the cross-device read after
 * write (the spec's "different device hydrates from the server").
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__ahf__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_417;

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

  const { bootstrapAuditHistoryFilters } = await import(
    "../services/public-api/audit-history-filters"
  );
  await bootstrapAuditHistoryFilters();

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

  await exec(sql`
    DELETE FROM webhook_audit_history_filters WHERE org_id = ${ORG_ID}
  `);
});

afterAll(async () => {
  try {
    await exec(sql`
      DELETE FROM webhook_audit_history_filters WHERE org_id = ${ORG_ID}
    `);
  } catch {}
});

describe("Task #417: per-user audit-history filters", () => {
  it("starts blank for a fresh user", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      filters: {
        actorUserId: null, viewName: "", action: "all",
        fromDate: "", toDate: "",
      },
    });
  });

  it("PUT upserts and a different device GET sees the same values", async () => {
    const put = await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ actorUserId: 42, viewName: "Storage", action: "deleted" });
    expect(put.status).toBe(200);
    expect(put.body.filters).toEqual({
      actorUserId: 42, viewName: "Storage", action: "deleted",
      fromDate: "", toDate: "",
    });
    // Other device for the same admin reads the same row — the
    // spec's "Opening the page on a different device hydrates the
    // filters from the server" path.
    const get = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenTablet}`);
    expect(get.status).toBe(200);
    expect(get.body.filters).toEqual({
      actorUserId: 42, viewName: "Storage", action: "deleted",
      fromDate: "", toDate: "",
    });
  });

  it("a second PUT overwrites the previous values (last write wins)", async () => {
    const put = await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenTablet}`)
      .send({ actorUserId: null, viewName: "Heavy", action: "updated" });
    expect(put.status).toBe(200);
    expect(put.body.filters).toEqual({
      actorUserId: null, viewName: "Heavy", action: "updated",
      fromDate: "", toDate: "",
    });
    const get = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(get.body.filters).toEqual({
      actorUserId: null, viewName: "Heavy", action: "updated",
      fromDate: "", toDate: "",
    });
  });

  it("invalid action falls back to 'all', oversized viewName is clamped to 200 chars", async () => {
    const big = "x".repeat(500);
    const put = await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ actorUserId: -1, viewName: big, action: "bogus" });
    expect(put.status).toBe(200);
    expect(put.body.filters.actorUserId).toBeNull();
    expect(put.body.filters.viewName.length).toBe(200);
    expect(put.body.filters.action).toBe("all");
  });

  it("DELETE clears the row and a subsequent GET returns blank", async () => {
    // Pre-condition: there's a non-blank row from the previous test.
    const before = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(before.body.filters.viewName).not.toBe("");
    const del = await request()
      .delete("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    const after = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenTablet}`);
    expect(after.body.filters).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });
  });

  it("per-user keying: user B never sees user A's filters", async () => {
    await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ actorUserId: null, viewName: "Mine", action: "updated" });
    const r = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userBToken}`);
    expect(r.status).toBe(200);
    expect(r.body.filters).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });
    // User A's values are untouched.
    const a = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(a.body.filters.viewName).toBe("Mine");
  });

  it("Task #603: PUT { fromDate, toDate } round-trips via GET", async () => {
    const put = await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({
        actorUserId: null, viewName: "", action: "all",
        fromDate: "2026-01-15", toDate: "2026-04-15",
      });
    expect(put.status).toBe(200);
    expect(put.body.filters).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "2026-01-15", toDate: "2026-04-15",
    });
    const get = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userBToken}`);
    expect(get.body.filters).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "2026-01-15", toDate: "2026-04-15",
    });
    // Malformed dates are coerced to "" so a bad client can't poison the row.
    const bad = await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({
        actorUserId: null, viewName: "", action: "all",
        fromDate: "2026/04", toDate: "tomorrow",
      });
    expect(bad.body.filters.fromDate).toBe("");
    expect(bad.body.filters.toDate).toBe("");
  });

  it("Task #666: PUT with fromDate > toDate swaps the bounds before persisting", async () => {
    // Backwards range on the wire (an admin who typed the To value
    // earlier than From, or a stale client that posted the dates in
    // the wrong order). The server normalizer swaps the bounds so
    // the saved bundle is always a valid forward range — the panel
    // can never silently return zero rows because of a flipped pair.
    const put = await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({
        actorUserId: null, viewName: "", action: "all",
        fromDate: "2026-06-30", toDate: "2026-06-01",
      });
    expect(put.status).toBe(200);
    expect(put.body.filters).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "2026-06-01", toDate: "2026-06-30",
    });
    // GET shows the swapped (forward) range — peer tabs hydrating
    // from the server see a valid range, never the backwards one.
    const get = await request()
      .get("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userBToken}`);
    expect(get.body.filters).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "2026-06-01", toDate: "2026-06-30",
    });
    // A single-sided bound (one date blank) is left as-is — the
    // swap only fires when both dates are present and out of order,
    // so "From 2026-06-30 onwards" still round-trips intact.
    const oneSided = await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({
        actorUserId: null, viewName: "", action: "all",
        fromDate: "2026-06-30", toDate: "",
      });
    expect(oneSided.body.filters.fromDate).toBe("2026-06-30");
    expect(oneSided.body.filters.toDate).toBe("");
  });

  it("rejects unauthenticated requests", async () => {
    const r1 = await request()
      .get("/api/public-api/webhooks/audit-history/filters");
    expect(r1.status).toBe(401);
    const r2 = await request()
      .put("/api/public-api/webhooks/audit-history/filters")
      .send({ actorUserId: null, viewName: "", action: "all" });
    expect(r2.status).toBe(401);
    const r3 = await request()
      .delete("/api/public-api/webhooks/audit-history/filters");
    expect(r3.status).toBe(401);
  });
});
