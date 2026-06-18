import "./setup";

process.env.ABDM_HIP_DEV_MODE = "true";
// Shrink the request-body cap so we don't have to fabricate a 64 KB+
// envelope to cross the over-cap threshold. `readRequestBodyMaxBytes`
// (services/public-api/webhooks.ts) reads this env var on every flush,
// so setting it before the module loads is sufficient; we restore the
// prior value in afterAll so the rest of the vitest run keeps the
// production default.
const PRIOR_MAX_BYTES = process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"];
const TEST_MAX_BYTES = 1024;
process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"] = String(TEST_MAX_BYTES);

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import http from "http";
import type { AddressInfo } from "net";

/**
 * Task #832 — Test that the new payload-size note shows correct
 * numbers when a webhook is too large to replay.
 *
 * Task #236 added a "Body too large to replay (87 KB, cap 64 KB)" note
 * to the admin webhook drawer. The size is derived from the new
 * `request_body_bytes` column and the cap from the retention-stats
 * endpoint (`requestBodyMaxBytes`). This test pins the server-side
 * contract that note depends on so the drawer never shows wrong,
 * missing, or stale numbers if the column / endpoint drifts:
 *
 *   - `flushPending` populates `request_body_bytes` (the size) AND
 *     flags `request_body_too_large=true` in ALL THREE outcome
 *     branches (delivered / retry / failed), even though the body
 *     itself is dropped for being over-cap.
 *   - `getDelivery` surfaces that byte count as `requestBodyBytes`
 *     for a freshly-recorded row, and reports `null` for a legacy
 *     row whose `request_body_bytes` was never recorded — while still
 *     reporting `requestBodyTooLarge` / `replayable:false`.
 *   - `getDeliveryBodyRetentionStats` exposes `requestBodyMaxBytes`
 *     equal to the configured cap (the other half of the note).
 *
 * These assertions deliberately exercise the service functions and
 * the persisted rows directly rather than the HTTP route, so they
 * stay independent of the delivery-preview redaction path.
 */

// Keep this short — `auth_branches.code` is varchar(20) and the TAG
// is reused as `${TAG}-br` for that column.
const TAG = `wrbb${process.pid}`;
const ORG_ID = 1;
const MAX_ATTEMPTS = 8;

let server: http.Server;
let port = 0;
// Per-event partner behaviour: an event id mapped to "fail" makes the
// loopback partner answer 500 so we can drive the retry / failed
// branches; anything else gets a 200. Bytes received per event id let
// us double-check the over-cap envelope actually went out on the wire
// (the cap governs persistence, not transmission).
const failEventIds = new Set<string>();
const receivedByEventId = new Map<string, number>();

