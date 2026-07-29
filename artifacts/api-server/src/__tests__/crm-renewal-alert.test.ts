/**
 * Unit tests for the renewal-slip alert service (Task #1441).
 *
 * Two layers are covered:
 *
 *   1. Pure stage logic (`computeRenewalStage`, `stageSeverity`) — the
 *      boundaries that decide whether an account is "due_soon" / "overdue"
 *      and the severity ordering that drives dedup + mute comparisons. These
 *      need no DB and pin the calendar-day edges.
 *
 *   2. `runRenewalAlertScan` behaviour with an in-memory `@workspace/db`
 *      mock, proving the four things the feature promises:
 *        - a fresh slip notifies the OWNER and deep-links to the health card
 *        - escalation (due_soon → overdue) fires a second alert
 *        - a repeat at the same stage is deduped (no second copy)
 *        - a mute suppresses alerts at/below the muted severity
 *        - a renewed contract (stage back to null) resets the tracker
 *
 * The mock recognises `db.select()` calls by their arrival order (candidate
 * join first, then the alert-state load) and captures every notification +
 * upsert so the assertions can inspect them without Postgres.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Shared mutable state the mocks read/write at call time. Declared via
// vi.hoisted so the (hoisted) vi.mock factories below can close over it
// without a temporal-dead-zone crash at module load.
// ---------------------------------------------------------------------------
const h = vi.hoisted(() => ({
  /** FIFO queue of row arrays returned by successive db.select() calls. */
  selectQueue: [] as unknown[][],
  /** Captured createNotification payloads. */
  notifications: [] as Record<string, unknown>[],
  /** Captured insert().values() payloads (alert-state upserts). */
  upserts: [] as Record<string, unknown>[],
}));

