import { describe, it, expect, beforeEach, vi } from "vitest";

// ─── In-memory test state ───────────────────────────────────────────────
type Sub = {
  id: number;
  org_id: number;
  branch_id: number | null;
  url: string;
  secret: string;
  event_types: string[];
  active: boolean;
};

type Delivery = {
  id: number;
  subscription_id: number;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  response_code: number | null;
  last_error: string | null;
  next_attempt_at: string;
  delivered_at: string | null;
  created_at: string;
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];
let nextSubId = 1;
let nextDelivId = 1;

// ─── Drizzle SQL flattener — mirrors webhook-redeliver.test.ts ──────────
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
  const t: string[] = [];
  const p: any[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

function parseArrayLit(lit: string): number[] {
  const inner = String(lit).replace(/^\{|\}$/g, "");
  if (!inner) return [];
  return inner.split(",").map((n) => Number(n.trim())).filter((n) => Number.isFinite(n));
}

// Match deliveries given the compiled WHERE clauses. Used by both the
// dry-run COUNT path and the WITH targets … UPDATE … RETURNING path.
function matchDeliveriesForBulk(text: string, params: any[]): Delivery[] {
  let i = 0;
  const orgId = Number(params[i++]);

  // The clauses are appended in this fixed order in the service:
  //   branchScopeClause, idClause, statusClause, eventClause,
  //   urlClause, branchFilterClause, retryableClause.
  let scopeArr: number[] | null = null;
  if (/and s\.branch_id = any\(/.test(text)) {
    scopeArr = parseArrayLit(String(params[i++]));
  }
  // Empty scope short-circuits to AND FALSE → zero matches, no extra param.
  const scopeIsFalse = /and false/.test(text);

  let idArr: number[] | null = null;
  if (/and d\.id = any\(/.test(text)) {
    idArr = parseArrayLit(String(params[i++]));
  }

  let statusFilter: string | null = null;
  if (/and d\.status = \?/.test(text)) {
    statusFilter = String(params[i++]);
  }

  let eventLike: string | null = null;
  if (/and d\.event_type ilike/.test(text)) {
    eventLike = String(params[i++]).replace(/%/g, "").toLowerCase();
  }

  let urlLike: string | null = null;
  if (/and s\.url ilike/.test(text)) {
    urlLike = String(params[i++]).replace(/%/g, "").toLowerCase();
  }

  const branchOnlyNull = /and s\.branch_id is null/.test(text);
  let branchSpecific: number | null = null;
  // Distinct from "= any(...)": a literal "and s.branch_id = ?" appears only
  // for the explicit branchId filter. (The scope clause looks like
  // "and s.branch_id = any(?::int[])".)
  if (/and s\.branch_id = \?/.test(text)) {
    branchSpecific = Number(params[i++]);
  }

  if (scopeIsFalse) return [];

  return deliveries.filter((d) => {
    const s = subs.find((x) => x.id === d.subscription_id);
    if (!s) return false;
    if (s.org_id !== orgId) return false;
    if (scopeArr !== null) {
      if (s.branch_id === null || !scopeArr.includes(s.branch_id)) return false;
    }
    if (idArr !== null) {
      if (!idArr.includes(d.id)) return false;
    }
    if (statusFilter !== null && d.status !== statusFilter) return false;
    if (eventLike !== null && !d.event_type.toLowerCase().includes(eventLike)) return false;
    if (urlLike !== null && !s.url.toLowerCase().includes(urlLike)) return false;
    if (branchOnlyNull && s.branch_id !== null) return false;
    if (branchSpecific !== null && s.branch_id !== branchSpecific) return false;
    // retryableClause: AND d.status IN ('failed','pending','retry','cancelled')
    if (!["failed", "pending", "retry", "cancelled"].includes(d.status)) return false;
    return true;
  });
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);

      // Bootstrap DDL — harmless no-ops.
      if (
        text.includes("create table") ||
        text.includes("alter table") ||
        text.includes("create index") ||
        text.includes("create unique index") ||
        text.includes("create extension") ||
        text.includes("drop index")
      ) return { rows: [] };

      // ── dryRun COUNT path ─────────────────────────────────────────────
      if (
        text.startsWith("select count(*)::int as total from webhook_deliveries d") &&
        text.includes("join webhook_subscriptions s")
      ) {
        const matches = matchDeliveriesForBulk(text, params);
        return { rows: [{ total: matches.length }] };
      }

      // ── Bulk UPDATE path ──────────────────────────────────────────────
      // Note: the service writes `SET status = 'pending'` as a SQL literal
      // inside the template, so the compiled text contains the literal
      // 'pending' (not a "?" placeholder).
      if (
        text.startsWith("with targets as ( select d.id from webhook_deliveries d") &&
        text.includes("update webhook_deliveries d set status = 'pending'")
      ) {
        const matches = matchDeliveriesForBulk(text, params);
        const stamp = new Date().toISOString();
        for (const d of matches) {
          d.status = "pending";
          d.last_error = null;
          d.next_attempt_at = stamp;
        }
        return { rows: matches.map((d) => ({ id: d.id })) };
      }

      // ── flushPending claim sweep — return no due rows so it no-ops ───
      if (text.startsWith("with locked as")) return { rows: [] };
      // Stuck-in-sending sweep
      if (
        text.startsWith("update webhook_deliveries set status = ?") &&
        text.includes("where status = ?") &&
        text.includes("interval")
      ) return { rows: [] };

      // Other unrelated webhook upserts/inserts — harmless no-ops.
      if (
        text.startsWith("update webhook_") ||
        text.startsWith("insert into webhook_") ||
        text.startsWith("delete from webhook_") ||
        text.startsWith("select")
      ) return { rows: [] };

      return { rows: [] };
    }),
  },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

