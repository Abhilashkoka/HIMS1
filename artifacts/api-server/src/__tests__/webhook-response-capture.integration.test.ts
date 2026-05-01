import "./setup";

process.env.ABDM_HIP_DEV_MODE = "true";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import http from "http";
import type { AddressInfo } from "net";

/**
 * Task #182 — End-to-end coverage for partner-response capture on the
 * webhook flusher.
 *
 * The flusher in webhooks.ts persists the partner's response body and an
 * allow-listed slice of response headers on every delivery attempt, capping
 * the body so a misbehaving partner can't bloat the deliveries table. Until
 * now the only assertions on this lived in webhook-response-capture.test.ts,
 * which mocks the database. This integration test exercises the real path:
 * a real subscription row, a real local HTTP partner, the real flusher, and
 * the real GET /public-api/webhooks/:id/deliveries endpoint that org admins
 * read in the deliveries drawer.
 *
 * What we pin:
 *   1. A 2xx response body (string body returned by the partner) is stored
 *      verbatim on webhook_deliveries.response_body for the corresponding
 *      delivery row.
 *   2. A 4xx response body is also captured on the row, including the body
 *      bytes the partner returned with the failure (so admins can debug
 *      why the partner rejected the event).
 *   3. An oversized response body (> the 8KB cap encoded in the flusher) is
 *      truncated with the `\n…[truncated]` marker rather than persisted in
 *      full. (The Done-looks-like wording on the task says "4096 chars" but
 *      the production cap is `MAX_RESPONSE_BODY_BYTES = 8 * 1024` — we test
 *      what the code does so the test fails if either side drifts.)
 *   4. GET /public-api/webhooks/:id/deliveries returns both the original
 *      `payload` JSON and the captured `response_body` to org admins,
 *      because that surface is what the deliveries drawer actually reads.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__whrespcap__${process.pid}`;
const ORG_ID = 1;

let app: any;
let request: any;

let server: http.Server;
let port = 0;

let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let subId = 0;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

// Per-request behaviour for the local partner. Each test installs a handler
// that knows how to respond to its own delivery so we can mix 2xx, 4xx, and
// oversized responses against the same subscription.
type PartnerResponse = { status: number; body: string; contentType?: string };
const handlersByEventId = new Map<string, PartnerResponse>();

beforeAll(async () => {
  // Local HTTP receiver. The flusher POSTs to this URL; we look at the
  // x-hims-event-id header to decide which response to send back.
  server = http.createServer((req, res) => {
    const eventId = String(req.headers["x-hims-event-id"] ?? "");
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const cfg = handlersByEventId.get(eventId);
      if (!cfg) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("no handler registered");
        return;
      }
      res.writeHead(cfg.status, {
        "content-type": cfg.contentType ?? "application/json",
      });
      res.end(cfg.body);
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

  // Use the real createSubscription so the secret/url are stored exactly the
  // way the flusher reads them. Org-wide subscription so emitEvent picks it
  // up regardless of the source-branch we pass.
  const { createSubscription } = await import("../services/public-api/webhooks");
  const sub = await createSubscription({
    orgId: ORG_ID,
    branchId: null,
    url: `http://127.0.0.1:${port}/hook`,
    // '*' so any event we enqueue gets fanned to this subscription.
    eventTypes: ["*"],
    createdBy: userId,
  });
  subId = sub.id;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { await exec(sql`DELETE FROM webhook_deliveries WHERE subscription_id = ${subId}`); } catch {}
  try { await exec(sql`DELETE FROM webhook_subscriptions WHERE id = ${subId}`); } catch {}
});

async function rowFor(eventId: string): Promise<{
  id: number; status: string; response_code: number | null;
  response_body: string | null; payload: Record<string, unknown>;
} | null> {
  const r = await exec(sql`
    SELECT id, status, response_code, response_body, payload
    FROM webhook_deliveries
    WHERE subscription_id = ${subId} AND event_id = ${eventId}
  `);
  const rows = r.rows as Array<{
    id: number; status: string; response_code: number | null;
    response_body: string | null; payload: Record<string, unknown>;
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

describe("Task #182: webhook response capture end-to-end", () => {
  it("captures the partner's 2xx response body verbatim on the delivery row", async () => {
    const responseBody = JSON.stringify({ ack: true, partnerRef: "p-2xx-001" });
    const eventId = await enqueue("integration.test.ok", { hello: "ok" });
    handlersByEventId.set(eventId, { status: 202, body: responseBody });

    const row = await waitForRow(eventId, (r) => r.status === "delivered");
    expect(row.response_code).toBe(202);
    expect(row.response_body).toBe(responseBody);
  });

  it("captures the partner's 4xx response body so admins can see why it was rejected", async () => {
    const responseBody = JSON.stringify({
      error: "validation_failed",
      detail: "missing field: patient_id",
    });
    const eventId = await enqueue("integration.test.bad", { hello: "bad" });
    handlersByEventId.set(eventId, { status: 422, body: responseBody });

    // 4xx isn't terminal on the first attempt — the flusher schedules a
    // retry with backoff. We just need to see that the bytes were captured
    // on the row, regardless of whether status is 'retry' or 'failed'.
    const row = await waitForRow(eventId, (r) => r.response_code === 422);
    expect(row.response_code).toBe(422);
    expect(row.response_body).toBe(responseBody);
    expect(["retry", "failed"]).toContain(row.status);
  });

  it("truncates oversized response bodies at the 8KB cap with the truncation marker", async () => {
    // 20KB of ASCII — comfortably above the 8KB cap so the truncation
    // marker has to fire. Using a single repeated character keeps the
    // assertion tight (we know the prefix and the marker exactly).
    const huge = "A".repeat(20 * 1024);
    const eventId = await enqueue("integration.test.huge", { hello: "huge" });
    handlersByEventId.set(eventId, { status: 500, body: huge, contentType: "text/plain" });

    const row = await waitForRow(eventId, (r) => r.response_code === 500);
    const body = row.response_body;
    expect(typeof body).toBe("string");
    expect(body!.startsWith("AAAA")).toBe(true);
    // The capResponseBody helper appends a literal "\n…[truncated]" marker
    // so admins reading the row in the drawer can see it was cut off rather
    // than the partner just sending a short body.
    expect(body!.endsWith("\n…[truncated]")).toBe(true);
    // Cap is 8 * 1024 bytes plus the small marker — never the full 20KB.
    const bytes = Buffer.byteLength(body!, "utf8");
    expect(bytes).toBeGreaterThan(8 * 1024);
    expect(bytes).toBeLessThanOrEqual(8 * 1024 + 64);
  });

  it("returns payload + response_body to org admins via GET /public-api/webhooks/:id/deliveries", async () => {
    // Fresh delivery whose partner returns a known body, so we have a
    // specific row to find in the listing endpoint's output.
    const okBody = JSON.stringify({ ack: true, partnerRef: "p-listing-001" });
    const payload = { listing: "yes", marker: TAG + "-listing" };
    const eventId = await enqueue("integration.test.listing", payload);
    handlersByEventId.set(eventId, { status: 200, body: okBody });

    await waitForRow(eventId, (r) => r.status === "delivered");

    const r = await request()
      .get(`/api/public-api/webhooks/${subId}/deliveries`)
      .set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.rows)).toBe(true);

    const found = (r.body.rows as Array<{
      event_id: string;
      payload: Record<string, unknown>;
      response_body: string | null;
    }>).find((row) => row.event_id === eventId);
    expect(found, "delivery row should be visible to org admin").toBeTruthy();
    expect(found!.response_body).toBe(okBody);
    // The payload comes back as the raw JSONB the route enqueued, not the
    // outbound envelope — admins see the data we asked the partner to
    // process, the same shape they passed to emitEvent.
    expect(found!.payload).toMatchObject(payload);
  });
});
