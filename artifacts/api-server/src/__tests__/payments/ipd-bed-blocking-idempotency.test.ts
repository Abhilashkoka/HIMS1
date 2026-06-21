import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../services/public-api/domain-events", () => ({
  emitAdvanceDepositReceived: vi.fn(),
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ col, val }),
  sql: (strings: TemplateStringsArray, ...vals: unknown[]) => ({
    strings,
    vals,
  }),
}));

interface FakeRequest {
  id: number;
  patientId: number;
  bedId: number;
  status: string;
  advanceRequired: string;
  advanceCollected: string;
  expiresAt: Date | null;
}

interface FakeDeposit {
  id: number;
  depositNumber: string;
  patientId: number;
  admissionId: number | null;
  bedBlockingId: number | null;
  depositType: string;
  amount: string;
  paymentMode: string;
  paymentReference: string | null;
  receiptId: number | null;
  createdAt: Date | null;
}

interface FakeReceipt {
  id: number;
  receiptNumber: string;
}

const state = vi.hoisted(() => ({
  request: null as unknown as FakeRequest,
  deposits: [] as FakeDeposit[],
  receipts: [] as FakeReceipt[],
  depositInserts: 0,
  receiptInserts: 0,
  bedUpdates: 0,
  seq: 0,
  nextId: 1,
}));

vi.mock("@workspace/db", () => {
  const tbl = (name: string) =>
    new Proxy(
      { __name: name },
      { get: (t, prop) => (prop === "__name" ? name : { name: String(prop), table: name }) },
    );

  const bedBlockingRequestsTable = tbl("bed_blocking_requests");
  const ipdAdvanceDepositsTable = tbl("ipd_advance_deposits");
  const ipdDepositLedgerTable = tbl("ipd_deposit_ledger");
  const bedsTable = tbl("beds");
  const paymentReceiptsTable = tbl("payment_receipts");

  function selectFor(name: string) {
    switch (name) {
      case "bed_blocking_requests":
        return state.request ? [state.request] : [];
      case "ipd_advance_deposits":
        return state.deposits.filter(
          (d) => d.bedBlockingId === state.request.id,
        );
      case "payment_receipts":
        return state.receipts.slice();
      default:
        return [];
    }
  }

  const db = {
    select: () => {
      let tableName = "";
      const chain: Record<string, unknown> = {
        from: (t: { __name: string }) => {
          tableName = t.__name;
          return chain;
        },
        where: () => Promise.resolve(selectFor(tableName)),
      };
      return chain;
    },
    insert: (t: { __name: string }) => ({
      values: (row: Record<string, unknown>) => ({
        returning: () => {
          const id = state.nextId++;
          if (t.__name === "ipd_advance_deposits") {
            state.depositInserts++;
            const deposit: FakeDeposit = {
              id,
              depositNumber: String(row.depositNumber ?? ""),
              patientId: Number(row.patientId),
              admissionId: (row.admissionId as number | null) ?? null,
              bedBlockingId: (row.bedBlockingId as number | null) ?? null,
              depositType: String(row.depositType ?? ""),
              amount: String(row.amount ?? ""),
              paymentMode: String(row.paymentMode ?? ""),
              paymentReference: (row.paymentReference as string | null) ?? null,
              receiptId: null,
              createdAt: new Date(),
            };
            state.deposits.push(deposit);
            return Promise.resolve([deposit]);
          }
          if (t.__name === "payment_receipts") {
            state.receiptInserts++;
            const receipt: FakeReceipt = {
              id,
              receiptNumber: String(row.receiptNumber ?? ""),
            };
            state.receipts.push(receipt);
            return Promise.resolve([{ id, ...row }]);
          }
          return Promise.resolve([{ id, ...row }]);
        },
      }),
    }),
    update: (t: { __name: string }) => ({
      set: (data: Record<string, unknown>) => ({
        where: () => {
          if (t.__name === "bed_blocking_requests" && data.status) {
            state.request.status = String(data.status);
            if (data.advanceCollected != null) {
              state.request.advanceCollected = String(data.advanceCollected);
            }
          }
          if (t.__name === "ipd_advance_deposits" && data.receiptId != null) {
            const last = state.deposits[state.deposits.length - 1];
            if (last) last.receiptId = Number(data.receiptId);
          }
          if (t.__name === "beds") {
            state.bedUpdates++;
          }
          return Promise.resolve();
        },
      }),
    }),
    execute: () =>
      Promise.resolve({ rows: [{ seq: String(++state.seq) }] }),
  };

  return {
    db,
    bedBlockingRequestsTable,
    ipdAdvanceDepositsTable,
    ipdDepositLedgerTable,
    bedsTable,
    paymentReceiptsTable,
  };
});

import { blockBedOnPayment } from "../../services/ipd/bed-blocking";

function baseInput() {
  return {
    bedBlockingRequestId: 77,
    amountMajor: 5000,
    paymentMode: "online",
    paymentReference: "intent:10",
    orgId: 1,
    branchId: 2,
    cashierId: 3,
    patientId: 5,
  };
}

beforeEach(() => {
  state.request = {
    id: 77,
    patientId: 5,
    bedId: 9,
    status: "PENDING_PAYMENT",
    advanceRequired: "5000",
    advanceCollected: "0",
    expiresAt: null,
  };
  state.deposits = [];
  state.receipts = [];
  state.depositInserts = 0;
  state.receiptInserts = 0;
  state.bedUpdates = 0;
  state.seq = 0;
  state.nextId = 1;
});

describe("blockBedOnPayment idempotency", () => {
  it("creates exactly one deposit + receipt on the first call", async () => {
    const result = await blockBedOnPayment(baseInput());

    expect(state.depositInserts).toBe(1);
    expect(state.receiptInserts).toBe(1);
    expect(state.request.status).toBe("BED_BLOCKED");
    expect(result.receiptId).toBeGreaterThan(0);
    expect(result.receiptNumber).toMatch(/^RCP\//);
  });

  it("does not create duplicate records when called twice for the same request", async () => {
    const first = await blockBedOnPayment(baseInput());

    const second = await blockBedOnPayment(baseInput());

    expect(state.depositInserts).toBe(1);
    expect(state.receiptInserts).toBe(1);
    expect(state.deposits).toHaveLength(1);
    expect(state.receipts).toHaveLength(1);

    expect(second.deposit.id).toBe(first.deposit.id);
    expect(second.receiptId).toBe(first.receiptId);
    expect(second.receiptNumber).toBe(first.receiptNumber);
  });

  it("returns early before any insert when the request is already BED_BLOCKED", async () => {
    state.request.status = "BED_BLOCKED";
    state.deposits = [
      {
        id: 1,
        depositNumber: "ADV/2026/B2/0001",
        patientId: 5,
        admissionId: null,
        bedBlockingId: 77,
        depositType: "pre_admission",
        amount: "5000",
        paymentMode: "online",
        paymentReference: "intent:10",
        receiptId: 2,
        createdAt: new Date(),
      },
    ];
    state.receipts = [{ id: 2, receiptNumber: "RCP/2026/B2/0001" }];

    const result = await blockBedOnPayment(baseInput());

    expect(state.depositInserts).toBe(0);
    expect(state.receiptInserts).toBe(0);
    expect(result.deposit.id).toBe(1);
    expect(result.receiptId).toBe(2);
    expect(result.receiptNumber).toBe("RCP/2026/B2/0001");
  });
});
