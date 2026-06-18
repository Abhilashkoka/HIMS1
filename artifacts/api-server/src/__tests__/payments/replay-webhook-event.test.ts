import { describe, it, expect, vi, beforeEach } from "vitest";
import type { GatewayAdapter, ParsedWebhookEvent } from "../../services/payments/types";

vi.mock("../../services/vc/subscriptions", () => ({
  activateSubscription: vi.fn(),
}));
vi.mock("../../services/vc/appointments", () => ({
  markAppointmentPaid: vi.fn(),
  releaseAppointmentForFailedPayment: vi.fn(),
}));
vi.mock("../../services/ipd/bed-blocking", () => ({
  blockBedOnPayment: vi.fn(),
}));
vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// readSecretOptional is consulted by verifyWebhookAgainstSettings; return a
// stable non-null secret so the candidate settings row is considered usable.
vi.mock("../../services/payments/secret-store", () => ({
  readSecretOptional: () => "test-secret",
}));

vi.mock("drizzle-orm", () => ({
  and: (...preds: unknown[]) => preds,
  eq: (col: { name?: string }, val: unknown) => ({ col: col?.name, val }),
  sql: (strings: TemplateStringsArray, ...vals: unknown[]) => ({ strings, vals }),
}));

// Identifiable table stubs: `from(table)` / `insert(table)` / `update(table)`
// can read `table.__table` to route the operation, while column access
// (`table.id`) still yields a `{ name, table }` object for the drizzle mocks.
function idTable(name: string): any {
  return new Proxy(
    { __table: name },
    {
      get: (_t, prop) =>
        prop === "__table" ? name : { name: String(prop), table: name },
    },
  );
}

let webhookRow: Record<string, any> | null = null;
let intentRow: Record<string, any> | null = null;
let settingsRows: Array<Record<string, any>> = [];
let webhookInserts: Array<Record<string, unknown>> = [];
let webhookUpdates: Array<Record<string, unknown>> = [];
let intentUpdates: Array<Record<string, unknown>> = [];
let txnInserts: Array<Record<string, unknown>> = [];

vi.mock("@workspace/db", () => {
  const db = {
    select: (_cols?: unknown) => ({
      from: (table: any) => ({
        where: () => {
          const t = table.__table;
          if (t === "payment_webhook_events") {
            return Promise.resolve(webhookRow ? [webhookRow] : []);
          }
          if (t === "payment_intents") {
            return Promise.resolve(intentRow ? [intentRow] : []);
          }
          if (t === "payment_gateway_settings") {
            return Promise.resolve(settingsRows);
          }
          return Promise.resolve([]);
        },
      }),
    }),
    insert: (table: any) => ({
      values: (row: Record<string, unknown>) => {
        const t = table.__table;
        if (t === "payment_webhook_events") webhookInserts.push(row);
        if (t === "payment_transactions") txnInserts.push(row);
        return Promise.resolve();
      },
    }),
    update: (table: any) => ({
      set: (data: Record<string, unknown>) => {
        const t = table.__table;
        if (t === "payment_webhook_events") {
          webhookUpdates.push(data);
          if (webhookRow) Object.assign(webhookRow, data);
        }
        if (t === "payment_intents") intentUpdates.push(data);
        return { where: () => Promise.resolve() };
      },
    }),
  };
  return {
    db,
    paymentIntentsTable: idTable("payment_intents"),
    paymentTransactionsTable: idTable("payment_transactions"),
    paymentRefundsTable: idTable("payment_refunds"),
    paymentWebhookEventsTable: idTable("payment_webhook_events"),
    paymentsGatewaySettingsTable: idTable("payment_gateway_settings"),
  };
});

let verifyResult = true;
function makeFakeAdapter(parsed: ParsedWebhookEvent): GatewayAdapter {
  return {
    gateway: "razorpay",
    parseWebhookEvent: () => parsed,
    verifyWebhookSignature: () => verifyResult,
    createOrder: vi.fn(),
    refund: vi.fn(),
    verifyCredentials: vi.fn(),
  };
}

let adapterToReturn: GatewayAdapter | null = null;
vi.mock("../../services/payments/gateway-router", () => ({
  getAdapter: () => adapterToReturn,
  resolveGateway: vi.fn(),
}));

