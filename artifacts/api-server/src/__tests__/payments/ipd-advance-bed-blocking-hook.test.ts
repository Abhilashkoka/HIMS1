import { describe, it, expect, vi, beforeEach } from "vitest";
import type { GatewayAdapter, ParsedWebhookEvent } from "../../services/payments/types";

const blockBedOnPaymentMock = vi.fn();
vi.mock("../../services/ipd/bed-blocking", () => ({
  blockBedOnPayment: (...args: unknown[]) => blockBedOnPaymentMock(...args),
}));

vi.mock("../../services/vc/subscriptions", () => ({
  activateSubscription: vi.fn(),
}));
vi.mock("../../services/vc/appointments", () => ({
  markAppointmentPaid: vi.fn(),
  releaseAppointmentForFailedPayment: vi.fn(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

let capturedIntent: Record<string, unknown> | null = null;
let updateSets: Array<Record<string, unknown>> = [];

vi.mock("drizzle-orm", () => ({
  and: (...preds: unknown[]) => preds,
  eq: (col: { name: string }, val: unknown) => ({ col: col.name, val }),
  sql: (strings: TemplateStringsArray, ...vals: unknown[]) => ({ strings, vals }),
}));

vi.mock("@workspace/db", async () => {
  const { fakeTable } = await import("../helpers/db-test-stubs");
  return {
    db: {
      select: (_cols?: unknown) => ({
        from: () => ({
          where: () => Promise.resolve(capturedIntent ? [capturedIntent] : []),
        }),
      }),
      insert: () => ({
        values: (row: Record<string, unknown>) => ({
          returning: () => Promise.resolve([{ id: 1, ...row }]),
          onConflictDoNothing: () => ({
            returning: () => Promise.resolve([{ id: 1, ...row }]),
          }),
        }),
      }),
      update: () => ({
        set: (data: Record<string, unknown>) => {
          updateSets.push(data);
          return {
            where: () => Promise.resolve(),
          };
        },
      }),
    },
    paymentIntentsTable: fakeTable("payment_intents"),
    paymentTransactionsTable: fakeTable("payment_transactions"),
    paymentRefundsTable: fakeTable("payment_refunds"),
    paymentWebhookEventsTable: fakeTable("payment_webhook_events"),
  };
});

vi.mock("../../services/payments/gateway-router", () => ({
  resolveGateway: vi.fn(),
}));

import { ingestWebhook } from "../../services/payments/service";

function makeFakeAdapter(parsed: ParsedWebhookEvent): GatewayAdapter {
  return {
    gateway: "razorpay",
    parseWebhookEvent: () => parsed,
    verifyWebhookSignature: () => true,
    createOrder: vi.fn(),
    refund: vi.fn(),
    verifyCredentials: vi.fn(),
  };
}

beforeEach(() => {
  capturedIntent = null;
  updateSets = [];
  blockBedOnPaymentMock.mockReset();
  blockBedOnPaymentMock.mockResolvedValue({
    deposit: { id: 42 },
    receiptId: 99,
    receiptNumber: "RCP/2026/HQ/0001",
  });
});

describe("ipd_advance linked-entity hook", () => {
  it("calls blockBedOnPayment with correct args including patientId when a captured webhook has linkedEntityType=ipd_advance", async () => {
    capturedIntent = {
      id: 10,
      orgId: 1,
      branchId: 2,
      gateway: "razorpay",
      amount: 500000,
      currency: "INR",
      status: "created",
      linkedEntityType: "ipd_advance",
      linkedEntityId: 77,
      patientId: 5,
      metadata: { bedBlockingRequestId: 77 },
      createdBy: 3,
    };

    const adapter = makeFakeAdapter({
      eventId: "evt_123",
      eventType: "payment.captured",
      gatewayOrderId: "order_abc",
      gatewayTxnId: "pay_xyz",
      amount: 500000,
      currency: "INR",
      raw: {},
    });

    await ingestWebhook({
      gateway: "razorpay",
      adapter,
      signatureVerified: true,
      rawJson: {},
      orgId: 1,
      branchId: null,
    });

    expect(blockBedOnPaymentMock).toHaveBeenCalledTimes(1);
    expect(blockBedOnPaymentMock).toHaveBeenCalledWith({
      bedBlockingRequestId: 77,
      amountMajor: 5000,
      paymentMode: "online",
      paymentReference: "intent:10",
      orgId: 1,
      branchId: 2,
      cashierId: 3,
      patientId: 5,
      notifyStaffRealtime: true,
    });
  });

  it("falls back to linkedEntityId when metadata.bedBlockingRequestId is missing", async () => {
    capturedIntent = {
      id: 20,
      orgId: 1,
      branchId: null,
      gateway: "stripe",
      amount: 100000,
      currency: "INR",
      status: "created",
      linkedEntityType: "ipd_advance",
      linkedEntityId: 55,
      patientId: 8,
      metadata: {},
      createdBy: null,
    };

    const adapter = makeFakeAdapter({
      eventId: "evt_456",
      eventType: "payment.captured",
      gatewayOrderId: "pi_def",
      gatewayTxnId: "pi_def",
      amount: 100000,
      currency: "INR",
      raw: {},
    });

    await ingestWebhook({
      gateway: "stripe",
      adapter,
      signatureVerified: true,
      rawJson: {},
      orgId: 1,
      branchId: null,
    });

    expect(blockBedOnPaymentMock).toHaveBeenCalledTimes(1);
    expect(blockBedOnPaymentMock).toHaveBeenCalledWith(
      expect.objectContaining({ bedBlockingRequestId: 55 }),
    );
  });

  it("does NOT call blockBedOnPayment for non-ipd_advance intents", async () => {
    capturedIntent = {
      id: 30,
      orgId: 1,
      branchId: null,
      gateway: "razorpay",
      amount: 200000,
      currency: "INR",
      status: "created",
      linkedEntityType: "vc_subscription",
      linkedEntityId: 99,
      patientId: 12,
      metadata: {},
      createdBy: null,
    };

    const adapter = makeFakeAdapter({
      eventId: "evt_789",
      eventType: "payment.captured",
      gatewayOrderId: "order_ghi",
      gatewayTxnId: "pay_ghi",
      amount: 200000,
      currency: "INR",
      raw: {},
    });

    await ingestWebhook({
      gateway: "razorpay",
      adapter,
      signatureVerified: true,
      rawJson: {},
      orgId: 1,
      branchId: null,
    });

    expect(blockBedOnPaymentMock).not.toHaveBeenCalled();
  });

  it("does NOT call blockBedOnPayment on payment.failed events", async () => {
    capturedIntent = {
      id: 40,
      orgId: 1,
      branchId: null,
      gateway: "razorpay",
      amount: 500000,
      currency: "INR",
      status: "created",
      linkedEntityType: "ipd_advance",
      linkedEntityId: 77,
      patientId: 5,
      metadata: { bedBlockingRequestId: 77 },
      createdBy: 3,
    };

    const adapter = makeFakeAdapter({
      eventId: "evt_fail",
      eventType: "payment.failed",
      gatewayOrderId: "order_fail",
      amount: 500000,
      currency: "INR",
      failureReason: "insufficient_funds",
      raw: {},
    });

    await ingestWebhook({
      gateway: "razorpay",
      adapter,
      signatureVerified: true,
      rawJson: {},
      orgId: 1,
      branchId: null,
    });

    expect(blockBedOnPaymentMock).not.toHaveBeenCalled();
  });

  it("does not throw when blockBedOnPayment rejects (best-effort)", async () => {
    blockBedOnPaymentMock.mockRejectedValue(new Error("DB down"));

    capturedIntent = {
      id: 50,
      orgId: 1,
      branchId: null,
      gateway: "razorpay",
      amount: 300000,
      currency: "INR",
      status: "created",
      linkedEntityType: "ipd_advance",
      linkedEntityId: 88,
      patientId: 7,
      metadata: { bedBlockingRequestId: 88 },
      createdBy: null,
    };

    const adapter = makeFakeAdapter({
      eventId: "evt_err",
      eventType: "payment.captured",
      gatewayOrderId: "order_err",
      gatewayTxnId: "pay_err",
      amount: 300000,
      currency: "INR",
      raw: {},
    });

    await expect(
      ingestWebhook({
        gateway: "razorpay",
        adapter,
        signatureVerified: true,
        rawJson: {},
        orgId: 1,
        branchId: null,
      }),
    ).resolves.not.toThrow();

    expect(blockBedOnPaymentMock).toHaveBeenCalledTimes(1);
  });

  it("rejects underpayment via blockBedOnPayment (minimum advance guard)", async () => {
    blockBedOnPaymentMock.mockRejectedValue(
      new Error("Minimum advance required is 5000"),
    );

    capturedIntent = {
      id: 60,
      orgId: 1,
      branchId: null,
      gateway: "razorpay",
      amount: 100000,
      currency: "INR",
      status: "created",
      linkedEntityType: "ipd_advance",
      linkedEntityId: 90,
      patientId: 5,
      metadata: { bedBlockingRequestId: 90 },
      createdBy: null,
    };

    const adapter = makeFakeAdapter({
      eventId: "evt_underpay",
      eventType: "payment.captured",
      gatewayOrderId: "order_underpay",
      gatewayTxnId: "pay_underpay",
      amount: 100000,
      currency: "INR",
      raw: {},
    });

    await expect(
      ingestWebhook({
        gateway: "razorpay",
        adapter,
        signatureVerified: true,
        rawJson: {},
        orgId: 1,
        branchId: null,
      }),
    ).resolves.not.toThrow();

    expect(blockBedOnPaymentMock).toHaveBeenCalledTimes(1);
    expect(blockBedOnPaymentMock).toHaveBeenCalledWith(
      expect.objectContaining({ amountMajor: 1000, patientId: 5 }),
    );
  });

  it("passes patientId so blockBedOnPayment can reject patient mismatch", async () => {
    blockBedOnPaymentMock.mockRejectedValue(
      new Error("Patient mismatch: intent patient 99 does not own bed blocking request 77"),
    );

    capturedIntent = {
      id: 70,
      orgId: 1,
      branchId: null,
      gateway: "razorpay",
      amount: 500000,
      currency: "INR",
      status: "created",
      linkedEntityType: "ipd_advance",
      linkedEntityId: 77,
      patientId: 99,
      metadata: { bedBlockingRequestId: 77 },
      createdBy: null,
    };

    const adapter = makeFakeAdapter({
      eventId: "evt_mismatch",
      eventType: "payment.captured",
      gatewayOrderId: "order_mismatch",
      gatewayTxnId: "pay_mismatch",
      amount: 500000,
      currency: "INR",
      raw: {},
    });

    await expect(
      ingestWebhook({
        gateway: "razorpay",
        adapter,
        signatureVerified: true,
        rawJson: {},
        orgId: 1,
        branchId: null,
      }),
    ).resolves.not.toThrow();

    expect(blockBedOnPaymentMock).toHaveBeenCalledTimes(1);
    expect(blockBedOnPaymentMock).toHaveBeenCalledWith(
      expect.objectContaining({ patientId: 99 }),
    );
  });
});
