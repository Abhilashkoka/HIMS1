import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import http from "http";
import type { AddressInfo } from "net";

// ────────────────────────────────────────────────────────────────────────
// Task #777 — surface the *matched* branch on outbound webhook deliveries.
//
// Cross-branch `admission.transferred` events fan out to subscribers
// pinned to either the old or the new branch (task-171). The outbound
// envelope/payload carries oldBranchId/newBranchId, but the delivery
// itself didn't tell partners WHICH of their branch-pinned subscriptions
// matched. flushPending() now stamps `x-hims-branch-id` with the
// receiving subscription's own branch_id — and OMITS the header entirely
// for org-wide (NULL-branch) subscriptions.
//
// These tests run flushPending() against a local fake partner endpoint
// and assert on the request headers that hit the wire, mirroring
// webhook-response-capture.test.ts.
// ────────────────────────────────────────────────────────────────────────

// ── SQL flattener (mirrors webhook-response-capture.test.ts) ───────────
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

// One claimable delivery; branch_id is what the claim RETURNING now
// surfaces (sub-select against webhook_subscriptions).
type SeededDelivery = {
  id: number; subscription_id: number; event_id: string; event_type: string;
  payload: Record<string, unknown>; attempts: number;
  url: string; secret: string; active: boolean; branch_id: number | null;
  _claimed?: boolean;
};
let seeded: SeededDelivery | null = null;

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text } = compile(q);
      // bootstrap DDL — no-op
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // FOR UPDATE SKIP LOCKED claim → return the seeded due row once,
      // including the branch_id the new sub-select pulls from
      // webhook_subscriptions.
      if (text.startsWith("with locked as") && text.includes("set status = 'sending'")) {
        if (!seeded || seeded._claimed) return { rows: [] };
        seeded._claimed = true;
        return {
          rows: [{
            id: seeded.id,
            subscription_id: seeded.subscription_id,
            event_id: seeded.event_id,
            event_type: seeded.event_type,
            payload: seeded.payload,
            attempts: seeded.attempts,
            url: seeded.url,
            secret: seeded.secret,
            active: seeded.active,
            branch_id: seeded.branch_id,
          }],
        };
      }

      // Crashed-worker sweep ('sending' > 5 min) — no rows
      if (
        text.startsWith("update webhook_deliveries set status = 'retry'") &&
        text.includes("status = 'sending'")
      ) return { rows: [] };

      return { rows: [] };
    }),
  },
  pool: { query: vi.fn(), end: vi.fn() },
}));

// Allow loopback URLs through the egress validator so the flusher can
// reach the local fake partner endpoint.
vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import { flushPending } from "../services/public-api/webhooks";

let server: http.Server;
let serverHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
let baseUrl: string;
let lastHeaders: http.IncomingHttpHeaders | null = null;

beforeEach(async () => {
  seeded = null;
  lastHeaders = null;
  serverHandler = (req, res) => {
    lastHeaders = req.headers;
    res.writeHead(200);
    res.end("ok");
  };
  server = http.createServer((req, res) => serverHandler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function seedDue(branchId: number | null): void {
  seeded = {
    id: 42, subscription_id: 7, event_id: "evt_matched_branch_test",
    event_type: "admission.transferred",
    payload: { id: 312, oldBranchId: 3, newBranchId: 5 },
    attempts: 0,
    url: baseUrl, secret: "whsec_abcdef", active: true,
    branch_id: branchId,
  };
}

describe("flushPending — matched-branch header (x-hims-branch-id)", () => {
  it("stamps x-hims-branch-id with the receiving subscription's branch", async () => {
    seedDue(5);

    const out = await flushPending();
    expect(out.delivered).toBe(1);
    expect(lastHeaders).not.toBeNull();
    // The header equals the subscription's own branch — for a transfer
    // this is newBranchId on the destination-pinned subscription.
    expect(lastHeaders!["x-hims-branch-id"]).toBe("5");
  });

  it("uses the old-branch subscription's branch on its own delivery", async () => {
    // Same transfer, but this delivery belongs to the old-branch
    // subscription — the header must reflect THAT subscription's pin,
    // not the payload's newBranchId.
    seedDue(3);

    const out = await flushPending();
    expect(out.delivered).toBe(1);
    expect(lastHeaders!["x-hims-branch-id"]).toBe("3");
  });

  it("omits x-hims-branch-id entirely for org-wide (NULL) subscriptions", async () => {
    seedDue(null);

    const out = await flushPending();
    expect(out.delivered).toBe(1);
    expect(lastHeaders).not.toBeNull();
    // No branch context to surface — the header must be absent, not "null".
    expect("x-hims-branch-id" in lastHeaders!).toBe(false);
  });
});
