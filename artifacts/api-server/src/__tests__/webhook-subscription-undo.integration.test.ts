import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #681 — admins occasionally hit the Trash icon on the wrong
 * Active Subscription row. The new DELETE
 * /public-api/webhooks/subscriptions/:id route stages a one-shot
 * snapshot of the row (url, secret, event_types, branch, original
 * id, timestamps) and returns an `undoToken`. POST
 * /public-api/webhooks/subscriptions/undo replays that snapshot back
 * into webhook_subscriptions within SUBSCRIPTION_UNDO_WINDOW_MS,
 * mirroring the saved-views chip-delete undo flow (Task #614).
 *
 * This integration test exercises the live HTTP routes against real
 * Postgres and covers the failure modes the route discriminates
 * between (expired, consumed, not_yours, url_taken).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__subundo__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_681;

let userAId = 0;
let userBId = 0;
let userAToken = "";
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

async function createSubscription(userToken: string, url: string) {
  const r = await request()
    .post("/api/public-api/webhooks")
    .set("Authorization", `Bearer ${userToken}`)
    .send({ url, eventTypes: ["patient.created"] });
  expect(r.status).toBe(200);
  return r.body as { id: number; url: string; secret: string };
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

  const { bootstrapWebhooks } = await import(
    "../services/public-api/webhooks"
  );
  await bootstrapWebhooks();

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

  const sa = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sb = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userBId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  userAToken = makeToken(userAId, Number((sa.rows[0] as any).id), `${TAG}-a`);
  userBToken = makeToken(userBId, Number((sb.rows[0] as any).id), `${TAG}-b`);

  await exec(sql`DELETE FROM webhook_subscriptions WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_subscription_undo_staging WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_subscriptions WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM webhook_subscription_undo_staging WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM auth_sessions WHERE user_id IN (${userAId}, ${userBId})`);
    await exec(sql`DELETE FROM auth_users WHERE id IN (${userAId}, ${userBId})`);
  } catch {}
});

