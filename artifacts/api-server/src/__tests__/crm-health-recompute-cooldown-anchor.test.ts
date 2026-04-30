import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Pinpoint regression test for the divergence that originally lived
 * between `claimManualBulkRecompute` (server-side enforcement) and
 * `getLastBulkRecompute` (UI summary on /crm/reports). Both functions
 * now route their "latest manual run" lookup through the canonical
 * helper `findLatestManualBulkRecomputeRow`, which MUST order by
 * `startedAt DESC` — otherwise the UI's `nextAvailableAt` and the
 * route's 429 anchor disagree whenever manual runs overlap (a long
 * recompute crossing the 30-min boundary, then a follow-up after
 * the cooldown that finishes before the long one does).
 *
 * We mock `@workspace/db` and `drizzle-orm` with thin tag-recording
 * stubs and pass our own `client` to the helper, so the assertions
 * can confirm the exact column the helper orders by — without booting
 * Postgres or the Express app.
 */

// `crmHealthRecomputeRunsTable` and friends — each column is a tagged
// stub so we can recognise it later when it shows up inside the SQL
// fragments the helper builds.
const startedAtCol = { __col: "started_at" } as const;
const completedAtCol = { __col: "completed_at" } as const;
const orgIdCol = { __col: "org_id" } as const;
const triggerSourceCol = { __col: "trigger_source" } as const;

vi.mock("@workspace/db", () => ({
  db: {} as any, // unused — the helper takes `client` as a parameter
  crmHealthRecomputeRunsTable: {
    startedAt: startedAtCol,
    completedAt: completedAtCol,
    orgId: orgIdCol,
    triggerSource: triggerSourceCol,
  },
  // Other tables imported by healthScoreService.ts at module-load time —
  // they're not exercised here but the imports must resolve.
  authUsersTable: { id: {}, fullName: {}, orgId: {} },
  crmAccountsTable: {},
  crmAccountHealthScoresTable: {},
  crmContractsTable: {},
}));

// drizzle-orm helpers — return tagged objects so we can introspect
// the predicate the helper passes to `.orderBy()`.
vi.mock("drizzle-orm", () => ({
  and: (...args: any[]) => ({ __and: args }),
  or: (...args: any[]) => ({ __or: args }),
  eq: (col: any, val: any) => ({ __eq: { col, val } }),
  isNull: (col: any) => ({ __isNull: col }),
  inArray: (...args: any[]) => ({ __inArray: args }),
  count: () => ({ __count: true }),
  sql: Object.assign(
    (..._args: any[]) => ({ __sql: true }),
    { raw: (_s: string) => ({ __sqlRaw: true }) },
  ),
  desc: (col: any) => ({ __desc: col }),
  asc: (col: any) => ({ __asc: col }),
}));

// healthScoreService.ts pulls in a few sibling modules at top-level —
// stub them so the import doesn't blow up on `vi.resetModules()`.
vi.mock("../services/crm/crmAiService", () => ({
  scoreAccountHealth: vi.fn(),
}));
vi.mock("../services/crm/hmisAdapter", () => ({
  getOrgHmisId: vi.fn(),
  loadAccountHmisSnapshot: vi.fn(),
}));
vi.mock("../lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

describe("findLatestManualBulkRecomputeRow", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("anchors the cooldown on `started_at DESC` so the UI summary and the route's 429 always agree, even when a follow-up run finishes before an earlier long-running one", async () => {
    const { findLatestManualBulkRecomputeRow } = await import(
      "../services/crm/healthScoreService"
    );

    // Two overlapping manual rows for the same org. By `startedAt DESC`
    // the cooldown anchor is row B (the more recent click). By
    // `completedAt DESC` it would be row A (the long-running first
    // click that finally finished). Anchoring on the wrong column is
    // exactly the bug we're guarding against.
    const rowA = {
      id: 1,
      orgId: 99,
      triggerSource: "manual",
      startedAt: new Date("2026-04-28T10:00:00Z"), // earlier start
      completedAt: new Date("2026-04-28T10:35:00Z"), // later finish
      okCount: 100,
      failedCount: 0,
      totalCount: 100,
      triggeredBy: 1,
    };
    const rowB = {
      id: 2,
      orgId: 99,
      triggerSource: "manual",
      startedAt: new Date("2026-04-28T10:31:00Z"), // later start
      completedAt: new Date("2026-04-28T10:32:00Z"), // earlier finish
      okCount: 100,
      failedCount: 0,
      totalCount: 100,
      triggeredBy: 1,
    };

    // Capture what the helper passes to `.orderBy()` so we can prove
    // the canonical anchor is `started_at`, not `completed_at`. Also
    // sort our fake rows by `startedAt DESC` to mirror what Postgres
    // would do, so the helper's `[0]` pick lines up.
    let recordedOrderBy: any = null;
    const stubClient = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: (arg: any) => {
              recordedOrderBy = arg;
              return {
                limit: async (_n: number) =>
                  [rowA, rowB].sort(
                    (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
                  ),
              };
            },
          }),
        }),
      }),
    };

    const row = await findLatestManualBulkRecomputeRow(
      stubClient as any,
      99,
    );

    // The helper must order on `started_at` (wrapped in `desc(...)`).
    // If a future change flips it back to `completed_at`, the UI's
    // `nextAvailableAt` and the route's 429 anchor will silently
    // diverge for overlapping runs — this assertion catches that.
    expect(recordedOrderBy).toEqual({ __desc: startedAtCol });
    expect(recordedOrderBy).not.toEqual({ __desc: completedAtCol });

    // And the row it returns is the one with the greatest `startedAt`,
    // i.e. the most recent click — matching the user's mental model
    // of "the timer started when I last hit Recompute".
    expect(row?.id).toBe(rowB.id);
    expect(row?.startedAt).toEqual(rowB.startedAt);
  });
});