vi.mock("@workspace/db", () => {
  const makeThenable = (rows: unknown[]) => {
    const builder: Record<string, unknown> = {};
    for (const m of ["from", "innerJoin", "where", "limit"]) {
      builder[m] = () => builder;
    }
    (builder as { then: unknown }).then = (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.resolve(rows).then(resolve, reject);
    return builder;
  };
  return {
    db: {
      select: () => makeThenable(h.selectQueue.shift() ?? []),
      insert: () => ({
        values: (v: Record<string, unknown>) => ({
          onConflictDoUpdate: () => {
            h.upserts.push(v);
            return Promise.resolve();
          },
        }),
      }),
      update: () => ({
        set: () => ({ where: () => Promise.resolve() }),
      }),
    },
    // Tables are opaque sentinels — the mock never introspects columns.
    crmAccountsTable: { _t: "accounts" },
    crmContractsTable: { _t: "contracts" },
    crmAccountRenewalAlertsTable: { accountId: { _c: "accountId" } },
  };
});

vi.mock("drizzle-orm", () => {
  const sqlFn = (() => ({ kind: "sql" })) as unknown as {
    (...a: unknown[]): unknown;
    raw: (s: string) => unknown;
  };
  sqlFn.raw = (s: string) => ({ kind: "raw", s });
  return {
    and: (...args: unknown[]) => ({ kind: "and", args }),
    eq: (a: unknown, b: unknown) => ({ kind: "eq", a, b }),
    isNull: (c: unknown) => ({ kind: "isNull", c }),
    isNotNull: (c: unknown) => ({ kind: "isNotNull", c }),
    sql: sqlFn,
  };
});

vi.mock("../services/crm/crmUtils", () => ({
  createNotification: vi.fn(async (payload: Record<string, unknown>) => {
    h.notifications.push(payload);
  }),
}));

vi.mock("../lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  computeRenewalStage,
  stageSeverity,
  runRenewalAlertScan,
} from "../services/crm/renewalAlertService";

// Fixed "today" so calendar-day math is deterministic.
const NOW = new Date("2026-07-02T12:00:00.000Z");

/** Build one candidate join row (contract ⋈ account). */
function candidate(
  over: Partial<{
    accountId: number;
    accountName: string | null;
    orgId: number;
    branchId: number | null;
    assignedTo: number | null;
    endDate: string | null;
    contractValue: string | null;
    renewalReminderDays: number | null;
  }> = {},
) {
  return {
    accountId: 1,
    accountName: "Acme Health",
    orgId: 7,
    branchId: 3,
    assignedTo: 42,
    endDate: "2026-08-01",
    contractValue: "100000",
    renewalReminderDays: 60,
    ...over,
  };
}

beforeEach(() => {
  h.selectQueue = [];
  h.notifications = [];
  h.upserts = [];
});

describe("computeRenewalStage", () => {
  it("returns overdue when the end date is in the past", () => {
    expect(computeRenewalStage("2026-07-01", 60, NOW)).toBe("overdue");
    expect(computeRenewalStage("2026-06-01", 60, NOW)).toBe("overdue");
  });

  it("returns due_soon within the reminder window (inclusive edges)", () => {
    // today itself
    expect(computeRenewalStage("2026-07-02", 60, NOW)).toBe("due_soon");
    // exactly 60 days out with a 60-day window
    expect(computeRenewalStage("2026-08-31", 60, NOW)).toBe("due_soon");
  });

  it("returns null when the renewal is beyond the window", () => {
    // 61 days out with a 60-day window
    expect(computeRenewalStage("2026-09-01", 60, NOW)).toBeNull();
  });

  it("defaults to a 60-day window when reminderDays is missing/invalid", () => {
    expect(computeRenewalStage("2026-08-31", null, NOW)).toBe("due_soon");
    expect(computeRenewalStage("2026-09-01", null, NOW)).toBeNull();
    expect(computeRenewalStage("2026-08-31", undefined, NOW)).toBe("due_soon");
  });

  it("honours a custom reminder window", () => {
    // 20 days out with a 15-day window → not yet due
    expect(computeRenewalStage("2026-07-22", 15, NOW)).toBeNull();
    // 10 days out with a 15-day window → due_soon
    expect(computeRenewalStage("2026-07-12", 15, NOW)).toBe("due_soon");
  });

  it("returns null for a missing end date", () => {
    expect(computeRenewalStage(null, 60, NOW)).toBeNull();
    expect(computeRenewalStage(undefined, 60, NOW)).toBeNull();
  });
});

describe("stageSeverity", () => {
  it("orders overdue > due_soon > none", () => {
    expect(stageSeverity("overdue")).toBe(2);
    expect(stageSeverity("due_soon")).toBe(1);
    expect(stageSeverity(null)).toBe(0);
    expect(stageSeverity(undefined)).toBe(0);
  });
});

describe("runRenewalAlertScan", () => {
  it("notifies the account owner on a fresh due_soon slip and deep-links to the health card", async () => {
    h.selectQueue = [
      [candidate({ endDate: "2026-08-01" })], // candidate join
      [], // no existing alert-state rows
    ];

    const r = await runRenewalAlertScan(NOW);

    expect(r.scannedAccounts).toBe(1);
    expect(r.notified).toBe(1);
    expect(r.dueSoon).toBe(1);
    expect(r.overdue).toBe(0);
    expect(h.notifications).toHaveLength(1);
    const n = h.notifications[0];
    expect(n.userId).toBe(42); // the OWNER, not the contract creator
    expect(n.notificationType).toBe("renewal_slipping");
    expect(n.entityType).toBe("account");
    expect(n.entityId).toBe(1);
    expect(n.actionUrl).toBe("/crm/accounts/1/health");
    expect(n.priority).toBe("high");
    // Tracker advanced to due_soon so a repeat won't re-alert.
    expect(h.upserts.at(-1)?.lastNotifiedStage).toBe("due_soon");
  });

  it("escalates a due_soon account to a second overdue alert", async () => {
    h.selectQueue = [
      [candidate({ endDate: "2026-06-01" })], // already overdue
      [{ accountId: 1, lastNotifiedStage: "due_soon", mutedStage: null }],
    ];

    const r = await runRenewalAlertScan(NOW);

    expect(r.notified).toBe(1);
    expect(r.overdue).toBe(1);
    expect(h.notifications[0]?.priority).toBe("urgent");
    expect(h.upserts.at(-1)?.lastNotifiedStage).toBe("overdue");
  });

  it("dedupes a repeat alert at the same stage", async () => {
    h.selectQueue = [
      [candidate({ endDate: "2026-06-01" })], // overdue
      [{ accountId: 1, lastNotifiedStage: "overdue", mutedStage: null }],
    ];

    const r = await runRenewalAlertScan(NOW);

    expect(r.notified).toBe(0);
    expect(r.dedupSuppressed).toBe(1);
    expect(h.notifications).toHaveLength(0);
  });

  it("suppresses alerts muted at or below the current severity", async () => {
    h.selectQueue = [
      [candidate({ endDate: "2026-08-01" })], // due_soon
      [{ accountId: 1, lastNotifiedStage: null, mutedStage: "overdue" }],
    ];

    const r = await runRenewalAlertScan(NOW);

    expect(r.notified).toBe(0);
    expect(r.mutedSuppressed).toBe(1);
    expect(h.notifications).toHaveLength(0);
  });

  it("lets a more-urgent overdue escalation through a due_soon mute", async () => {
    h.selectQueue = [
      [candidate({ endDate: "2026-06-01" })], // overdue
      [{ accountId: 1, lastNotifiedStage: null, mutedStage: "due_soon" }],
    ];

    const r = await runRenewalAlertScan(NOW);

    expect(r.notified).toBe(1);
    expect(r.overdue).toBe(1);
  });

  it("resets the tracker when a contract is renewed out of the zone", async () => {
    h.selectQueue = [
      [candidate({ endDate: "2027-01-01" })], // far out → stage null
      [{ accountId: 1, lastNotifiedStage: "overdue", mutedStage: null }],
    ];

    const r = await runRenewalAlertScan(NOW);

    expect(r.notified).toBe(0);
    expect(r.reset).toBe(1);
    expect(h.upserts.at(-1)?.lastNotifiedStage).toBeNull();
    expect(h.notifications).toHaveLength(0);
  });

  it("picks the earliest-ending active contract per account", async () => {
    h.selectQueue = [
      [
        candidate({ endDate: "2026-10-15", contractValue: "500000" }), // far
        candidate({ endDate: "2026-08-01", contractValue: "100000" }), // sooner → wins
      ],
      [],
    ];

    const r = await runRenewalAlertScan(NOW);

    expect(r.scannedAccounts).toBe(1);
    expect(r.notified).toBe(1);
    expect(r.dueSoon).toBe(1); // 2026-08-01 is due_soon; 2026-10-15 would be null
  });

  it("no-ops when there are no dated active contracts", async () => {
    h.selectQueue = [[], []];
    const r = await runRenewalAlertScan(NOW);
    expect(r.scannedAccounts).toBe(0);
    expect(r.notified).toBe(0);
    expect(h.notifications).toHaveLength(0);
  });
});
