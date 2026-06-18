import { describe, it, expect, beforeEach, vi } from "vitest";

// SQL flattener mirrors the helper in webhook-deliveries-csv.test.ts so
// we can pattern-match drizzle's emitted SQL without a real Postgres.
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

type Sub = { id: number; org_id: number; branch_id: number | null; url: string };
type Delivery = {
  id: number; subscription_id: number;
  event_id: string; event_type: string; status: string;
  attempts: number; response_code: number | null; last_error: string | null;
  next_attempt_at: string; delivered_at: string | null; created_at: string;
  dropped_response_headers: string[] | null;
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];

// Records the compiled SQL of every db.execute call so assertions can
// confirm the dropped-headers clause is (or isn't) emitted. Hoisted so
// it is initialised before the (hoisted) `import publicApiRouter`, whose
// bootstrap fires db.execute during module evaluation.
const { executedSql } = vi.hoisted(() => ({ executedSql: [] as string[] }));

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);
      executedSql.push(text);
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // Resolve the rows visible to this query honouring the org scope
      // and the optional dropped-headers clause. The flat deliveries
      // route aliases webhook_deliveries as `d` and joins
      // webhook_subscriptions as `s`.
      const matches = (d: Delivery): boolean => {
        const sub = subs.find((s) => s.id === d.subscription_id);
        if (!sub) return false;
        // org_id is the first bound param of both the count and rows query.
        const orgId = Number(params[0]);
        if (sub.org_id !== orgId) return false;
        if (text.includes("dropped_response_headers is not null")) {
          if (d.dropped_response_headers === null) return false;
          if (d.dropped_response_headers.length === 0) return false;
        }
        return true;
      };

      // COUNT(*) — both the filtered count and the unfiltered rescue count.
      if (text.startsWith("select count(*)")) {
        // The unfiltered rescue count omits the dropped clause; the
        // filtered count includes it. `matches` keys off the SQL text
        // so each returns the right total.
        const total = deliveries.filter(matches).length;
        return { rows: [{ total }] };
      }

      // Main rows SELECT (aliased d.*, joined s.url / s.branch_id).
      if (text.includes("from webhook_deliveries d") && text.includes("d.id, d.subscription_id")) {
        const rows = deliveries
          .filter(matches)
          .sort((a, b) => b.id - a.id)
          .map((d) => ({
            id: d.id, subscription_id: d.subscription_id,
            event_id: d.event_id, event_type: d.event_type, status: d.status,
            attempts: d.attempts, response_code: d.response_code, last_error: d.last_error,
            next_attempt_at: d.next_attempt_at, delivered_at: d.delivered_at, created_at: d.created_at,
            dropped_response_headers_count: d.dropped_response_headers?.length ?? 0,
            url: subs.find((s) => s.id === d.subscription_id)?.url ?? "",
            branch_id: null,
          }));
        return { rows };
      }

      return { rows: [] };
    }),
  },
  pool: { query: vi.fn(), end: vi.fn() },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

const requestUser = { userId: 7, role: "super_admin", branchId: null as number | null, orgId: 10 };
vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { ...requestUser, id: requestUser.userId, username: "tester", sessionId: 1 };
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
import publicApiRouter from "../routes/public-api";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api", publicApiRouter);
  return app;
}

let nextSubId = 1;
let nextDelivId = 1;

function seedSub(orgId: number, branchId: number | null): Sub {
  const s: Sub = { id: nextSubId++, org_id: orgId, branch_id: branchId, url: "https://e.example.com" };
  subs.push(s);
  return s;
}
function seedDelivery(subId: number, dropped: string[] | null): Delivery {
  const id = nextDelivId++;
  const d: Delivery = {
    id, subscription_id: subId,
    event_id: `evt_${id}`, event_type: "patient.created", status: "delivered",
    attempts: 1, response_code: 200, last_error: null,
    next_attempt_at: "2026-01-01T00:00:00.000Z",
    delivered_at: "2026-01-01T00:00:01.000Z",
    created_at: "2026-01-01T00:00:00.000Z",
    dropped_response_headers: dropped,
  };
  deliveries.push(d);
  return d;
}

beforeEach(() => {
  subs.length = 0; deliveries.length = 0; executedSql.length = 0;
  nextSubId = 1; nextDelivId = 1;
  requestUser.userId = 7; requestUser.role = "super_admin";
  requestUser.branchId = null; requestUser.orgId = 10;
});

describe("GET /public-api/webhooks/deliveries — droppedOnly filter", () => {
  it("returns all deliveries (no dropped clause) when the filter is off", async () => {
    const s = seedSub(10, null);
    seedDelivery(s.id, null);
    seedDelivery(s.id, ["x-internal"]);

    const r = await request(makeApp()).get("/api/public-api/webhooks/deliveries");
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(2);
    expect(r.body.total).toBe(2);
    // None of the emitted queries should carry the dropped clause.
    expect(executedSql.some((t) => t.includes("dropped_response_headers is not null"))).toBe(false);
  });

  it("narrows to rows with non-empty dropped_response_headers when droppedOnly=1", async () => {
    const s = seedSub(10, null);
    seedDelivery(s.id, null);
    seedDelivery(s.id, []);
    const kept = seedDelivery(s.id, ["x-internal", "x-trace"]);

    const r = await request(makeApp()).get("/api/public-api/webhooks/deliveries?droppedOnly=1");
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(1);
    expect(r.body.rows[0].id).toBe(kept.id);
    expect(r.body.rows[0].dropped_response_headers_count).toBe(2);
    expect(r.body.total).toBe(1);
    // The filtered rows + count query must apply the array_length guard.
    const droppedQueries = executedSql.filter((t) =>
      t.includes("dropped_response_headers is not null") &&
      t.includes("array_length(d.dropped_response_headers, 1) > 0"),
    );
    expect(droppedQueries.length).toBeGreaterThanOrEqual(2);
  });

  it("computes unfilteredTotal without the dropped clause so the rescue banner can fire", async () => {
    const s = seedSub(10, null);
    seedDelivery(s.id, null);
    seedDelivery(s.id, null);
    seedDelivery(s.id, ["x-internal"]);

    const r = await request(makeApp()).get("/api/public-api/webhooks/deliveries?droppedOnly=true");
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    // unfilteredTotal counts every in-scope row regardless of the toggle.
    expect(r.body.unfilteredTotal).toBe(3);
  });

  it("treats unknown droppedOnly values as off", async () => {
    const s = seedSub(10, null);
    seedDelivery(s.id, null);
    seedDelivery(s.id, ["x-internal"]);

    const r = await request(makeApp()).get("/api/public-api/webhooks/deliveries?droppedOnly=maybe");
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(2);
    expect(executedSql.some((t) => t.includes("dropped_response_headers is not null"))).toBe(false);
  });
});
