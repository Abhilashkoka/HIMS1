import "./setup";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

/**
 * Task #761 — End-to-end coverage for the customised "Send test" webhook
 * payload.
 *
 * Task #147 added a JSON-payload + event-type picker to the admin "Send
 * test" dialog. The dialog wiring was verified with a Playwright run, but
 * nothing pinned the contract that the bytes the admin types in the textarea
 * actually land in the resulting `webhook_deliveries` row for the subscribed
 * event. This integration test exercises the real path: a real auth token, a
 * real subscription row, the real `POST /public-api/webhooks/test` handler,
 * and the real `emitEvent` fan-out — then reads the persisted delivery row
 * straight out of PostgreSQL.
 *
 * What we pin:
 *   1. A custom `{eventType, payload}` body lands verbatim on the
 *      webhook_deliveries.payload JSONB for the subscribed event.
 *   2. The legacy "no payload" fallback still defaults to `{hello:"world"}`.
 *   3. An org admin's `body.branchId` pin fans the event out to that branch's
 *      subscriber (and org-wide subscribers) but NOT to a different branch.
 *   4. A branch admin's test ignores `body.branchId` entirely and emits to
 *      their own JWT branch (a cross-branch pin attempt has no effect).
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `wh761_${process.pid.toString(36)}`;
const ORG_ID = 1;

let app: Express;
let request: () => ReturnType<typeof supertest>;

let branchAId = 0;
let branchBId = 0;

let orgAdminToken = "";
let branchAAdminToken = "";

let subOrgId = 0;
let subAId = 0;
let subBId = 0;

interface IdRow { id: number }

async function execId(q: ReturnType<typeof sql>): Promise<number> {
  const r = (await db.execute(q)) as unknown as { rows: IdRow[] };
  return Number(r.rows[0]!.id);
}

function tokenFor(userId: number, role: string, branchId: number | null, sessionId: number): string {
  return jwt.sign(
    { userId, username: `${TAG}-${role}`, role, branchId, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

async function seedUser(suffix: string, role: string, branchId: number | null): Promise<{ userId: number; sessionId: number }> {
  const username = `${TAG}-${suffix}`;
  const userId = await execId(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${username}, 'x', ${username}, ${role}, ${branchId}, true)
    RETURNING id
  `);
  const sessionId = await execId(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  return { userId, sessionId };
}

async function deliveryFor(subId: number, eventId: string): Promise<{
  payload: Record<string, unknown>;
  event_type: string;
} | null> {
  const r = (await db.execute(sql`
    SELECT payload, event_type
    FROM webhook_deliveries
    WHERE subscription_id = ${subId} AND event_id = ${eventId}
  `)) as unknown as { rows: Array<{ payload: Record<string, unknown>; event_type: string }> };
  return r.rows[0] ?? null;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  branchAId = await execId(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-A`}, ${`${TAG} A`}, 'branch', true) RETURNING id
  `);
  branchBId = await execId(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-B`}, ${`${TAG} B`}, 'branch', true) RETURNING id
  `);

  const org = await seedUser("o", "org_admin", null);
  orgAdminToken = tokenFor(org.userId, "org_admin", null, org.sessionId);

  // Branch admin pinned to branch A. Their JWT branch must win over any
  // body.branchId they send.
  const ba = await seedUser("a", "branch_admin", branchAId);
  branchAAdminToken = tokenFor(ba.userId, "branch_admin", branchAId, ba.sessionId);

  // One org-wide subscription (NULL branch — always receives) plus one
  // subscription pinned to each branch. All subscribe to '*' so any test
  // event type we emit fans out to whichever subscription matches the branch.
  const { createSubscription } = await import("../services/public-api/webhooks");
  const subOrg = await createSubscription({
    orgId: ORG_ID, branchId: null,
    url: `https://hooks.example.com/${TAG}-O`,
    eventTypes: ["*"], createdBy: org.userId,
  });
  subOrgId = subOrg.id;
  const subA = await createSubscription({
    orgId: ORG_ID, branchId: branchAId,
    url: `https://hooks.example.com/${TAG}-A`,
    eventTypes: ["*"], createdBy: org.userId,
  });
  subAId = subA.id;
  const subB = await createSubscription({
    orgId: ORG_ID, branchId: branchBId,
    url: `https://hooks.example.com/${TAG}-B`,
    eventTypes: ["*"], createdBy: org.userId,
  });
  subBId = subB.id;
});

afterAll(async () => {
  for (const id of [subOrgId, subAId, subBId]) {
    try { await db.execute(sql`DELETE FROM webhook_deliveries WHERE subscription_id = ${id}`); } catch {}
    try { await db.execute(sql`DELETE FROM webhook_subscriptions WHERE id = ${id}`); } catch {}
  }
});

describe("Task #761: customised webhook test payload reaches subscribers end-to-end", () => {
  it("lands the exact custom payload bytes on the delivery row for the subscribed event", async () => {
    const eventType = "test.custom.payload";
    const payload = {
      marker: `${TAG}-custom`,
      patient: { name: "Alice", phone: "+91-99999-00001" },
      nested: { count: 42, flag: true, items: ["a", "b", "c"] },
    };

    const res = await request()
      .post("/api/public-api/webhooks/test")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ eventType, payload });
    expect(res.status).toBe(200);
    const eventId = res.body.eventId as string;
    expect(eventId).toBeTruthy();

    // Org-wide subscription always receives an org-level (no branchId) test.
    const row = await deliveryFor(subOrgId, eventId);
    expect(row, "org-wide subscriber should have a delivery row").toBeTruthy();
    expect(row!.event_type).toBe(eventType);
    // The persisted JSONB must equal the bytes the admin typed — not a
    // re-shaped envelope, not the default fallback.
    expect(row!.payload).toEqual(payload);
  });

  it("falls back to {hello:\"world\"} when no payload is supplied", async () => {
    const eventType = "test.fallback.payload";

    const res = await request()
      .post("/api/public-api/webhooks/test")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ eventType });
    expect(res.status).toBe(200);
    const eventId = res.body.eventId as string;
    expect(eventId).toBeTruthy();

    const row = await deliveryFor(subOrgId, eventId);
    expect(row, "org-wide subscriber should have a delivery row").toBeTruthy();
    expect(row!.payload).toEqual({ hello: "world" });
  });

  it("honours an org admin's branchId pin: branch A subscriber receives, branch B does not", async () => {
    const eventType = "test.branch.pin";
    const payload = { marker: `${TAG}-pin`, value: 7 };

    const res = await request()
      .post("/api/public-api/webhooks/test")
      .set("Authorization", `Bearer ${orgAdminToken}`)
      .send({ eventType, payload, branchId: branchAId });
    expect(res.status).toBe(200);
    const eventId = res.body.eventId as string;
    expect(eventId).toBeTruthy();

    // Branch A subscriber (the pinned branch) gets the exact bytes.
    const rowA = await deliveryFor(subAId, eventId);
    expect(rowA, "branch A subscriber should receive the pinned event").toBeTruthy();
    expect(rowA!.payload).toEqual(payload);

    // Org-wide (NULL) subscriber also always receives.
    const rowOrg = await deliveryFor(subOrgId, eventId);
    expect(rowOrg, "org-wide subscriber should also receive").toBeTruthy();
    expect(rowOrg!.payload).toEqual(payload);

    // Branch B subscriber must NOT receive an event pinned to branch A.
    const rowB = await deliveryFor(subBId, eventId);
    expect(rowB, "branch B subscriber must not receive a branch-A-pinned event").toBeNull();
  });

  it("ignores body.branchId for a branch admin and emits to their own branch", async () => {
    const eventType = "test.branch.admin";
    const payload = { marker: `${TAG}-ba`, value: 99 };

    // Branch A admin maliciously/erroneously passes branchId = branch B.
    // The handler must ignore it and emit against the admin's JWT branch (A).
    const res = await request()
      .post("/api/public-api/webhooks/test")
      .set("Authorization", `Bearer ${branchAAdminToken}`)
      .send({ eventType, payload, branchId: branchBId });
    expect(res.status).toBe(200);
    const eventId = res.body.eventId as string;
    expect(eventId).toBeTruthy();

    // Branch A subscriber (the admin's own branch) receives.
    const rowA = await deliveryFor(subAId, eventId);
    expect(rowA, "branch A subscriber (admin's branch) should receive").toBeTruthy();
    expect(rowA!.payload).toEqual(payload);

    // Org-wide subscriber always receives.
    const rowOrg = await deliveryFor(subOrgId, eventId);
    expect(rowOrg, "org-wide subscriber should also receive").toBeTruthy();

    // Branch B subscriber must NOT receive despite body.branchId === branch B.
    const rowB = await deliveryFor(subBId, eventId);
    expect(rowB, "branch B subscriber must not receive — body.branchId is ignored").toBeNull();
  });
});
