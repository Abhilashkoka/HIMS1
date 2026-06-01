import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

/**
 * Task #729 — the per-subscription Edit history dialog gains actor +
 * date-range filters, CSV export, and "load older" cursor pagination,
 * replacing the old flat 200-row cap. This test drives the live HTTP
 * routes against real Postgres:
 *
 *   GET /api/public-api/webhooks/:id/audit          (filters + paging)
 *   GET /api/public-api/webhooks/:id/audit/actors   (dropdown source)
 *   GET /api/public-api/webhooks/:id/audit.csv       (filtered export)
 *
 * It seeds two distinct actors who each edit the same subscription so
 * the actor filter and the actors endpoint have something to
 * distinguish, and back-dates some audit rows so the date window and
 * the cursor pagination are both exercised against known data.
 */

const TAG = `__whsh729__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 992_729;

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

describe("Task #729: subscription history filters + export + paging", () => {
  let app: Express;
  let request: ReturnType<typeof supertest>;
  let createSubscription: typeof import("../services/public-api/webhooks").createSubscription;

  let actorAId = 0;
  let actorBId = 0;
  let sessionId = 0;
  let token = "";
  let subId = 0;

  beforeAll(async () => {
    const wh = await import("../services/public-api/webhooks");
    await wh.bootstrapWebhooks();
    createSubscription = wh.createSubscription;

    const mod = await import("../app");
    app = mod.default as Express;
    request = supertest(app);

    // Two actors so the actor filter / actors endpoint are meaningful.
    const ua = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-alice`}, 'x', ${"Alice Admin"}, 'org_admin', NULL, true)
      RETURNING id
    `);
    actorAId = Number((ua as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const ub = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-bob`}, 'x', ${"Bob Builder"}, 'org_admin', NULL, true)
      RETURNING id
    `);
    actorBId = Number((ub as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);

    // A live session for actor A so the JWT passes session validation.
    const sess = await db.execute(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${actorAId}, NULL, NOW(), NOW() + INTERVAL '1 hour', true)
      RETURNING id
    `);
    sessionId = Number((sess as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    token = makeToken(actorAId, sessionId, `${TAG}-alice`);

    await db.execute(sql`DELETE FROM webhook_subscriptions WHERE org_id = ${ORG_ID}`);

    const sub = await createSubscription({
      orgId: ORG_ID,
      branchId: null,
      url: "https://example.test/hooks/729-base",
      eventTypes: ["bill.created"],
      createdBy: actorAId,
    });
    subId = Number(sub.id);

    // Seed a deterministic audit trail directly: 60 edits by Alice
    // (older) and 5 edits by Bob (newest). Back-date Alice's rows two
    // weeks ago and Bob's rows to "now" so the date window can isolate
    // each group, and so the head page (50) + load-older exercises the
    // 65-row total.
    for (let i = 0; i < 60; i++) {
      await db.execute(sql`
        INSERT INTO webhook_subscription_audit
          (org_id, subscription_id, action, previous_url, new_url,
           previous_event_types, new_event_types, previous_active,
           new_active, actor_user_id, created_at)
        VALUES
          (${ORG_ID}, ${subId}, 'updated',
           ${"https://example.test/hooks/729-base"},
           ${`https://example.test/hooks/729-alice-${i}`},
           ${sql`ARRAY['bill.created']::text[]`},
           ${sql`ARRAY['bill.created']::text[]`},
           true, true, ${actorAId},
           NOW() - INTERVAL '14 days' + (${i} * INTERVAL '1 minute'))
      `);
    }
    for (let i = 0; i < 5; i++) {
      await db.execute(sql`
        INSERT INTO webhook_subscription_audit
          (org_id, subscription_id, action, previous_url, new_url,
           previous_event_types, new_event_types, previous_active,
           new_active, actor_user_id, created_at)
        VALUES
          (${ORG_ID}, ${subId}, 'updated',
           ${"https://example.test/hooks/729-base"},
           ${`https://example.test/hooks/729-bob-${i}`},
           ${sql`ARRAY['bill.created']::text[]`},
           ${sql`ARRAY['bill.created']::text[]`},
           true, true, ${actorBId},
           NOW() - (${i} * INTERVAL '1 minute'))
      `);
    }
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM webhook_subscription_audit WHERE org_id = ${ORG_ID}`);
    await db.execute(sql`DELETE FROM webhook_subscriptions WHERE org_id = ${ORG_ID}`);
    await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`);
    await db.execute(sql`DELETE FROM auth_users WHERE id IN (${actorAId}, ${actorBId})`);
  });

  it("paginates with a default head page and a load-older cursor", async () => {
    const head = await request
      .get(`/api/public-api/webhooks/${subId}/audit`)
      .set("Authorization", `Bearer ${token}`);
    expect(head.status).toBe(200);
    expect(head.body.pageSize).toBe(50);
    expect(head.body.rows.length).toBe(50);
    expect(head.body.hasMore).toBe(true);
    expect(typeof head.body.oldestId).toBe("number");
    // Newest first → Bob's most recent edit is at the top.
    expect(head.body.rows[0].new_url).toBe("https://example.test/hooks/729-bob-0");

    // Older page via cursor: 65 total - 50 head = 15 remaining.
    const older = await request
      .get(`/api/public-api/webhooks/${subId}/audit?beforeId=${head.body.oldestId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(older.status).toBe(200);
    expect(older.body.rows.length).toBe(15);
    expect(older.body.hasMore).toBe(false);
    // No overlap between the two pages.
    const headIds = new Set(head.body.rows.map((r: { id: number }) => r.id));
    for (const r of older.body.rows as Array<{ id: number }>) {
      expect(headIds.has(r.id)).toBe(false);
    }
  });

  it("filters by actor", async () => {
    const bob = await request
      .get(`/api/public-api/webhooks/${subId}/audit?actorUserId=${actorBId}&limit=200`)
      .set("Authorization", `Bearer ${token}`);
    expect(bob.status).toBe(200);
    expect(bob.body.rows.length).toBe(5);
    for (const r of bob.body.rows as Array<{ actor_user_id: number }>) {
      expect(r.actor_user_id).toBe(actorBId);
    }
    expect(bob.body.appliedFilters.actorUserId).toBe(actorBId);
  });

  it("filters by date window", async () => {
    // A window covering only "the last day" should capture Bob's 5
    // recent edits and exclude Alice's two-week-old ones.
    const after = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const res = await request
      .get(`/api/public-api/webhooks/${subId}/audit?afterCreatedAt=${encodeURIComponent(after)}&limit=200`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.rows.length).toBe(5);
    for (const r of res.body.rows as Array<{ actor_user_id: number }>) {
      expect(r.actor_user_id).toBe(actorBId);
    }
  });

  it("lists distinct actors for the dropdown", async () => {
    const res = await request
      .get(`/api/public-api/webhooks/${subId}/audit/actors`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const ids = (res.body.actors as Array<{ actor_user_id: number }>).map((a) => a.actor_user_id);
    expect(ids).toContain(actorAId);
    expect(ids).toContain(actorBId);
    expect(ids.length).toBe(2);
  });

  it("exports filtered rows as CSV with a BOM and a filename", async () => {
    const res = await request
      .get(`/api/public-api/webhooks/${subId}/audit.csv?actorUserId=${actorBId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain(
      `subscription-${subId}-history.csv`,
    );
    const body = res.text;
    // UTF-8 BOM so Excel reads it as UTF-8.
    expect(body.charCodeAt(0)).toBe(0xfeff);
    // 1 header row + 5 Bob rows.
    const lines = body.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
    expect(lines.length).toBe(6);
    expect(body).toContain("https://example.test/hooks/729-bob-0");
    expect(body).not.toContain("729-alice");
  });

  it("404s for an out-of-scope subscription on every route", async () => {
    for (const path of [
      `/api/public-api/webhooks/99999999/audit`,
      `/api/public-api/webhooks/99999999/audit/actors`,
      `/api/public-api/webhooks/99999999/audit.csv`,
    ]) {
      const res = await request.get(path).set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(404);
    }
  });
});
