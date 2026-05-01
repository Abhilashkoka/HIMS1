import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import http from "http";
import type { AddressInfo } from "net";

// ── SQL flattener (same shape as webhook-response-capture.test.ts) ────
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

type SeededDelivery = {
  id: number; subscription_id: number; event_id: string; event_type: string;
  payload: Record<string, unknown>; attempts: number;
  url: string; secret: string; active: boolean;
  _claimed?: boolean;
};
let seeded: SeededDelivery | null = null;

// Every per-attempt INSERT the flusher emits, in order. Each entry is
// the captured parameter list bound by the sql template.
let attemptInserts: Array<{ text: string; params: any[] }> = [];
let outcomeWrites: Array<{ text: string; params: any[] }> = [];

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);
      // Bootstrap DDL and indexes — no-op
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // Claim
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

      // Stuck-worker sweep — no rows
      if (
        text.startsWith("update webhook_deliveries set status = 'retry'") &&
        text.includes("status = 'sending'")
      ) return { rows: [] };

      // ── The new per-attempt audit INSERT (Task #179) ───────────────
      if (text.startsWith("insert into webhook_delivery_attempts")) {
        attemptInserts.push({ text, params });
        return { rows: [] };
      }

      // Outcome writes
      if (
        text.startsWith("update webhook_deliveries set status='delivered'") ||
        text.startsWith("update webhook_deliveries set status='failed'") ||
        text.startsWith("update webhook_deliveries set status='retry'")
      ) {
        outcomeWrites.push({ text, params });
        return { rows: [] };
      }
      return { rows: [] };
    }),
  },
  pool: { query: vi.fn(), end: vi.fn() },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import { flushPending } from "../services/public-api/webhooks";

let server: http.Server;
let serverHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
let baseUrl: string;

beforeEach(async () => {
  seeded = null;
  attemptInserts = [];
  outcomeWrites = [];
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
    id: 4242, subscription_id: 7, event_id: "evt_attempt_test",
    event_type: "patient.created",
    payload: { patient: 1 },
    attempts: 0,
    url: baseUrl, secret: "whsec_attempttest", active: true,
  };
}