// Route-level tests need a real Express app + supertest. Mock auth so we
// can flip the caller between super_admin and a branch_admin per-test.
const authState = vi.hoisted(() => ({
  user: null as any,
}));

vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    if (!authState.user) {
      _res.status(401).json({ error: "no_user_in_test" });
      return;
    }
    req.user = authState.user;
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
  authenticateToken: (req: any, _res: any, next: any) => {
    req.user = authState.user;
    next();
  },
}));

vi.mock("../middleware/api-key", () => ({
  requireApiKey: (_req: any, _res: any, next: any) => next(),
  requireScope: () => (_req: any, _res: any, next: any) => next(),
}));

import express from "express";
import request from "supertest";
import { retryDeliveriesBulk } from "../services/public-api/webhooks";
import publicApiRouter from "../routes/public-api";

function seedSub(orgId: number, branchId: number | null, opts: Partial<Sub> = {}): Sub {
  const s: Sub = {
    id: nextSubId++,
    org_id: orgId,
    branch_id: branchId,
    url: opts.url ?? `https://partner-${nextSubId}.example.com/hook`,
    secret: "whsec_test",
    event_types: opts.event_types ?? ["patient.created"],
    active: opts.active ?? true,
  };
  subs.push(s);
  return s;
}

function seedDelivery(
  subId: number,
  status: string,
  opts: Partial<Delivery> = {},
): Delivery {
  const d: Delivery = {
    id: nextDelivId++,
    subscription_id: subId,
    event_id: opts.event_id ?? `evt_${nextDelivId}`,
    event_type: opts.event_type ?? "patient.created",
    status,
    attempts: opts.attempts ?? 1,
    response_code: opts.response_code ?? 500,
    last_error: opts.last_error ?? "boom",
    next_attempt_at: new Date().toISOString(),
    delivered_at: status === "delivered" ? new Date().toISOString() : null,
    created_at: new Date().toISOString(),
  };
  deliveries.push(d);
  return d;
}

beforeEach(() => {
  subs.length = 0;
  deliveries.length = 0;
  nextSubId = 1;
  nextDelivId = 1;
  authState.user = null;
});

