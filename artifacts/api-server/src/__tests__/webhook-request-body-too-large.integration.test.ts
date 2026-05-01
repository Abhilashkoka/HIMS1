import "./setup";

process.env.ABDM_HIP_DEV_MODE = "true";
// Shrink the request-body cap so the test doesn't have to fabricate a
// 64 KB+ payload to exercise the over-cap path. The flusher reads this
// env var on every call (see `readRequestBodyMaxBytes` in
// services/public-api/webhooks.ts), so setting it before the module
// loads is sufficient — and we restore the prior value in afterAll so
// the rest of the test process keeps the production default.
const PRIOR_MAX_BYTES = process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"];
const TEST_MAX_BYTES = 1024;
process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"] = String(TEST_MAX_BYTES);

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import http from "http";
import type { AddressInfo } from "net";

/**
 * Task #237 — Test that oversize webhook payloads are flagged and
 * cannot be replayed.
 *
 * The webhook flusher refuses to persist the outbound JSON envelope
 * when it exceeds `WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES` (default
 * 64 KB, env-tunable). Over-cap rows have:
 *   - `request_body_too_large = true`
 *   - `request_body = NULL` and `signed_at_ts = NULL`
 *   - the GET /deliveries/:id endpoint reports
 *     `requestBodyTooLarge: true` and `replayable: false`
 *     (which the admin drawer renders as "too large to replay")
 *   - the POST /deliveries/:id/replay endpoint returns 409
 *     `not_replayable` and never hits the partner.
 *
 * This test exercises the real flusher against a local HTTP partner
 * with a tiny 1 KB cap so we don't have to manufacture a 64 KB+
 * payload to cross the threshold. The cap is parameterised on the
 * env var per the task's "Done looks like" — see TEST_MAX_BYTES
 * above.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
// Keep this short — `auth_branches.code` is varchar(20) and the TAG
// is reused as `${TAG}-br` for that column.
const TAG = `wrtl${process.pid}`;
const ORG_ID = 1;

let app: any;
let request: any;

let server: http.Server;
let port = 0;
// Bytes received by the local partner on each delivery. Used to
// double-check that the flusher actually transmitted the oversize
// payload (the cap only governs persistence, not transmission).
const receivedByEventId = new Map<string, number>();
// How many times the local partner has been hit per event id, so we
// can prove `replayDelivery` did NOT fire on the over-cap row.
const hitsByEventId = new Map<string, number>();

let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let subId = 0;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

beforeAll(async () => {
  // Local HTTP receiver. The flusher POSTs to this URL; we record the
  // bytes received per event id so we can both (a) confirm the
  // oversize body actually went out on the wire and (b) prove that
  // replay never reached the partner for an over-cap row.
  server = http.createServer((req, res) => {
    const eventId = String(req.headers["x-hims-event-id"] ?? "");
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      receivedByEventId.set(eventId, body.length);
      hitsByEventId.set(eventId, (hitsByEventId.get(eventId) ?? 0) + 1);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  port = (server.address() as AddressInfo).port;

  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} br`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-u`}, 'x', ${`${TAG}-u`}, 'org_admin', NULL, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);

  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);

  token = jwt.sign(
    { userId, username: `${TAG}-u`, role: "org_admin", branchId: null, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const { createSubscription } = await import("../services/public-api/webhooks");
  const sub = await createSubscription({
    orgId: ORG_ID,
    branchId: null,
    url: `http://127.0.0.1:${port}/hook`,
    eventTypes: ["*"],
    createdBy: userId,
  });
  subId = sub.id;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { await exec(sql`DELETE FROM webhook_deliveries WHERE subscription_id = ${subId}`); } catch {}
  try { await exec(sql`DELETE FROM webhook_subscriptions WHERE id = ${subId}`); } catch {}
  try { await exec(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`); } catch {}
  try { await exec(sql`DELETE FROM auth_users WHERE id = ${userId}`); } catch {}
  try { await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`); } catch {}
  // Restore the env var so subsequent tests in the same vitest run
  // inherit production behaviour (default 64 KB cap) rather than the
  // tiny 1 KB cap this file installed.
  if (PRIOR_MAX_BYTES === undefined) {
    delete process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"];
  } else {
    process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"] = PRIOR_MAX_BYTES;
  }
});

async function rowFor(eventId: string): Promise<{
  id: number; status: string; response_code: number | null;
  request_body: string | null; request_body_too_large: boolean;
  signed_at_ts: number | string | null;
} | null> {
  const r = await exec(sql`
    SELECT id, status, response_code,
           request_body, request_body_too_large, signed_at_ts
    FROM webhook_deliveries
    WHERE subscription_id = ${subId} AND event_id = ${eventId}
  `);
  const rows = r.rows as Array<{
    id: number; status: string; response_code: number | null;
    request_body: string | null; request_body_too_large: boolean;
    signed_at_ts: number | string | null;
  }>;
  return rows[0] ?? null;
}

async function waitForRow(
  eventId: string,
  predicate: (row: NonNullable<Awaited<ReturnType<typeof rowFor>>>) => boolean,
  timeoutMs = 8000,
): Promise<NonNullable<Awaited<ReturnType<typeof rowFor>>>> {
  const { flushPending } = await import("../services/public-api/webhooks");
  const start = Date.now();
  for (;;) {
    const row = await rowFor(eventId);
    if (row && predicate(row)) return row;
    try { await flushPending(); } catch {}
    const after = await rowFor(eventId);
    if (after && predicate(after)) return after;
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `timeout waiting for delivery row eventId=${eventId} (last: ${JSON.stringify(after)})`,
      );
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function enqueue(eventType: string, payload: Record<string, unknown>): Promise<string> {
  const { emitEvent } = await import("../services/public-api/webhooks");
  const r = await emitEvent({
    orgId: ORG_ID,
    eventType,
    payload,
    sourceBranchId: null,
  });
  expect(r.subscriptions).toBeGreaterThanOrEqual(1);
  return r.eventId;
}

describe("Task #237: oversize webhook request bodies are flagged and not replayable", () => {
  it("flags the row, NULLs request_body + signed_at_ts, surfaces 'too large' to the drawer, and refuses replay with 409", async () => {
    // Build a payload whose envelope (id/type/created/data) is well
    // above the 1 KB cap installed at the top of this file. The
    // envelope adds ~150 bytes of JSON wrapping; using a 4 KB blob
    // keeps us comfortably over without being so large the test is
    // slow to ship over the loopback HTTP server.
    const blob = "x".repeat(4 * 1024);
    const payload = { huge: blob, marker: TAG };
    const eventId = await enqueue("integration.test.toolarge", payload);

    // ── (a) + (b): row is flagged, request_body / signed_at_ts NULL ─
    const row = await waitForRow(eventId, (r) => r.status === "delivered");
    expect(row.response_code).toBe(200);
    expect(row.request_body_too_large).toBe(true);
    expect(row.request_body).toBeNull();
    expect(row.signed_at_ts).toBeNull();

    // The cap only governs persistence — the partner still received
    // the full envelope. Sanity-check that we actually crossed the
    // 1 KB threshold over the wire so the test is exercising the
    // intended code path (not just defaulting to "too large" for
    // some unrelated reason).
    const sentBytes = receivedByEventId.get(eventId) ?? 0;
    expect(sentBytes).toBeGreaterThan(TEST_MAX_BYTES);

    // ── (c): GET /deliveries/:id reports the flag the drawer keys off
    // for its "too large to replay" note. This is the API surface the
    // admin drawer reads (see WebhookSubscriptions.tsx →
    // detailQuery.data.requestBodyTooLarge); we assert on the JSON
    // contract rather than the rendered DOM so the test stays an
    // API-level integration test per the task's "Done looks like".
    const detail = await request()
      .get(`/api/public-api/webhooks/deliveries/${row.id}`)
      .set("Authorization", `Bearer ${token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.requestBodyTooLarge).toBe(true);
    expect(detail.body.replayable).toBe(false);
    expect(detail.body.signedAtTs).toBeNull();
    expect(detail.body.row.request_body_too_large).toBe(true);
    expect(detail.body.row.request_body).toBeNull();
    expect(detail.body.row.signed_at_ts).toBeNull();

    // ── (d): POST /deliveries/:id/replay → 409 not_replayable, partner not hit
    const hitsBefore = hitsByEventId.get(eventId) ?? 0;
    const replay = await request()
      .post(`/api/public-api/webhooks/deliveries/${row.id}/replay`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(replay.status).toBe(409);
    expect(replay.body.error).toBe("not_replayable");
    // The replay route must refuse BEFORE egress — verify the local
    // partner saw no additional request for this event id.
    const hitsAfter = hitsByEventId.get(eventId) ?? 0;
    expect(hitsAfter).toBe(hitsBefore);
  });
});
