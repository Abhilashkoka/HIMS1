import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import http from "http";
import type { AddressInfo } from "net";

// ── SQL flattener (mirrors webhook-redeliver.test.ts) ──────────────────
// Compiles a drizzle sql template down to a lowercased text string and
// the flat list of bind params, so tests can pattern-match the SQL the
// flusher is about to send and inspect the values it bound.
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

// One claimable delivery + the captured outcome UPDATE so each test can
// inspect what the flusher persisted.
type SeededDelivery = {
  id: number; subscription_id: number; event_id: string; event_type: string;
  payload: Record<string, unknown>; attempts: number;
  url: string; secret: string; active: boolean;
  _claimed?: boolean;
};
let seeded: SeededDelivery | null = null;
let captured: { text: string; params: any[] } | null = null;

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);
      // bootstrap DDL — no-op
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // FOR UPDATE SKIP LOCKED claim → return the seeded due row exactly once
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
          }],
        };
      }

      // Crashed-worker sweep ('sending' > 5 min) — no rows
      if (
        text.startsWith("update webhook_deliveries set status = 'retry'") &&
        text.includes("status = 'sending'")
      ) return { rows: [] };

      // Outcome write (delivered / failed / retry) — capture and stop
      if (
        text.startsWith("update webhook_deliveries set status='delivered'") ||
        text.startsWith("update webhook_deliveries set status='failed'") ||
        text.startsWith("update webhook_deliveries set status='retry'")
      ) {
        captured = { text, params };
        return { rows: [] };
      }
      return { rows: [] };
    }),
  },
  pool: { query: vi.fn(), end: vi.fn() },
}));

// Allow loopback URLs through the egress validator (in real life this
// blocks 127.0.0.1 outright; we want to point the flusher at our local
// fake partner endpoint).
vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import { flushPending } from "../services/public-api/webhooks";

let server: http.Server;
let serverHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
let baseUrl: string;

beforeEach(async () => {
  seeded = null;
  captured = null;
  serverHandler = (_req, res) => { res.writeHead(200); res.end("ok"); };
  server = http.createServer((req, res) => serverHandler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function seedDue(): void {
  seeded = {
    id: 42, subscription_id: 7, event_id: "evt_capture_test",
    event_type: "patient.created",
    payload: { hello: "world" },
    attempts: 0,
    url: baseUrl, secret: "whsec_abcdef", active: true,
  };
}

describe("flushPending — partner response capture", () => {
  it("persists the partner's JSON response body and only allow-listed headers", async () => {
    let receivedSig: string | undefined;
    serverHandler = (req, res) => {
      receivedSig = req.headers["x-hims-signature"] as string | undefined;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("x-request-id", "req-12345");
      res.setHeader("x-correlation-id", "corr-abc");
      // Sensitive headers a partner might echo back — must be filtered out.
      res.setHeader("set-cookie", "sess=secret; HttpOnly");
      res.setHeader("authorization", "Bearer leaked-token");
      res.setHeader("x-internal-secret", "do-not-store");
      res.writeHead(202);
      res.end(JSON.stringify({ status: "accepted", id: 99 }));
    };
    seedDue();

    const out = await flushPending();
    expect(out.delivered).toBe(1);

    // Sanity: signed request actually went out
    expect(receivedSig).toMatch(/^t=\d+,v1=[0-9a-f]+$/);

    expect(captured).not.toBeNull();
    expect(captured!.text.startsWith("update webhook_deliveries set status='delivered'")).toBe(true);

    // Param order on the delivered branch:
    //   newAttempts, respCode, reqBody, respBody, respHeadersJson, id
    const [, respCode, , respBody, respHeadersJson] = captured!.params;
    expect(respCode).toBe(202);
    expect(respBody).toBe(JSON.stringify({ status: "accepted", id: 99 }));

    expect(respHeadersJson).not.toBeNull();
    const headers = JSON.parse(respHeadersJson as string);
    // Allow-listed headers preserved
    expect(headers["content-type"]).toMatch(/application\/json/);
    expect(headers["x-request-id"]).toBe("req-12345");
    expect(headers["x-correlation-id"]).toBe("corr-abc");
    // Disallowed headers filtered out — no cookies, auth tokens, or
    // arbitrary x-internal-* headers persisted to the row.
    expect(headers["set-cookie"]).toBeUndefined();
    expect(headers["authorization"]).toBeUndefined();
    expect(headers["x-internal-secret"]).toBeUndefined();
  });

  it("truncates a >8KB response body and marks the truncation", async () => {
    const big = "A".repeat(20_000);
    serverHandler = (_req, res) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(big);
    };
    seedDue();

    const out = await flushPending();
    // First failure → schedules a retry (well below MAX_ATTEMPTS=8).
    expect(out.retried).toBe(1);
    expect(captured).not.toBeNull();
    expect(captured!.text.startsWith("update webhook_deliveries set status='retry'")).toBe(true);

    // Param order on the retry branch:
    //   newAttempts, respCode, errStr, reqBody, respBody, respHeadersJson, backoff, id
    const respBody = captured!.params[4] as string;
    expect(typeof respBody).toBe("string");
    expect(respBody.startsWith("AAAA")).toBe(true);
    expect(respBody.endsWith("\n…[truncated]")).toBe(true);
    // 8KB cap + a small truncation marker — never the full 20KB.
    expect(Buffer.byteLength(respBody, "utf8")).toBeLessThanOrEqual(8 * 1024 + 64);
    expect(Buffer.byteLength(respBody, "utf8")).toBeGreaterThan(8 * 1024);
  });

  it("captures an empty string body when the partner returns no body", async () => {
    serverHandler = (_req, res) => {
      res.writeHead(204);
      res.end();
    };
    seedDue();

    await flushPending();
    expect(captured).not.toBeNull();
    expect(captured!.text.startsWith("update webhook_deliveries set status='delivered'")).toBe(true);
    expect(captured!.params[3]).toBe("");
  });
});