describe("flushPending — per-attempt audit row (Task #179)", () => {
  // Per the existing webhook_deliveries UPDATE binding order:
  //   delivered branch: newAttempts, respCode, reqBody, respBody, respHeadersJson, id
  //   retry     branch: newAttempts, respCode, errStr, reqBody, respBody, respHeadersJson, backoff, id
  // The per-attempt INSERT binds (in template order):
  //   delivery_id, attempt_number, request_headers (json), request_body,
  //   request_body_too_large, signed_at_ts, response_code, response_headers (json),
  //   dropped_response_headers (text[] literal or null), response_body, error
  it("inserts one attempt row per try with the headers actually sent and the partner's response", async () => {
    let receivedSig: string | undefined;
    let receivedEventId: string | undefined;
    serverHandler = (req, res) => {
      receivedSig = req.headers["x-hims-signature"] as string | undefined;
      receivedEventId = req.headers["x-hims-event-id"] as string | undefined;
      res.setHeader("content-type", "application/json");
      res.setHeader("x-request-id", "req-99");
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
    };
    seedDue();

    const out = await flushPending();
    expect(out.delivered).toBe(1);

    // Exactly one attempt row was persisted for this single try.
    expect(attemptInserts.length).toBe(1);
    const insert = attemptInserts[0]!;

    // delivery_id, attempt_number
    expect(insert.params[0]).toBe(4242);
    expect(insert.params[1]).toBe(1);

    // The captured request headers JSON must contain the EXACT
    // signature and event id the partner saw — proving we recorded
    // what was sent rather than synthesising at view time.
    const reqHeadersJson = insert.params[2] as string;
    const reqHeaders = JSON.parse(reqHeadersJson);
    expect(reqHeaders["x-hims-signature"]).toBe(receivedSig);
    expect(reqHeaders["x-hims-event-id"]).toBe(receivedEventId);
    expect(reqHeaders["content-type"]).toBe("application/json");
    expect(reqHeaders["user-agent"]).toBe("HIMS-Webhooks/1.0");

    // request_body / request_body_too_large — body was small so not flagged.
    const reqBody = insert.params[3] as string;
    expect(reqBody).toContain("\"id\":\"evt_attempt_test\"");
    expect(insert.params[4]).toBe(false);

    // signed_at_ts is the same `t=…` from the signature header.
    const tMatch = receivedSig!.match(/^t=(\d+),/);
    expect(tMatch).not.toBeNull();
    expect(insert.params[5]).toBe(Number(tMatch![1]));

    // response_code, response_headers, response_body, error
    expect(insert.params[6]).toBe(200);
    const respHeaders = JSON.parse(insert.params[7] as string);
    expect(respHeaders["x-request-id"]).toBe("req-99");
    expect(insert.params[9]).toBe(JSON.stringify({ ok: true }));
    expect(insert.params[10]).toBeNull();

    // The outcome UPDATE still ran — per-attempt audit is additive,
    // not a replacement.
    expect(outcomeWrites.length).toBe(1);
    expect(outcomeWrites[0]!.text.startsWith("update webhook_deliveries set status='delivered'")).toBe(true);
  });

  it("records ALL response headers verbatim (no allow-list filter on the per-attempt row)", async () => {
    serverHandler = (_req, res) => {
      res.setHeader("content-type", "application/json");
      res.setHeader("x-request-id", "rid-1");
      // Headers a partner endpoint might echo back that the legacy
      // deliveries-row allow-list deliberately strips. They must
      // still land verbatim in the per-attempt audit row so admins
      // see exactly what came back.
      res.setHeader("authorization", "Bearer leaked-token-shouldnt-be-here");
      res.setHeader("set-cookie", "sess=secret; HttpOnly");
      res.setHeader("x-internal-debug", "kept-on-attempt-row");
      res.writeHead(200);
      res.end("{}");
    };
    seedDue();

    await flushPending();
    expect(attemptInserts.length).toBe(1);
    const insert = attemptInserts[0]!;
    const respHeaders = JSON.parse(insert.params[7] as string);

    // Allow-listed headers are present
    expect(respHeaders["content-type"]).toMatch(/application\/json/);
    expect(respHeaders["x-request-id"]).toBe("rid-1");
    // Headers the deliveries-row writer would have dropped are
    // EXPLICITLY preserved verbatim on the per-attempt audit row —
    // this is what gives admins the exact view of what came back.
    expect(respHeaders["authorization"]).toBe("Bearer leaked-token-shouldnt-be-here");
    expect(respHeaders["set-cookie"]).toContain("sess=secret");
    expect(respHeaders["x-internal-debug"]).toBe("kept-on-attempt-row");
  });

  it("captures the local error string (no response_code) when the fetch itself fails", async () => {
    // Point the seeded delivery at a port that will refuse the
    // connection. We close the server first so listen-port reuse
    // gives ECONNREFUSED rather than a real HTTP response.
    seedDue();
    seeded!.url = baseUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // Re-open a no-op server so afterEach close() doesn't throw, but
    // bind it to a different port so the seeded URL still refuses.
    server = http.createServer((_req, res) => { res.end(); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));

    await flushPending();

    expect(attemptInserts.length).toBe(1);
    const insert = attemptInserts[0]!;
    // attempt_number is still 1 (newAttempts = 0 + 1)
    expect(insert.params[1]).toBe(1);
    // No response_code on a network failure
    expect(insert.params[6]).toBeNull();
    // error string is populated
    expect(typeof insert.params[10]).toBe("string");
    expect((insert.params[10] as string).length).toBeGreaterThan(0);
    // Outcome write should be a retry (single failure < MAX_ATTEMPTS).
    expect(outcomeWrites.length).toBe(1);
    expect(outcomeWrites[0]!.text.startsWith("update webhook_deliveries set status='retry'")).toBe(true);
  });
});
