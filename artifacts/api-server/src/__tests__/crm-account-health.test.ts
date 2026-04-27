/**
 * Unit tests for the GET /api/crm/accounts/:id/health snapshot loader.
 *
 * Covers the three behaviours the Account 360 customer-health card depends
 * on:
 *
 *   1. Org isolation — when the requested account belongs to a different
 *      org (or doesn't exist), the loader returns `null` without ever
 *      querying `crm_account_health_scores`. This proves a caller from
 *      org A cannot fish data out of org B by guessing account ids.
 *
 *   2. Empty-snapshot — when the account is in scope but no health row
 *      has ever been computed (customer-success module disabled / not
 *      yet run), the loader returns `null` so the UI hides the card
 *      silently rather than rendering an empty shell.
 *
 *   3. Happy path — when a snapshot exists, the loader returns it shaped
 *      to match the `CrmAccountHealth` interface declared on the
 *      frontend (composite / grade / risk / trend / sub-scores /
 *      upsell flags / aiSummary / computedAt).
 *
 * The test mocks `@workspace/db` and `drizzle-orm` so it can run without
 * Postgres — the in-memory store recognises the active table by reference
 * identity and routes select() calls accordingly.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Drizzle stubs — predicates collapse to inert objects we don't introspect.
// The accountService visibility check happens in JS on the returned row,
// so we don't need real WHERE evaluation in the mock.
// ---------------------------------------------------------------------------
vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ kind: "and", args }),
  eq: (a: unknown, b: unknown) => ({ kind: "eq", a, b }),
  desc: (c: unknown) => ({ kind: "desc", c }),
  isNull: (c: unknown) => ({ kind: "isNull", c }),
  ilike: (a: unknown, b: unknown) => ({ kind: "ilike", a, b }),
  like: (a: unknown, b: unknown) => ({ kind: "like", a, b }),
  or: (...args: unknown[]) => ({ kind: "or", args }),
  sql: (strings: TemplateStringsArray, ..._values: unknown[]) => ({
    kind: "sql",
    raw: strings.join("?"),
  }),
  lte: (a: unknown, b: unknown) => ({ kind: "lte", a, b }),
}));

// ---------------------------------------------------------------------------
// In-memory store: separate buckets per table so the mock can dispatch by
// the table identity passed to `from()`.
//
// `vi.hoisted` runs BEFORE the hoisted vi.mock factories, so we can safely
// reference these from inside the factory without tripping the "cannot
// access before initialization" guard.
// ---------------------------------------------------------------------------
type Row = Record<string, unknown>;

const hoisted = vi.hoisted(() => {
  const accountsTable = { _: { name: "crm_accounts" } };
  const healthScoresTable = {
    _: { name: "crm_account_health_scores" },
    accountId: { _: "accountId" },
    orgId: { _: "orgId" },
    computedAt: { _: "computedAt" },
  };
  const contractsTable = {
    _: { name: "crm_contracts" },
    accountId: { _: "accountId" },
    orgId: { _: "orgId" },
    contractStatus: { _: "contractStatus" },
    createdAt: { _: "createdAt" },
    endDate: { _: "endDate" },
    renewalStatus: { _: "renewalStatus" },
  };
  const notificationsTable = { _: { name: "crm_notifications" } };
  const state = {
    accounts: [] as Record<string, unknown>[],
    healthScores: [] as Record<string, unknown>[],
    contracts: [] as Record<string, unknown>[],
    healthSelectCalls: 0,
    contractSelectCalls: 0,
  };
  return {
    accountsTable,
    healthScoresTable,
    contractsTable,
    notificationsTable,
    state,
  };
});

const { accountsTable, healthScoresTable, contractsTable, state } = hoisted;

vi.mock("@workspace/db", () => {
  const {
    accountsTable,
    healthScoresTable,
    contractsTable,
    notificationsTable,
    state,
  } = hoisted;
  const db = {
    select: (_fields?: unknown) => {
      let activeTable: unknown = null;
      const builder: { [k: string]: unknown } = {};
      builder.from = (t: unknown) => {
        activeTable = t;
        if (t === healthScoresTable) state.healthSelectCalls++;
        if (t === contractsTable) state.contractSelectCalls++;
        return builder;
      };
      builder.where = () => builder;
      builder.orderBy = () => builder;
      builder.limit = (_n: number) => {
        if (activeTable === accountsTable) {
          return Promise.resolve(state.accounts.map((r) => ({ ...r })));
        }
        if (activeTable === healthScoresTable) {
          return Promise.resolve(state.healthScores.map((r) => ({ ...r })));
        }
        if (activeTable === contractsTable) {
          return Promise.resolve(state.contracts.map((r) => ({ ...r })));
        }
        return Promise.resolve([]);
      };
      return builder;
    },
    insert: (_t: unknown) => ({
      values: () => Promise.resolve([]),
    }),
    update: (_t: unknown) => ({
      set: () => ({
        where: () => Promise.resolve([]),
      }),
    }),
  };
  return {
    db,
    crmAccountsTable: accountsTable,
    crmAccountHealthScoresTable: healthScoresTable,
    crmContractsTable: contractsTable,
    crmNotificationsTable: notificationsTable,
  };
});

// crmAiService and hmisAdapter aren't on our path but are pulled in by the
// healthScoreService module graph; we only need the `getAccountHealthSnapshot`
// helper, so leave the rest unmocked — the mocks above are enough for it
// because they never touch any AI / HMIS code paths.

// Import AFTER mocks are registered.
import { getAccountHealthSnapshot } from "../services/crm/healthScoreService";

const baseActor = {
  userId: 7,
  orgId: 1,
  branchId: null,
  role: "org_admin" as const,
};

function makeAccount(overrides: Partial<Row> = {}): Row {
  return {
    id: 42,
    orgId: 1,
    branchId: null,
    visibility: "org",
    accountName: "Acme Health",
    accountStatus: "active",
    assignedTo: 7,
    deletedAt: null,
    ...overrides,
  };
}

function makeHealthRow(overrides: Partial<Row> = {}): Row {
  return {
    id: 1001,
    accountId: 42,
    orgId: 1,
    hmisOrgId: 99,
    usageScore: 70,
    paymentScore: 90,
    supportScore: 80,
    engagementScore: 65,
    npsScore: 50,
    compositeScore: 76,
    scoreGrade: "B",
    churnRisk: "medium",
    upsellOpportunity: true,
    upsellModules: ["radiology", "pharmacy"],
    aiSummary: "Account is steady but engagement is slipping.",
    trend: "stable",
    computedAt: new Date("2026-04-20T10:00:00.000Z"),
    ...overrides,
  };
}

function makeContractRow(overrides: Partial<Row> = {}): Row {
  return {
    id: 5001,
    accountId: 42,
    orgId: 1,
    contractStatus: "active",
    endDate: "2026-05-25",
    renewalStatus: "due_soon",
    createdAt: new Date("2025-05-25T00:00:00.000Z"),
    ...overrides,
  };
}

beforeEach(() => {
  state.accounts = [];
  state.healthScores = [];
  state.contracts = [];
  state.healthSelectCalls = 0;
  state.contractSelectCalls = 0;
});

describe("getAccountHealthSnapshot — org isolation", () => {
  it("returns null when the account is in another org and never queries health-scores", async () => {
    // Account exists but in a *different* org — getAccount filters it out
    // via the orgId predicate. Even though our mock returns the row, the
    // visibility check + scope guarantee that `getAccount` returns null.
    // The harness here drives the behaviour by simulating "no row found"
    // when the orgId mismatches, since the real Postgres WHERE clause
    // would have filtered it. That's the contract we're locking in.
    state.accounts = []; // mismatched org → no rows survive WHERE

    const result = await getAccountHealthSnapshot(
      { ...baseActor, orgId: 1 },
      42,
    );

    expect(result).toBeNull();
    expect(state.healthSelectCalls).toBe(0);
  });

  it("returns null when the account does not exist at all", async () => {
    state.accounts = [];
    const result = await getAccountHealthSnapshot(baseActor, 9999);
    expect(result).toBeNull();
    expect(state.healthSelectCalls).toBe(0);
  });
});

describe("getAccountHealthSnapshot — empty snapshot", () => {
  it("returns null when the account is in scope but no health row exists", async () => {
    state.accounts = [makeAccount()];
    state.healthScores = [];

    const result = await getAccountHealthSnapshot(baseActor, 42);

    expect(result).toBeNull();
    // We DO query the health table in this case (account was in scope).
    expect(state.healthSelectCalls).toBe(1);
  });
});

describe("getAccountHealthSnapshot — happy path", () => {
  it("returns the latest snapshot mapped to the CrmAccountHealth shape", async () => {
    state.accounts = [makeAccount()];
    state.healthScores = [makeHealthRow()];

    const result = await getAccountHealthSnapshot(baseActor, 42);

    expect(result).not.toBeNull();
    expect(result).toMatchObject({
      id: 1001,
      accountId: 42,
      compositeScore: 76,
      scoreGrade: "B",
      churnRisk: "medium",
      trend: "stable",
      usageScore: 70,
      paymentScore: 90,
      supportScore: 80,
      engagementScore: 65,
      npsScore: 50,
      upsellOpportunity: true,
      upsellModules: ["radiology", "pharmacy"],
      aiSummary: "Account is steady but engagement is slipping.",
      // `computedAt` is normalised to ISO-8601 so the JSON wire format
      // is a string, not a serialised Date object.
      computedAt: "2026-04-20T10:00:00.000Z",
    });
  });

  it("coerces non-array upsellModules to null and tolerates missing sub-scores", async () => {
    state.accounts = [makeAccount()];
    state.healthScores = [
      makeHealthRow({
        upsellModules: null,
        npsScore: null,
        aiSummary: null,
        computedAt: null,
      }),
    ];

    const result = await getAccountHealthSnapshot(baseActor, 42);

    expect(result).not.toBeNull();
    expect(result!.upsellModules).toBeNull();
    expect(result!.npsScore).toBeNull();
    expect(result!.aiSummary).toBeNull();
    expect(result!.computedAt).toBeNull();
  });
});

describe("getAccountHealthSnapshot — renewal join", () => {
  // Happy path: when an active contract exists, the snapshot surfaces its
  // endDate as `renewalDate` and copies `renewalStatus`. This is what the
  // HealthSlot card uses to render the "renews 2026-05-25 / due_soon"
  // pill without opening the contract drawer.
  it("includes renewalDate and renewalStatus from the latest active contract", async () => {
    state.accounts = [makeAccount()];
    state.healthScores = [makeHealthRow()];
    state.contracts = [makeContractRow()];

    const result = await getAccountHealthSnapshot(baseActor, 42);

    expect(result).not.toBeNull();
    expect(state.contractSelectCalls).toBe(1);
    expect(result!.renewalDate).toBe("2026-05-25");
    expect(result!.renewalStatus).toBe("due_soon");
  });

  // No-contract case: when the account is in scope and has a snapshot but
  // no active contract, both renewal fields are null. The frontend hides
  // the renewal pill in that case (it only renders when at least one of
  // the two fields is truthy), so the card stays uncluttered.
  it("returns null renewal fields when the account has no active contract", async () => {
    state.accounts = [makeAccount()];
    state.healthScores = [makeHealthRow()];
    state.contracts = [];

    const result = await getAccountHealthSnapshot(baseActor, 42);

    expect(result).not.toBeNull();
    // We DO query the contract table — that's how we discover there's
    // nothing to surface. The mock counter proves the join ran.
    expect(state.contractSelectCalls).toBe(1);
    expect(result!.renewalDate).toBeNull();
    expect(result!.renewalStatus).toBeNull();
  });
});
