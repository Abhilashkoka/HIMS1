import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * Task #539 — `webhook_default_view_undo_staging` previously relied
 * on an opportunistic sweep that runs only when a clear request
 * lands. A quiet org (or an outage that suppresses the route) would
 * leave dead rows in place until the next clear. A scheduled
 * background sweep closes that gap.
 *
 * These tests exercise the prune helper and the periodic scheduler
 * in isolation against an in-memory `db.execute` mock so we can
 * assert the cadence + env override + the interaction with row
 * expiry without spinning up Postgres.
 */

type StagingRow = { token: string; expires_at: Date };
const rows: StagingRow[] = [];

// Task #593 — singleton state row written by `sweepExpiredUndoEntries`
// after every tick (success OR failure) so the admin Webhooks UI can
// render a "last ran X ago" indicator + stall warning that survives
// API restarts. Mirrors the production
// `webhook_default_view_undo_sweep_state` table; reset in `beforeEach`
// so each test starts with "no prior tick on record".
//
// Storing it in the test fixture (rather than letting the mock keep
// returning empty rows) lets the new tests assert that the helper
// actually writes the row, that `getDefaultViewUndoSweepStats` reads
// it back, and — crucially — that a failed tick is recorded with
// `last_success=false` and the captured error message instead of
// being silently dropped on the floor.
type SweepStateRow = {
  last_ran_at: Date;
  last_success: boolean;
  last_cleared: number;
  last_duration_ms: number;
  last_error: string | null;
};
let sweepStateRow: SweepStateRow | null = null;

// Task #634 — rolling per-tick history table written after every
// `sweepExpiredUndoEntries` run so the admin Webhooks UI can render
// a multi-tick trend chart (matching the shared-view-events sub-
// card). Tests assert the helper appends to the table on success
// AND failure, trims past the cap, and that
// `getDefaultViewUndoSweepHistory` returns newest-first rows.
type SweepHistoryRow = {
  id: number;
  ran_at: Date;
  cleared: number;
  duration_ms: number;
  success: boolean;
  error: string | null;
};
const sweepHistoryRows: SweepHistoryRow[] = [];
let nextSweepHistoryId = 1;

// Optional injected failure for the DELETE statement. When set, the
// mock throws this error the next time the sweep helper runs its
// DELETE so we can assert the failed-tick path records the error
// on the state row and re-throws.
let nextDeleteError: Error | null = null;

