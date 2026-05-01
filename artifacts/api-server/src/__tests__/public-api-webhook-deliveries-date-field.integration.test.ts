import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

/**
 * Task #248: end-to-end coverage for `dateField=` on the webhook
 * delivery log filters.
 *
 * Mirrors the GET /v1/bills?dateField= integration test:
 *
 *   - default (no dateField) bounds by the delivery row's created_at;
 *   - dateField=created_at is the explicit form of the default;
 *   - dateField=effective bounds by COALESCE(delivered_at, created_at)
 *     so a row queued long ago but delivered in this window matches,
 *     and a row queued in this window but delivered later does not;
 *   - unknown values 400 with the exact allowed vocabulary.
 *
 * Seeds a fresh subscription + four hand-stamped delivery rows so we
 * can isolate from any pre-existing webhook traffic in org_id=1.
 */

// Branch code column is varchar(20) so keep TAG short. Tail of pid +
// ms timestamp is collision-resistant across parallel test runs.
const TAG = `whdf${(process.pid % 1000).toString(36)}${Date.now().toString(36).slice(-6)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 1;

let app: Express;
let request: () => ReturnType<typeof supertest>;

let branchId = 0;
let orgAdminToken = "";
let subscriptionId = 0;

// Hand-stamped delivery rows. Each stamps both created_at and
// delivered_at to deterministic ISO points so we can assert the
// correct rows fall into a given window.
//
//   Row name              created_at        delivered_at
//   --------------------  ----------------  ----------------
//   d_jan_queued          2026-01-15        NULL (never delivered)
//   d_jan_late_delivered  2026-01-20        2026-05-10  ← effective lands in May
//   d_may_queued_pending  2026-05-15        NULL          ← created_at lands in May
//   d_jun_both            2026-06-10        2026-06-12
let d_jan_queued = 0;
let d_jan_late_delivered = 0;
let d_may_queued_pending = 0;
let d_jun_both = 0;

interface IdRow { id: number }
async function execId(q: ReturnType<typeof sql>): Promise<number> {
  const r = (await db.execute(q)) as unknown as { rows: IdRow[] };
  return Number(r.rows[0]!.id);
}

function tokenFor(userId: number, role: string, branchIdArg: number | null, sessionId: number): string {
  return jwt.sign(
    { userId, username: `${TAG}-${role}`, role, branchId: branchIdArg, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  branchId = await execId(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-B`}, ${`${TAG} B`}, 'branch', true) RETURNING id
  `);

  const username = `${TAG}-admin`;
  const userId = await execId(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${username}, 'x', ${username}, 'org_admin', NULL, true)
    RETURNING id
  `);
  const sessionId = await execId(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  orgAdminToken = tokenFor(userId, "org_admin", null, sessionId);

  const { createSubscription } = await import("../services/public-api/webhooks");
  const sub = await createSubscription({
    orgId: ORG_ID,
    branchId,
    url: `https://hooks.example.com/${TAG}`,
    eventTypes: ["bill.created"],
    createdBy: userId,
  });
  subscriptionId = sub.id;

  // Stamp explicit created_at AND delivered_at so the test windows are
  // independent of NOW(). The schema's default is `now()` for created_at,
  // so we have to pass the column explicitly to override it.
  d_jan_queued = await execId(sql`
    INSERT INTO webhook_deliveries (
      subscription_id, event_id, event_type, payload, status,
      created_at, delivered_at
    )
    VALUES (
      ${subscriptionId}, ${`${TAG}-evt-jan-queued`}, 'bill.created',
      '{}'::jsonb, 'pending',
      '2026-01-15T00:00:00Z'::timestamptz, NULL
    ) RETURNING id
  `);
  d_jan_late_delivered = await execId(sql`
    INSERT INTO webhook_deliveries (
      subscription_id, event_id, event_type, payload, status,
      created_at, delivered_at
    )
    VALUES (
      ${subscriptionId}, ${`${TAG}-evt-jan-late`}, 'bill.created',
      '{}'::jsonb, 'delivered',
      '2026-01-20T00:00:00Z'::timestamptz,
      '2026-05-10T00:00:00Z'::timestamptz
    ) RETURNING id
  `);
  d_may_queued_pending = await execId(sql`
    INSERT INTO webhook_deliveries (
      subscription_id, event_id, event_type, payload, status,
      created_at, delivered_at
    )
    VALUES (
      ${subscriptionId}, ${`${TAG}-evt-may-pending`}, 'bill.created',
      '{}'::jsonb, 'pending',
      '2026-05-15T00:00:00Z'::timestamptz, NULL
    ) RETURNING id
  `);
  d_jun_both = await execId(sql`
    INSERT INTO webhook_deliveries (
      subscription_id, event_id, event_type, payload, status,
      created_at, delivered_at
    )
    VALUES (
      ${subscriptionId}, ${`${TAG}-evt-jun-both`}, 'bill.created',
      '{}'::jsonb, 'delivered',
      '2026-06-10T00:00:00Z'::timestamptz,
      '2026-06-12T00:00:00Z'::timestamptz
    ) RETURNING id
  `);
});

// Convenience: ids returned by the deliveries endpoint, intersected
// with the rows we seeded so any unrelated traffic in this org is
// filtered out.
function seededIds(body: { rows: Array<{ id: number }> }): number[] {
  const mine = new Set([d_jan_queued, d_jan_late_delivered, d_may_queued_pending, d_jun_both]);
  return body.rows.map((r) => Number(r.id)).filter((id) => mine.has(id));
}

