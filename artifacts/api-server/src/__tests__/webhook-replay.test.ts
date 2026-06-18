import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import http from "http";
import type { AddressInfo } from "net";
import { createHmac, createHash } from "crypto";

// ── SQL flattener (mirrors webhook-response-capture.test.ts) ───────────
// Compiles a drizzle sql template down to a lowercased text string and a
// flat list of bind params so the in-memory mock can pattern-match the
// SQL the service layer is about to send.
function flatten(q: any, text: string[], params: any[]): void {
  if (q === null || q === undefined) { text.push("?"); params.push(q); return; }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?"); params.push(q); return;
  }
  if (Array.isArray(q)) { for (const c of q) flatten(c, text, params); return; }
  if (q.value !== undefined && !Array.isArray(q.queryChunks)) {
    if (Array.isArray(q.value)) text.push(q.value.join(""));
    else text.push(String(q.value));
    return;
  }
  if (Array.isArray(q.queryChunks)) {
    for (const c of q.queryChunks) flatten(c, text, params);
    return;
  }
  text.push("?"); params.push(q);
}
function compile(q: any): { text: string; params: any[] } {
  const t: string[] = []; const p: any[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

// ── flushPending UPDATE parser ────────────────────────────────────────
// Parses a compiled `UPDATE webhook_deliveries SET <assignments> WHERE
// id=?` statement into a column→value map without relying on positional
// destructuring. For each comma-separated `col=value` clause we count
// the `?` placeholders inside the value: zero means an inline literal
// (e.g. status='delivered', last_error=null, signed_at_backfilled=false,
// delivered_at=now()), so we decode the literal; one or more means the
// clause binds params, and the first of those is the column's value
// (extra placeholders — e.g. retry's `next_attempt_at=now() + (? || ...)`
// — are still consumed so positions stay aligned). The trailing
// `WHERE id=?` is always the last bind param. Because params are
// consumed by clause rather than by fixed index, adding or removing a
// bound column in the real flusher can no longer silently corrupt the
// `id` lookup.
function decodeLiteral(raw: string): any {
  const v = raw.trim();
  if (v === "null") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  const m = v.match(/^'(.*)'$/);
  if (m) return m[1];
  return v;
}
function parseDeliveryUpdate(
  text: string,
  params: any[],
): Record<string, any> {
  const m = text.match(/^update webhook_deliveries set (.+) where id\s*=\s*\?$/);
  if (!m) throw new Error(`unparseable delivery UPDATE: ${text}`);
  const result: Record<string, any> = {};
  let pi = 0;
  for (const clause of splitTopLevelCommas(m[1])) {
    const eq = clause.indexOf("=");
    if (eq < 0) throw new Error(`unparseable SET clause: ${clause}`);
    const col = clause.slice(0, eq).trim();
    const value = clause.slice(eq + 1);
    const placeholders = (value.match(/\?/g) || []).length;
    if (placeholders === 0) {
      result[col] = decodeLiteral(value);
    } else {
      result[col] = params[pi];
      pi += placeholders;
    }
  }
  // The WHERE id=? param is always the last bind value.
  result.id = params[params.length - 1];
  return result;
}

// Split a SET assignment list on top-level commas only, ignoring commas
// nested inside parentheses (e.g. retry's `next_attempt_at=now() + (? ||
// ' seconds')::interval`) or single-quoted string literals. A naive
// `split(",")` would mis-parse any future assignment whose value
// contains a function-arg comma, silently drifting the param mapping.
function splitTopLevelCommas(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inStr = false;
  let cur = "";
  for (const ch of s) {
    if (inStr) {
      cur += ch;
      if (ch === "'") inStr = false;
      continue;
    }
    if (ch === "'") { inStr = true; cur += ch; continue; }
    if (ch === "(") { depth++; cur += ch; continue; }
    if (ch === ")") { depth--; cur += ch; continue; }
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim().length > 0) parts.push(cur);
  return parts;
}

type Sub = {
  id: number; org_id: number; branch_id: number | null;
  url: string; secret: string; event_types: string[]; active: boolean;
};
type Delivery = {
  id: number; subscription_id: number;
  event_id: string; event_type: string;
  payload: Record<string, unknown>;
  status: string; attempts: number;
  response_code: number | null; last_error: string | null;
  response_body: string | null;
  response_headers: Record<string, string> | null;
  request_body: string | null;
  signed_at_ts: number | null;
  signed_at_backfilled: boolean;
  next_attempt_at: string;
  delivered_at: string | null;
  created_at: string;
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];
const auditRows: Array<Record<string, unknown>> = [];
// Compiled text of every `UPDATE webhook_deliveries SET status=...`
// the flusher emitted this test. Lets a test assert the on-the-wire SQL
// contract directly (e.g. that the signing-backfill flag is reset),
// independent of how the in-memory mock chooses to apply it.
const deliveryUpdateTexts: string[] = [];

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);

      // bootstrap DDL — no-op
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // ─── flushPending: atomic claim ───────────────────────────────────
      // WITH locked AS (SELECT id FROM webhook_deliveries WHERE
      //   status IN ('pending','retry') AND next_attempt_at <= NOW()
      //   ... FOR UPDATE SKIP LOCKED)
      // UPDATE ... SET status = 'sending' ... RETURNING d.id, ...
      if (text.startsWith("with locked as") && text.includes("set status = 'sending'")) {
        const due = deliveries
          .filter(d => d.status === "pending" || d.status === "retry")
          .sort((a, b) => a.id - b.id)
          .slice(0, 100);
        const out: any[] = [];
        for (const d of due) {
          const s = subs.find(x => x.id === d.subscription_id)!;
          d.status = "sending";
          out.push({
            id: d.id,
            subscription_id: d.subscription_id,
            event_id: d.event_id,
            event_type: d.event_type,
            payload: d.payload,
            attempts: d.attempts,
            url: s.url,
            secret: s.secret,
            active: s.active,
          });
        }
        return { rows: out };
      }

      // crashed-worker sweep — no-op for these tests
      if (
        text.startsWith("update webhook_deliveries set status = 'retry'") &&
        text.includes("status = 'sending'")
      ) return { rows: [] };

      // ─── flushPending outcome writes ──────────────────────────────────
      // delivered / failed / retry all run the same shape of UPDATE:
      //   UPDATE webhook_deliveries SET <col=val>, ... WHERE id=?
      // Rather than destructure params by position (which silently
      // breaks every time the flusher binds a new column — this is the
      // bug that made request_body_too_large / dropped_response_headers
      // / signed_at_backfilled shift everything and corrupt the `id`
      // lookup), parse the assignment list. We walk each comma-separated
      // `col=value` clause, consume one bind param per `?` it contains,
      // and key the first param of each clause to its column name. The
      // trailing `WHERE id=?` param is always last. Adding a future
      // column with a `?` placeholder is absorbed automatically.
      if (text.startsWith("update webhook_deliveries set status=")) {
        deliveryUpdateTexts.push(text);
        const u = parseDeliveryUpdate(text, params);
        const d = deliveries.find(x => x.id === Number(u.id))!;
        d.status = String(u.status);
        d.attempts = Number(u.attempts);
        d.response_code = u.response_code == null ? null : Number(u.response_code);
        d.last_error = u.last_error == null ? null : String(u.last_error);
        d.request_body = u.request_body == null ? null : String(u.request_body);
        d.signed_at_ts = u.signed_at_ts == null ? null : Number(u.signed_at_ts);
        // Only mutate the backfill flag when the flusher actually binds
        // it. If a regression drops `signed_at_backfilled` from the
        // UPDATE, the seeded value survives — so a row that came in
        // backfilled stays backfilled and the regression test below
        // fails loudly instead of the mock silently forcing it false.
        if ("signed_at_backfilled" in u) {
          d.signed_at_backfilled = u.signed_at_backfilled === true;
        }
        d.response_body = u.response_body == null ? null : String(u.response_body);
        d.response_headers = u.response_headers == null
          ? null : JSON.parse(String(u.response_headers));
        if (d.status === "delivered") {
          d.delivered_at = new Date().toISOString();
          d.last_error = null;
        }
        return { rows: [] };
      }

      // ─── getDelivery JOIN select (drives replayDelivery too) ──────────
      // SELECT d.id, ... s.url, s.branch_id, s.secret
      // FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id
      // WHERE d.id = ? AND s.org_id = ? [AND s.branch_id = ANY(?)]
      if (
        text.startsWith("select d.id, d.subscription_id, d.event_id, d.event_type, d.status,") &&
        text.includes("from webhook_deliveries d") &&
        text.includes("join webhook_subscriptions s") &&
        text.includes("d.payload")
      ) {
        const id = Number(params[0]);
        const orgId = Number(params[1]);
        const hasBranchFilter = text.includes("s.branch_id = any");
        const branchIds: number[] | null = hasBranchFilter
          ? String(params[2]).replace(/[{}]/g, "").split(",").map(Number).filter(n => Number.isFinite(n))
          : null;
        const d = deliveries.find(x => x.id === id);
        if (!d) return { rows: [] };
        const s = subs.find(x => x.id === d.subscription_id && x.org_id === orgId);
        if (!s) return { rows: [] };
        if (branchIds !== null && (s.branch_id === null || !branchIds.includes(s.branch_id))) {
          return { rows: [] };
        }
        return { rows: [{
          id: d.id, subscription_id: d.subscription_id,
          event_id: d.event_id, event_type: d.event_type, status: d.status,
          attempts: d.attempts, response_code: d.response_code, last_error: d.last_error,
          response_body: d.response_body, response_headers: d.response_headers,
          request_body: d.request_body, signed_at_ts: d.signed_at_ts,
          signed_at_backfilled: d.signed_at_backfilled,
          next_attempt_at: d.next_attempt_at, delivered_at: d.delivered_at,
          created_at: d.created_at, payload: d.payload,
          url: s.url, branch_id: s.branch_id, secret: s.secret,
        }] };
      }

      // replayDelivery audit insert
      if (text.startsWith("insert into webhook_delivery_audit")) {
        auditRows.push({ params });
        return { rows: [] };
      }

      // emitEvent SELECT subs (not exercised here but kept harmless)
      // and any other harmless writes
      if (
        text.startsWith("select id from webhook_subscriptions") ||
        text.startsWith("insert into webhook_deliveries") ||
        text.startsWith("update webhook_")
      ) return { rows: [] };

      return { rows: [] };
    }),
  },
  pool: { query: vi.fn(), end: vi.fn() },
}));