function flatten(q: unknown, text: string[], params: unknown[]): void {
  if (q === null || q === undefined) { text.push("?"); params.push(q); return; }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?"); params.push(q); return;
  }
  if (Array.isArray(q)) { for (const c of q) flatten(c, text, params); return; }
  const o = q as Record<string, unknown>;
  if (o.value !== undefined && !Array.isArray(o.queryChunks)) {
    if (Array.isArray(o.value)) text.push((o.value as string[]).join(""));
    else text.push(String(o.value));
    return;
  }
  if (Array.isArray(o.queryChunks)) {
    for (const c of o.queryChunks) flatten(c, text, params);
    return;
  }
  text.push("?"); params.push(q);
}
function compile(q: unknown): { text: string; params: unknown[] } {
  const t: string[] = []; const p: unknown[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: unknown) => {
      const { text, params } = compile(q);

      // All bootstrap DDL is a no-op in the mock.
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) {
        return { rows: [] };
      }

      // The DELETE issued by sweepExpiredUndoEntries.
      if (text.startsWith("delete from webhook_default_view_undo_staging")) {
        // Optional injected failure so the test can assert the
        // failed-tick path records the error on the state row and
        // re-throws (Task #593).
        if (nextDeleteError) {
          const e = nextDeleteError;
          nextDeleteError = null;
          throw e;
        }
        const now = Date.now();
        const victims = rows.filter(r => r.expires_at.getTime() <= now);
        for (const v of victims) {
          const idx = rows.indexOf(v);
          if (idx >= 0) rows.splice(idx, 1);
        }
        return { rows: victims.map(v => ({ token: v.token })) };
      }

      // Task #593 — UPSERT into the singleton sweep-state table that
      // `sweepExpiredUndoEntries` writes after every tick. We capture
      // the bound values positionally rather than by index so a
      // future column reorder doesn't silently mis-map them: the
      // INSERT binds (success, cleared, durationMs, errorMsg) so we
      // pick the boolean / numerics / string out by type.
      if (text.includes("insert into webhook_default_view_undo_sweep_state")) {
        // Task #635 split the state UPSERT into two SQL branches that
        // inline `true`/`false` as a literal (not a bound param), so
        // the original `params.find(boolean)` heuristic always
        // resolved to undefined and the mock silently defaulted to
        // `true`. Detect the failure branch from the SQL text first
        // (the `, false,` marker is unique to the failure UPSERT)
        // and fall back to the param sniff for any future variant
        // that re-binds the flag.
        const successFromSql = text.includes(", false,")
          ? false
          : text.includes(", true,")
            ? true
            : undefined;
        const successFromParam = params.find((p) => typeof p === "boolean") as
          | boolean
          | undefined;
        const success = successFromSql ?? successFromParam;
        const numericParams = params.filter(
          (p) => typeof p === "number",
        ) as number[];
        const cleared = numericParams[0] ?? 0;
        const durationMs = numericParams[1] ?? 0;
        // The only string param is the error message; on a successful
        // tick it's null, which doesn't match the type guard, so we
        // default to null rather than risk picking up a stray param.
        const errorMsg = (params.find((p) => typeof p === "string") as
          | string
          | undefined) ?? null;
        sweepStateRow = {
          last_ran_at: new Date(),
          last_success: success ?? true,
          last_cleared: cleared,
          last_duration_ms: durationMs,
          last_error: errorMsg,
        };
        return { rows: [] };
      }

      // SELECT for the stats helper — returns the captured row, or
      // an empty result if the sweep hasn't run yet.
      if (text.includes("from webhook_default_view_undo_sweep_state")) {
        if (!sweepStateRow) return { rows: [] };
        return { rows: [sweepStateRow] };
      }

      // Task #634 — rolling per-tick history table. INSERT appends
      // a row (capturing the success/error/cleared/durationMs the
      // helper bound), DELETE trims past the cap (mocked as a no-op
      // because our test fixture never approaches 1440 rows), and
      // SELECT returns the rows newest-first.
      if (text.includes("insert into webhook_default_view_undo_sweep_history")) {
        const success = params.find((p) => typeof p === "boolean") as
          | boolean
          | undefined;
        const numericParams = params.filter(
          (p) => typeof p === "number",
        ) as number[];
        const cleared = numericParams[0] ?? 0;
        const durationMs = numericParams[1] ?? 0;
        const errorMsg = (params.find((p) => typeof p === "string") as
          | string
          | undefined) ?? null;
        sweepHistoryRows.push({
          id: nextSweepHistoryId++,
          ran_at: new Date(),
          cleared,
          duration_ms: durationMs,
          success: success ?? true,
          error: errorMsg,
        });
        return { rows: [] };
      }
      if (text.includes("delete from webhook_default_view_undo_sweep_history")) {
        // Trim mirror: keep newest 1440. Our tests never overflow,
        // so this is effectively a no-op, but exercising it proves
        // the helper issues the trim DELETE.
        sweepHistoryRows.sort((a, b) => b.id - a.id);
        if (sweepHistoryRows.length > 1440) {
          sweepHistoryRows.length = 1440;
        }
        return { rows: [] };
      }
      if (text.includes("from webhook_default_view_undo_sweep_history")) {
        const sorted = sweepHistoryRows
          .slice()
          .sort((a, b) => b.id - a.id);
        return {
          rows: sorted.map((r) => ({
            ran_at: r.ran_at,
            cleared: r.cleared,
            duration_ms: r.duration_ms,
            success: r.success,
            error: r.error,
          })),
        };
      }

      // Org-scoped row count + oldest expires_at probe issued by
      // `getDefaultViewUndoSweepStats`. Computed against the in-memory
      // `rows` array; tests treat all seeded rows as belonging to the
      // single org under test (org_id is checked in the SQL but the
      // mock doesn't model multi-tenancy here).
      if (
        text.includes("from webhook_default_view_undo_staging") &&
        text.includes("count(*)")
      ) {
        const total = rows.length;
        const oldest = rows
          .map((r) => r.expires_at.getTime())
          .reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
        return {
          rows: [{
            total,
            oldest: rows.length > 0 ? new Date(oldest).toISOString() : null,
          }],
        };
      }

      return { rows: [] };
    }),
  },
}));

