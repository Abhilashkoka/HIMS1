import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Unit tests for `services/payment-reconciler.ts`. We stub `@workspace/db`
// with an in-memory rows array and stub drizzle-orm's helpers so the
// SQL filter the worker emits is actually exercised against those rows.

type MockRow = {
  id: number;
  status: string;
  gateway: string;
  updatedAt: Date;
};

let mockRows: MockRow[] = [];
let lastAppliedLimit = 0;

vi.mock("drizzle-orm", () => ({
  and: (...preds: Array<(row: any) => boolean>) =>
    (row: any) => preds.every((p) => p(row)),
  inArray: (col: any, arr: any[]) =>
    (row: any) => arr.includes(row[col.name]),
  lt: (col: any, val: any) =>
    (row: any) => row[col.name] < val,
  eq: (col: any, val: any) =>
    (row: any) => row[col.name] === val,
}));

vi.mock("@workspace/db", async () => {
  const { fakeTable } = await import("../helpers/db-test-stubs");
  return {
    db: {
      select: () => ({
        from: () => ({
          where: (pred: (row: any) => boolean) => ({
            limit: (n: number) => {
              lastAppliedLimit = n;
              return Promise.resolve(mockRows.filter(pred).slice(0, n));
            },
          }),
        }),
      }),
    },
    paymentIntentsTable: fakeTable("payment_intents"),
  };
});

