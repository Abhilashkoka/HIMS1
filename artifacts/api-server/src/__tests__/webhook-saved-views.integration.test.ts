import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #294: Per-user webhook saved filter views are now persisted on the
 * server so an admin who triages on a laptop one day and a tablet the
 * next sees the same chips on both. This integration test exercises
 * the live HTTP routes against real Postgres:
 *
 *   GET    /api/public-api/webhooks/saved-views
 *   POST   /api/public-api/webhooks/saved-views        (single + array)
 *   DELETE /api/public-api/webhooks/saved-views/:name
 *
 * It also asserts the per-user keying (userA cannot read or delete
 * userB's chips even within the same org).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__svdv__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_294;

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

  const { bootstrapSavedViews } = await import(
    "../services/public-api/saved-views"
  );
  await bootstrapSavedViews();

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

  // Clean any stale rows from previous local runs.
  await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG_ID}`);
  } catch {}
});

describe("Task #294: per-user webhook saved views", () => {
  it("starts with an empty list for a fresh user", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ rows: [] });
  });

  it("upserts a single view and re-reads it from a different device for the same admin", async () => {
    const view = {
      name: "Heavy webhooks > 50MB",
      subSort: "bytes_desc",
      minMb: "50",
      minRows: "",
      subUrlQuery: "",
    };
    const post = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send(view);
    expect(post.status).toBe(200);
    expect(post.body.rows).toHaveLength(1);
    expect(post.body.rows[0]).toMatchObject({ ...view, scope: "user", authorUserId: userAId });

    // Different device (different session) for the same admin sees it too.
    const tablet = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenTablet}`);
    expect(tablet.status).toBe(200);
    expect(tablet.body.rows).toHaveLength(1);
    expect(tablet.body.rows[0]).toMatchObject({ ...view, scope: "user", authorUserId: userAId });
  });

  it("upserts a batch (used by the localStorage migration path)", async () => {
    const views = [
      { name: "Acme partner",   subSort: null,        minMb: "", minRows: "", subUrlQuery: "acme.com" },
      { name: "Chatty rows top", subSort: "rows_desc", minMb: "", minRows: "100", subUrlQuery: "" },
    ];
    const post = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ views });
    expect(post.status).toBe(200);
    const names = (post.body.rows as Array<{ name: string }>).map((v) => v.name).sort();
    expect(names).toEqual(["Acme partner", "Chatty rows top", "Heavy webhooks > 50MB"]);
  });

  it("re-saving a view by the same name updates it (true upsert)", async () => {
    const updated = {
      name: "Heavy webhooks > 50MB",
      subSort: "rows_asc",
      minMb: "100",
      minRows: "",
      subUrlQuery: "",
    };
    const post = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send(updated);
    expect(post.status).toBe(200);
    const found = (post.body.rows as Array<{ name: string; subSort: string; minMb: string }>)
      .find((v) => v.name === "Heavy webhooks > 50MB");
    expect(found?.subSort).toBe("rows_asc");
    expect(found?.minMb).toBe("100");
  });

  it("rejects bad shapes (no name, garbage sort, oversized name)", async () => {
    const bad1 = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ subSort: "bytes_desc" });
    expect(bad1.status).toBe(400);

    const bad2 = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ name: "x".repeat(200), subSort: "bytes_desc" });
    expect(bad2.status).toBe(400);

    // Garbage sort is silently coerced to null, not rejected (the
    // view is otherwise valid). Persisted with subSort=null.
    const okish = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ name: "Coerced sort", subSort: "not-a-real-sort", minMb: "", minRows: "", subUrlQuery: "" });
    expect(okish.status).toBe(200);
    const found = (okish.body.rows as Array<{ name: string; subSort: string | null }>)
      .find((v) => v.name === "Coerced sort");
    expect(found?.subSort).toBe(null);
  });

  it("user B cannot see user A's views (per-user isolation within the same org)", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userBToken}`);
    expect(r.status).toBe(200);
    expect(r.body.rows).toEqual([]);
  });

  it("user B cannot delete user A's views by name", async () => {
    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Heavy webhooks > 50MB")}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(del.status).toBe(404);
    // user A still sees the chip
    const r = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    const names = (r.body.rows as Array<{ name: string }>).map((v) => v.name);
    expect(names).toContain("Heavy webhooks > 50MB");
  });

  it("delete by name removes only that view for the owning user", async () => {
    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Acme partner")}`)
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });

    const r = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    const names = (r.body.rows as Array<{ name: string }>).map((v) => v.name).sort();
    expect(names).toEqual(["Chatty rows top", "Coerced sort", "Heavy webhooks > 50MB"]);
  });

  it("delete returns 404 for an unknown view name", async () => {
    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("does-not-exist")}`)
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(del.status).toBe(404);
  });

  it("re-saving an existing chip preserves its position (no jump to end)", async () => {
    // Snapshot the current order, then re-save the FIRST chip with a
    // changed filter and prove its index hasn't moved.
    const before = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    const order = (before.body.rows as Array<{ name: string }>).map((v) => v.name);
    expect(order.length).toBeGreaterThanOrEqual(2);
    const head = order[0]!;
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ name: head, subSort: "url_asc", minMb: "", minRows: "", subUrlQuery: "edited" });
    expect(r.status).toBe(200);
    const after = (r.body.rows as Array<{ name: string }>).map((v) => v.name);
    expect(after[0]).toBe(head);
    expect(after).toEqual(order);
  });

  it("replace=true with duplicate names returns 400 (not a 500 from the PK violation)", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({
        replace: true,
        views: [
          { name: "Same name", subSort: null, minMb: "", minRows: "", subUrlQuery: "" },
          { name: "Same name", subSort: "url_asc", minMb: "", minRows: "", subUrlQuery: "" },
        ],
      });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("duplicate_name");
    expect(r.body.name).toBe("Same name");
  });

  it("replace=true performs an atomic rename + reorder (Manage views dialog)", async () => {
    // Snapshot the current list, then rename two chips and put a third
    // first — exactly what the manage dialog does on Save.
    const before = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    const current = before.body.rows as Array<{ name: string }>;
    expect(current.length).toBeGreaterThanOrEqual(2);

    const renamed = [
      // Move "Coerced sort" to first and rename it
      { name: "First chip", subSort: null, minMb: "", minRows: "", subUrlQuery: "" },
      // Rename Heavy webhooks to a new name
      { name: "Heavy renamed", subSort: "rows_asc", minMb: "100", minRows: "", subUrlQuery: "" },
      // Keep Chatty rows top
      { name: "Chatty rows top", subSort: "rows_desc", minMb: "", minRows: "100", subUrlQuery: "" },
    ];
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ replace: true, views: renamed });
    expect(r.status).toBe(200);
    const names = (r.body.rows as Array<{ name: string }>).map((v) => v.name);
    expect(names).toEqual(["First chip", "Heavy renamed", "Chatty rows top"]);

    // The order is preserved on a fresh fetch from a different device,
    // proving sort_order persisted server-side (not just in the response).
    const tablet = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenTablet}`);
    const tabletNames = (tablet.body.rows as Array<{ name: string }>).map((v) => v.name);
    expect(tabletNames).toEqual(["First chip", "Heavy renamed", "Chatty rows top"]);
  });

  it("replace=true with empty list wipes the chip row", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ replace: true, views: [] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ rows: [] });

    // user B is unaffected (per-user scoping holds for replace too).
    // Seed B with a view first to prove this.
    await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({ name: "B-only chip", subSort: null, minMb: "", minRows: "", subUrlQuery: "" });
    const bBefore = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userBToken}`);
    expect((bBefore.body.rows as Array<{ name: string }>).map((v) => v.name)).toContain("B-only chip");

    // A wipes their own list again — B's chip is untouched.
    await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send({ replace: true, views: [] });
    const bAfter = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userBToken}`);
    expect((bAfter.body.rows as Array<{ name: string }>).map((v) => v.name)).toContain("B-only chip");
  });
});