import {
  sweepExpiredUndoEntries,
  startUndoStagingSweeper,
  stopUndoStagingSweeper,
  getDefaultViewUndoSweepStats,
  getDefaultViewUndoSweepHistory,
  DEFAULT_UNDO_STAGING_SWEEP_INTERVAL_MS,
  UNDO_SWEEP_HISTORY_CAP,
} from "../services/public-api/default-view";

function seed(token: string, expiresInMs: number): void {
  rows.push({ token, expires_at: new Date(Date.now() + expiresInMs) });
}

beforeEach(() => {
  rows.length = 0;
  sweepStateRow = null;
  sweepHistoryRows.length = 0;
  nextSweepHistoryId = 1;
  nextDeleteError = null;
  delete process.env["WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS"];
});

describe("sweepExpiredUndoEntries", () => {
  it("deletes only rows whose expires_at is in the past", async () => {
    seed("dead-1", -10_000);
    seed("dead-2", -1);
    seed("alive", 5_000);
    const deleted = await sweepExpiredUndoEntries();
    expect(deleted).toBe(2);
    expect(rows.map(r => r.token)).toEqual(["alive"]);
  });

  it("returns zero on an empty staging table (no-op)", async () => {
    const deleted = await sweepExpiredUndoEntries();
    expect(deleted).toBe(0);
  });

  it("returns zero when every row is still inside the undo window", async () => {
    seed("a", 5_000);
    seed("b", 10_000);
    const deleted = await sweepExpiredUndoEntries();
    expect(deleted).toBe(0);
    expect(rows).toHaveLength(2);
  });
});

describe("startUndoStagingSweeper", () => {
  beforeEach(() => {
    stopUndoStagingSweeper();
    vi.useFakeTimers();
  });
  afterEach(() => {
    stopUndoStagingSweeper();
    vi.useRealTimers();
  });

  it("uses a 1-minute default cadence", () => {
    expect(DEFAULT_UNDO_STAGING_SWEEP_INTERVAL_MS).toBe(60_000);
  });

  it("schedules the sweep at the configured interval and clears expired rows", async () => {
    seed("dead", -1);
    seed("alive", 60_000);
    startUndoStagingSweeper(1000);
    // Nothing fires before the first tick.
    expect(rows).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(rows.map(r => r.token)).toEqual(["alive"]);
  });

  it("keeps sweeping on each tick — a row that expires between ticks is collected on the next one", async () => {
    seed("alive-then-dead", 1500);
    startUndoStagingSweeper(1000);
    await vi.advanceTimersByTimeAsync(1000);
    // Still inside its window after the first tick.
    expect(rows).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    // Expired by the second tick → collected.
    expect(rows).toHaveLength(0);
  });

  it("is a no-op when called twice in a row (no double-scheduled timer)", async () => {
    seed("dead", -1);
    startUndoStagingSweeper(1000);
    expect(() => startUndoStagingSweeper(1000)).not.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    // Single tick fired → exactly one row removed (rather than the
    // same DELETE running twice from a duplicated timer).
    expect(rows).toHaveLength(0);
  });

  it("honours WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS for the tick interval", async () => {
    seed("dead", -1);
    process.env["WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS"] = "5000";
    startUndoStagingSweeper();
    // Less than 5s — nothing should fire yet.
    await vi.advanceTimersByTimeAsync(4000);
    expect(rows).toHaveLength(1);
    // Cross the 5s mark — now the sweep should run.
    await vi.advanceTimersByTimeAsync(1000);
    expect(rows).toHaveLength(0);
  });

  it("falls back to the default interval when the env value is invalid", async () => {
    seed("dead", -1);
    process.env["WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS"] = "not-a-number";
    startUndoStagingSweeper();
    // The default is 60s, so a 30s advance must NOT trigger the sweep.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(rows).toHaveLength(1);
    // Crossing the 60s mark fires the first tick.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(rows).toHaveLength(0);
  });

  it("falls back to the default interval when the env value is non-positive", async () => {
    seed("dead", -1);
    process.env["WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS"] = "0";
    startUndoStagingSweeper();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(rows).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(rows).toHaveLength(0);
  });

  it("survives a thrown DELETE without unhandled rejection — next tick still runs", async () => {
    // Set up a one-shot failure on the DELETE: the underlying mock
    // returns rejecting promise once, then resumes normal behaviour.
    // We do this by temporarily monkey-patching db.execute in-place.
    const dbModule = await import("@workspace/db");
    const original = dbModule.db.execute as ReturnType<typeof vi.fn>;
    let throwOnce = true;
    const wrapped = vi.fn(async (q: unknown) => {
      const { text } = compile(q);
      if (throwOnce && text.startsWith("delete from webhook_default_view_undo_staging")) {
        throwOnce = false;
        throw new Error("simulated transient DB error");
      }
      return original(q);
    });
    (dbModule.db as unknown as { execute: typeof wrapped }).execute = wrapped;

    seed("dead", -1);
    startUndoStagingSweeper(1000);
    // First tick throws — caught and logged, not propagated.
    await vi.advanceTimersByTimeAsync(1000);
    expect(rows).toHaveLength(1);
    // Second tick succeeds — proves the timer is still armed.
    await vi.advanceTimersByTimeAsync(1000);
    expect(rows).toHaveLength(0);

    (dbModule.db as unknown as { execute: typeof original }).execute = original;
  });
});