// ────────────────────────────────────────────────────────────────────────
// Service-level coverage for retryDeliveriesBulk
// ────────────────────────────────────────────────────────────────────────
describe("retryDeliveriesBulk (service)", () => {
  it("dry-run returns matched count without mutating rows", async () => {
    const s = seedSub(10, 1);
    const a = seedDelivery(s.id, "failed");
    const b = seedDelivery(s.id, "failed");
    seedDelivery(s.id, "delivered");

    const out = await retryDeliveriesBulk({ orgId: 10, dryRun: true });
    expect(out.matched).toBe(2);
    expect(out.requeued).toBe(0);
    expect(out.ids).toEqual([]);
    // Rows untouched.
    expect(a.status).toBe("failed");
    expect(b.status).toBe("failed");
  });

  it("filter path requeues all retryable rows in the org", async () => {
    const s = seedSub(10, 1);
    const a = seedDelivery(s.id, "failed");
    const b = seedDelivery(s.id, "pending");
    const c = seedDelivery(s.id, "delivered");

    const out = await retryDeliveriesBulk({ orgId: 10 });
    expect(out.matched).toBe(2);
    expect(out.requeued).toBe(2);
    expect(out.ids.sort()).toEqual([a.id, b.id].sort());
    expect(a.status).toBe("pending");
    expect(b.status).toBe("pending");
    // 'delivered' must not be touched — would re-fire the partner.
    expect(c.status).toBe("delivered");
  });

  it("filter path narrows by status / eventType / url / branchId", async () => {
    const subA = seedSub(10, 1, { url: "https://alpha.example.com/hook" });
    const subB = seedSub(10, 2, { url: "https://beta.example.com/hook" });
    const matching = seedDelivery(subA.id, "failed", { event_type: "patient.created" });
    seedDelivery(subA.id, "failed", { event_type: "appointment.created" });
    seedDelivery(subB.id, "failed", { event_type: "patient.created" });

    const out = await retryDeliveriesBulk({
      orgId: 10,
      filters: {
        status: "failed",
        eventType: "patient",
        url: "alpha",
        branchId: "1",
      },
    });
    expect(out.matched).toBe(1);
    expect(out.ids).toEqual([matching.id]);
  });

  it("ids path requeues only the specified rows and ignores others", async () => {
    const s = seedSub(10, 1);
    const target = seedDelivery(s.id, "failed");
    const skipped = seedDelivery(s.id, "failed");

    const out = await retryDeliveriesBulk({ orgId: 10, ids: [target.id] });
    expect(out.matched).toBe(1);
    expect(out.ids).toEqual([target.id]);
    expect(target.status).toBe("pending");
    expect(skipped.status).toBe("failed");
  });

  it("ids path silently drops already-delivered rows (no double-fire)", async () => {
    const s = seedSub(10, 1);
    const failed = seedDelivery(s.id, "failed");
    const delivered = seedDelivery(s.id, "delivered");

    const out = await retryDeliveriesBulk({
      orgId: 10,
      ids: [failed.id, delivered.id],
    });
    expect(out.matched).toBe(1);
    expect(out.ids).toEqual([failed.id]);
    expect(delivered.status).toBe("delivered");
  });

  it("ids path is capped at 1000 — extra ids are dropped before SQL", async () => {
    const s = seedSub(10, 1);
    // Seed 1100 failed deliveries.
    for (let n = 0; n < 1100; n++) seedDelivery(s.id, "failed");

    const allIds = deliveries.map((d) => d.id);
    expect(allIds.length).toBe(1100);

    const out = await retryDeliveriesBulk({ orgId: 10, ids: allIds });
    expect(out.matched).toBe(1000);
    expect(out.ids.length).toBe(1000);
    // Exactly 1000 rows requeued; the remainder still in 'failed'.
    const requeued = deliveries.filter((d) => d.status === "pending").length;
    const stillFailed = deliveries.filter((d) => d.status === "failed").length;
    expect(requeued).toBe(1000);
    expect(stillFailed).toBe(100);
  });

  it("ids path with all-invalid input short-circuits to zero (no SQL)", async () => {
    const s = seedSub(10, 1);
    seedDelivery(s.id, "failed");
    const out = await retryDeliveriesBulk({ orgId: 10, ids: [-1, 0, NaN] });
    expect(out.matched).toBe(0);
    expect(out.requeued).toBe(0);
    expect(out.ids).toEqual([]);
  });

  it("branch-scoped admin cannot requeue another branch's deliveries (filter path)", async () => {
    const subBranch1 = seedSub(10, 1);
    const subBranch2 = seedSub(10, 2);
    const subOrgWide = seedSub(10, null);
    const own = seedDelivery(subBranch1.id, "failed");
    const stranger = seedDelivery(subBranch2.id, "failed");
    const orgWide = seedDelivery(subOrgWide.id, "failed");

    const out = await retryDeliveriesBulk({ orgId: 10, branchScope: [1] });
    expect(out.matched).toBe(1);
    expect(out.ids).toEqual([own.id]);
    expect(own.status).toBe("pending");
    // Other branch + org-wide are untouched.
    expect(stranger.status).toBe("failed");
    expect(orgWide.status).toBe("failed");
  });

  it("branch-scoped admin cannot requeue another branch's row even via ids", async () => {
    const subBranch1 = seedSub(10, 1);
    const subBranch2 = seedSub(10, 2);
    const own = seedDelivery(subBranch1.id, "failed");
    const stranger = seedDelivery(subBranch2.id, "failed");

    // Caller knows the cross-branch id and explicitly tries to requeue it.
    const out = await retryDeliveriesBulk({
      orgId: 10,
      branchScope: [1],
      ids: [own.id, stranger.id],
    });
    expect(out.matched).toBe(1);
    expect(out.ids).toEqual([own.id]);
    expect(stranger.status).toBe("failed");
  });

  it("empty branch scope ([]) requeues nothing (deny-all)", async () => {
    const s = seedSub(10, 1);
    seedDelivery(s.id, "failed");
    const out = await retryDeliveriesBulk({ orgId: 10, branchScope: [] });
    expect(out.matched).toBe(0);
    expect(out.requeued).toBe(0);
  });

  it("does not requeue rows from another org", async () => {
    const subOther = seedSub(99, 1);
    seedDelivery(subOther.id, "failed");
    const out = await retryDeliveriesBulk({ orgId: 10 });
    expect(out.matched).toBe(0);
  });
});

