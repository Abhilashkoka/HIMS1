import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import http from "http";
import type { AddressInfo } from "net";

// ── SQL flattener (mirrors webhook-replay.test.ts) ───────────────────────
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
  request_body: string | null;
  signed_at_ts: number | null;
  next_attempt_at: string;
  delivered_at: string | null;
  created_at: string;
};
type AuditRow = {
  id: number;
  org_id: number;
  branch_id: number | null;
  delivery_id: number;
  subscription_id: number;
  action: string;
  previous_status: string | null;
  previous_attempts: number | null;
  actor_user_id: number | null;
  response_code: number | null;
  error: string | null;
  created_at: string;
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];
const auditRows: AuditRow[] = [];
let nextAuditId = 1;

// Toggle to make validateEgressUrl reject the next replay (used to
// exercise the "egress validator rejected the replay" branch).
let egressBlocked = false;

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);

      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // ─── getDelivery JOIN select (drives replayDelivery + listDeliveryAudit) ─
      if (
        text.startsWith("select d.id, d.subscription_id, d.event_id, d.event_type, d.status,") &&
        text.includes("from webhook_deliveries d") &&
        text.includes("join webhook_subscriptions s") &&
        text.includes("d.payload")
      ) {
        const id = Number(params[0]);
        const orgId = Number(params[1]);
        // Empty branch scope ⇒ webhooks.ts emits `AND FALSE`; non-empty
        // ⇒ `AND s.branch_id = ANY(?)`; null/undefined ⇒ no clause.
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
          event_id: d.event_id, event_type: d.event_type, status: d.status,
          attempts: d.attempts, response_code: d.response_code, last_error: d.last_error,
          response_body: d.response_body, response_headers: d.response_headers,
          request_body: d.request_body, signed_at_ts: d.signed_at_ts,
          next_attempt_at: d.next_attempt_at, delivered_at: d.delivered_at,
          created_at: d.created_at, payload: d.payload,
          url: s.url, branch_id: s.branch_id, secret: s.secret,
        }] };
      }

      // ─── replayDelivery / retryDelivery audit insert ────────────────────
      // The `action` column is a string literal in the INSERT VALUES list
      // (not a bound param), so parse it out of the SQL text instead of
      // taking it from `params`. The retry insert has 8 bound params and
      // no response_code/error tail; the replay insert has 10.
      if (text.startsWith("insert into webhook_delivery_audit")) {
        const action = text.includes("'manual_replay'") ? "manual_replay"
          : text.includes("'manual_retry'") ? "manual_retry"
          : "unknown";
        const [orgId, branchId, deliveryId, subscriptionId,
               prevStatus, prevAttempts, actorUserId, respCode, errStr] = params;
        const row: AuditRow = {
          id: nextAuditId++,
          org_id: Number(orgId),
          branch_id: branchId == null ? null : Number(branchId),
          delivery_id: Number(deliveryId),
          subscription_id: Number(subscriptionId),
          action: String(action),
          previous_status: prevStatus == null ? null : String(prevStatus),
          previous_attempts: prevAttempts == null ? null : Number(prevAttempts),
          actor_user_id: actorUserId == null ? null : Number(actorUserId),
          response_code: respCode == null ? null : Number(respCode),
          error: errStr == null ? null : String(errStr),
          created_at: new Date().toISOString(),
        };
        auditRows.push(row);
        return { rows: [] };
      }

      // ─── listDeliveryAudit list select ───────────────────────────────────
      if (
        text.startsWith("select a.id, a.action, a.previous_status, a.previous_attempts,") &&
        text.includes("from webhook_delivery_audit a")
      ) {
        const deliveryId = Number(params[0]);
        const orgId = Number(params[1]);
        const out = auditRows
          .filter(r => r.delivery_id === deliveryId && r.org_id === orgId)
          .filter(r => r.action === "manual_retry" || r.action === "manual_replay")
          .sort((a, b) => {
            const t = a.created_at.localeCompare(b.created_at);
            return t !== 0 ? t : a.id - b.id;
          })
          .map(r => ({
            id: r.id, action: r.action,
            previous_status: r.previous_status,
            previous_attempts: r.previous_attempts,
            actor_user_id: r.actor_user_id,
            actor_name: null,
            response_code: r.response_code,
            error: r.error,
            created_at: r.created_at,
          }));
        return { rows: out };
      }

      // Harmless writes
      return { rows: [] };
    }),
  },
  pool: { query: vi.fn(), end: vi.fn() },
}));