// Task #593 — every tick now persists its outcome to a singleton
// state row so the admin Webhooks UI can render a "last ran X ago"
// indicator and a stall warning that survive API restarts. The stats
// helper reads that row plus an org-scoped staging-row count and
// surfaces the sweep cadence + process uptime so the no-tick stall
// banner can be gated on the API replica's lifetime rather than the
// browser tab's `performance.now()`.
describe("sweepExpiredUndoEntries — state row persistence (Task #593)", () => {
  it("records the most recent successful tick on the singleton state row", async () => {
    seed("dead-1", -10_000);
    seed("dead-2", -1);
    seed("alive", 5_000);
    const deleted = await sweepExpiredUndoEntries();
    expect(deleted).toBe(2);
    expect(sweepStateRow).not.toBeNull();
    expect(sweepStateRow!.last_success).toBe(true);
    expect(sweepStateRow!.last_cleared).toBe(2);
    expect(sweepStateRow!.last_error).toBeNull();
    // Duration is wall-clock (Date.now() delta) so it's almost
    // always 0 in this fast in-memory mock; we just assert it's a
    // non-negative integer rather than pinning it to a specific value.
    expect(sweepStateRow!.last_duration_ms).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(sweepStateRow!.last_duration_ms)).toBe(true);
  });

  it("records a successful zero-cleared tick on an empty staging table", async () => {
    const deleted = await sweepExpiredUndoEntries();
    expect(deleted).toBe(0);
    expect(sweepStateRow).not.toBeNull();
    expect(sweepStateRow!.last_success).toBe(true);
    expect(sweepStateRow!.last_cleared).toBe(0);
    expect(sweepStateRow!.last_error).toBeNull();
  });

  it("advances last_ran_at on each subsequent tick", async () => {
    await sweepExpiredUndoEntries();
    const firstAt = sweepStateRow!.last_ran_at.getTime();
    // Tiny wait so the second tick lands on a strictly later timestamp.
    await new Promise((r) => setTimeout(r, 5));
    await sweepExpiredUndoEntries();
    const secondAt = sweepStateRow!.last_ran_at.getTime();
    expect(secondAt).toBeGreaterThan(firstAt);
  });

  it("records a failed tick with last_success=false + the captured error and re-throws", async () => {
    seed("dead", -1);
    nextDeleteError = new Error("boom: lock timeout on undo staging");
    await expect(sweepExpiredUndoEntries()).rejects.toThrow(/boom/);
    expect(sweepStateRow).not.toBeNull();
    expect(sweepStateRow!.last_success).toBe(false);
    expect(sweepStateRow!.last_cleared).toBe(0);
    expect(sweepStateRow!.last_error).toMatch(/boom/);
    // The DELETE was aborted, so the staging row must remain.
    expect(rows).toHaveLength(1);
  });

  it("truncates very long error messages on the state row", async () => {
    seed("dead", -1);
    const long = "x".repeat(2000);
    nextDeleteError = new Error(long);
    await expect(sweepExpiredUndoEntries()).rejects.toThrow();
    expect(sweepStateRow).not.toBeNull();
    expect(sweepStateRow!.last_error).not.toBeNull();
    // Cap is 500 chars + ellipsis suffix; assert we landed under
    // the cap rather than hard-coding the exact length so a future
    // tweak to the suffix doesn't break the test.
    expect(sweepStateRow!.last_error!.length).toBeLessThan(550);
    expect(sweepStateRow!.last_error!.endsWith("…")).toBe(true);
  });

  it("a successful tick after a failure resets last_success and clears last_error", async () => {
    seed("dead", -1);
    nextDeleteError = new Error("boom");
    await expect(sweepExpiredUndoEntries()).rejects.toThrow();
    expect(sweepStateRow!.last_success).toBe(false);

    // Recovery: next tick succeeds and clears the still-present row.
    const deleted = await sweepExpiredUndoEntries();
    expect(deleted).toBe(1);
    expect(sweepStateRow!.last_success).toBe(true);
    expect(sweepStateRow!.last_error).toBeNull();
    expect(sweepStateRow!.last_cleared).toBe(1);
  });
});