// ────────────────────────────────────────────────────────────────────────
// Route-level coverage for POST /public-api/webhooks/deliveries/retry
// ────────────────────────────────────────────────────────────────────────
describe("POST /public-api/webhooks/deliveries/retry (route)", () => {
  let app: express.Express;

  beforeEach(() => {
    app = express();
    app.use(express.json());
    app.use("/api", publicApiRouter);
  });

  it("returns 409 confirmation_required when matched > 25 and confirm omitted", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const s = seedSub(10, 1);
    for (let n = 0; n < 30; n++) seedDelivery(s.id, "failed");

    const res = await request(app)
      .post("/api/public-api/webhooks/deliveries/retry")
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("confirmation_required");
    expect(res.body.matched).toBe(30);
    expect(res.body.threshold).toBe(25);

    // No row should have been touched — gate is dry-run only.
    const stillFailed = deliveries.every((d) => d.status === "failed");
    expect(stillFailed).toBe(true);
  });

  it("returns 200 with confirm:true and actually requeues past the threshold", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const s = seedSub(10, 1);
    for (let n = 0; n < 30; n++) seedDelivery(s.id, "failed");

    const res = await request(app)
      .post("/api/public-api/webhooks/deliveries/retry")
      .send({ confirm: true });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.matched).toBe(30);
    expect(res.body.requeued).toBe(30);
    expect(res.body.ids.length).toBe(30);
    const allRequeued = deliveries.every((d) => d.status === "pending");
    expect(allRequeued).toBe(true);
  });

  it("returns 200 immediately at-or-under the threshold without confirm", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const s = seedSub(10, 1);
    // Exactly the threshold (25) — no confirmation should be required.
    for (let n = 0; n < 25; n++) seedDelivery(s.id, "failed");

    const res = await request(app)
      .post("/api/public-api/webhooks/deliveries/retry")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.matched).toBe(25);
    expect(res.body.requeued).toBe(25);
  });

  it("returns 200 with matched:0 (no confirmation prompt) when nothing matches", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const s = seedSub(10, 1);
    seedDelivery(s.id, "delivered");

    const res = await request(app)
      .post("/api/public-api/webhooks/deliveries/retry")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.matched).toBe(0);
    expect(res.body.requeued).toBe(0);
  });

  it("rejects ids:[] before reaching the service", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const res = await request(app)
      .post("/api/public-api/webhooks/deliveries/retry")
      .send({ ids: [] });
    expect(res.status).toBe(400);
  });

  it("rejects ids[] longer than 1000 with 400", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const huge = Array.from({ length: 1001 }, (_, i) => i + 1);
    const res = await request(app)
      .post("/api/public-api/webhooks/deliveries/retry")
      .send({ ids: huge });
    expect(res.status).toBe(400);
  });

  it("branch_admin caller cannot requeue another branch's deliveries via the route", async () => {
    authState.user = {
      userId: 42, id: 42, role: "branch_admin",
      branchId: 1, orgId: 10,
    };
    const subBranch1 = seedSub(10, 1);
    const subBranch2 = seedSub(10, 2);
    const own = seedDelivery(subBranch1.id, "failed");
    const stranger = seedDelivery(subBranch2.id, "failed");

    const res = await request(app)
      .post("/api/public-api/webhooks/deliveries/retry")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.matched).toBe(1);
    expect(res.body.ids).toEqual([own.id]);
    // Cross-branch row must remain untouched.
    expect(stranger.status).toBe("failed");
  });

  it("branch_admin caller cannot requeue another branch's row even by passing its id", async () => {
    authState.user = {
      userId: 42, id: 42, role: "branch_admin",
      branchId: 1, orgId: 10,
    };
    const subBranch1 = seedSub(10, 1);
    const subBranch2 = seedSub(10, 2);
    const own = seedDelivery(subBranch1.id, "failed");
    const stranger = seedDelivery(subBranch2.id, "failed");

    const res = await request(app)
      .post("/api/public-api/webhooks/deliveries/retry")
      .send({ ids: [own.id, stranger.id] });

    expect(res.status).toBe(200);
    expect(res.body.matched).toBe(1);
    expect(res.body.ids).toEqual([own.id]);
    expect(stranger.status).toBe("failed");
  });
});
