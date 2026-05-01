import { describe, it, expect, beforeEach, vi } from "vitest";

// ────────────────────────────────────────────────────────────────────────
// Task #190 — coverage for the single-row retry endpoint:
//   POST /api/public-api/webhooks/deliveries/:id/retry
//
// The bulk endpoint already has its own test file (webhook-bulk-retry).
// This file focuses on the single-row path and what the bulk endpoint
// can't observe end-to-end:
//   - the 200 path resets attempts/status/next_attempt_at on the row
//   - exactly ONE webhook_delivery_audit row is written (action =
//     'manual_retry') with the prior status + attempts captured
//   - 409 not_retryable for delivered/pending/retry/sending
//   - 404 for cross-org and out-of-branch-scope deliveries
//   - org_admin can retry org-wide subs (branch_id = NULL)
//   - branch_admin cannot retry org-wide subs nor another branch's
// ────────────────────────────────────────────────────────────────────────

type Sub = {
  id: number;
  org_id: number;
  branch_id: number | null;
  url: string;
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

type AuditRow = {
  org_id: number;
  branch_id: number | null;
  delivery_id: number;
  subscription_id: number;
  action: string;
  previous_status: string;
  previous_attempts: number;
  actor_user_id: number | null;
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];
const auditRows: AuditRow[] = [];
let nextSubId = 1;
let nextDelivId = 1;

// ─── Drizzle SQL flattener — same trick as webhook-bulk-retry.test.ts ──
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

      // ── retryDelivery: lookup SELECT (gates on org + branch scope) ────
      // SELECT d.id, d.status, d.attempts, d.subscription_id, s.branch_id
      // FROM webhook_deliveries d JOIN webhook_subscriptions s ...
      // WHERE d.id = ? AND s.org_id = ? [AND s.branch_id = ANY(?::int[])]
      if (
        text.startsWith("select d.id, d.status, d.attempts, d.subscription_id, s.branch_id") &&
        text.includes("from webhook_deliveries d") &&
        text.includes("join webhook_subscriptions s")
      ) {
        const id = Number(params[0]);
        const orgId = Number(params[1]);
        const scopeIsFalse = /and false/.test(text);
        if (scopeIsFalse) return { rows: [] };
        let branchScope: number[] | null = null;
        if (/and s\.branch_id = any\(/.test(text)) {
          branchScope = parseArrayLit(String(params[2]));
        }
        const d = deliveries.find((x) => x.id === id);
        if (!d) return { rows: [] };
        const s = subs.find((x) => x.id === d.subscription_id);
        if (!s || s.org_id !== orgId) return { rows: [] };
        if (branchScope !== null) {
          if (s.branch_id === null || !branchScope.includes(s.branch_id)) return { rows: [] };
        }
        return { rows: [{
          id: d.id, status: d.status, attempts: d.attempts,
          subscription_id: d.subscription_id, branch_id: s.branch_id,
        }] };
      }

      // ── retryDelivery: gated UPDATE that resets the row ──────────────
      // UPDATE webhook_deliveries SET status = 'pending', attempts = 0,
      //   next_attempt_at = NOW(), last_error = NULL,
      //   response_code = NULL, delivered_at = NULL
      // WHERE id = ? AND status IN ('failed','cancelled') RETURNING id
      if (
        text.startsWith("update webhook_deliveries set status = 'pending', attempts = 0") &&
        text.includes("status in ('failed','cancelled')")
      ) {
        const id = Number(params[0]);
        const d = deliveries.find((x) => x.id === id);
        if (!d || (d.status !== "failed" && d.status !== "cancelled")) return { rows: [] };
        d.status = "pending";
        d.attempts = 0;
        d.last_error = null;
        d.response_code = null;
        d.delivered_at = null;
        d.next_attempt_at = new Date().toISOString();
        return { rows: [{ id: d.id }] };
      }

      // ── retryDelivery: audit row INSERT ──────────────────────────────
      if (text.startsWith("insert into webhook_delivery_audit")) {
        // params order matches the VALUES clause:
        //   orgId, branchId, deliveryId, subscriptionId,
        //   previous_status, previous_attempts, actor_user_id
        // (the action 'manual_retry' is a SQL literal, not a param).
        auditRows.push({
          org_id: Number(params[0]),
          branch_id: params[1] === null ? null : Number(params[1]),
          delivery_id: Number(params[2]),
          subscription_id: Number(params[3]),
          action: "manual_retry",
          previous_status: String(params[4]),
          previous_attempts: Number(params[5]),
          actor_user_id: params[6] === null ? null : Number(params[6]),
        });
        return { rows: [] };
      }

      // ── retryDelivery: SELECT after-row that's returned to the caller
      if (
        text.startsWith("select d.id, d.subscription_id, d.event_id, d.event_type") &&
        text.includes("from webhook_deliveries d") &&
        text.includes("join webhook_subscriptions s")
      ) {
        const id = Number(params[0]);
        const d = deliveries.find((x) => x.id === id);
        if (!d) return { rows: [] };
        const s = subs.find((x) => x.id === d.subscription_id);
        return { rows: [{
          id: d.id,
          subscription_id: d.subscription_id,
          event_id: d.event_id,
          event_type: d.event_type,
          status: d.status,
          attempts: d.attempts,
          response_code: d.response_code,
          last_error: d.last_error,
          next_attempt_at: d.next_attempt_at,
          delivered_at: d.delivered_at,
          created_at: d.created_at,
          url: s?.url,
          branch_id: s?.branch_id ?? null,
        }] };
      }

      // ── flushPending claim sweep — return no due rows so it no-ops ───
      if (text.startsWith("with locked as")) return { rows: [] };
      // Stuck-in-sending sweep + any other webhook housekeeping update
      if (text.startsWith("update webhook_")) return { rows: [] };
      // Other webhook inserts/deletes/selects we don't care about here.
      if (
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

// Auth mock — mirrors webhook-bulk-retry.test.ts so we can flip the
// caller between super_admin / org_admin / branch_admin per-test.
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
import publicApiRouter from "../routes/public-api";

function seedSub(orgId: number, branchId: number | null, opts: Partial<Sub> = {}): Sub {
  const s: Sub = {
    id: nextSubId++,
    org_id: orgId,
    branch_id: branchId,
    url: opts.url ?? `https://partner-${nextSubId}.example.com/hook`,
    event_types: opts.event_types ?? ["patient.created"],
    active: opts.active ?? true,
  };
  subs.push(s);
  return s;
}

function seedDelivery(subId: number, status: string, opts: Partial<Delivery> = {}): Delivery {
  const d: Delivery = {
    id: nextDelivId++,
    subscription_id: subId,
    event_id: opts.event_id ?? `evt_${nextDelivId}`,
    event_type: opts.event_type ?? "patient.created",
    status,
    attempts: opts.attempts ?? 4,
    response_code: opts.response_code ?? 500,
    last_error: opts.last_error ?? "boom",
    next_attempt_at: opts.next_attempt_at ?? new Date(Date.now() + 60_000).toISOString(),
    delivered_at: status === "delivered" ? new Date().toISOString() : null,
    created_at: new Date().toISOString(),
  };
  deliveries.push(d);
  return d;
}

function makeApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use("/api", publicApiRouter);
  return app;
}

beforeEach(() => {
  subs.length = 0;
  deliveries.length = 0;
  auditRows.length = 0;
  nextSubId = 1;
  nextDelivId = 1;
  authState.user = null;
});

describe("POST /public-api/webhooks/deliveries/:id/retry — happy path", () => {
  it("200 resets attempts/status/next_attempt_at and writes one audit row", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const sub = seedSub(10, 1);
    const before = new Date(Date.now() - 5_000).toISOString();
    const d = seedDelivery(sub.id, "failed", {
      attempts: 5, response_code: 500, last_error: "HTTP 500",
      next_attempt_at: new Date(Date.now() + 60_000).toISOString(),
    });
    // Sanity: row starts in the terminal state we expect.
    expect(d.status).toBe("failed");
    expect(d.attempts).toBe(5);

    const res = await request(makeApp())
      .post(`/api/public-api/webhooks/deliveries/${d.id}/retry`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    // The row in the response reflects the post-reset state.
    expect(res.body.row).toMatchObject({
      id: d.id, status: "pending", attempts: 0,
      response_code: null, last_error: null, delivered_at: null,
    });
    // In-memory store mutated as expected.
    expect(d.status).toBe("pending");
    expect(d.attempts).toBe(0);
    expect(d.last_error).toBeNull();
    expect(d.response_code).toBeNull();
    expect(d.delivered_at).toBeNull();
    // next_attempt_at was bumped (value is freshly set in the mock).
    expect(new Date(d.next_attempt_at).getTime())
      .toBeGreaterThan(new Date(before).getTime());

    // Exactly ONE audit row, capturing the prior terminal state and actor.
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toEqual({
      org_id: 10,
      branch_id: 1,
      delivery_id: d.id,
      subscription_id: sub.id,
      action: "manual_retry",
      previous_status: "failed",
      previous_attempts: 5,
      actor_user_id: 7,
    });
  });

  it("200 also accepts a cancelled delivery and audits previous_status='cancelled'", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const sub = seedSub(10, 1);
    const d = seedDelivery(sub.id, "cancelled", { attempts: 9, last_error: "max attempts exceeded" });

    const res = await request(makeApp())
      .post(`/api/public-api/webhooks/deliveries/${d.id}/retry`)
      .send({});

    expect(res.status).toBe(200);
    expect(d.status).toBe("pending");
    expect(d.attempts).toBe(0);
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]?.previous_status).toBe("cancelled");
    expect(auditRows[0]?.previous_attempts).toBe(9);
  });
});