// Allow loopback URLs through the egress validator (in real life this
// blocks 127.0.0.1; we want to point the flusher / replay at a local
// fake partner endpoint).
vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

// Stub auth middleware so the route can be exercised end-to-end without
// minting a real JWT — injects a super_admin user (org 10) so the
// branch-scope helper resolves to "all branches" (null), matching the
// service-layer tests above.
vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = {
      userId: 7, id: 7, username: "tester",
      role: "super_admin", branchId: null, sessionId: 1, orgId: 10,
    };
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

// The /api/v1 partner surface uses this; we never hit it from these
// tests but the import has to resolve.
vi.mock("../middleware/api-key", () => ({
  requireApiKey: (_req: any, _res: any, next: any) => next(),
  requireScope: () => (_req: any, _res: any, next: any) => next(),
}));

import express from "express";
import request from "supertest";
import { flushPending, replayDelivery, getDelivery } from "../services/public-api/webhooks";
import publicApiRouter from "../routes/public-api";

type CapturedRequest = {
  body: string;
  signature: string | undefined;
  eventId: string | undefined;
  eventType: string | undefined;
  checksum: string | undefined;
  contentType: string | undefined;
};

let server: http.Server;
let serverHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
let baseUrl: string;
let captured: CapturedRequest[] = [];

