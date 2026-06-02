import { describe, it, expect, beforeEach, vi } from "vitest";

// ── SQL flattener (mirrors webhook-replay-audit.test.ts) ─────────────────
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

type Sub = { id: number; org_id: number; branch_id: number | null; url: string; secret: string };
type Delivery = { id: number; subscription_id: number };
type Attempt = {
  id: number; delivery_id: number; attempt_number: number; attempted_at: string;
  request_headers: Record<string, string> | null;
  request_body: string | null; request_body_too_large: boolean | null;
  signed_at_ts: number | string | null;
  response_code: number | null;
  response_headers: Record<string, string> | null;
  dropped_response_headers: string[] | null;
  response_body: string | null; error: string | null;
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];
const attempts: Attempt[] = [];

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);

      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // ─── getDelivery JOIN select (drives listDeliveryAttempts RBAC) ──────
      if (
        text.startsWith("select d.id, d.subscription_id, d.event_id, d.event_type, d.status,") &&
        text.includes("from webhook_deliveries d") &&
        text.includes("join webhook_subscriptions s") &&
        text.includes("d.payload")
      ) {
        const id = Number(params[0]);
        const orgId = Number(params[1]);
        const hasFalseClause = text.includes("and false");
        const hasBranchFilter = text.includes("s.branch_id = any");
        if (hasFalseClause) return { rows: [] };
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
          event_id: `evt_${d.id}`, event_type: "patient.created", status: "delivered",
          attempts: 1, response_code: 200, last_error: null,
          response_body: null, response_headers: null, dropped_response_headers: null,
          request_body: null, request_body_too_large: false, request_body_bytes: null,
          signed_at_ts: null, signed_at_backfilled: false,
          next_attempt_at: null, delivered_at: null, created_at: new Date().toISOString(),
          payload: {}, url: s.url, branch_id: s.branch_id, secret: s.secret,
        }] };
      }

      // ─── getDelivery's internal latest-attempt fetch (LIMIT 1) ──────────
      // Return empty so getDelivery falls back to a synthesised sample; the
      // reader's own (unlimited) query below is what we exercise here.
      if (
        text.startsWith("select id, attempt_number, attempted_at,") &&
        text.includes("from webhook_delivery_attempts") &&
        text.includes("limit 1")
      ) {
        return { rows: [] };
      }

      // ─── listDeliveryAttempts list select (no LIMIT) ────────────────────
      if (
        text.startsWith("select id, attempt_number, attempted_at,") &&
        text.includes("from webhook_delivery_attempts")
      ) {
        const deliveryId = Number(params[0]);
        const out = attempts
          .filter(a => a.delivery_id === deliveryId)
          .sort((a, b) => {
            const t = b.attempted_at.localeCompare(a.attempted_at);
            return t !== 0 ? t : b.id - a.id;
          });
        return { rows: out };
      }

      return { rows: [] };
    }),
  },
  pool: { query: vi.fn(), end: vi.fn() },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

const requestUser: { userId: number; role: string; branchId: number | null; orgId: number; allowedBranchIds?: number[] } = {
  userId: 7, role: "super_admin", branchId: null, orgId: 10,
};
vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { ...requestUser, id: requestUser.userId, username: "tester", sessionId: 1 };
    if (requestUser.allowedBranchIds !== undefined) {
      req.allowedBranchIds = requestUser.allowedBranchIds;
    }
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock("../middleware/api-key", () => ({
  requireApiKey: (_req: any, _res: any, next: any) => next(),
  requireScope: () => (_req: any, _res: any, next: any) => next(),
}));

import express from "express";
import request from "supertest";
import { listDeliveryAttempts } from "../services/public-api/webhooks";
import publicApiRouter from "../routes/public-api";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api", publicApiRouter);
  return app;
}

function seedDelivery(opts: { id: number; subId: number; orgId: number; branchId: number | null }): void {
  if (!subs.find(s => s.id === opts.subId)) {
    subs.push({
      id: opts.subId, org_id: opts.orgId, branch_id: opts.branchId,
      url: "http://127.0.0.1:1/never", secret: `whsec_${opts.subId}`,
    });
  }
  deliveries.push({ id: opts.id, subscription_id: opts.subId });
}

function seedAttempt(a: Partial<Attempt> & { id: number; delivery_id: number; attempt_number: number; attempted_at: string }): void {
  attempts.push({
    request_headers: null, request_body: null, request_body_too_large: false,
    signed_at_ts: null, response_code: null, response_headers: null,
    dropped_response_headers: null, response_body: null, error: null,
    ...a,
  });
}

