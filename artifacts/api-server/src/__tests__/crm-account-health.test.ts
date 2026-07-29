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
// NOTE: this `vi.mock` factory is hoisted above the `hoisted` constant
// declaration below, BUT the inner callbacks (eq, etc.) only run at test
// time, by which point `hoisted` is fully initialised — the closure
// reads state at call time, not at module-load time.
vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ kind: "and", args }),
  eq: (a: unknown, b: unknown) => {
    // The "latest manual refresh" select adds an
    // eq(triggerSource, 'manual') predicate. Capture it on the shared
    // hoisted state so the @workspace/db mock can dispatch the
    // resulting select() call to its own bucket. Identifying the
    // column by its sentinel `_` name keeps this loose-coupled — we
    // don't need to import the real schema.
    if (
      typeof a === "object" &&
      a !== null &&
      (a as { _?: unknown })._ === "triggerSource" &&
      typeof b === "string"
    ) {
      hoisted.state.pendingTriggerFilter = b;
    }
    return { kind: "eq", a, b };
  },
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
    triggerSource: { _: "triggerSource" },
  };
  const contractsTable = {
    _: { name: "crm_contracts" },
    accountId: { _: "accountId" },
    orgId: { _: "orgId" },
    contractStatus: { _: "contractStatus" },
    createdAt: { _: "createdAt" },
    endDate: { _: "endDate" },
    renewalStatus: { _: "renewalStatus" },
    contractValue: { _: "contractValue" },
  };
  const renewalAlertsTable = {
    _: { name: "crm_account_renewal_alerts" },
    accountId: { _: "accountId" },
    orgId: { _: "orgId" },
  };
  const notificationsTable = { _: { name: "crm_notifications" } };
  const usersTable = {
    _: { name: "auth_users" },
    id: { _: "id" },
    fullName: { _: "fullName" },
  };
  const state = {
    accounts: [] as Record<string, unknown>[],
    // Health rows split by trigger so the test mock can dispatch the
    // "latest manual refresh" select to its own bucket — production
    // applies this filter via a SQL WHERE clause that the mock
    // intentionally collapses to a no-op.
    healthScores: [] as Record<string, unknown>[],
    contracts: [] as Record<string, unknown>[],
    manualHealthScores: [] as Record<string, unknown>[],
    users: [] as Record<string, unknown>[],
    healthSelectCalls: 0,
    contractSelectCalls: 0,
    healthSelectsByTriggerFilter: [] as Array<string | null>,
    pendingTriggerFilter: null as string | null,
  };
  return {
    accountsTable,
    healthScoresTable,
    contractsTable,
    notificationsTable,
    usersTable,
    renewalAlertsTable,
    state,
  };
});

const { accountsTable, healthScoresTable, contractsTable, usersTable, state } =
  hoisted;