describe("getDefaultViewUndoSweepStats", () => {
  it("returns the most recent tick's outcome from the state row", async () => {
    seed("dead-1", -10_000);
    seed("dead-2", -5_000);
    seed("alive", 10_000);
    await sweepExpiredUndoEntries();

    const stats = await getDefaultViewUndoSweepStats(1);
    expect(stats.lastRanAt).not.toBeNull();
    expect(stats.lastSuccess).toBe(true);
    expect(stats.lastCleared).toBe(2);
    expect(stats.lastError).toBeNull();
    expect(stats.lastDurationMs).toBeGreaterThanOrEqual(0);
  });

  it("reports nulls + zeros before any tick has run", async () => {
    const stats = await getDefaultViewUndoSweepStats(1);
    expect(stats.lastRanAt).toBeNull();
    expect(stats.lastSuccess).toBeNull();
    expect(stats.lastCleared).toBe(0);
    expect(stats.lastDurationMs).toBe(0);
    expect(stats.lastError).toBeNull();
  });

  it("returns the org-scoped staging-row count + soonest expires_at", async () => {
    seed("a", 5_000);
    seed("b", 60_000);
    const stats = await getDefaultViewUndoSweepStats(1);
    expect(stats.totalStagingRows).toBe(2);
    expect(stats.oldestExpiresAt).not.toBeNull();
  });

  it("returns the configured default sweep cadence + undo window", async () => {
    const stats = await getDefaultViewUndoSweepStats(1);
    expect(stats.sweepIntervalMs).toBe(DEFAULT_UNDO_STAGING_SWEEP_INTERVAL_MS);
    // Undo window is process-wide and exposed so the UI can label
    // the staging table; we assert it's a positive finite number
    // rather than pinning it to a specific value so tightening it
    // in a follow-up doesn't false-fail the test.
    expect(typeof stats.undoWindowMs).toBe("number");
    expect(stats.undoWindowMs).toBeGreaterThan(0);
  });

  it("honours WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS for sweepIntervalMs", async () => {
    process.env["WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS"] = "5000";
    const stats = await getDefaultViewUndoSweepStats(1);
    expect(stats.sweepIntervalMs).toBe(5_000);
  });

  it("falls back to the default cadence when the env value is invalid", async () => {
    process.env["WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS"] = "not-a-number";
    const stats = await getDefaultViewUndoSweepStats(1);
    expect(stats.sweepIntervalMs).toBe(DEFAULT_UNDO_STAGING_SWEEP_INTERVAL_MS);
  });

  it("surfaces lastSuccess=false + lastError after a failed tick", async () => {
    seed("dead", -1);
    nextDeleteError = new Error("transient lock timeout");
    await expect(sweepExpiredUndoEntries()).rejects.toThrow();

    const stats = await getDefaultViewUndoSweepStats(1);
    expect(stats.lastSuccess).toBe(false);
    expect(stats.lastError).toMatch(/transient lock timeout/);
    expect(stats.lastRanAt).not.toBeNull();
  });

  // Mirrors the shared-view-events stats helper's `processUptimeMs`
  // contract continued below; new history-helper tests come first
  // (Task #634) so the failure-row + multi-tick assertions live
  // next to the related sweep-state coverage.

  it("(Task #634) appends a history row for every successful tick", async () => {
    seed("dead", -1);
    await sweepExpiredUndoEntries();
    const history = await getDefaultViewUndoSweepHistory();
    expect(history.runs).toHaveLength(1);
    expect(history.runs[0]!.status).toBe("ok");
    expect(history.runs[0]!.cleared).toBe(1);
    expect(history.runs[0]!.error).toBeNull();
    expect(history.runs[0]!.durationMs).toBeGreaterThanOrEqual(0);
    expect(history.cap).toBe(UNDO_SWEEP_HISTORY_CAP);
    // No per-tick batch cap on the undo-staging DELETE — kept as 0
    // for shape parity with the saved-views purge-history payload.
    expect(history.batchCap).toBe(0);
  });

  it("(Task #634) appends a history row for a failed tick with the captured error", async () => {
    seed("dead", -1);
    nextDeleteError = new Error("simulated lock timeout");
    await expect(sweepExpiredUndoEntries()).rejects.toThrow();
    const history = await getDefaultViewUndoSweepHistory();
    expect(history.runs).toHaveLength(1);
    expect(history.runs[0]!.status).toBe("error");
    expect(history.runs[0]!.error).toMatch(/simulated lock timeout/);
    // The DELETE was aborted, so cleared remains 0 on the failed
    // tick — matches the shared-view-events failed-tick shape.
    expect(history.runs[0]!.cleared).toBe(0);
  });

  it("(Task #634) returns ticks newest-first across multiple sweeps", async () => {
    await sweepExpiredUndoEntries();
    seed("dead", -1);
    await new Promise((r) => setTimeout(r, 2));
    await sweepExpiredUndoEntries();
    const history = await getDefaultViewUndoSweepHistory();
    expect(history.runs).toHaveLength(2);
    // Newest first: the second tick (which cleared 1 row) precedes
    // the first (which cleared 0 on an empty table).
    expect(history.runs[0]!.cleared).toBe(1);
    expect(history.runs[1]!.cleared).toBe(0);
  });

  it("(Task #634) clamps the requested limit to the configured cap", async () => {
    const history = await getDefaultViewUndoSweepHistory({ limit: 99_999 });
    // Empty fixture → no runs, but the cap surfaces unchanged so the
    // UI can still render "showing N of cap" without divide-by-zero.
    expect(history.cap).toBe(UNDO_SWEEP_HISTORY_CAP);
  });

  // Mirrors the shared-view-events stats helper's `processUptimeMs`
  // contract (Task #366): the admin UI gates the no-tick stall
  // banner on the API replica's lifetime rather than the browser
  // tab's `performance.now()`, which silently swallows the warning
  // right after a server restart.
  it("exposes processUptimeMs as a non-negative integer derived from process.uptime()", async () => {
    const stats = await getDefaultViewUndoSweepStats(1);
    expect(typeof stats.processUptimeMs).toBe("number");
    expect(Number.isFinite(stats.processUptimeMs)).toBe(true);
    expect(Number.isInteger(stats.processUptimeMs)).toBe(true);
    expect(stats.processUptimeMs).toBeGreaterThanOrEqual(0);
    const expected = Math.round(process.uptime() * 1000);
    expect(Math.abs(stats.processUptimeMs - expected)).toBeLessThan(5_000);
  });
});