describe("Task #681: undo a deleted subscription (round-trip)", () => {
  it("DELETE returns an undoToken and POST /undo restores the row with its ORIGINAL id and secret", async () => {
    const created = await createSubscription(
      userAToken,
      `https://partner-${TAG}.example.com/hooks/round-trip`,
    );

    const del = await request()
      .delete(`/api/public-api/webhooks/subscriptions/${created.id}`)
      .set("Authorization", `Bearer ${userAToken}`);
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);
    expect(typeof del.body.undoToken).toBe("string");
    expect(del.body.url).toBe(created.url);
    expect(typeof del.body.pendingDeliveries).toBe("number");
    const token = del.body.undoToken as string;

    // Row is gone immediately on the read path.
    const goneRes = await exec(sql`
      SELECT 1 FROM webhook_subscriptions WHERE id = ${created.id}
    `);
    expect(goneRes.rows.length).toBe(0);

    const undo = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo.status).toBe(200);
    expect(undo.body).toEqual({ ok: true, id: created.id, url: created.url });

    // ORIGINAL id + secret survive the round trip — partners replaying
    // signed deliveries against this subscription continue to see the
    // same signing secret on the next event.
    const restored = await exec(sql`
      SELECT id, url, secret, active, event_types
      FROM webhook_subscriptions WHERE id = ${created.id}
    `);
    expect(restored.rows.length).toBe(1);
    const row = restored.rows[0] as any;
    expect(Number(row.id)).toBe(created.id);
    expect(row.url).toBe(created.url);
    expect(row.secret).toBe(created.secret);
    expect(row.active).toBe(true);
    expect(row.event_types).toEqual(["patient.created"]);
  });

  it("a second undo with the same token returns 410 undo_consumed (one-shot)", async () => {
    const created = await createSubscription(
      userAToken,
      `https://partner-${TAG}.example.com/hooks/one-shot`,
    );

    const del = await request()
      .delete(`/api/public-api/webhooks/subscriptions/${created.id}`)
      .set("Authorization", `Bearer ${userAToken}`);
    const token = del.body.undoToken as string;

    const undo1 = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo1.status).toBe(200);

    // Re-delete so the live row isn't lingering — undo2 must still
    // observe the staging row as already-consumed regardless of
    // whether the live row exists.
    await request()
      .delete(`/api/public-api/webhooks/subscriptions/${created.id}`)
      .set("Authorization", `Bearer ${userAToken}`);

    const undo2 = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo2.status).toBe(410);
    expect(undo2.body).toEqual({ error: "undo_consumed" });
  });

  it("returns 410 undo_expired once the staging row has aged out", async () => {
    const created = await createSubscription(
      userAToken,
      `https://partner-${TAG}.example.com/hooks/expired`,
    );

    const del = await request()
      .delete(`/api/public-api/webhooks/subscriptions/${created.id}`)
      .set("Authorization", `Bearer ${userAToken}`);
    const token = del.body.undoToken as string;

    const { _expireAllSubscriptionUndoEntriesForTest } = await import(
      "../services/public-api/webhooks"
    );
    await _expireAllSubscriptionUndoEntriesForTest();

    const undo = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo.status).toBe(410);
    expect(undo.body).toEqual({ error: "undo_expired" });
  });

  it("returns 410 undo_not_yours when a different admin tries to replay the token, and preserves the row for the rightful owner", async () => {
    const created = await createSubscription(
      userAToken,
      `https://partner-${TAG}.example.com/hooks/mine-alone`,
    );
    const del = await request()
      .delete(`/api/public-api/webhooks/subscriptions/${created.id}`)
      .set("Authorization", `Bearer ${userAToken}`);
    const token = del.body.undoToken as string;

    const cross = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({ token });
    expect(cross.status).toBe(410);
    expect(cross.body).toEqual({ error: "undo_not_yours" });

    // The rightful owner can still claim their token — the cross-
    // user attempt above must not have consumed the staging row.
    const own = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(own.status).toBe(200);
    expect(own.body.ok).toBe(true);
  });

  it("returns 409 undo_url_taken when a fresh subscription has claimed the original id in the gap", async () => {
    const created = await createSubscription(
      userAToken,
      `https://partner-${TAG}.example.com/hooks/url-taken`,
    );
    const del = await request()
      .delete(`/api/public-api/webhooks/subscriptions/${created.id}`)
      .set("Authorization", `Bearer ${userAToken}`);
    const token = del.body.undoToken as string;

    // Simulate another path re-creating a row with the same id in the
    // gap between DELETE and undo (e.g. an out-of-band reseed). The
    // restore INSERT will PK-conflict on id.
    await exec(sql`
      INSERT INTO webhook_subscriptions
        (id, org_id, branch_id, url, secret, event_types, active, created_by)
      VALUES
        (${created.id}, ${ORG_ID}, NULL,
         ${`https://partner-${TAG}.example.com/hooks/url-taken-replacement`},
         'whsec_replacement', '{"patient.created"}'::text[], true, ${userAId})
    `);

    const undo = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo.status).toBe(409);
    expect(undo.body).toEqual({ error: "undo_url_taken" });

    // Replacement row survives — the failed undo must not clobber it.
    const survives = await exec(sql`
      SELECT secret FROM webhook_subscriptions WHERE id = ${created.id}
    `);
    expect(survives.rows.length).toBe(1);
    expect((survives.rows[0] as any).secret).toBe("whsec_replacement");
  });

  it("rejects an empty or missing token with 400 token_required", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({});
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "token_required" });
  });

  it("returns 410 undo_consumed for a totally bogus token (not in the staging table at all)", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/subscriptions/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token: "definitely-not-a-real-token-12345" });
    expect(r.status).toBe(410);
    expect(r.body).toEqual({ error: "undo_consumed" });
  });

  it("DELETE on a non-existent subscription returns 404 not_found", async () => {
    const r = await request()
      .delete(`/api/public-api/webhooks/subscriptions/999999999`)
      .set("Authorization", `Bearer ${userAToken}`);
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: "not_found" });
  });
});