describe("GET /public-api/webhooks/:id/deliveries — dateField=", () => {
  it("default (no dateField) bounds by created_at", async () => {
    // May window WITHOUT dateField. Should match d_may_queued_pending
    // (created 2026-05-15) and NOT d_jan_late_delivered (created
    // 2026-01-20 even though delivered in May).
    const r = await request()
      .get(`/api/public-api/webhooks/${subscriptionId}/deliveries`)
      .query({ since: "2026-05-01T00:00:00Z", until: "2026-05-31T23:59:59Z", limit: 500 })
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body);
    expect(ids).toContain(d_may_queued_pending);
    expect(ids).not.toContain(d_jan_late_delivered);
    expect(ids).not.toContain(d_jan_queued);
    expect(ids).not.toContain(d_jun_both);
  });

  it("dateField=created_at is the explicit form of the default", async () => {
    // Same May window, but with dateField=created_at. Result must
    // be identical to the default-behaviour test above.
    const r = await request()
      .get(`/api/public-api/webhooks/${subscriptionId}/deliveries`)
      .query({
        since: "2026-05-01T00:00:00Z", until: "2026-05-31T23:59:59Z",
        dateField: "created_at", limit: 500,
      })
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body);
    expect(ids).toEqual([d_may_queued_pending]);
  });

  it("dateField=effective buckets by COALESCE(delivered_at, created_at)", async () => {
    // May window with dateField=effective. Should match
    // d_jan_late_delivered (delivered_at 2026-05-10 falls in window),
    // and NOT d_may_queued_pending (delivered_at IS NULL so the
    // COALESCE falls back to created_at 2026-05-15 which IS in window
    // — wait, it IS in window). Re-read: COALESCE(delivered_at,
    // created_at) for d_may_queued_pending is created_at=2026-05-15,
    // which falls in the May window. So both rows match.
    //
    // The discriminating row is d_jan_queued (created 2026-01-15,
    // delivered_at NULL → effective=2026-01-15) which must NOT match,
    // and d_jun_both (effective=2026-06-12) which must NOT match.
    const r = await request()
      .get(`/api/public-api/webhooks/${subscriptionId}/deliveries`)
      .query({
        since: "2026-05-01T00:00:00Z", until: "2026-05-31T23:59:59Z",
        dateField: "effective", limit: 500,
      })
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    const ids = seededIds(r.body);
    expect(ids).toContain(d_jan_late_delivered);
    expect(ids).toContain(d_may_queued_pending);
    expect(ids).not.toContain(d_jan_queued);
    expect(ids).not.toContain(d_jun_both);
  });

  it("dateField=effective excludes a row queued in window but delivered later", async () => {
    // Narrow the window to *just* the queue-time of d_jun_both
    // (2026-06-10) but BEFORE its delivered_at (2026-06-12). With
    // dateField=created_at the row matches; with dateField=effective
    // it does not, because COALESCE(delivered_at, created_at) is
    // 2026-06-12 which is past `until`.
    const queueWindow = {
      since: "2026-06-09T00:00:00Z",
      until: "2026-06-11T00:00:00Z",
    };
    const byCreated = await request()
      .get(`/api/public-api/webhooks/${subscriptionId}/deliveries`)
      .query({ ...queueWindow, dateField: "created_at", limit: 500 })
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(byCreated.status).toBe(200);
    expect(seededIds(byCreated.body)).toContain(d_jun_both);

    const byEffective = await request()
      .get(`/api/public-api/webhooks/${subscriptionId}/deliveries`)
      .query({ ...queueWindow, dateField: "effective", limit: 500 })
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(byEffective.status).toBe(200);
    expect(seededIds(byEffective.body)).not.toContain(d_jun_both);
  });

  it("rejects an unknown dateField with 400 and lists allowed values", async () => {
    const r = await request()
      .get(`/api/public-api/webhooks/${subscriptionId}/deliveries`)
      .query({
        since: "2026-01-01T00:00:00Z", until: "2026-12-31T23:59:59Z",
        dateField: "delivered_at",
      })
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/dateField/);
    expect(r.body.allowed).toEqual(["created_at", "effective"]);
  });

  it("the CSV export accepts the same dateField vocabulary", async () => {
    // CSV mirrors the JSON list: dateField=effective should include
    // d_jan_late_delivered (delivered in May) for the May window even
    // though it was queued in January.
    const r = await request()
      .get(`/api/public-api/webhooks/${subscriptionId}/deliveries.csv`)
      .query({
        since: "2026-05-01T00:00:00Z", until: "2026-05-31T23:59:59Z",
        dateField: "effective",
      })
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(200);
    expect(String(r.headers["content-type"] || "")).toMatch(/text\/csv/);
    const csv = r.text || "";
    // The event_id column carries our TAG prefix, so a substring
    // search is enough to confirm the row was emitted.
    expect(csv).toContain(`${TAG}-evt-jan-late`);
    // Negative: d_jan_queued (effective 2026-01-15, never delivered)
    // must not appear in the May window.
    expect(csv).not.toContain(`${TAG}-evt-jan-queued`);
  });

  it("the CSV export 400s on an unknown dateField BEFORE streaming", async () => {
    const r = await request()
      .get(`/api/public-api/webhooks/${subscriptionId}/deliveries.csv`)
      .query({ dateField: "garbage" })
      .set("Authorization", `Bearer ${orgAdminToken}`);
    expect(r.status).toBe(400);
    // Validation runs before CSV headers are set, so the response is
    // JSON, not text/csv with a half-written stream.
    expect(String(r.headers["content-type"] || "")).toMatch(/json/);
    expect(r.body.allowed).toEqual(["created_at", "effective"]);
  });
});