beforeEach(() => {
  subs.length = 0;
  deliveries.length = 0;
  attempts.length = 0;
  requestUser.userId = 7;
  requestUser.role = "super_admin";
  requestUser.branchId = null;
  requestUser.orgId = 10;
  delete requestUser.allowedBranchIds;
});

describe("listDeliveryAttempts — reader", () => {
  it("returns every attempt newest-first, coercing bigint signed_at_ts and nulls", async () => {
    seedDelivery({ id: 100, subId: 1, orgId: 10, branchId: 5 });
    seedAttempt({
      id: 1, delivery_id: 100, attempt_number: 1, attempted_at: "2026-01-01T00:00:00.000Z",
      request_headers: { "x-hims-event-id": "evt_100" }, request_body: "{\"a\":1}",
      // pg can hand BIGINT back as a string — must be coerced to a number.
      signed_at_ts: "1700000000",
      response_code: null, error: "ECONNREFUSED",
    });
    seedAttempt({
      id: 2, delivery_id: 100, attempt_number: 2, attempted_at: "2026-01-01T00:05:00.000Z",
      request_headers: { "x-hims-event-id": "evt_100" }, request_body: "{\"a\":1}",
      signed_at_ts: 1700000300, response_code: 200,
      response_headers: { "x-request-id": "rid-2" }, response_body: "ok",
    });

    const rows = await listDeliveryAttempts(10, 100, null);
    expect(rows).not.toBeNull();
    expect(rows!).toHaveLength(2);
    // Newest first.
    expect(rows![0]!.attempt_number).toBe(2);
    expect(rows![1]!.attempt_number).toBe(1);
    // bigint string coerced to number.
    expect(rows![0]!.signed_at_ts).toBe(1700000300);
    expect(typeof rows![0]!.signed_at_ts).toBe("number");
    // network-error attempt: no code, error string preserved.
    expect(rows![1]!.response_code).toBeNull();
    expect(rows![1]!.error).toBe("ECONNREFUSED");
    // null response_headers normalised to null, request_headers to {} never lost.
    expect(rows![1]!.response_headers).toBeNull();
    expect(rows![0]!.response_headers).toEqual({ "x-request-id": "rid-2" });
  });

  it("returns [] for an in-scope delivery with no attempt rows (legacy)", async () => {
    seedDelivery({ id: 101, subId: 1, orgId: 10, branchId: 5 });
    const rows = await listDeliveryAttempts(10, 101, null);
    expect(rows).toEqual([]);
  });

  it("returns null (404) when the delivery is out of branch scope", async () => {
    seedDelivery({ id: 102, subId: 1, orgId: 10, branchId: 5 });
    // Caller only allowed branch 9 — not the subscription's branch 5.
    const rows = await listDeliveryAttempts(10, 102, [9]);
    expect(rows).toBeNull();
  });

  it("returns null (404) when the delivery belongs to a different org", async () => {
    seedDelivery({ id: 103, subId: 1, orgId: 10, branchId: 5 });
    const rows = await listDeliveryAttempts(999, 103, null);
    expect(rows).toBeNull();
  });
});

describe("GET /webhooks/deliveries/:id/attempts — route", () => {
  it("serves the attempt list and redacts sensitive request_body fields", async () => {
    seedDelivery({ id: 200, subId: 1, orgId: 10, branchId: 5 });
    seedAttempt({
      id: 1, delivery_id: 200, attempt_number: 1, attempted_at: "2026-01-01T00:00:00.000Z",
      request_headers: { "x-hims-event-id": "evt_200" },
      request_body: JSON.stringify({ data: { password: "hunter2", name: "Alice" } }),
      response_code: 200,
    });

    const res = await request(makeApp()).get("/api/public-api/webhooks/deliveries/200/attempts");
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    const body = JSON.parse(res.body.rows[0].request_body);
    expect(body.data.password).toBe("[redacted]");
    expect(body.data.name).toBe("Alice");
  });

  it("404s when the delivery is out of scope", async () => {
    seedDelivery({ id: 201, subId: 1, orgId: 10, branchId: 5 });
    requestUser.allowedBranchIds = [9];
    requestUser.role = "branch_admin";
    requestUser.branchId = 9;

    const res = await request(makeApp()).get("/api/public-api/webhooks/deliveries/201/attempts");
    expect(res.status).toBe(404);
  });

  it("400s on a non-numeric id", async () => {
    const res = await request(makeApp()).get("/api/public-api/webhooks/deliveries/abc/attempts");
    expect(res.status).toBe(400);
  });
});