describe("POST /public-api/webhooks/deliveries/:id/retry — gating", () => {
  for (const status of ["delivered", "pending", "retry", "sending"] as const) {
    it(`409 not_retryable for status='${status}' and no audit row written`, async () => {
      authState.user = {
        userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
      };
      const sub = seedSub(10, 1);
      const d = seedDelivery(sub.id, status, { attempts: 2 });

      const res = await request(makeApp())
        .post(`/api/public-api/webhooks/deliveries/${d.id}/retry`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error).toBe("not_retryable");
      // Row untouched.
      expect(d.status).toBe(status);
      expect(d.attempts).toBe(2);
      // No audit row — manual_retry is only logged on a real reset.
      expect(auditRows).toHaveLength(0);
    });
  }

  it("400 invalid_id for non-numeric path param", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const res = await request(makeApp())
      .post("/api/public-api/webhooks/deliveries/abc/retry")
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_id");
    expect(auditRows).toHaveLength(0);
  });
});

describe("POST /public-api/webhooks/deliveries/:id/retry — RBAC", () => {
  it("404 not_found for a delivery in another org", async () => {
    authState.user = {
      userId: 7, id: 7, role: "super_admin", branchId: null, orgId: 10,
    };
    const subOther = seedSub(/* different org */ 99, 1);
    const d = seedDelivery(subOther.id, "failed");

    const res = await request(makeApp())
      .post(`/api/public-api/webhooks/deliveries/${d.id}/retry`)
      .send({});

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
    expect(d.status).toBe("failed");
    expect(auditRows).toHaveLength(0);
  });

  it("404 not_found when a branch_admin targets another branch's delivery", async () => {
    authState.user = {
      userId: 42, id: 42, role: "branch_admin", branchId: 1, orgId: 10,
    };
    const subOther = seedSub(10, /* different branch */ 2);
    const d = seedDelivery(subOther.id, "failed");

    const res = await request(makeApp())
      .post(`/api/public-api/webhooks/deliveries/${d.id}/retry`)
      .send({});

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
    expect(d.status).toBe("failed");
    expect(auditRows).toHaveLength(0);
  });

  it("404 not_found for a branch_admin against an org-wide subscription", async () => {
    // Org-wide subs have branch_id = NULL. Branch-scoped admins must
    // not be able to manually retry their deliveries — only org/super
    // admins can. This is the "branch admin cannot retry org-wide subs"
    // half of the task's RBAC requirement.
    authState.user = {
      userId: 42, id: 42, role: "branch_admin", branchId: 1, orgId: 10,
    };
    const orgWide = seedSub(10, null);
    const d = seedDelivery(orgWide.id, "failed");

    const res = await request(makeApp())
      .post(`/api/public-api/webhooks/deliveries/${d.id}/retry`)
      .send({});

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
    expect(d.status).toBe("failed");
    expect(auditRows).toHaveLength(0);
  });

  it("org_admin CAN retry a delivery on an org-wide subscription", async () => {
    // The other half: org/super admins have scope === null, which the
    // service interprets as "all branches incl. NULL".
    authState.user = {
      userId: 11, id: 11, role: "org_admin", branchId: null, orgId: 10,
    };
    const orgWide = seedSub(10, null);
    const d = seedDelivery(orgWide.id, "failed", { attempts: 3 });

    const res = await request(makeApp())
      .post(`/api/public-api/webhooks/deliveries/${d.id}/retry`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(d.status).toBe("pending");
    expect(d.attempts).toBe(0);
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      branch_id: null,
      previous_status: "failed",
      previous_attempts: 3,
      actor_user_id: 11,
    });
  });

  it("branch_admin CAN retry a delivery on its own branch's subscription", async () => {
    // Confirms the negative cases above aren't being blocked by an
    // unrelated bug: the same branch_admin happily retries within scope.
    authState.user = {
      userId: 42, id: 42, role: "branch_admin", branchId: 1, orgId: 10,
    };
    const subOwn = seedSub(10, 1);
    const d = seedDelivery(subOwn.id, "failed", { attempts: 2 });

    const res = await request(makeApp())
      .post(`/api/public-api/webhooks/deliveries/${d.id}/retry`)
      .send({});

    expect(res.status).toBe(200);
    expect(d.status).toBe("pending");
    expect(d.attempts).toBe(0);
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]?.actor_user_id).toBe(42);
    expect(auditRows[0]?.branch_id).toBe(1);
  });
});