const reconcileIntentMock = vi.fn();
const expireStaleIntentsMock = vi.fn();
vi.mock("../../services/payments/service", () => ({
  reconcileIntent: (args: { intentId: number; orgId?: number }) =>
    reconcileIntentMock(args),
  expireStaleIntents: () => expireStaleIntentsMock(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  runReconcilerOnce,
  startPaymentReconciler,
  stopPaymentReconciler,
} from "../../services/payment-reconciler";

beforeEach(() => {
  reconcileIntentMock.mockReset();
  expireStaleIntentsMock.mockReset();
  expireStaleIntentsMock.mockResolvedValue({ expired: 0 });
  mockRows = [];
  lastAppliedLimit = 0;
});

afterEach(() => {
  // `start` is module-level — release the singleton interval.
  stopPaymentReconciler();
  vi.useRealTimers();
});

describe("payment-reconciler — SQL filter", () => {
  it("only picks intents older than the 10-minute threshold and in non-terminal statuses", async () => {
    const now = Date.now();
    mockRows = [
      { id: 100, status: "requires_action", gateway: "payu",    updatedAt: new Date(now - 11 * 60_000) },
      { id: 104, status: "processing",      gateway: "payu",    updatedAt: new Date(now - 30 * 60_000) },
      { id: 103, status: "created",         gateway: "phonepe", updatedAt: new Date(now - 60 * 60_000) },
      // Reconcilable status but inside the 10-min window.
      { id: 101, status: "requires_action", gateway: "payu",    updatedAt: new Date(now - 1  * 60_000) },
      // Old but already terminal.
      { id: 102, status: "succeeded",       gateway: "payu",    updatedAt: new Date(now - 30 * 60_000) },
      { id: 105, status: "failed",          gateway: "payu",    updatedAt: new Date(now - 30 * 60_000) },
      { id: 106, status: "canceled",        gateway: "payu",    updatedAt: new Date(now - 30 * 60_000) },
    ];
    reconcileIntentMock.mockResolvedValue({ outcome: "succeeded" });

    await runReconcilerOnce();

    const ids = reconcileIntentMock.mock.calls
      .map((c) => (c[0] as { intentId: number }).intentId)
      .sort((a, b) => a - b);
    expect(ids).toEqual([100, 103, 104]);
  });

  it("uses updatedAt — a freshly-touched intent restarts the 10-min clock", async () => {
    const now = Date.now();
    mockRows = [
      { id: 110, status: "requires_action", gateway: "payu", updatedAt: new Date(now - 30_000) },
    ];
    reconcileIntentMock.mockResolvedValue({ outcome: "succeeded" });

    await runReconcilerOnce();
    expect(reconcileIntentMock).not.toHaveBeenCalled();
  });
});

describe("payment-reconciler — stale-intent expiry", () => {
  it("runs the expiry sweep every tick, before the reconcile scan", async () => {
    mockRows = [];
    expireStaleIntentsMock.mockResolvedValue({ expired: 3 });

    await runReconcilerOnce();

    expect(expireStaleIntentsMock).toHaveBeenCalledTimes(1);
  });

  it("still reconciles remaining stuck intents even when the sweep throws", async () => {
    const now = Date.now();
    mockRows = [
      { id: 500, status: "requires_action", gateway: "payu", updatedAt: new Date(now - 30 * 60_000) },
    ];
    expireStaleIntentsMock.mockRejectedValue(new Error("update failed"));
    reconcileIntentMock.mockResolvedValue({ outcome: "succeeded" });

    await runReconcilerOnce();

    expect(expireStaleIntentsMock).toHaveBeenCalledTimes(1);
    expect(reconcileIntentMock).toHaveBeenCalledTimes(1);
    expect((reconcileIntentMock.mock.calls[0]![0] as { intentId: number }).intentId).toBe(500);
  });
});

describe("payment-reconciler — per-tick cap", () => {
  it("honours the 25-per-tick cap even when far more intents are stuck", async () => {
    const now = Date.now();
    for (let i = 200; i < 250; i++) {
      mockRows.push({
        id: i,
        status: "requires_action",
        gateway: "payu",
        updatedAt: new Date(now - 20 * 60_000),
      });
    }
    reconcileIntentMock.mockResolvedValue({ outcome: "succeeded" });

    await runReconcilerOnce();

    expect(lastAppliedLimit).toBe(25);
    expect(reconcileIntentMock).toHaveBeenCalledTimes(25);
    const ids = reconcileIntentMock.mock.calls.map(
      (c) => (c[0] as { intentId: number }).intentId,
    );
    expect(new Set(ids).size).toBe(25);
    for (const id of ids) {
      expect(id).toBeGreaterThanOrEqual(200);
      expect(id).toBeLessThan(250);
    }
  });
});

describe("payment-reconciler — per-intent backoff", () => {
  it("skips an intent on the next tick after a thrown reconcile, then retries past the backoff window", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    mockRows = [
      { id: 300, status: "requires_action", gateway: "payu", updatedAt: new Date(now - 30 * 60_000) },
    ];

    reconcileIntentMock.mockRejectedValueOnce(new Error("gateway 502"));
    await runReconcilerOnce();
    expect(reconcileIntentMock).toHaveBeenCalledTimes(1);

    // Same id is now in backoff.
    await runReconcilerOnce();
    expect(reconcileIntentMock).toHaveBeenCalledTimes(1);

    // Just shy of the 2-minute backoff — still skipped.
    vi.setSystemTime(new Date(Date.now() + 2 * 60_000 - 1_000));
    await runReconcilerOnce();
    expect(reconcileIntentMock).toHaveBeenCalledTimes(1);

    // Past the backoff — picked up again.
    reconcileIntentMock.mockResolvedValueOnce({ outcome: "succeeded" });
    vi.setSystemTime(new Date(Date.now() + 2_000));
    await runReconcilerOnce();
    expect(reconcileIntentMock).toHaveBeenCalledTimes(2);
  });

  it("also arms backoff on a 'pending' outcome", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    mockRows = [
      { id: 310, status: "requires_action", gateway: "payu", updatedAt: new Date(now - 30 * 60_000) },
    ];
    reconcileIntentMock.mockResolvedValueOnce({ outcome: "pending" });

    await runReconcilerOnce();
    expect(reconcileIntentMock).toHaveBeenCalledTimes(1);

    await runReconcilerOnce();
    expect(reconcileIntentMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT arm backoff on a 'succeeded' outcome", async () => {
    const now = Date.now();
    mockRows = [
      { id: 320, status: "requires_action", gateway: "payu", updatedAt: new Date(now - 30 * 60_000) },
    ];
    reconcileIntentMock.mockResolvedValue({ outcome: "succeeded" });

    await runReconcilerOnce();
    await runReconcilerOnce();
    expect(reconcileIntentMock).toHaveBeenCalledTimes(2);
  });
});

describe("payment-reconciler — lifecycle", () => {
  it("startPaymentReconciler installs an interval; stopPaymentReconciler clears it", async () => {
    vi.useFakeTimers();
    mockRows = [];
    reconcileIntentMock.mockResolvedValue({ outcome: "succeeded" });

    startPaymentReconciler();

    // Drive the scheduled first tick (30s) and at least one full interval (60s).
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    const callsBeforeStop = reconcileIntentMock.mock.calls.length;

    stopPaymentReconciler();

    // Seed work — if the interval is still alive, it would be picked up.
    mockRows = [
      {
        id: 400,
        status: "requires_action",
        gateway: "payu",
        updatedAt: new Date(Date.now() - 30 * 60_000),
      },
    ];

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(reconcileIntentMock.mock.calls.length).toBe(callsBeforeStop);
  });

  it("PAYMENT_RECONCILER_DISABLED=true short-circuits start", async () => {
    vi.useFakeTimers();
    const prev = process.env.PAYMENT_RECONCILER_DISABLED;
    process.env.PAYMENT_RECONCILER_DISABLED = "true";
    try {
      mockRows = [
        {
          id: 410,
          status: "requires_action",
          gateway: "payu",
          updatedAt: new Date(Date.now() - 30 * 60_000),
        },
      ];
      reconcileIntentMock.mockResolvedValue({ outcome: "succeeded" });

      startPaymentReconciler();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(reconcileIntentMock).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.PAYMENT_RECONCILER_DISABLED;
      else process.env.PAYMENT_RECONCILER_DISABLED = prev;
    }
  });
});
