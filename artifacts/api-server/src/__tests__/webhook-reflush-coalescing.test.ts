import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ─── What this locks in ──────────────────────────────────────────────────
// Task #196 made flushPending() coalesce: if a second flushPending() call
// arrives while a flush is mid-flight (the common case — one API request
// emits several webhook events back-to-back, e.g. POSTing 3 receipts in a
// single billing payment), the in-progress flush sets `pendingReflush` and
// re-enters its claim loop on the next do/while iteration. The rows enqueued
// AFTER the first SELECT therefore ship on the same flush cycle instead of
// waiting up to 15s for the periodic sweep.
//
// The only existing coverage is the slow (~9s) billing-payment integration
// test, which is easy to confuse with unrelated flakiness. This test drives
// the race directly: it pauses the first flushPending() inside its claim
// SELECT, fires a second flushPending() during that pause, releases the
// first, and asserts the second batch ships on the same cycle WITHOUT any
// further flushPending() trigger — purely via the internal reflush loop.

type ClaimRow = {
  id: number;
  subscription_id: number;
  event_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  url: string;
  secret: string;
  active: boolean;
  branch_id: number | null;
};

// SQL flattener — same trick as webhook-redeliver.test.ts so we can route on
// the literal text drizzle is about to send without standing up a real DB.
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
function compile(q: any): string {
  const t: string[] = []; const p: any[] = [];
  flatten(q, t, p);
  return t.join("").toLowerCase().replace(/\s+/g, " ").trim();
}

// Per-test mutable state, reset in beforeEach. Each call index into the
// atomic-claim SELECT returns the corresponding batch; index 0 pauses on a
// gate the test controls so it can interleave a second flushPending() call.
let claimBatches: ClaimRow[][] = [];
let claimCallCount = 0;
let firstClaimGate: Promise<void> = Promise.resolve();
let releaseFirstClaim: () => void = () => {};
let firstClaimReached: Promise<void> = Promise.resolve();
let signalFirstClaimReached: () => void = () => {};

const executeMock = vi.fn(async (q: any) => {
  const text = compile(q);
  // The atomic claim: `WITH locked AS (... FOR UPDATE SKIP LOCKED) UPDATE
  // webhook_deliveries ... RETURNING ...`. This is the SELECT a racing emit
  // must NOT block on — we pause the first one to drive the race.
  if (text.includes("with locked")) {
    const idx = claimCallCount++;
    if (idx === 0) {
      signalFirstClaimReached();
      await firstClaimGate;
    }
    return { rows: claimBatches[idx] ?? [] };
  }
  // Everything else (stuck-worker sweep, per-attempt INSERT, outcome UPDATE)
  // is a harmless no-op for this test — successful deliveries never touch the
  // failure-alert SELECT, so no other return value matters.
  return { rows: [] };
});

vi.mock("@workspace/db", () => ({
  db: { execute: (q: any) => executeMock(q) },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import { flushPending } from "../services/public-api/webhooks";

function makeRow(id: number, eventId: string): ClaimRow {
  return {
    id,
    subscription_id: 1,
    event_id: eventId,
    event_type: "patient.created",
    payload: { patientId: id },
    attempts: 0,
    url: "https://partner.example.com/hook",
    secret: "whsec_x",
    active: true,
    branch_id: null,
  };
}

let shippedEventIds: string[] = [];

beforeEach(() => {
  claimBatches = [];
  claimCallCount = 0;
  shippedEventIds = [];
  executeMock.mockClear();
  firstClaimGate = new Promise<void>((res) => { releaseFirstClaim = res; });
  firstClaimReached = new Promise<void>((res) => { signalFirstClaimReached = res; });

  // Mock global fetch: every partner POST succeeds (200). Record the
  // outbound event id so we can assert which deliveries actually shipped.
  vi.stubGlobal("fetch", vi.fn(async (_url: string, opts: any) => {
    const parsed = JSON.parse(String(opts?.body ?? "{}"));
    shippedEventIds.push(parsed.id);
    return {
      status: 200,
      text: async () => "ok",
      headers: new Headers({ "content-type": "application/json" }),
    } as unknown as Response;
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("flushPending re-flush coalescing", () => {
  it("ships a batch enqueued mid-flush on the same cycle without re-triggering", async () => {
    // Batch 0 is claimed by the first pass (paused). Batch 1 represents rows
    // enqueued by the racing emit — they must ship via the internal reflush.
    claimBatches = [
      [makeRow(1, "evt_batch0")],
      [makeRow(2, "evt_batch1")],
    ];

    // 1) Start the first flush. It enters runFlushPass, hits the claim
    //    SELECT, and parks on firstClaimGate (flushing === true).
    const p1 = flushPending();
    await firstClaimReached;

    // 2) A second emit races in WHILE the first flush is mid-claim. It must
    //    NOT start its own pass — it sets pendingReflush and returns the
    //    empty zero-result immediately.
    const p2Result = await flushPending();
    expect(p2Result).toEqual({ delivered: 0, failed: 0, retried: 0 });

    // At this point only the first claim has been issued; the racing emit did
    // not start a competing pass.
    expect(claimCallCount).toBe(1);

    // 3) Release the first claim. The first flush finishes pass 0, sees
    //    pendingReflush, and loops into pass 1 — all inside the SAME p1 call.
    releaseFirstClaim();
    const r1 = await p1;

    // The coalesced reflush ran a second claim pass and shipped batch 1
    // without anyone calling flushPending() a third time.
    expect(claimCallCount).toBe(2);
    expect(shippedEventIds).toEqual(["evt_batch0", "evt_batch1"]);
    expect(r1).toEqual({ delivered: 2, failed: 0, retried: 0 });
  });

  it("does not re-enter when no emit races the in-flight flush", async () => {
    // Single batch, no racing emit: the do/while runs exactly one pass.
    claimBatches = [[makeRow(1, "evt_solo")]];

    const p1 = flushPending();
    await firstClaimReached;
    releaseFirstClaim();
    const r1 = await p1;

    expect(claimCallCount).toBe(1);
    expect(shippedEventIds).toEqual(["evt_solo"]);
    expect(r1).toEqual({ delivered: 1, failed: 0, retried: 0 });
  });
});