beforeEach(async () => {
  subs.length = 0;
  deliveries.length = 0;
  auditRows.length = 0;
  deliveryUpdateTexts.length = 0;
  captured = [];

  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      captured.push({
        body: Buffer.concat(chunks).toString("utf8"),
        signature: req.headers["x-hims-signature"] as string | undefined,
        eventId: req.headers["x-hims-event-id"] as string | undefined,
        eventType: req.headers["x-hims-event-type"] as string | undefined,
        checksum: req.headers["x-hims-checksum-sha256"] as string | undefined,
        contentType: req.headers["content-type"] as string | undefined,
      });
      serverHandler(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;

  // Default partner endpoint: 200 OK
  serverHandler = (_req, res) => { res.writeHead(200); res.end("ok"); };
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function seedSub(active = true): Sub {
  const s: Sub = {
    id: 1, org_id: 10, branch_id: 5,
    url: baseUrl, secret: "whsec_replay_test_xyz",
    event_types: ["patient.created"], active,
  };
  subs.push(s);
  return s;
}

function seedPending(sub: Sub, payload: Record<string, unknown>): Delivery {
  const d: Delivery = {
    id: 100, subscription_id: sub.id,
    event_id: "evt_replay_test_001",
    event_type: "patient.created",
    payload,
    status: "pending", attempts: 0,
    response_code: null, last_error: null,
    response_body: null, response_headers: null,
    request_body: null, signed_at_ts: null,
    signed_at_backfilled: false,
    next_attempt_at: new Date().toISOString(),
    delivered_at: null,
    created_at: new Date().toISOString(),
  };
  deliveries.push(d);
  return d;
}

describe("replayDelivery — byte-identical replay contract", () => {
  it("replays a delivered webhook with byte-identical body and signature", async () => {
    const sub = seedSub();
    const d = seedPending(sub, { patientId: 42, name: "Alice" });

    // 1) Flusher sends the original delivery
    const out = await flushPending();
    expect(out.delivered).toBe(1);
    expect(captured).toHaveLength(1);
    const original = captured[0]!;

    // Sanity: the flusher wrote the captured body + signing timestamp
    // to the delivery row (this is what makes replay possible).
    expect(d.request_body).toBe(original.body);
    expect(d.signed_at_ts).not.toBeNull();
    expect(typeof d.signed_at_ts).toBe("number");

    // The on-disk signature should match what we observed on the wire,
    // and re-derive cleanly from (secret, body, signed_at_ts).
    const expectedMac = createHmac("sha256", sub.secret)
      .update(`${d.signed_at_ts}.${d.request_body}`).digest("hex");
    const expectedSig = `t=${d.signed_at_ts},v1=${expectedMac}`;
    expect(original.signature).toBe(expectedSig);

    // 2) Replay via the service-layer entrypoint the route calls.
    const replay = await replayDelivery(10, d.id, null, 7);
    expect(replay.ok).toBe(true);

    // The mock partner now has two captured requests
    expect(captured).toHaveLength(2);
    const replayed = captured[1]!;

    // ─── THE CONTRACT ─────────────────────────────────────────────────
    // Body bytes are byte-identical (same Buffer length and content),
    // the signature header is byte-identical, and the per-event headers
    // (event id, event type, sha-256 checksum) all match the original.
    expect(replayed.body).toBe(original.body);
    expect(Buffer.byteLength(replayed.body, "utf8"))
      .toBe(Buffer.byteLength(original.body, "utf8"));
    expect(replayed.signature).toBe(original.signature);
    expect(replayed.eventId).toBe(original.eventId);
    expect(replayed.eventType).toBe(original.eventType);
    expect(replayed.checksum).toBe(original.checksum);
    expect(replayed.contentType).toBe(original.contentType);

    // Independent verification: recompute the checksum from the body
    // we observed on the replay request — it must match.
    const recomputed = createHash("sha256").update(replayed.body).digest("hex");
    expect(recomputed).toBe(replayed.checksum);

    // The replay must NOT mutate the original delivery row (it is a
    // one-shot manual send, not a re-queue).
    expect(d.status).toBe("delivered");
    expect(d.attempts).toBe(1);

    // An audit row was written capturing the actor.
    expect(auditRows).toHaveLength(1);
  });

  it("HTTP route POST /replay returns 200 and re-sends byte-identical bytes", async () => {
    const sub = seedSub();
    const d = seedPending(sub, { patientId: 99, name: "Routey" });

    await flushPending();
    expect(captured).toHaveLength(1);
    const original = captured[0]!;

    const app = express();
    app.use(express.json());
    app.use("/api", publicApiRouter);

    const res = await request(app)
      .post(`/api/public-api/webhooks/deliveries/${d.id}/replay`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(captured).toHaveLength(2);
    expect(captured[1]!.body).toBe(original.body);
    expect(captured[1]!.signature).toBe(original.signature);
  });

  it("rapid replays of the same delivery all send the SAME bytes (deterministic)", async () => {
    const sub = seedSub();
    const d = seedPending(sub, { patientId: 7, payloadKey: "value" });

    await flushPending();
    expect(captured).toHaveLength(1);
    const originalBody = captured[0]!.body;
    const originalSig = captured[0]!.signature;

    // Two replays in quick succession — wall-clock has moved on, but
    // both should still send the bytes captured at original-send time.
    await replayDelivery(10, d.id, null, 7);
    await replayDelivery(10, d.id, null, 7);

    expect(captured).toHaveLength(3);
    expect(captured[1]!.body).toBe(originalBody);
    expect(captured[1]!.signature).toBe(originalSig);
    expect(captured[2]!.body).toBe(originalBody);
    expect(captured[2]!.signature).toBe(originalSig);
  });
});

describe("flushPending — signed_at_backfilled reset", () => {
  it("re-sending a previously-backfilled row resets signed_at_backfilled to false", async () => {
    const sub = seedSub();
    const d = seedPending(sub, { patientId: 13, name: "Backfilled" });

    // Simulate a row whose signing timestamp was supplied by the one-off
    // backfill rather than recorded natively at send time: it is queued
    // for (re)delivery and carries the backfilled flag.
    d.signed_at_backfilled = true;

    const out = await flushPending();
    expect(out.delivered).toBe(1);
    expect(captured).toHaveLength(1);

    // The flusher re-signed and re-sent it natively, so the backfilled
    // bit must be cleared — the on-disk signing timestamp is now
    // authoritative again.
    expect(d.status).toBe("delivered");
    expect(d.signed_at_backfilled).toBe(false);
    expect(d.signed_at_ts).not.toBeNull();

    // Assert the SQL contract directly, not just the mock's applied
    // state: the delivered UPDATE must bind `signed_at_backfilled=false`.
    // The mock only mutates that column when the flusher binds it, so if
    // the reset is ever dropped from the real UPDATE this assertion (and
    // the state assertion above) fail loudly.
    const deliveredUpdate = deliveryUpdateTexts.find(t =>
      t.startsWith("update webhook_deliveries set status='delivered'"));
    expect(deliveredUpdate).toBeDefined();
    expect(deliveredUpdate).toContain("signed_at_backfilled=false");
  });
});

describe("replayDelivery — legacy rows (NULL signed_at_ts)", () => {
  it("getDelivery reports replayable=false for a row without signed_at_ts", async () => {
    const sub = seedSub();
    const d = seedPending(sub, { foo: "bar" });
    // Simulate a legacy row: row exists with a request_body but the
    // signed_at_ts column was added later, so it's still NULL.
    d.status = "delivered";
    d.attempts = 1;
    d.request_body = JSON.stringify({
      id: d.event_id, type: d.event_type, created: "2025-01-01T00:00:00.000Z",
      data: d.payload,
    });
    d.signed_at_ts = null;

    const detail = await getDelivery(10, d.id);
    expect(detail.ok).toBe(true);
    if (!detail.ok) return;
    expect(detail.replayable).toBe(false);
    expect(detail.signedAtTs).toBeNull();
  });

  it("replayDelivery refuses (returns not_replayable → 409 from the route)", async () => {
    const sub = seedSub();
    const d = seedPending(sub, { foo: "bar" });
    d.status = "delivered";
    d.attempts = 1;
    d.request_body = JSON.stringify({
      id: d.event_id, type: d.event_type, created: "2025-01-01T00:00:00.000Z",
      data: d.payload,
    });
    d.signed_at_ts = null;

    const result = await replayDelivery(10, d.id, null, 7);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not_replayable");

    // No request was sent to the partner — replay was refused before egress.
    expect(captured).toHaveLength(0);
    // No audit row was written for a refused replay.
    expect(auditRows).toHaveLength(0);
  });

  it("HTTP route returns 409 not_replayable for a legacy row", async () => {
    const sub = seedSub();
    const d = seedPending(sub, { foo: "bar" });
    d.status = "delivered";
    d.attempts = 1;
    d.request_body = JSON.stringify({
      id: d.event_id, type: d.event_type, created: "2025-01-01T00:00:00.000Z",
      data: d.payload,
    });
    d.signed_at_ts = null;

    const app = express();
    app.use(express.json());
    app.use("/api", publicApiRouter);

    const res = await request(app)
      .post(`/api/public-api/webhooks/deliveries/${d.id}/replay`)
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("not_replayable");
    expect(captured).toHaveLength(0);
  });

  it("replayDelivery also refuses when request_body is missing entirely", async () => {
    const sub = seedSub();
    const d = seedPending(sub, { foo: "bar" });
    d.status = "delivered";
    d.attempts = 1;
    d.request_body = null;
    d.signed_at_ts = null;

    const result = await replayDelivery(10, d.id, null, 7);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not_replayable");
    expect(captured).toHaveLength(0);
  });
});
