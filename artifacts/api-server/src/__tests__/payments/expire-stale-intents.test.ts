import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Unit tests for `expireStaleIntents` + `resolveIntentTtlMinutes` in
// `services/payments/service.ts`. We stub `@workspace/db` so the UPDATE the
// sweep emits is observable, and stub drizzle-orm helpers to inert markers.

type CapturedUpdate = {
  set?: Record<string, unknown>;
  wherePred?: unknown;
};

let captured: CapturedUpdate = {};
let returningRows: Array<{ id: number }> = [];

vi.mock("drizzle-orm", () => ({
  and: (...preds: unknown[]) => ({ kind: "and", preds }),
  inArray: (col: any, arr: unknown[]) => ({ kind: "inArray", col: col?.name, arr }),
  lt: (col: any, val: unknown) => ({ kind: "lt", col: col?.name, val }),
  eq: (col: any, val: unknown) => ({ kind: "eq", col: col?.name, val }),
  sql: () => ({ kind: "sql" }),
}));

vi.mock("@workspace/db", async () => {
  const { fakeTable } = await import("../helpers/db-test-stubs");
  return {
    db: {
      update: () => ({
        set: (s: Record<string, unknown>) => {
          captured.set = s;
          return {
            where: (pred: unknown) => {
              captured.wherePred = pred;
              return {
                returning: () => Promise.resolve(returningRows),
              };
            },
          };
        },
      }),
    },
    paymentIntentsTable: fakeTable("payment_intents"),
    paymentRefundsTable: fakeTable("payment_refunds"),
    paymentTransactionsTable: fakeTable("payment_transactions"),
    paymentWebhookEventsTable: fakeTable("payment_webhook_events"),
    paymentsGatewaySettingsTable: fakeTable("payments_gateway_settings"),
  };
});

vi.mock("../../services/payments/gateway-router", () => ({
  resolveGateway: vi.fn(),
  getAdapter: vi.fn(),
}));

vi.mock("../../services/payments/secret-store", () => ({
  readSecretOptional: vi.fn(),
}));

import {
  expireStaleIntents,
  resolveIntentTtlMinutes,
} from "../../services/payments/service";

beforeEach(() => {
  captured = {};
  returningRows = [];
  delete process.env.PAYMENT_INTENT_EXPIRY_MINUTES;
});

afterEach(() => {
  delete process.env.PAYMENT_INTENT_EXPIRY_MINUTES;
});

describe("resolveIntentTtlMinutes", () => {
  it("uses the per-gateway TTL (shortest for razorpay)", () => {
    expect(resolveIntentTtlMinutes("razorpay")).toBe(15);
    expect(resolveIntentTtlMinutes("phonepe")).toBe(20);
    expect(resolveIntentTtlMinutes("payu")).toBe(30);
    expect(resolveIntentTtlMinutes("stripe")).toBe(30);
  });

  it("falls back to the default for an unknown gateway", () => {
    expect(resolveIntentTtlMinutes("unknown-gw")).toBe(30);
  });

  it("honours the PAYMENT_INTENT_EXPIRY_MINUTES override for all gateways", () => {
    process.env.PAYMENT_INTENT_EXPIRY_MINUTES = "5";
    expect(resolveIntentTtlMinutes("razorpay")).toBe(5);
    expect(resolveIntentTtlMinutes("stripe")).toBe(5);
  });

  it("ignores a non-positive / non-numeric override", () => {
    process.env.PAYMENT_INTENT_EXPIRY_MINUTES = "0";
    expect(resolveIntentTtlMinutes("razorpay")).toBe(15);
    process.env.PAYMENT_INTENT_EXPIRY_MINUTES = "abc";
    expect(resolveIntentTtlMinutes("razorpay")).toBe(15);
  });
});

describe("expireStaleIntents", () => {
  it("flips only created/requires_action rows past expiresAt to expired", async () => {
    returningRows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const now = new Date("2026-06-19T00:00:00Z");

    const result = await expireStaleIntents({ now });

    expect(result.expired).toBe(3);
    expect(captured.set?.status).toBe("expired");
    expect(typeof captured.set?.failureReason).toBe("string");

    // The where predicate is an `and(inArray(status,...), lt(expiresAt, now))`.
    const pred = captured.wherePred as { kind: string; preds: any[] };
    expect(pred.kind).toBe("and");
    const inArrayPred = pred.preds.find((p) => p.kind === "inArray");
    expect(inArrayPred.col).toBe("status");
    expect(inArrayPred.arr).toEqual(["created", "requires_action"]);
    const ltPred = pred.preds.find((p) => p.kind === "lt");
    expect(ltPred.col).toBe("expiresAt");
    expect(ltPred.val).toBe(now);
  });

  it("returns expired:0 when nothing is stale (idempotent re-run)", async () => {
    returningRows = [];
    const result = await expireStaleIntents();
    expect(result.expired).toBe(0);
  });
});
