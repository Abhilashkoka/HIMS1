import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #315 — the WebhookSubscriptions audit panel reuses the existing
// `/saved-views/events` endpoint with new query params:
//   - `includeSelf=1`  : the caller's own events are returned (audit
//                        trail mode, opposite of the toast pipeline).
//   - `beforeId=N`     : pagination cursor — only events with id < N.
//   - `limit=K`        : per-page cap (clamped to 100).
//
// The existing toast-poll behaviour (no params) MUST stay unchanged
// — actor-excluded, sinceId-only — and is exercised by
// `webhook-shared-view-events.integration.test.ts`. This file only
// asserts the new history-mode params.
//
// We seed events directly via `recordSharedViewEvent` rather than
// driving them through the saved-views POST/DELETE routes, because the
// routes deliberately skip recording self-events (first-publish, own-
// delete) and that filtering would obscure the param semantics under
// test here.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svev315__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_315;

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

interface EventRow {
  id: number;
  actorUserId: number;
  actorName: string | null;
  viewName: string;
  action: "updated" | "deleted";
  createdAt: string;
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
    VALUES (${`${TAG}-a`}, 'x', ${"Audit Alex"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminAId = Number(ua.rows[0]!.id);
  const ub = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-b`}, 'x', ${"Audit Bailey"}, 'org_admin', NULL, true) RETURNING id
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

  // Seed five events: three by Bailey, two by Alex, on three distinct
  // shared view names. The audit panel needs to surface every one of
  // them to a caller running with includeSelf=1, regardless of who the
  // actor was.
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminBId, viewName: "Audit view 1", action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminAId, viewName: "Audit view 1", action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminBId, viewName: "Audit view 2", action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminAId, viewName: "Audit view 2", action: "deleted",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_ID, actorUserId: adminBId, viewName: "Audit view 3", action: "updated",
  });
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
  } catch { /* best-effort */ }
});

const ourEvents = (events: EventRow[]) =>
  events.filter((e) => /^Audit view \d$/.test(e.viewName));

describe("Task #315: shared-view audit history endpoint params", () => {
  it("includeSelf=1 returns the caller's own events alongside peer events", async () => {
    // Bailey is the caller. With includeSelf=1, all five seeded events
    // (their three + Alex's two) should be returned. Without
    // includeSelf the existing exclude-actor filter kicks in and
    // Bailey only sees Alex's two events.
    const histAsB = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(histAsB.status).toBe(200);
    const allFromB = ourEvents(histAsB.body.events as EventRow[]);
    expect(allFromB.length).toBe(5);
    expect(allFromB.filter((e) => e.actorUserId === adminBId).length).toBe(3);
    expect(allFromB.filter((e) => e.actorUserId === adminAId).length).toBe(2);
    // Response also exposes the new `oldestId` field for paging.
    expect(typeof histAsB.body.oldestId).toBe("number");
  });

  it("default behaviour (no includeSelf) still excludes the caller's own events", async () => {
    const toastAsB = await request()
      .get("/api/public-api/webhooks/saved-views/events?limit=100")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(toastAsB.status).toBe(200);
    const onlyOthers = ourEvents(toastAsB.body.events as EventRow[]);
    expect(onlyOthers.length).toBe(2);
    expect(onlyOthers.every((e) => e.actorUserId === adminAId)).toBe(true);
  });

  it("beforeId pages backwards: a second call returns strictly older events with no overlap", async () => {
    const page1 = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=2")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(page1.status).toBe(200);
    expect((page1.body.events as EventRow[]).length).toBe(2);
    const oldestId = Number(page1.body.oldestId);
    expect(oldestId).toBeGreaterThan(0);

    const page2 = await request()
      .get(`/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=2&beforeId=${oldestId}`)
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(page2.status).toBe(200);
    const page2Events = page2.body.events as EventRow[];
    expect(page2Events.length).toBeGreaterThan(0);
    for (const ev of page2Events) {
      expect(ev.id).toBeLessThan(oldestId);
    }
    const page1Ids = new Set((page1.body.events as EventRow[]).map((e) => e.id));
    for (const ev of page2Events) {
      expect(page1Ids.has(ev.id)).toBe(false);
    }
  });

  it("beforeId=0 / non-numeric is ignored — same response as no cursor", async () => {
    const baseline = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=10")
      .set("Authorization", `Bearer ${adminBToken}`);
    const noisy = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=10&beforeId=abc")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(baseline.status).toBe(200);
    expect(noisy.status).toBe(200);
    expect((noisy.body.events as EventRow[]).map((e) => e.id))
      .toEqual((baseline.body.events as EventRow[]).map((e) => e.id));
  });

  it("limit clamps to <=100 even when the caller asks for more", async () => {
    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=9999")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(feed.status).toBe(200);
    expect((feed.body.events as EventRow[]).length).toBeLessThanOrEqual(100);
  });

  it("includeSelf=true is accepted as an alias for includeSelf=1", async () => {
    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=true&limit=100")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(feed.status).toBe(200);
    const all = ourEvents(feed.body.events as EventRow[]);
    expect(all.length).toBe(5);
  });
});
