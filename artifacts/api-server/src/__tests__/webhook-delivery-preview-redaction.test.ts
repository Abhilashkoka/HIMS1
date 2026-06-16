import { describe, it, expect, beforeEach, vi } from "vitest";

// ── SQL flattener (mirrors webhook-replay.test.ts) ────────────────────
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
  dropped_response_headers: string[] | null;
  request_body: string | null;
  request_body_too_large: boolean;
  request_body_bytes: number | null;
  signed_at_ts: number | null;
  signed_at_backfilled: boolean;
  next_attempt_at: string;
  delivered_at: string | null;
  created_at: string;
};
type Attempt = {
  id: number; delivery_id: number; attempt_number: number;
  attempted_at: string;
  request_headers: Record<string, string> | null;
  request_body: string | null;
  request_body_too_large: boolean;
  signed_at_ts: number | null;
  response_code: number | null;
  response_headers: Record<string, string> | null;
  dropped_response_headers: string[] | null;
  response_body: string | null;
  error: string | null;
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];
const attempts: Attempt[] = [];

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);

      // bootstrap DDL — no-op
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // ─── getDelivery JOIN select ──────────────────────────────────────
      // SELECT d.id, ... s.url, s.branch_id, s.secret
      // FROM webhook_deliveries d JOIN webhook_subscriptions s ...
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
          dropped_response_headers: d.dropped_response_headers,
          request_body: d.request_body, request_body_too_large: d.request_body_too_large,
          request_body_bytes: d.request_body_bytes,
          signed_at_ts: d.signed_at_ts, signed_at_backfilled: d.signed_at_backfilled,
          next_attempt_at: d.next_attempt_at, delivered_at: d.delivered_at,
          created_at: d.created_at, payload: d.payload,
          url: s.url, branch_id: s.branch_id, secret: s.secret,
        }] };
      }

      // ─── getDelivery latest-attempt select ────────────────────────────
      // SELECT id, attempt_number, attempted_at, request_headers, ...
      // FROM webhook_delivery_attempts WHERE delivery_id = ?
      // ORDER BY attempted_at DESC, id DESC LIMIT 1
      if (
        text.startsWith("select id, attempt_number, attempted_at,") &&
        text.includes("from webhook_delivery_attempts")
      ) {
        const deliveryId = Number(params[0]);
        const found = attempts
          .filter(a => a.delivery_id === deliveryId)
          .sort((a, b) => (a.attempted_at < b.attempted_at ? 1 : a.attempted_at > b.attempted_at ? -1 : b.id - a.id));
        const a = found[0];
        if (!a) return { rows: [] };
        return { rows: [{
          id: a.id, attempt_number: a.attempt_number, attempted_at: a.attempted_at,
          request_headers: a.request_headers, request_body: a.request_body,
          request_body_too_large: a.request_body_too_large,
          signed_at_ts: a.signed_at_ts, response_code: a.response_code,
          response_headers: a.response_headers,
          dropped_response_headers: a.dropped_response_headers,
          response_body: a.response_body, error: a.error,
        }] };
      }

      return { rows: [] };
    }),
  },
  pool: { query: vi.fn(), end: vi.fn() },
}));

// Stub auth middleware — inject a super_admin (org 10) so the
// branch-scope helper resolves to "all branches" (null).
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

vi.mock("../middleware/api-key", () => ({
  requireApiKey: (_req: any, _res: any, next: any) => next(),
  requireScope: () => (_req: any, _res: any, next: any) => next(),
}));

// getDelivery never hits egress, but the route module imports the
// gateway transitively; keep the import resolvable.
vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import express from "express";
import request from "supertest";
import publicApiRouter from "../routes/public-api";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api", publicApiRouter);
  return app;
}

beforeEach(() => {
  subs.length = 0;
  deliveries.length = 0;
  attempts.length = 0;
});

