/**
 * Task #655 — daily cleanup of `crm_health_recompute_runs`.
 *
 * Two passes under test, in this order:
 *   1. Retention prune — DELETE rows whose `startedAt` is older than
 *      the retention window. Anchored on `startedAt` (not
 *      `completedAt`) so ancient placeholder rows
 *      (completedAt = startedAt = long ago) are also removed outright,
 *      not refreshed back into the active window.
 *   2. Stale-placeholder reconcile — UPDATE rows where
 *      `completedAt = startedAt` (the placeholder shape inserted by
 *      `claimManualBulkRecompute`) AND `startedAt` is older than the
 *      safety threshold but still inside the retention window. We
 *      stamp `completedAt = now()` AND set `failedCount = 1`,
 *      `totalCount = 1` so the /crm/reports card renders the row as
 *      unambiguously failed ("0/1 succeeded") rather than the
 *      misleading "0/0 succeeded".
 *
 * The two passes are exercised against an in-memory mock of
 * `@workspace/db` + `drizzle-orm` so we can assert the predicates
 * (column equality, age cutoff) without spinning up Postgres.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Tagged column stubs so we can recognise the columns inside the
// drizzle-helper predicate captures.
const startedAtCol = { __col: "started_at" } as const;
const completedAtCol = { __col: "completed_at" } as const;
const orgIdCol = { __col: "org_id" } as const;
const idCol = { __col: "id" } as const;
const triggerSourceCol = { __col: "trigger_source" } as const;

interface FakeRun {
  id: number;
  orgId: number;
  startedAt: Date;
  completedAt: Date;
  triggerSource: "manual" | "scheduled";
  triggeredBy: number | null;
  okCount: number;
  failedCount: number;
  totalCount: number;
}

let runs: FakeRun[] = [];
const updates: Array<{
  predicate: unknown;
  patch: Record<string, unknown>;
  matched: number[];
}> = [];
const deletes: Array<{ predicate: unknown; matched: number[] }> = [];

vi.mock("@workspace/db", () => ({
  db: {
    update: (_table: unknown) => ({
      set: (patch: Record<string, unknown>) => ({
        where: (predicate: unknown) => ({
          returning: (_cols: unknown) => {
            const matched = applyUpdate(predicate, patch);
            updates.push({ predicate, patch, matched });
            return Promise.resolve(matched.map((id) => ({ id })));
          },
        }),
      }),
    }),
    delete: (_table: unknown) => ({
      where: (predicate: unknown) => ({
        returning: (_cols: unknown) => {
          const matched = applyDelete(predicate);
          deletes.push({ predicate, matched });
          return Promise.resolve(matched.map((id) => ({ id })));
        },
      }),
    }),
    // Other db.* surfaces used at module load by healthScoreService.ts —
    // none of the cleanup paths invoke them, so a no-op shim is fine.
    select: () => ({
      from: () => ({
        where: () => ({ orderBy: () => ({ limit: () => [] }) }),
      }),
    }),
    insert: () => ({ values: () => Promise.resolve() }),
    transaction: async (cb: (tx: unknown) => unknown) => cb({}),
  },
  crmHealthRecomputeRunsTable: {
    id: idCol,
    orgId: orgIdCol,
    startedAt: startedAtCol,
    completedAt: completedAtCol,
    triggerSource: triggerSourceCol,
  },
  // Other tables imported at module load — unused here but the module
  // graph requires them to resolve to something.
  authUsersTable: { id: {}, fullName: {}, orgId: {} },
  crmAccountsTable: {},
  crmAccountHealthScoresTable: {},
  crmContractsTable: {},
}));

// drizzle-orm helpers — return tagged predicates so the in-memory
// applyUpdate/applyDelete passes can interpret what the cleanup
// helper actually meant.
type Tagged = { kind: string; [k: string]: unknown };
vi.mock("drizzle-orm", () => ({
  and: (...args: Tagged[]): Tagged => ({ kind: "and", args }),
  or: (...args: Tagged[]): Tagged => ({ kind: "or", args }),
  eq: (a: unknown, b: unknown): Tagged => ({ kind: "eq", a, b }),
  lt: (col: unknown, val: unknown): Tagged => ({ kind: "lt", col, val }),
  isNull: (col: unknown): Tagged => ({ kind: "isNull", col }),
  inArray: (col: unknown, vals: unknown[]): Tagged => ({
    kind: "inArray",
    col,
    vals,
  }),
  desc: (col: unknown): Tagged => ({ kind: "desc", col }),
  asc: (col: unknown): Tagged => ({ kind: "asc", col }),
  count: () => ({ kind: "count" }),
  sql: Object.assign(
    (..._args: unknown[]) => ({ kind: "sql" }),
    { raw: (_s: string) => ({ kind: "sqlRaw" }) },
  ),
}));

vi.mock("../services/crm/crmAiService", () => ({
  computeAccountHealth: vi.fn(),
}));
vi.mock("../services/crm/hmisAdapter", () => ({
  getOrgUsage: vi.fn(),
  getOrgBillingHealth: vi.fn(),
  getOrgModulesActive: vi.fn(),
  getOrgLastLogin: vi.fn(),
  getOrgSupportTickets: vi.fn(),
  getOrgUserCount: vi.fn(),
}));
vi.mock("../services/crm/accountService", () => ({
  getAccount: vi.fn(),
}));
vi.mock("../services/crm/crmUtils", () => ({
  createNotification: vi.fn(),
}));
vi.mock("../lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

function colName(col: unknown): string | null {
  if (col && typeof col === "object" && "__col" in col) {
    return String((col as { __col: unknown }).__col);
  }
  return null;
}

function fieldFromCol(run: FakeRun, col: unknown): Date | null {
  const name = colName(col);
  if (name === "started_at") return run.startedAt;
  if (name === "completed_at") return run.completedAt;
  return null;
}

function evalPredicate(run: FakeRun, predicate: unknown): boolean {
  if (!predicate || typeof predicate !== "object") return true;
  const p = predicate as Tagged;
  if (p.kind === "and") {
    return (p.args as Tagged[]).every((x) => evalPredicate(run, x));
  }
  if (p.kind === "or") {
    return (p.args as Tagged[]).some((x) => evalPredicate(run, x));
  }
  if (p.kind === "eq") {
    // The cleanup uses eq(completedAt, startedAt) — both sides are
    // columns. Compare the two column values on the row.
    const a = fieldFromCol(run, p.a);
    const b = fieldFromCol(run, p.b);
    if (a !== null && b !== null) return a.getTime() === b.getTime();
    // Fall through for eq(col, value) shapes — unused by cleanup but
    // kept defensive in case the helper grows.
    return false;
  }
  if (p.kind === "lt") {
    const v = fieldFromCol(run, p.col);
    if (v === null) return false;
    const target = p.val instanceof Date ? p.val : new Date(p.val as string);
    return v.getTime() < target.getTime();
  }
  return true;
}

function applyUpdate(
  predicate: unknown,
  patch: Record<string, unknown>,
): number[] {
  const matched: number[] = [];
  for (const run of runs) {
    if (!evalPredicate(run, predicate)) continue;
    if (patch.completedAt instanceof Date) {
      run.completedAt = patch.completedAt;
    }
    if (typeof patch.failedCount === "number") {
      run.failedCount = patch.failedCount;
    }
    if (typeof patch.totalCount === "number") {
      run.totalCount = patch.totalCount;
    }
    if (typeof patch.okCount === "number") {
      run.okCount = patch.okCount;
    }
    matched.push(run.id);
  }
  return matched;
}

function applyDelete(predicate: unknown): number[] {
  const matched: number[] = [];
  const survivors: FakeRun[] = [];
  for (const run of runs) {
    if (evalPredicate(run, predicate)) {
      matched.push(run.id);
    } else {
      survivors.push(run);
    }
  }
  runs = survivors;
  return matched;
}

beforeEach(() => {
  vi.resetModules();
  runs = [];
  updates.length = 0;
  deletes.length = 0;
  delete process.env.CRM_HEALTH_RECOMPUTE_RUNS_RETENTION_DAYS;
  delete process.env.CRM_HEALTH_RECOMPUTE_STALE_PLACEHOLDER_HOURS;
});

const NOW = new Date("2026-04-30T12:00:00.000Z");

function hoursAgo(n: number): Date {
  return new Date(NOW.getTime() - n * 60 * 60 * 1000);
}
function daysAgo(n: number): Date {
  return new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
}

describe("cleanupHealthRecomputeRuns", () => {
  it("marks stale placeholders unambiguously failed (0/1 succeeded, completedAt=now)", async () => {
    const { cleanupHealthRecomputeRuns } = await import(
      "../services/crm/healthScoreService"
    );

    // Stale placeholder: completedAt === startedAt, started 3h ago.
    const stale = hoursAgo(3);
    runs.push({
      id: 1,
      orgId: 7,
      startedAt: stale,
      completedAt: stale,
      triggerSource: "manual",
      triggeredBy: 99,
      okCount: 0,
      failedCount: 0,
      totalCount: 0,
    });
    // Healthy completed run: completedAt > startedAt, recent.
    runs.push({
      id: 2,
      orgId: 7,
      startedAt: hoursAgo(1),
      completedAt: new Date(hoursAgo(1).getTime() + 5_000),
      triggerSource: "scheduled",
      triggeredBy: null,
      okCount: 50,
      failedCount: 0,
      totalCount: 50,
    });
    // Fresh placeholder under the safety threshold (started 5 min ago).
    const fresh = new Date(NOW.getTime() - 5 * 60 * 1000);
    runs.push({
      id: 3,
      orgId: 7,
      startedAt: fresh,
      completedAt: fresh,
      triggerSource: "manual",
      triggeredBy: 99,
      okCount: 0,
      failedCount: 0,
      totalCount: 0,
    });

    const r = await cleanupHealthRecomputeRuns({ now: NOW });

    expect(r.reconciledStale).toBe(1);
    expect(r.prunedOld).toBe(0);

    // Stale row got bumped to NOW *and* marked failed — UI now shows
    // "0/1 succeeded", not the misleading "0/0 succeeded".
    const reconciled = runs.find((x) => x.id === 1)!;
    expect(reconciled.completedAt.getTime()).toBe(NOW.getTime());
    expect(reconciled.failedCount).toBe(1);
    expect(reconciled.totalCount).toBe(1);
    expect(reconciled.okCount).toBe(0);

    // Healthy + fresh placeholder untouched.
    const healthy = runs.find((x) => x.id === 2)!;
    expect(healthy.completedAt.getTime()).not.toBe(NOW.getTime());
    expect(healthy.okCount).toBe(50);
    const freshRow = runs.find((x) => x.id === 3)!;
    expect(freshRow.completedAt.getTime()).toBe(fresh.getTime());
    expect(freshRow.failedCount).toBe(0);
    expect(freshRow.totalCount).toBe(0);
  });

  it("prunes rows whose startedAt is older than the retention window", async () => {
    const { cleanupHealthRecomputeRuns } = await import(
      "../services/crm/healthScoreService"
    );

    // Old finished row — well past the 90-day window.
    runs.push({
      id: 1,
      orgId: 7,
      startedAt: daysAgo(120),
      completedAt: new Date(daysAgo(120).getTime() + 60_000),
      triggerSource: "scheduled",
      triggeredBy: null,
      okCount: 10,
      failedCount: 0,
      totalCount: 10,
    });
    // Recent — well inside the window.
    runs.push({
      id: 2,
      orgId: 7,
      startedAt: daysAgo(30),
      completedAt: new Date(daysAgo(30).getTime() + 60_000),
      triggerSource: "scheduled",
      triggeredBy: null,
      okCount: 20,
      failedCount: 0,
      totalCount: 20,
    });

    const r = await cleanupHealthRecomputeRuns({ now: NOW });

    expect(r.prunedOld).toBe(1);
    expect(r.reconciledStale).toBe(0);
    expect(runs.map((x) => x.id)).toEqual([2]);
    expect(r.retentionDays).toBe(90);
  });

  it("prunes ancient placeholders outright instead of refreshing them back into the window", async () => {
    const { cleanupHealthRecomputeRuns } = await import(
      "../services/crm/healthScoreService"
    );

    // A placeholder so old it's BOTH stale-by-hours AND past the
    // retention window. The required behaviour is to DELETE it, not
    // bump its `completedAt` forward — otherwise an ancient failed
    // run would resurface as a "recent" recompute on the admin card.
    const ancient = daysAgo(120);
    runs.push({
      id: 1,
      orgId: 7,
      startedAt: ancient,
      completedAt: ancient,
      triggerSource: "manual",
      triggeredBy: 99,
      okCount: 0,
      failedCount: 0,
      totalCount: 0,
    });

    const r = await cleanupHealthRecomputeRuns({ now: NOW });

    expect(r.prunedOld).toBe(1);
    expect(r.reconciledStale).toBe(0);
    expect(runs).toHaveLength(0);

    // Ordering invariant: prune (delete) MUST run before reconcile
    // (update). If reconcile ran first it would bump completedAt to
    // NOW, the prune would then miss it (its startedAt would still be
    // ancient — but if we mistakenly anchored prune on completedAt,
    // the row would survive). Asserting the call order here pins the
    // current implementation against accidental reordering.
    expect(deletes).toHaveLength(1);
    expect(updates).toHaveLength(1);
    // The single delete saw the ancient row before the (no-op) update.
    expect(deletes[0]!.matched).toEqual([1]);
    expect(updates[0]!.matched).toEqual([]);
  });

  it("respects env overrides for retention days and stale-placeholder hours", async () => {
    process.env.CRM_HEALTH_RECOMPUTE_RUNS_RETENTION_DAYS = "30";
    process.env.CRM_HEALTH_RECOMPUTE_STALE_PLACEHOLDER_HOURS = "6";

    const { cleanupHealthRecomputeRuns } = await import(
      "../services/crm/healthScoreService"
    );

    // Placeholder 4h old — still inside the wider 6h grace.
    const fourH = hoursAgo(4);
    runs.push({
      id: 1,
      orgId: 7,
      startedAt: fourH,
      completedAt: fourH,
      triggerSource: "manual",
      triggeredBy: 99,
      okCount: 0,
      failedCount: 0,
      totalCount: 0,
    });
    // Placeholder 8h old — beyond the 6h grace, should reconcile.
    const eightH = hoursAgo(8);
    runs.push({
      id: 2,
      orgId: 7,
      startedAt: eightH,
      completedAt: eightH,
      triggerSource: "manual",
      triggeredBy: 99,
      okCount: 0,
      failedCount: 0,
      totalCount: 0,
    });
    // 60 days old — pruned under the 30-day override.
    runs.push({
      id: 3,
      orgId: 7,
      startedAt: daysAgo(60),
      completedAt: new Date(daysAgo(60).getTime() + 60_000),
      triggerSource: "scheduled",
      triggeredBy: null,
      okCount: 5,
      failedCount: 0,
      totalCount: 5,
    });
    // 10 days old — kept under the 30-day override.
    runs.push({
      id: 4,
      orgId: 7,
      startedAt: daysAgo(10),
      completedAt: new Date(daysAgo(10).getTime() + 60_000),
      triggerSource: "scheduled",
      triggeredBy: null,
      okCount: 5,
      failedCount: 0,
      totalCount: 5,
    });

    const r = await cleanupHealthRecomputeRuns({ now: NOW });

    expect(r.reconciledStale).toBe(1);
    expect(r.prunedOld).toBe(1);
    expect(r.retentionDays).toBe(30);
    expect(r.stalePlaceholderHours).toBe(6);
    expect(runs.map((x) => x.id).sort((a, b) => a - b)).toEqual([1, 2, 4]);
    // The reconciled row (id=2) is unambiguously failed afterwards.
    const reconciled = runs.find((x) => x.id === 2)!;
    expect(reconciled.failedCount).toBe(1);
    expect(reconciled.totalCount).toBe(1);
  });

  it("ignores invalid env overrides and falls back to the defaults", async () => {
    process.env.CRM_HEALTH_RECOMPUTE_RUNS_RETENTION_DAYS = "not a number";
    process.env.CRM_HEALTH_RECOMPUTE_STALE_PLACEHOLDER_HOURS = "0";

    const { cleanupHealthRecomputeRuns } = await import(
      "../services/crm/healthScoreService"
    );

    const r = await cleanupHealthRecomputeRuns({ now: NOW });
    expect(r.retentionDays).toBe(90);
    expect(r.stalePlaceholderHours).toBe(1);
  });

  it("explicit option overrides take priority over env vars", async () => {
    process.env.CRM_HEALTH_RECOMPUTE_RUNS_RETENTION_DAYS = "30";
    process.env.CRM_HEALTH_RECOMPUTE_STALE_PLACEHOLDER_HOURS = "6";

    const { cleanupHealthRecomputeRuns } = await import(
      "../services/crm/healthScoreService"
    );

    const r = await cleanupHealthRecomputeRuns({
      now: NOW,
      retentionDays: 7,
      stalePlaceholderHours: 2,
    });
    expect(r.retentionDays).toBe(7);
    expect(r.stalePlaceholderHours).toBe(2);
  });

  it("returns zero counts when there is nothing to clean", async () => {
    const { cleanupHealthRecomputeRuns } = await import(
      "../services/crm/healthScoreService"
    );

    runs.push({
      id: 1,
      orgId: 7,
      startedAt: hoursAgo(2),
      completedAt: new Date(hoursAgo(2).getTime() + 30_000),
      triggerSource: "scheduled",
      triggeredBy: null,
      okCount: 50,
      failedCount: 0,
      totalCount: 50,
    });

    const r = await cleanupHealthRecomputeRuns({ now: NOW });
    expect(r.reconciledStale).toBe(0);
    expect(r.prunedOld).toBe(0);
    expect(runs).toHaveLength(1);
  });
});
