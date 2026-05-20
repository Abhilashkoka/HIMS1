/**
 * Unit tests for `recomputeAccountHealthScore`'s write-path provenance
 * contract (Task #582).
 *
 * The Account 360 health card distinguishes "Refreshed 2 min ago by Priya"
 * (a rep clicked Refresh) from the nightly scheduler's overwrite by reading
 * `trigger_source` + `triggered_by` off `crm_account_health_scores`. The
 * route's wiring is the only thing that threads the actor through today —
 * a regression where someone forgets that wiring (or attributes a
 * scheduled run to a user) would only surface as a missing tooltip.
 *
 * These tests lock in the contract at the service level:
 *
 *   1. A manual call inserts the row with `triggerSource: 'manual'` and
 *      `triggeredBy: <userId>`.
 *   2. A scheduled call (and the default-arg call) inserts with
 *      `triggerSource: 'scheduled'` and `triggeredBy: null`.
 *   3. A scheduled call NEVER attributes the row to a user, even if a
 *      stray `triggeredBy` slips into the trigger object.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", () => ({
  and: (...args: unknown[]) => ({ kind: "and", args }),
  eq: (a: unknown, b: unknown) => ({ kind: "eq", a, b }),
  desc: (c: unknown) => ({ kind: "desc", c }),
  isNull: (c: unknown) => ({ kind: "isNull", c }),
  inArray: (a: unknown, b: unknown) => ({ kind: "inArray", a, b }),
  lt: (a: unknown, b: unknown) => ({ kind: "lt", a, b }),
  sql: (strings: TemplateStringsArray, ..._values: unknown[]) => ({
    kind: "sql",
    raw: strings.join("?"),
  }),
}));

type Row = Record<string, unknown>;

const hoisted = vi.hoisted(() => {
  const accountsTable = { _: { name: "crm_accounts" } };
  const healthScoresTable = { _: { name: "crm_account_health_scores" } };
  const contractsTable = { _: { name: "crm_contracts" } };
  const notificationsTable = { _: { name: "crm_notifications" } };
  const recomputeRunsTable = { _: { name: "crm_health_recompute_runs" } };
  const usersTable = { _: { name: "auth_users" } };
  const state = {
    healthInserts: [] as Row[],
  };
  return {
    accountsTable,
    healthScoresTable,
    contractsTable,
    notificationsTable,
    recomputeRunsTable,
    usersTable,
    state,
  };
});

const { healthScoresTable, state } = hoisted;

vi.mock("@workspace/db", () => {
  const {
    accountsTable,
    healthScoresTable,
    contractsTable,
    notificationsTable,
    recomputeRunsTable,
    usersTable,
    state,
  } = hoisted;
  const db = {
    select: () => {
      const builder: { [k: string]: unknown } = {};
      builder.from = () => builder;
      builder.where = () => builder;
      builder.orderBy = () => builder;
      builder.limit = () => Promise.resolve([]);
      return builder;
    },
    insert: (t: unknown) => ({
      values: (vals: Row | Row[]) => {
        if (t === healthScoresTable) {
          const arr = Array.isArray(vals) ? vals : [vals];
          for (const v of arr) state.healthInserts.push(v);
        }
        return Promise.resolve([]);
      },
    }),
    update: () => ({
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
    crmHealthRecomputeRunsTable: recomputeRunsTable,
    authUsersTable: usersTable,
  };
});

// HMIS signal adapters — return inert defaults so the heuristic mapping
// runs without touching real Postgres / HMIS code.
vi.mock("../services/crm/hmisAdapter", () => ({
  getOrgUsage: vi.fn(async () => ({ sessionsLast30d: 10 })),
  getOrgBillingHealth: vi.fn(async () => ({ overdueInvoices: 0 })),
  getOrgModulesActive: vi.fn(async () => ({ modules: ["opd"] })),
  getOrgLastLogin: vi.fn(async () => ({ daysSinceLastLogin: 1 })),
  getOrgSupportTickets: vi.fn(async () => ({ openCriticalTickets: 0 })),
  getOrgUserCount: vi.fn(async () => ({ activeUsers: 5 })),
}));

// AI scorer — return a deterministic shape so the insert payload's
// non-provenance columns are predictable. We're only asserting on
// `triggerSource` / `triggeredBy`, but having stable values avoids
// false-positives when matchers tighten.
vi.mock("../services/crm/crmAiService", () => ({
  computeAccountHealth: vi.fn(async () => ({
    usageScore: 70,
    paymentScore: 90,
    supportScore: 80,
    engagementScore: 65,
    npsScore: null,
    compositeScore: 76,
    scoreGrade: "B",
    churnRisk: "medium",
    upsellOpportunity: false,
    upsellModules: null,
    aiSummary: "ok",
    trend: "stable",
    source: "fallback" as const,
  })),
}));

vi.mock("../services/crm/crmUtils", () => ({
  createNotification: vi.fn(async () => undefined),
}));

vi.mock("../services/crm/accountService", () => ({
  getAccount: vi.fn(async () => null),
}));

// Import AFTER mocks are registered.
import { recomputeAccountHealthScore } from "../services/crm/healthScoreService";

function makeAccount(overrides: Partial<Row> = {}): Row {
  return {
    id: 42,
    orgId: 1,
    branchId: null,
    hmisOrgId: 99,
    accountName: "Acme Health",
    accountStatus: "active",
    assignedTo: null, // keep null so we never trigger the createNotification branch
    ...overrides,
  };
}

beforeEach(() => {
  state.healthInserts = [];
});

describe("recomputeAccountHealthScore — provenance contract (Task #582)", () => {
  it("persists triggerSource='manual' + triggeredBy=<userId> when a rep clicks Refresh", async () => {
    const account = makeAccount();

    await recomputeAccountHealthScore(
      account as Parameters<typeof recomputeAccountHealthScore>[0],
      { source: "manual", triggeredBy: 7 },
    );

    expect(state.healthInserts).toHaveLength(1);
    const row = state.healthInserts[0];
    expect(row.triggerSource).toBe("manual");
    expect(row.triggeredBy).toBe(7);
  });

  it("persists triggerSource='scheduled' + triggeredBy=null for a scheduled call", async () => {
    const account = makeAccount();

    await recomputeAccountHealthScore(
      account as Parameters<typeof recomputeAccountHealthScore>[0],
      { source: "scheduled", triggeredBy: null },
    );

    expect(state.healthInserts).toHaveLength(1);
    const row = state.healthInserts[0];
    expect(row.triggerSource).toBe("scheduled");
    expect(row.triggeredBy).toBeNull();
  });

  it("defaults to scheduled + null when no trigger argument is supplied", async () => {
    // The default-arg path matters: any future caller that forgets to
    // thread the actor through gets a scheduled row rather than being
    // silently attributed to no one (or worse, to someone stale).
    const account = makeAccount();

    await recomputeAccountHealthScore(
      account as Parameters<typeof recomputeAccountHealthScore>[0],
    );

    expect(state.healthInserts).toHaveLength(1);
    const row = state.healthInserts[0];
    expect(row.triggerSource).toBe("scheduled");
    expect(row.triggeredBy).toBeNull();
  });

  it("never attributes a scheduled run to a user even if a stray triggeredBy slips in", async () => {
    // Defence-in-depth: a caller passing source='scheduled' alongside a
    // non-null `triggeredBy` (e.g. reusing a partially-filled trigger
    // object) must not leak that user id onto the row — the scheduler's
    // overwrites would otherwise impersonate whichever rep last touched
    // the trigger.
    const account = makeAccount();

    await recomputeAccountHealthScore(
      account as Parameters<typeof recomputeAccountHealthScore>[0],
      { source: "scheduled", triggeredBy: 7 },
    );

    expect(state.healthInserts).toHaveLength(1);
    const row = state.healthInserts[0];
    expect(row.triggerSource).toBe("scheduled");
    expect(row.triggeredBy).toBeNull();
  });
});