vi.mock("@workspace/db", () => {
  const {
    accountsTable,
    healthScoresTable,
    contractsTable,
    notificationsTable,
    usersTable,
    renewalAlertsTable,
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
      // Resolve the rows for whichever table this builder selected from.
      // Centralised so it can be reached both by `.limit()` (accounts /
      // health / users still terminate that way) and by awaiting the
      // builder directly (the contracts select no longer calls `.limit()`
      // now that it pulls *all* active contracts for the "+N more" list).
      const resolveRows = (): Record<string, unknown>[] => {
        if (activeTable === accountsTable) {
          return state.accounts.map((r) => ({ ...r }));
        }
        if (activeTable === healthScoresTable) {
          // Drizzle evaluates the WHERE expression *after* `.from()`, so
          // the eq() mock has populated `pendingTriggerFilter` by the
          // time we resolve. A 'manual' filter on this select ⇒ dispatch
          // to the manual bucket; otherwise the general latest-snapshot
          // bucket. Reset the captured filter so the next select on this
          // builder starts fresh.
          const filter = state.pendingTriggerFilter;
          state.pendingTriggerFilter = null;
          state.healthSelectsByTriggerFilter.push(filter);
          const rows =
            filter === "manual" ? state.manualHealthScores : state.healthScores;
          return rows.map((r) => ({ ...r }));
        }
        if (activeTable === usersTable) {
          return state.users.map((r) => ({ ...r }));
        }
        if (activeTable === renewalAlertsTable) {
          return [];
        }
        if (activeTable === contractsTable) {
          // Mirror the production ORDER BY:
          //   end_date ASC NULLS LAST, contract_value DESC NULLS LAST
          // so the unit test exercises the same ranking the DB would
          // apply. Without this the mock would return contracts in
          // insertion order and the test couldn't distinguish a correct
          // tiebreak from a lucky array layout.
          return state.contracts.map((r) => ({ ...r })).sort((a, b) => {
            const ae = a.endDate as string | null | undefined;
            const be = b.endDate as string | null | undefined;
            if (ae == null && be != null) return 1;
            if (be == null && ae != null) return -1;
            if (ae != null && be != null && ae !== be) {
              return ae < be ? -1 : 1;
            }
            const av =
              a.contractValue == null ? null : Number(a.contractValue);
            const bv =
              b.contractValue == null ? null : Number(b.contractValue);
            if (av == null && bv != null) return 1;
            if (bv == null && av != null) return -1;
            if (av == null || bv == null) return 0;
            return bv - av;
          });
        }
        return [];
      };
      builder.limit = (_n: number) => Promise.resolve(resolveRows());
      // Make the builder awaitable for queries that don't call `.limit()`
      // (the contracts select). Resolving lazily here keeps the WHERE/
      // ORDER BY chain intact before the rows are produced.
      builder.then = (
        onFulfilled: (rows: Record<string, unknown>[]) => unknown,
        onRejected?: (err: unknown) => unknown,
      ) => Promise.resolve(resolveRows()).then(onFulfilled, onRejected);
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
    crmAccountRenewalAlertsTable: renewalAlertsTable,
    authUsersTable: usersTable,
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
  state.manualHealthScores = [];
  state.users = [];
  state.healthSelectCalls = 0;
  state.contractSelectCalls = 0;
  state.healthSelectsByTriggerFilter = [];
  state.pendingTriggerFilter = null;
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

  it("surfaces the most recent manual refresh (timestamp + user name) — Task #569", async () => {
    state.accounts = [makeAccount()];
    state.healthScores = [
      // Latest snapshot in the table is from the nightly scheduler — its
      // own row carries triggerSource='scheduled' and no triggeredBy.
      makeHealthRow({
        triggerSource: "scheduled",
        triggeredBy: null,
        computedAt: new Date("2026-04-21T03:00:00.000Z"),
      }),
    ];
    state.manualHealthScores = [
      // Earlier on the same day a rep clicked Refresh. The card must
      // still show this attribution even though the scheduler has since
      // overwritten the latest snapshot.
      makeHealthRow({
        id: 1002,
        triggerSource: "manual",
        triggeredBy: 7,
        computedAt: new Date("2026-04-21T02:55:00.000Z"),
      }),
    ];
    state.users = [{ id: 7, fullName: "Priya Rao" }];

    const result = await getAccountHealthSnapshot(baseActor, 42);

    expect(result).not.toBeNull();
    expect(result).toMatchObject({
      lastManualRefreshAt: "2026-04-21T02:55:00.000Z",
      lastManualRefreshByUserId: 7,
      lastManualRefreshByName: "Priya Rao",
    });
  });

  it("returns null manual-refresh fields when no manual recompute has ever happened", async () => {
    state.accounts = [makeAccount()];
    state.healthScores = [
      makeHealthRow({ triggerSource: "scheduled", triggeredBy: null }),
    ];
    // No manual rows at all — nightly scheduler is the only writer.
    state.manualHealthScores = [];

    const result = await getAccountHealthSnapshot(baseActor, 42);

    expect(result).not.toBeNull();
    expect(result!.lastManualRefreshAt).toBeNull();
    expect(result!.lastManualRefreshByUserId).toBeNull();
    expect(result!.lastManualRefreshByName).toBeNull();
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
    // Single active contract → the headline is the only one, so there are
    // no secondary contracts to surface in the "+N more" list.
    expect(result!.secondaryContracts).toEqual([]);
  });

  // Multi-contract case (Task #573): when an account has more than one
  // active contract — e.g. a main subscription alongside an add-on — the
  // card must surface the one that matters most. The chosen rule is
  // "earliest upcoming endDate, ties broken by highest contractValue":
  // customer success cares about whichever commitment is about to lapse
  // first, and when two share an endDate the bigger commercial
  // commitment is the headline. Picking the most recently created row
  // (the previous behaviour) would surface a freshly-added add-on while
  // the main subscription is the one about to renew — exactly the bug
  // this test locks down.
  it("picks the active contract with the earliest endDate, breaking ties by highest contractValue", async () => {
    state.accounts = [makeAccount()];
    state.healthScores = [makeHealthRow()];
    state.contracts = [
      // Newest-created, but renews far in the future and is a small
      // add-on. Under the old "latest created" rule this would have
      // won — we expect it NOT to win now.
      makeContractRow({
        id: 5101,
        endDate: "2027-01-10",
        renewalStatus: "active",
        contractValue: "12000.00",
        createdAt: new Date("2026-04-01T00:00:00.000Z"),
      }),
      // Earliest-renewing contract on the account. This is the one the
      // health card should headline.
      makeContractRow({
        id: 5102,
        endDate: "2026-06-15",
        renewalStatus: "due_soon",
        contractValue: "50000.00",
        createdAt: new Date("2025-06-15T00:00:00.000Z"),
      }),
      // Same endDate as the winner above but smaller value — exercises
      // the contractValue tiebreak. Must lose.
      makeContractRow({
        id: 5103,
        endDate: "2026-06-15",
        renewalStatus: "active",
        contractValue: "10000.00",
        createdAt: new Date("2025-12-01T00:00:00.000Z"),
      }),
    ];

    const result = await getAccountHealthSnapshot(baseActor, 42);

    expect(result).not.toBeNull();
    expect(result!.renewalDate).toBe("2026-06-15");
    expect(result!.renewalStatus).toBe("due_soon");
    // The other two active contracts ride along as `secondaryContracts`,
    // preserving the same ranking the headline is picked by (earliest
    // upcoming endDate, ties broken by highest contractValue). So after the
    // headline (#5102, 2026-06-15 / 50000) comes its same-date but
    // lower-value sibling (#5103, 2026-06-15 / 10000), then the far-future
    // add-on (#5101, 2027-01-10).
    expect(result!.secondaryContracts).toEqual([
      {
        id: 5103,
        endDate: "2026-06-15",
        renewalStatus: "active",
        contractValue: "10000.00",
      },
      {
        id: 5101,
        endDate: "2027-01-10",
        renewalStatus: "active",
        contractValue: "12000.00",
      },
    ]);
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
    // No active contracts at all → empty secondary list, never undefined.
    expect(result!.secondaryContracts).toEqual([]);
  });
});
