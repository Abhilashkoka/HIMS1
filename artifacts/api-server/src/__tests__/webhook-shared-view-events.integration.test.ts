import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #311 — when one admin edits or deletes a shared view, every
// OTHER admin in the same org should see an in-app notification on
// their next page load. Verifies the events feed surfaces the right
// rows, names the actor, and excludes the actor's own edits.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svev311__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_311;

let savedViewsTable = "webhook_saved_views";

let adminAId = 0;
let adminBId = 0;
let adminAToken = "";
let adminBToken = "";

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: SQL): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

function makeToken(userId: number, sessionId: number, username: string, role: string) {
  return jwt.sign(
    { userId, username, role, branchId: null, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  const sv = await import("../services/public-api/saved-views");
  await sv.bootstrapSavedViews();
  savedViewsTable = sv.getSavedViewsTable();

  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-a`}, 'x', ${"Alex Editor"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminAId = Number(ua.rows[0]!.id);
  const ub = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-b`}, 'x', ${"Bailey Author"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminBId = Number(ub.rows[0]!.id);

  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sb = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminBId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminAToken = makeToken(adminAId, Number(sa.rows[0]!.id), `${TAG}-a`, "org_admin");
  adminBToken = makeToken(adminBId, Number(sb.rows[0]!.id), `${TAG}-b`, "org_admin");

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
  } catch { /* best-effort */ }
});

interface EventRow {
  id: number;
  actorUserId: number;
  actorName: string | null;
  viewName: string;
  action: "updated" | "deleted";
  createdAt: string;
}

describe("Task #311: shared-view change notifications", () => {
  it("logs no event when the original author publishes or re-edits their own shared view", async () => {
    const create = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        name: "Failing partner: Acme",
        subSort: "rows_desc", minMb: "", minRows: "100", subUrlQuery: "acme.com",
        scope: "org",
      });
    expect(create.status).toBe(200);

    const reedit = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        name: "Failing partner: Acme",
        subSort: "bytes_desc", minMb: "", minRows: "100", subUrlQuery: "acme.com",
        scope: "org",
      });
    expect(reedit.status).toBe(200);

    // Author themselves never see their own events.
    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(feed.status).toBe(200);
    const events = feed.body.events as EventRow[];
    expect(events.find((e) => e.viewName === "Failing partner: Acme")).toBeUndefined();
  });

  it("logs an 'updated' event with the editor's name when a peer admin edits a shared view", async () => {
    const edit = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        name: "Failing partner: Acme",
        subSort: "rows_asc", minMb: "5", minRows: "100", subUrlQuery: "acme.com",
        scope: "org",
      });
    expect(edit.status).toBe(200);

    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(feed.status).toBe(200);
    const events = feed.body.events as EventRow[];
    const found = events.find(
      (e) => e.viewName === "Failing partner: Acme" && e.action === "updated",
    );
    expect(found).toBeTruthy();
    expect(found!.actorUserId).toBe(adminAId);
    expect(found!.actorName).toBe("Alex Editor");
    expect(typeof feed.body.nextCursor).toBe("number");
    expect(feed.body.nextCursor).toBeGreaterThanOrEqual(found!.id);
  });

  it("respects the sinceId cursor so the same event isn't returned twice", async () => {
    const first = await request()
      .get("/api/public-api/webhooks/saved-views/events")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(first.status).toBe(200);
    const cursor = Number(first.body.nextCursor);
    expect(cursor).toBeGreaterThan(0);

    const repeat = await request()
      .get(`/api/public-api/webhooks/saved-views/events?sinceId=${cursor}`)
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(repeat.status).toBe(200);
    expect(repeat.body.events).toEqual([]);
    // No new rows -> nextCursor stays put rather than racing forward.
    expect(repeat.body.nextCursor).toBe(cursor);
  });

  it("first poll (no cursor) returns pre-existing events so admins offline at edit time still see them on next page load", async () => {
    // Brand-new admin C signing in for the first time. The previous
    // suite has already inserted at least one 'updated' event from
    // Alex; verify a sinceId=0 (default) request returns it instead
    // of silently swallowing the backlog.
    const uc = await exec<{ id: number }>(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-c`}, 'x', ${"Casey New"}, 'org_admin', NULL, true) RETURNING id
    `);
    const adminCId = Number(uc.rows[0]!.id);
    const sc = await exec<{ id: number }>(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${adminCId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const adminCToken = makeToken(adminCId, Number(sc.rows[0]!.id), `${TAG}-c`, "org_admin");

    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events")
      .set("Authorization", `Bearer ${adminCToken}`);
    expect(feed.status).toBe(200);
    const events = feed.body.events as EventRow[];
    expect(events.length).toBeGreaterThan(0);
    expect(feed.body.nextCursor).toBeGreaterThan(0);
  });

  it("logs a 'deleted' event when a peer admin deletes a shared view", async () => {
    // Bailey publishes; Alex deletes — Bailey should be notified.
    await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        name: "View to remove",
        subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org",
      });

    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("View to remove")}?scope=org`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(del.status).toBe(200);

    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events")
      .set("Authorization", `Bearer ${adminBToken}`);
    const events = feed.body.events as EventRow[];
    const found = events.find(
      (e) => e.viewName === "View to remove" && e.action === "deleted",
    );
    expect(found).toBeTruthy();
    expect(found!.actorUserId).toBe(adminAId);
  });

  it("does NOT log a 'deleted' event when the original author deletes their own shared view", async () => {
    await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        name: "Self-delete view",
        subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org",
      });
    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Self-delete view")}?scope=org`)
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(del.status).toBe(200);

    // Alex (the other admin) should NOT see a delete event for this
    // view because the deletion was performed by the original author.
    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events")
      .set("Authorization", `Bearer ${adminAToken}`);
    const events = feed.body.events as EventRow[];
    expect(
      events.find((e) => e.viewName === "Self-delete view" && e.action === "deleted"),
    ).toBeUndefined();
  });
});