describe("GET /public-api/webhooks/deliveries/:id — sensitive-field redaction", () => {
  it("redacts payload, request_body, and request-header secrets without mutating the stored row", async () => {
    subs.push({
      id: 1, org_id: 10, branch_id: 5,
      url: "https://partner.example/hook", secret: "whsec_preview_test",
      event_types: ["patient.created"], active: true,
    });

    // Stored payload mixes sensitive field names with benign ones,
    // including a nested object and an array, to prove deep redaction.
    const storedPayload = {
      patientId: 42,
      name: "Alice",
      apiKey: "sk_live_TOPSECRET",
      profile: { ssn: "123-45-6789", city: "Pune" },
      sessions: [{ token: "tok_aaa", device: "ios" }],
    };
    const storedRequestBody = JSON.stringify({
      id: "evt_preview_001", type: "patient.created",
      created: "2026-01-01T00:00:00.000Z",
      data: { password: "hunter2", name: "Bob", patientId: 99 },
    });

    deliveries.push({
      id: 500, subscription_id: 1,
      event_id: "evt_preview_001", event_type: "patient.created",
      payload: storedPayload,
      status: "delivered", attempts: 1,
      response_code: 200, last_error: null,
      response_body: "ok", response_headers: { "content-type": "text/plain" },
      dropped_response_headers: null,
      request_body: storedRequestBody,
      request_body_too_large: false, request_body_bytes: storedRequestBody.length,
      signed_at_ts: 1735689600, signed_at_backfilled: false,
      next_attempt_at: "2026-01-01T00:00:00.000Z",
      delivered_at: "2026-01-01T00:00:00.000Z",
      created_at: "2026-01-01T00:00:00.000Z",
    });

    // The per-attempt audit row carries the literal header map that hit
    // the wire — including a sensitive `authorization` header alongside
    // the benign signing/content headers the drawer renders verbatim.
    attempts.push({
      id: 1, delivery_id: 500, attempt_number: 1,
      attempted_at: "2026-01-01T00:00:00.000Z",
      request_headers: {
        "content-type": "application/json",
        "x-hims-signature": "t=1735689600,v1=deadbeef",
        "x-hims-event-id": "evt_preview_001",
        authorization: "Bearer super-secret-partner-token",
        cookie: "session=abc123",
      },
      request_body: storedRequestBody,
      request_body_too_large: false,
      signed_at_ts: 1735689600,
      response_code: 200,
      response_headers: { "content-type": "text/plain" },
      dropped_response_headers: null,
      response_body: "ok", error: null,
    });

    const res = await request(makeApp()).get("/api/public-api/webhooks/deliveries/500");
    expect(res.status).toBe(200);

    // ─── payload redaction (deep) ─────────────────────────────────────
    const payload = res.body.row.payload;
    expect(payload.apiKey).toBe("[redacted]");
    expect(payload.profile.ssn).toBe("[redacted]");
    expect(payload.sessions[0].token).toBe("[redacted]");
    // benign fields untouched
    expect(payload.patientId).toBe(42);
    expect(payload.name).toBe("Alice");
    expect(payload.profile.city).toBe("Pune");
    expect(payload.sessions[0].device).toBe("ios");

    // ─── request_body redaction (both surfaces) ───────────────────────
    const storedBodyOut = JSON.parse(res.body.row.request_body);
    expect(storedBodyOut.data.password).toBe("[redacted]");
    expect(storedBodyOut.data.name).toBe("Bob");
    expect(storedBodyOut.data.patientId).toBe(99);
    const reqBodyOut = JSON.parse(res.body.requestBody);
    expect(reqBodyOut.data.password).toBe("[redacted]");
    expect(reqBodyOut.data.name).toBe("Bob");

    // ─── request-header redaction ─────────────────────────────────────
    expect(res.body.requestHeaders.authorization).toBe("[redacted]");
    expect(res.body.requestHeaders.cookie).toBe("[redacted]");
    // benign headers pass through
    expect(res.body.requestHeaders["content-type"]).toBe("application/json");
    expect(res.body.requestHeaders["x-hims-signature"]).toBe("t=1735689600,v1=deadbeef");
    expect(res.body.requestHeaders["x-hims-event-id"]).toBe("evt_preview_001");

    // The drawer renders "as sent" headers from latestAttempt directly,
    // so those must be redacted too.
    expect(res.body.latestAttempt.request_headers.authorization).toBe("[redacted]");
    expect(res.body.latestAttempt.request_headers.cookie).toBe("[redacted]");
    expect(res.body.latestAttempt.request_headers["x-hims-signature"]).toBe("t=1735689600,v1=deadbeef");
    const attemptBodyOut = JSON.parse(res.body.latestAttempt.request_body);
    expect(attemptBodyOut.data.password).toBe("[redacted]");

    // ─── the stored row is UNCHANGED (replay re-signs the real bytes) ──
    const storedDelivery = deliveries.find(d => d.id === 500)!;
    expect(storedDelivery.payload.apiKey).toBe("sk_live_TOPSECRET");
    expect((storedDelivery.payload.profile as any).ssn).toBe("123-45-6789");
    expect((storedDelivery.payload.sessions as any)[0].token).toBe("tok_aaa");
    expect(storedDelivery.request_body).toBe(storedRequestBody);
    expect(JSON.parse(storedDelivery.request_body!).data.password).toBe("hunter2");

    const storedAttempt = attempts.find(a => a.id === 1)!;
    expect(storedAttempt.request_headers!.authorization).toBe("Bearer super-secret-partner-token");
    expect(storedAttempt.request_headers!.cookie).toBe("session=abc123");
    expect(storedAttempt.request_body).toBe(storedRequestBody);
  });

  it("leaves a delivery with no sensitive fields completely intact", async () => {
    subs.push({
      id: 2, org_id: 10, branch_id: 5,
      url: "https://partner.example/hook", secret: "whsec_x",
      event_types: ["patient.created"], active: true,
    });
    const cleanPayload = { patientId: 7, name: "Clean", tags: ["a", "b"] };
    const cleanBody = JSON.stringify({
      id: "evt_clean", type: "patient.created",
      created: "2026-01-01T00:00:00.000Z",
      data: { patientId: 7, name: "Clean" },
    });
    deliveries.push({
      id: 600, subscription_id: 2,
      event_id: "evt_clean", event_type: "patient.created",
      payload: cleanPayload,
      status: "delivered", attempts: 1,
      response_code: 200, last_error: null,
      response_body: null, response_headers: null, dropped_response_headers: null,
      request_body: cleanBody, request_body_too_large: false,
      request_body_bytes: cleanBody.length,
      signed_at_ts: 1735689600, signed_at_backfilled: false,
      next_attempt_at: "2026-01-01T00:00:00.000Z",
      delivered_at: "2026-01-01T00:00:00.000Z",
      created_at: "2026-01-01T00:00:00.000Z",
    });

    const res = await request(makeApp()).get("/api/public-api/webhooks/deliveries/600");
    expect(res.status).toBe(200);
    // No "[redacted]" should appear anywhere — redaction is precise.
    expect(JSON.stringify(res.body)).not.toContain("[redacted]");
    expect(res.body.row.payload).toEqual(cleanPayload);
    expect(JSON.parse(res.body.requestBody).data.name).toBe("Clean");
  });
});