let branchId = 0;
let userId = 0;
let subId = 0;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const eventId = String(req.headers["x-hims-event-id"] ?? "");
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      receivedByEventId.set(eventId, Buffer.concat(chunks).length);
      if (failEventIds.has(eventId)) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "boom" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  port = (server.address() as AddressInfo).port;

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
  try { await exec(sql`DELETE FROM auth_users WHERE id = ${userId}`); } catch {}
  try { await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`); } catch {}
  if (PRIOR_MAX_BYTES === undefined) {
    delete process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"];
  } else {
    process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"] = PRIOR_MAX_BYTES;
  }
});

interface Row {
  id: number;
  status: string;
  attempts: number;
  response_code: number | null;
  request_body: string | null;
  request_body_too_large: boolean;
  request_body_bytes: number | string | null;
  signed_at_ts: number | string | null;
}

async function rowFor(eventId: string): Promise<Row | null> {
  const r = await exec(sql`
    SELECT id, status, attempts, response_code,
           request_body, request_body_too_large, request_body_bytes, signed_at_ts
    FROM webhook_deliveries
    WHERE subscription_id = ${subId} AND event_id = ${eventId}
  `);
  return (r.rows as unknown as Row[])[0] ?? null;
}

async function waitForRow(
  eventId: string,
  predicate: (row: Row) => boolean,
  timeoutMs = 8000,
): Promise<Row> {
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
  const r = await emitEvent({ orgId: ORG_ID, eventType, payload, sourceBranchId: null });
  expect(r.subscriptions).toBeGreaterThanOrEqual(1);
  return r.eventId;
}

// A payload whose JSON envelope is comfortably above the 1 KB cap
// installed at the top of this file (the envelope adds ~150 bytes of
// id/type/created/data wrapping around this 4 KB blob).
function oversizePayload(): Record<string, unknown> {
  return { huge: "x".repeat(4 * 1024), marker: TAG };
}

describe("Task #832: over-cap deliveries record request_body_bytes for the drawer's size note", () => {
  it("delivered branch — records the byte size, flags too_large, drops the body, and getDelivery echoes the size", async () => {
    const eventId = await enqueue("integration.bytes.delivered", oversizePayload());
    const row = await waitForRow(eventId, (r) => r.status === "delivered");

    expect(row.response_code).toBe(200);
    expect(row.request_body_too_large).toBe(true);
    // Body itself is dropped for being over-cap...
    expect(row.request_body).toBeNull();
    expect(row.signed_at_ts).toBeNull();
    // ...but the SIZE is still recorded so the drawer can show it.
    const bytes = Number(row.request_body_bytes);
    expect(Number.isFinite(bytes)).toBe(true);
    expect(bytes).toBeGreaterThan(TEST_MAX_BYTES);

    // The size equals the envelope bytes actually transmitted (the cap
    // only governs persistence, not what went over the wire).
    const sentBytes = receivedByEventId.get(eventId) ?? 0;
    expect(bytes).toBe(sentBytes);

    // getDelivery — the surface the drawer reads — echoes the size and
    // reports the over-cap, non-replayable state.
    const { getDelivery } = await import("../services/public-api/webhooks");
    const detail = await getDelivery(ORG_ID, row.id);
    expect(detail.ok).toBe(true);
    if (!detail.ok) throw new Error("expected ok detail");
    expect(detail.requestBodyTooLarge).toBe(true);
    expect(detail.replayable).toBe(false);
    expect(detail.requestBodyBytes).toBe(bytes);
    expect(detail.row.request_body_bytes).toBe(bytes);
    expect(detail.row.request_body_too_large).toBe(true);
  });

  it("retry branch — a failing over-cap delivery still records the byte size and too_large flag", async () => {
    const eventId = await enqueue("integration.bytes.retry", oversizePayload());
    failEventIds.add(eventId);
    const row = await waitForRow(eventId, (r) => r.status === "retry");

    expect(row.response_code).toBe(500);
    expect(row.attempts).toBe(1); // first failure → retry, well below MAX
    expect(row.request_body_too_large).toBe(true);
    expect(row.request_body).toBeNull();
    const bytes = Number(row.request_body_bytes);
    expect(Number.isFinite(bytes)).toBe(true);
    expect(bytes).toBeGreaterThan(TEST_MAX_BYTES);
    expect(bytes).toBe(receivedByEventId.get(eventId) ?? -1);
  });

  it("failed branch — an over-cap delivery exhausting its attempts records the byte size and too_large flag", async () => {
    const eventId = await enqueue("integration.bytes.failed", oversizePayload());
    failEventIds.add(eventId);
    // Push the row to the last attempt so the next failure crosses
    // MAX_ATTEMPTS and lands on the 'failed' branch instead of 'retry'.
    // Also clear next_attempt_at so the flusher claims it immediately.
    await exec(sql`
      UPDATE webhook_deliveries
      SET attempts = ${MAX_ATTEMPTS - 1}, status = 'retry', next_attempt_at = now() - interval '1 minute'
      WHERE subscription_id = ${subId} AND event_id = ${eventId}
    `);

    const row = await waitForRow(eventId, (r) => r.status === "failed");
    expect(row.response_code).toBe(500);
    expect(row.attempts).toBe(MAX_ATTEMPTS);
    expect(row.request_body_too_large).toBe(true);
    expect(row.request_body).toBeNull();
    const bytes = Number(row.request_body_bytes);
    expect(Number.isFinite(bytes)).toBe(true);
    expect(bytes).toBeGreaterThan(TEST_MAX_BYTES);
    expect(bytes).toBe(receivedByEventId.get(eventId) ?? -1);
  });

  it("getDelivery reports null bytes for a legacy over-cap row (pre-dating the request_body_bytes column)", async () => {
    const eventId = await enqueue("integration.bytes.legacy", oversizePayload());
    const row = await waitForRow(eventId, (r) => r.status === "delivered");
    // Simulate a legacy row written before the backfill: the row is
    // flagged too_large but its byte count was never recorded.
    await exec(sql`
      UPDATE webhook_deliveries SET request_body_bytes = NULL
      WHERE id = ${row.id}
    `);

    const { getDelivery } = await import("../services/public-api/webhooks");
    const detail = await getDelivery(ORG_ID, row.id);
    expect(detail.ok).toBe(true);
    if (!detail.ok) throw new Error("expected ok detail");
    // The drawer hides the size suffix when bytes is null, but still
    // shows the "too large to replay" note and disables replay.
    expect(detail.requestBodyBytes).toBeNull();
    expect(detail.row.request_body_bytes).toBeNull();
    expect(detail.requestBodyTooLarge).toBe(true);
    expect(detail.replayable).toBe(false);
  });

  it("under-cap control — a normal payload records its real byte size and is NOT flagged too_large", async () => {
    const eventId = await enqueue("integration.bytes.normal", { ok: true, marker: TAG });
    const row = await waitForRow(eventId, (r) => r.status === "delivered");

    expect(row.request_body_too_large).toBe(false);
    // Under-cap rows keep the body AND record its exact size.
    expect(typeof row.request_body).toBe("string");
    const bytes = Number(row.request_body_bytes);
    expect(Number.isFinite(bytes)).toBe(true);
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(TEST_MAX_BYTES);
    // The recorded size matches the stored body's UTF-8 byte length.
    expect(bytes).toBe(Buffer.byteLength(row.request_body as string, "utf8"));
  });

  it("getDeliveryBodyRetentionStats exposes requestBodyMaxBytes equal to the configured cap (the note's cap half)", async () => {
    const { getDeliveryBodyRetentionStats } = await import("../services/public-api/webhooks");
    const stats = await getDeliveryBodyRetentionStats(ORG_ID);
    expect(stats.requestBodyMaxBytes).toBe(TEST_MAX_BYTES);
  });
});