import {
  replayWebhookEvent,
  WebhookEventNotFoundError,
  WebhookReplayUnverifiableError,
} from "../../services/payments/service";

const CAPTURED_EVENT: ParsedWebhookEvent = {
  eventId: "evt_stuck",
  eventType: "payment.captured",
  gatewayOrderId: "order_abc",
  gatewayTxnId: "pay_xyz",
  amount: 500000,
  currency: "INR",
  raw: { reconciled: false },
};

function configuredSettingsRow() {
  return {
    gateway: "razorpay",
    enabled: true,
    webhookSecretRef: "RZP_WEBHOOK_SECRET",
    secretRef: "RZP_KEY_SECRET",
    keyIdMasked: "rzp_test_xxx",
    mode: "test",
    orgId: 1,
    branchId: null,
  };
}

beforeEach(() => {
  webhookRow = null;
  intentRow = null;
  settingsRows = [];
  webhookInserts = [];
  webhookUpdates = [];
  intentUpdates = [];
  txnInserts = [];
  adapterToReturn = null;
  verifyResult = true;
});

describe("replayWebhookEvent", () => {
  it("re-verifies the stored signature, then re-links a stuck event to a now-existing intent (no duplicate row)", async () => {
    webhookRow = {
      id: 7,
      gateway: "razorpay",
      eventId: "evt_stuck",
      eventType: "payment.captured",
      orgId: 1,
      branchId: null,
      intentId: null,
      payload: { reconciled: false },
      rawBody: Buffer.from(JSON.stringify({ reconciled: false })).toString("base64"),
      signatureHeaders: { "x-razorpay-signature": "abc123" },
      processingStatus: "ignored",
      processingError: "No matching intent",
      processedAt: null,
    };
    intentRow = {
      id: 42,
      orgId: 1,
      branchId: 3,
      gateway: "razorpay",
      amount: 500000,
      currency: "INR",
      status: "created",
      linkedEntityType: null,
      linkedEntityId: null,
      metadata: {},
    };
    settingsRows = [configuredSettingsRow()];
    adapterToReturn = makeFakeAdapter(CAPTURED_EVENT);
    verifyResult = true;

    const result = await replayWebhookEvent({ eventRowId: 7, orgId: 1 });

    // Idempotency: never inserts a second payment_webhook_events row.
    expect(webhookInserts).toHaveLength(0);

    expect(result.previousStatus).toBe("ignored");
    expect(result.processingStatus).toBe("processed");
    expect(result.intentId).toBe(42);

    // Attribution update carried the newly resolved intent + its branch.
    const attribution = webhookUpdates.find((u) => u.intentId === 42);
    expect(attribution).toBeTruthy();
    expect(attribution?.branchId).toBe(3);

    // The intent advanced to succeeded and a txn was recorded.
    expect(intentUpdates.some((u) => u.status === "succeeded")).toBe(true);
    expect(txnInserts).toHaveLength(1);
  });

  it("fails closed (no_verification_inputs) for a legacy row with no captured raw body/headers", async () => {
    webhookRow = {
      id: 8,
      gateway: "razorpay",
      eventId: "evt_legacy",
      eventType: "payment.captured",
      orgId: 1,
      branchId: null,
      intentId: null,
      payload: { reconciled: false },
      rawBody: null, // legacy: predates raw-payload capture
      signatureHeaders: null,
      processingStatus: "ignored",
      processingError: "No matching intent",
      processedAt: null,
    };
    intentRow = { id: 42, orgId: 1, branchId: 3, gateway: "razorpay", amount: 500000, currency: "INR", status: "created", linkedEntityType: null, linkedEntityId: null, metadata: {} };
    settingsRows = [configuredSettingsRow()];
    adapterToReturn = makeFakeAdapter(CAPTURED_EVENT);

    await expect(
      replayWebhookEvent({ eventRowId: 8, orgId: 1 }),
    ).rejects.toMatchObject({
      name: "WebhookReplayUnverifiableError",
      reason: "no_verification_inputs",
    });

    // No payment state was touched.
    expect(webhookInserts).toHaveLength(0);
    expect(webhookUpdates).toHaveLength(0);
    expect(intentUpdates).toHaveLength(0);
    expect(txnInserts).toHaveLength(0);
  });

  it("fails closed (signature_mismatch) when the stored signature no longer verifies (rotated secret)", async () => {
    webhookRow = {
      id: 10,
      gateway: "razorpay",
      eventId: "evt_rotated",
      eventType: "payment.captured",
      orgId: 1,
      branchId: null,
      intentId: null,
      payload: { reconciled: false },
      rawBody: Buffer.from(JSON.stringify({ reconciled: false })).toString("base64"),
      signatureHeaders: { "x-razorpay-signature": "stale" },
      processingStatus: "ignored",
      processingError: "No matching intent",
      processedAt: null,
    };
    intentRow = { id: 42, orgId: 1, branchId: 3, gateway: "razorpay", amount: 500000, currency: "INR", status: "created", linkedEntityType: null, linkedEntityId: null, metadata: {} };
    settingsRows = [configuredSettingsRow()];
    adapterToReturn = makeFakeAdapter(CAPTURED_EVENT);
    verifyResult = false; // secret rotated — HMAC no longer matches

    const err = await replayWebhookEvent({ eventRowId: 10, orgId: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(WebhookReplayUnverifiableError);
    expect(err.reason).toBe("signature_mismatch");

    // No payment state was touched.
    expect(webhookUpdates).toHaveLength(0);
    expect(intentUpdates).toHaveLength(0);
    expect(txnInserts).toHaveLength(0);
  });

  it("succeeds once verification inputs are present AND the secret matches (the corrected-secret path)", async () => {
    webhookRow = {
      id: 11,
      gateway: "razorpay",
      eventId: "evt_fixed",
      eventType: "payment.captured",
      orgId: 1,
      branchId: null,
      intentId: null,
      payload: { reconciled: false },
      rawBody: Buffer.from(JSON.stringify({ reconciled: false })).toString("base64"),
      signatureHeaders: { "x-razorpay-signature": "good" },
      processingStatus: "ignored",
      processingError: "No matching intent",
      processedAt: null,
    };
    intentRow = { id: 55, orgId: 1, branchId: 3, gateway: "razorpay", amount: 500000, currency: "INR", status: "created", linkedEntityType: null, linkedEntityId: null, metadata: {} };
    settingsRows = [configuredSettingsRow()];
    adapterToReturn = makeFakeAdapter({ ...CAPTURED_EVENT, eventId: "evt_fixed" });
    verifyResult = true;

    const result = await replayWebhookEvent({ eventRowId: 11, orgId: 1 });
    expect(result.processingStatus).toBe("processed");
    expect(result.intentId).toBe(55);
    expect(txnInserts).toHaveLength(1);
  });

  it("throws WebhookEventNotFoundError when the event is not in the caller's org", async () => {
    webhookRow = null;
    await expect(
      replayWebhookEvent({ eventRowId: 999, orgId: 1 }),
    ).rejects.toBeInstanceOf(WebhookEventNotFoundError);
  });

  it("stays 'ignored' (verified but still no matching intent)", async () => {
    webhookRow = {
      id: 9,
      gateway: "razorpay",
      eventId: "evt_orphan",
      eventType: "payment.captured",
      orgId: 1,
      branchId: null,
      intentId: null,
      payload: {},
      rawBody: Buffer.from(JSON.stringify({})).toString("base64"),
      signatureHeaders: { "x-razorpay-signature": "ok" },
      processingStatus: "ignored",
      processingError: "No matching intent",
      processedAt: null,
    };
    intentRow = null; // still no matching intent
    settingsRows = [configuredSettingsRow()];
    adapterToReturn = makeFakeAdapter({
      eventId: "evt_orphan",
      eventType: "payment.captured",
      gatewayOrderId: "order_missing",
      gatewayTxnId: "pay_missing",
      amount: 1000,
      currency: "INR",
      raw: {},
    });
    verifyResult = true;

    const result = await replayWebhookEvent({ eventRowId: 9, orgId: 1 });

    expect(webhookInserts).toHaveLength(0);
    expect(result.intentId).toBeUndefined();
    expect(result.processingStatus).toBe("ignored");
    expect(result.processingError).toBe("No matching intent");
  });
});