// Egress validator: lets loopback URLs through unless we've toggled
// `egressBlocked` for the test. Mirrors the wrapper used in
// webhook-replay.test.ts.
vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => egressBlocked
    ? { ok: false, reason: "blocked_for_test" }
    : { ok: true },
}));

// Stub auth middleware. The injected user is a mutable module-level
// object so individual tests can flip the role / branch / orgId before
// firing a request through the route.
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
import { replayDelivery, listDeliveryAudit } from "../services/public-api/webhooks";
import publicApiRouter from "../routes/public-api";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api", publicApiRouter);
  return app;
}

let server: http.Server;
let serverHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
let baseUrl: string;

beforeEach(async () => {
  subs.length = 0;
  deliveries.length = 0;
  auditRows.length = 0;
  nextAuditId = 1;
  egressBlocked = false;
  // Reset injected user to the default super_admin for org 10.
  requestUser.userId = 7;
  requestUser.role = "super_admin";
  requestUser.branchId = null;
  requestUser.orgId = 10;
  delete requestUser.allowedBranchIds;

  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => serverHandler(req, res));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  serverHandler = (_req, res) => { res.writeHead(202); res.end("accepted"); };
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function seedReplayableDelivery(opts: {
  id: number; subId: number; orgId: number; branchId: number | null; url: string;
}): Delivery {
  subs.push({
    id: opts.subId, org_id: opts.orgId, branch_id: opts.branchId,
    url: opts.url, secret: `whsec_test_${opts.subId}`,
    event_types: ["patient.created"], active: true,
  });
  const payload = { patientId: opts.id, mark: `seed-${opts.id}` };
  const d: Delivery = {
    id: opts.id, subscription_id: opts.subId,
    event_id: `evt_${opts.id}`, event_type: "patient.created",
    payload,
    status: "delivered", attempts: 1,
    response_code: 202, last_error: null,
    response_body: "accepted", response_headers: { "content-type": "text/plain" },
    request_body: JSON.stringify({
      id: `evt_${opts.id}`, type: "patient.created",
      created: "2026-01-01T00:00:00.000Z", data: payload,
    }),
    signed_at_ts: 1_700_000_000,
    next_attempt_at: new Date().toISOString(),
    delivered_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  };
  deliveries.push(d);
  return d;
}

describe("webhook delivery audit — replay outcome rows", () => {
  it("records an audit row with the partner's HTTP status on a successful replay", async () => {
    const d = seedReplayableDelivery({
      id: 100, subId: 1, orgId: 10, branchId: 5, url: baseUrl,
    });
    serverHandler = (_req, res) => { res.writeHead(202); res.end("ok"); };

    const result = await replayDelivery(10, d.id, null, 7);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe(202);

    const audits = await listDeliveryAudit(10, d.id, null);
    expect(audits).not.toBeNull();
    expect(audits!).toHaveLength(1);
    const row = audits![0]!;
    expect(row.action).toBe("manual_replay");
    expect(row.actor_user_id).toBe(7);
    expect(row.response_code).toBe(202);
    expect(row.error).toBeNull();
  });

  it("egress validator rejection still records an audit row with NULL response_code", async () => {
    // Per task #254: every replay attempt — including local refusals
    // such as the egress safety check rejecting the destination URL
    // — must leave an audit row so a teammate looking at the
    // delivery drawer later can see that someone tried to replay it.
    // The row carries a NULL response_code (the partner was never
    // contacted) and a non-null error string describing why we
    // refused.
    const d = seedReplayableDelivery({
      id: 200, subId: 2, orgId: 10, branchId: 5, url: baseUrl,
    });
    egressBlocked = true;

    const result = await replayDelivery(10, d.id, null, 7);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("send_failed");
    expect(result.error).toContain("invalid url");

    const audits = await listDeliveryAudit(10, d.id, null);
    expect(audits).not.toBeNull();
    expect(audits!).toHaveLength(1);
    const row = audits![0]!;
    expect(row.action).toBe("manual_replay");
    expect(row.actor_user_id).toBe(7);
    expect(row.response_code).toBeNull();
    expect(row.error).not.toBeNull();
    expect(row.error).toContain("invalid url");
  });

  it("missing subscription URL still records an audit row with NULL response_code", async () => {
    // Per task #254: when the subscription URL has been cleared
    // since the original send, replayDelivery short-circuits with
    // not_replayable but must still leave an audit row so admins
    // can see who tried. Same NULL response_code + non-null error
    // contract as the egress-rejection branch.
    const d = seedReplayableDelivery({
      id: 250, subId: 25, orgId: 10, branchId: 5, url: baseUrl,
    });
    // Wipe the subscription URL after seeding to exercise the
    // !url branch in replayDelivery.
    const sub = subs.find(s => s.id === 25)!;
    sub.url = "";

    const result = await replayDelivery(10, d.id, null, 7);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("not_replayable");

    const audits = await listDeliveryAudit(10, d.id, null);
    expect(audits).not.toBeNull();
    expect(audits!).toHaveLength(1);
    const row = audits![0]!;
    expect(row.action).toBe("manual_replay");
    expect(row.actor_user_id).toBe(7);
    expect(row.response_code).toBeNull();
    expect(row.error).not.toBeNull();
    expect(row.error).toContain("missing url");
  });

  it("records NULL response_code + non-null error when fetch throws (no partner reachable)", async () => {
    // Point the delivery at a closed port on loopback so fetch() fails
    // with a connection error before any HTTP exchange happens.
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const d = seedReplayableDelivery({
      id: 300, subId: 3, orgId: 10, branchId: 5, url: baseUrl,
    });

    const result = await replayDelivery(10, d.id, null, 7);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("send_failed");

    const audits = await listDeliveryAudit(10, d.id, null);
    expect(audits!).toHaveLength(1);
    const row = audits![0]!;
    expect(row.response_code).toBeNull();
    expect(row.error).not.toBeNull();
    expect(row.error!.length).toBeGreaterThan(0);

    // Reopen a server so the afterEach close() is a no-op-safe call.
    server = http.createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  });

  it("returns audit rows in chronological order across multiple replays", async () => {
    const d = seedReplayableDelivery({
      id: 400, subId: 4, orgId: 10, branchId: 5, url: baseUrl,
    });

    // First replay → partner returns 202
    serverHandler = (_req, res) => { res.writeHead(202); res.end("ok"); };
    await replayDelivery(10, d.id, null, 7);

    // Second replay → partner returns 500
    serverHandler = (_req, res) => { res.writeHead(500); res.end("boom"); };
    await replayDelivery(10, d.id, null, 7);

    // Third replay → partner returns 404
    serverHandler = (_req, res) => { res.writeHead(404); res.end("nope"); };
    await replayDelivery(10, d.id, null, 7);

    const audits = await listDeliveryAudit(10, d.id, null);
    expect(audits!).toHaveLength(3);
    // Returned in chronological order (oldest first); ids must be
    // monotonically increasing across the page.
    expect(audits!.map(r => r.id)).toEqual([...audits!.map(r => r.id)].sort((a, b) => a - b));
    expect(audits![0]!.response_code).toBe(202);
    expect(audits![1]!.response_code).toBe(500);
    expect(audits![2]!.response_code).toBe(404);
    for (const a of audits!) expect(a.error).toBeNull();
  });
});

describe("webhook delivery audit — RBAC isolation", () => {
  it("hides audit rows from a branch admin whose scope does not include the delivery's branch", async () => {
    const d = seedReplayableDelivery({
      id: 500, subId: 5, orgId: 10, branchId: 5, url: baseUrl,
    });
    await replayDelivery(10, d.id, null, 7);
    expect(auditRows).toHaveLength(1);

    // Branch admin scoped to branch 6 — different branch than the
    // subscription. Must look like a 404 to that admin.
    const out = await listDeliveryAudit(10, d.id, [6]);
    expect(out).toBeNull();
  });

  it("a branch admin in the matching branch CAN see the audit rows", async () => {
    const d = seedReplayableDelivery({
      id: 510, subId: 6, orgId: 10, branchId: 5, url: baseUrl,
    });
    await replayDelivery(10, d.id, null, 7);

    const out = await listDeliveryAudit(10, d.id, [5, 99]);
    expect(out).not.toBeNull();
    expect(out!).toHaveLength(1);
    expect(out![0]!.action).toBe("manual_replay");
  });

  it("denies audit rows to a branch admin with an empty scope", async () => {
    const d = seedReplayableDelivery({
      id: 520, subId: 7, orgId: 10, branchId: 5, url: baseUrl,
    });
    await replayDelivery(10, d.id, null, 7);

    const out = await listDeliveryAudit(10, d.id, []);
    expect(out).toBeNull();
  });

  it("does not leak audit rows from Org A to Org B", async () => {
    // Seed two orgs with their own subscriptions/deliveries.
    const dA = seedReplayableDelivery({
      id: 600, subId: 10, orgId: 10, branchId: 5, url: baseUrl,
    });
    const dB = seedReplayableDelivery({
      id: 700, subId: 11, orgId: 20, branchId: 8, url: baseUrl,
    });
    await replayDelivery(10, dA.id, null, 7);
    await replayDelivery(20, dB.id, null, 9);
    expect(auditRows).toHaveLength(2);

    // Org B asking for Org A's delivery → 404
    const crossA = await listDeliveryAudit(20, dA.id, null);
    expect(crossA).toBeNull();
    // Org A asking for Org B's delivery → 404
    const crossB = await listDeliveryAudit(10, dB.id, null);
    expect(crossB).toBeNull();

    // Each org sees only its own audit row.
    const ownA = await listDeliveryAudit(10, dA.id, null);
    expect(ownA!).toHaveLength(1);
    expect(ownA![0]!.actor_user_id).toBe(7);

    const ownB = await listDeliveryAudit(20, dB.id, null);
    expect(ownB!).toHaveLength(1);
    expect(ownB![0]!.actor_user_id).toBe(9);
  });

  it("returns null for a delivery that does not exist (404 from the route)", async () => {
    const out = await listDeliveryAudit(10, 9999, null);
    expect(out).toBeNull();
  });
});

describe("GET /public-api/webhooks/deliveries/:id/audit (HTTP route)", () => {
  it("returns 200 with the audit rows in chronological order for an in-scope delivery", async () => {
    const d = seedReplayableDelivery({
      id: 800, subId: 20, orgId: 10, branchId: 5, url: baseUrl,
    });
    serverHandler = (_req, res) => { res.writeHead(202); res.end("ok"); };
    await replayDelivery(10, d.id, null, 7);
    serverHandler = (_req, res) => { res.writeHead(500); res.end("boom"); };
    await replayDelivery(10, d.id, null, 7);

    const res = await request(makeApp()).get(
      `/api/public-api/webhooks/deliveries/${d.id}/audit`,
    );
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.rows)).toBe(true);
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.rows[0].action).toBe("manual_replay");
    expect(res.body.rows[0].response_code).toBe(202);
    expect(res.body.rows[0].error).toBeNull();
    expect(res.body.rows[1].response_code).toBe(500);
    expect(res.body.rows[1].error).toBeNull();
    expect(res.body.rows[0].id).toBeLessThan(res.body.rows[1].id);
  });

  it("returns 404 when a branch admin requests a delivery outside their scope", async () => {
    const d = seedReplayableDelivery({
      id: 810, subId: 21, orgId: 10, branchId: 5, url: baseUrl,
    });
    await replayDelivery(10, d.id, null, 7);

    // Branch admin scoped to branch 6 — different branch than the
    // subscription. The route must look like a 404 for them.
    requestUser.role = "branch_admin";
    requestUser.branchId = 6;
    requestUser.allowedBranchIds = [6];

    const res = await request(makeApp()).get(
      `/api/public-api/webhooks/deliveries/${d.id}/audit`,
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });

  it("returns 404 when a different org requests another org's delivery", async () => {
    const dB = seedReplayableDelivery({
      id: 820, subId: 22, orgId: 20, branchId: 8, url: baseUrl,
    });
    await replayDelivery(20, dB.id, null, 9);
    expect(auditRows).toHaveLength(1);

    // Default injected user is super_admin in org 10 — Org B's
    // delivery must not be visible to them at the route layer.
    const res = await request(makeApp()).get(
      `/api/public-api/webhooks/deliveries/${dB.id}/audit`,
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });

  it("returns 400 for a non-numeric delivery id", async () => {
    const res = await request(makeApp()).get(
      `/api/public-api/webhooks/deliveries/not-a-number/audit`,
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_id");
  });

  // Task #482 — Excel for Windows defaults to ANSI/CP-1252 when a
  // .csv is double-clicked. Without a UTF-8 BOM, non-Latin actor
  // names / error messages in the audit timeline come out garbled.
  // Confirm the route writes the BOM as the very first byte AND
  // still preserves a non-Latin error string round-trip through the
  // CSV body.
  it("delivery audit CSV begins with a UTF-8 BOM and preserves non-Latin bytes", async () => {
    const d = seedReplayableDelivery({
      id: 830, subId: 23, orgId: 10, branchId: 5, url: baseUrl,
    });
    // Inject an audit row directly so we can assert non-Latin
    // characters survive the CSV serialisation. The route's CSV
    // helper escapes commas/quotes/CR/LF only — multibyte UTF-8 must
    // pass through unchanged.
    const NON_LATIN_ERROR = "हिन्दी 中文 तमிழ்";
    auditRows.push({
      id: nextAuditId++,
      org_id: 10,
      branch_id: 5,
      delivery_id: d.id,
      subscription_id: 23,
      action: "manual_replay",
      previous_status: "failed",
      previous_attempts: 1,
      actor_user_id: 7,
      response_code: 500,
      error: NON_LATIN_ERROR,
      created_at: new Date().toISOString(),
    });

    const res = await request(makeApp())
      .get(`/api/public-api/webhooks/deliveries/${d.id}/audit.csv`)
      // Force supertest to deliver the raw body bytes — the default
      // utf8-decoded `res.text` swallows the BOM in some versions.
      .buffer(true)
      .parse((response, cb) => {
        const chunks: Buffer[] = [];
        response.on("data", (c: Buffer) => chunks.push(c));
        response.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    const buf = res.body as Buffer;
    expect(buf[0]).toBe(0xef);
    expect(buf[1]).toBe(0xbb);
    expect(buf[2]).toBe(0xbf);
    const text = buf.toString("utf8");
    // Header row, sans BOM, comes first.
    expect(text.slice(1).split("\n")[0]).toBe(
      "id,action,actor,timestamp,previous_status,previous_attempts,response_code,error",
    );
    expect(text).toContain(NON_LATIN_ERROR);
  });
});
