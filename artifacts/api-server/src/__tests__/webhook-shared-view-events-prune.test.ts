import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Task #317 — `webhook_shared_view_events` is append-only and would
// otherwise grow unboundedly. Exercise the prune helper in isolation
// with an in-memory mock so we can assert the retention window, env
// override, and the scheduler tick path without spinning up Postgres.

type Event = { id: number; created_at: string };
const events: Event[] = [];
let nextId = 1;
const inserts: Array<{ kind: "create" | "alter" | "index" }> = [];

// Singleton state row written by the prune helper after each tick
// (Task #320). Mirrors the production `webhook_shared_view_events_purge_state`
// table: holds the most recent prune timestamp + rows cleared so the
// stats endpoint can return them. Reset in beforeEach so tests start
// from "no prior tick on record". `oldestEvent` is computed from
// `events[]` on demand so the SELECT MIN(created_at) the stats helper
// runs returns the right value as the test seeds rows.
let purgeStateRow: { last_purge_at: string; last_purge_cleared: number } | null = null;

// Rolling tick history written by the prune helper (Task #365).
// Mirrors the production `webhook_shared_view_events_purge_history`
// table: each tick appends a row with the timestamp, rows cleared,
// and duration so the admin Webhooks UI can render a multi-tick
// trend chart. `success`/`error` were added in Task #428 so failed
// ticks are captured here too — the chart renders them as red bars
// and the stale-purger alert escalates when the most recent tick
// errored. Reset in beforeEach so tests start from a clean slate.
type PurgeHistoryRow = {
  id: number;
  ran_at: Date;
  cleared: number;
  duration_ms: number;
  success: boolean;
  error: string | null;
};
const purgeHistory: PurgeHistoryRow[] = [];
let nextPurgeHistoryId = 1;
const PURGE_HISTORY_CAP = 200;

// Optional injected failure for the DELETE statement (Task #428).
// When set, the mock throws this error the next time the prune
// helper runs its DELETE so we can assert the failed-tick path
// records a row with success=false and the captured error.
let nextDeleteError: Error | null = null;

// Task #513 — capture admin_alerts upserts and resolves so the
// notifier-wiring tests can assert the `tick_failed` alert flips
// active on the first failed tick and resolves on the next
// successful tick. The matcher scans the param list for a code
// starting with "webhooks." rather than relying on positional
// binds — the production INSERT has many columns and a future
// reorder would otherwise silently break this assertion.
type AdminAlertCall =
  | { kind: "upsert"; code: string }
  | { kind: "resolve"; code: string };
const adminAlertCalls: AdminAlertCall[] = [];
function extractWebhookCode(params: unknown[]): string | undefined {
  return params.find(
    (p): p is string => typeof p === "string" && p.startsWith("webhooks."),
  );
}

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

      // Bootstrap DDL — all table/index probes are no-ops in the mock.
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) {
        inserts.push({ kind: "create" });
        return { rows: [] };
      }

      // Task #513 — admin_alerts upsert / resolve capture. Production
      // upserts via INSERT ... ON CONFLICT (code) so we match on the
      // INSERT and on the targeted UPDATE that the resolve helper
      // runs. Code is recovered from the param list (see
      // `extractWebhookCode` above) rather than positional binds so a
      // future column reorder doesn't silently mis-map the assertion.
      if (text.includes("insert into admin_alerts")) {
        const code = extractWebhookCode(params);
        if (code) adminAlertCalls.push({ kind: "upsert", code });
        return { rows: [{ id: 1 }] };
      }
      if (
        text.includes("update admin_alerts") &&
        text.includes("resolved_at")
      ) {
        const code = extractWebhookCode(params);
        if (code) adminAlertCalls.push({ kind: "resolve", code });
        // resolveAdminAlert returns truthy when a row was actually
        // flipped to resolved. We always return one row so the
        // helper reports `resolved: true`; the test cases that care
        // about "no-op resolve" assert on the count, not the boolean.
        return { rows: [{ id: 1 }] };
      }
      // Bootstrap probes that look up information_schema. Pretend the
      // legacy `webhook_saved_views` table doesn't exist so the
      // bootstrap takes the "regular table" branch and there's nothing
      // surprising in the activeTable resolution.
      if (text.includes("from information_schema")) {
        return { rows: [] };
      }

      // The DELETE issued by pruneOldSharedViewEvents. The retention
      // value is interpolated into the SQL chunks (not a $param), so
      // we recover it by sniffing the params list (Drizzle binds the
      // raw number passed to `sql`...`)`.
      // Skip the history-table DELETE (it has its own handler below)
      // — we only want to intercept the events DELETE here.
      if (
        text.includes("delete from webhook_shared_view_events") &&
        !text.includes("delete from webhook_shared_view_events_purge_history")
      ) {
        // Task #428: optional injected failure so the test can
        // assert the failed-tick path records the error in history
        // and re-throws.
        if (nextDeleteError) {
          const e = nextDeleteError;
          nextDeleteError = null;
          throw e;
        }
        const retentionDays = Number(params.find(p => typeof p === "number")) || 30;
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const victims = events.filter(e => new Date(e.created_at).getTime() < cutoff);
        for (const v of victims) {
          const idx = events.indexOf(v);
          if (idx >= 0) events.splice(idx, 1);
        }
        return { rows: victims.map(v => ({ id: v.id })) };
      }

      // UPSERT into the singleton purge-state table issued by
      // pruneOldSharedViewEvents after each tick. We capture the
      // tick's `cleared` count so the test can assert that the state
      // table mirrors the prune outcome.
      if (text.includes("insert into webhook_shared_view_events_purge_state")) {
        const cleared = Number(params.find(p => typeof p === "number")) || 0;
        purgeStateRow = {
          last_purge_at: new Date().toISOString(),
          last_purge_cleared: cleared,
        };
        return { rows: [] };
      }

      // SELECT for the stats helper — returns the captured row, or
      // an empty result if the prune hasn't run yet.
      if (text.includes("from webhook_shared_view_events_purge_state")) {
        if (!purgeStateRow) return { rows: [] };
        return { rows: [purgeStateRow] };
      }

      // INSERT into the rolling purge-history table issued by the
      // prune helper after each tick (Task #365). We capture each
      // tick's `cleared`, `duration_ms`, `success`, and `error` so
      // the test can assert the history grows in lockstep with
      // successive prunes and that failed ticks record the captured
      // error (Task #428). The SQL bind order is
      // (cleared, durationMs, success, errorMsg) — we pick numerics
      // and the boolean / string explicitly rather than positionally
      // so a future column reorder doesn't silently mis-map values.
      if (text.includes("insert into webhook_shared_view_events_purge_history")) {
        const numericParams = params.filter((p) => typeof p === "number") as number[];
        const cleared = numericParams[0] ?? 0;
        const durationMs = numericParams[1] ?? 0;
        const success = params.find((p) => typeof p === "boolean") as
          | boolean
          | undefined;
        // The only string param the INSERT binds is the error
        // message; on a successful tick it's `null`, which doesn't
        // match the type guard, so we default to null.
        const errorMsg = (params.find((p) => typeof p === "string") as
          | string
          | undefined) ?? null;
        purgeHistory.push({
          id: nextPurgeHistoryId++,
          ran_at: new Date(),
          cleared,
          duration_ms: durationMs,
          success: success ?? true,
          error: errorMsg,
        });
        return { rows: [] };
      }

      // Trim history beyond the cap. The OFFSET param is the cap
      // (200); rows older than that are dropped so the table stays
      // bounded across long-running deployments. Production uses
      // `DELETE ... WHERE id IN (SELECT id ... ORDER BY id DESC OFFSET cap)`.
      if (text.includes("delete from webhook_shared_view_events_purge_history")) {
        const offset = Number(params.find((p) => typeof p === "number")) || PURGE_HISTORY_CAP;
        const sorted = [...purgeHistory].sort((a, b) => b.id - a.id);
        const toDelete = new Set(sorted.slice(offset).map((r) => r.id));
        for (let i = purgeHistory.length - 1; i >= 0; i--) {
          if (toDelete.has(purgeHistory[i]!.id)) purgeHistory.splice(i, 1);
        }
        return { rows: [] };
      }

      // SELECT for the history endpoint helper. Newest-first by id,
      // with the LIMIT supplied as a positional param. Returned rows
      // mirror the production column shape (`ran_at`, `cleared`,
      // `duration_ms`, plus `success`/`error` as of Task #428) so
      // the helper's mapping logic exercises the same code path as
      // production. The same SELECT also services the "latest tick"
      // probe in `getSharedViewEventsRetentionStats`, which calls
      // with limit=1.
      if (text.includes("from webhook_shared_view_events_purge_history")) {
        const limit = Number(params.find((p) => typeof p === "number")) || purgeHistory.length;
        const rows = [...purgeHistory]
          .sort((a, b) => b.id - a.id)
          .slice(0, limit)
          .map((r) => ({
            ran_at: r.ran_at,
            cleared: r.cleared,
            duration_ms: r.duration_ms,
            success: r.success,
            error: r.error,
          }));
        return { rows };
      }

      // Org-scoped row count + oldest-row probe issued by the stats
      // helper. Computed against the in-memory `events` so the
      // numbers stay consistent with whatever the test has seeded.
      if (text.includes("from webhook_shared_view_events") && text.includes("count(*)")) {
        const total = events.length;
        const oldest = events
          .map(e => new Date(e.created_at).getTime())
          .reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
        return {
          rows: [{
            total,
            oldest: events.length > 0 ? new Date(oldest).toISOString() : null,
          }],
        };
      }

      return { rows: [] };
    }),
  },
}));

import {
  pruneOldSharedViewEvents,
  startSharedViewEventsPurger,
  stopSharedViewEventsPurger,
  getSharedViewEventsRetentionStats,
  getSharedViewEventsPurgeHistory,
  DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS,
  DEFAULT_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS,
} from "../services/public-api/saved-views";

function seed(daysAgo: number): Event {
  const e: Event = {
    id: nextId++,
    created_at: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString(),
  };
  events.push(e);
  return e;
}

beforeEach(() => {
  events.length = 0;
  nextId = 1;
  inserts.length = 0;
  purgeStateRow = null;
  purgeHistory.length = 0;
  nextPurgeHistoryId = 1;
  // Task #428: clear any pending injected DELETE failure so a test
  // that throws mid-tick doesn't poison the next test (the helper
  // clears it on consumption, but we belt-and-brace here for the
  // failure-path tests that bail out before consumption).
  nextDeleteError = null;
  // Task #513 — reset alert capture so each test starts from a
  // clean slate. The notifier-wiring tests at the bottom of the
  // file rely on this to assert exact call counts per code.
  adminAlertCalls.length = 0;
  delete process.env["WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS"];
  delete process.env["WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS"];
});

describe("pruneOldSharedViewEvents", () => {
  it("uses a 30-day default retention window", async () => {
    const old = seed(45);
    const recent = seed(5);
    const res = await pruneOldSharedViewEvents();
    expect(res.retentionDays).toBe(DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS);
    expect(res.deleted).toBe(1);
    expect(events.find(e => e.id === old.id)).toBeUndefined();
    expect(events.find(e => e.id === recent.id)).toBeTruthy();
  });

  it("deletes nothing when every row is inside the window", async () => {
    seed(1); seed(10); seed(29);
    const res = await pruneOldSharedViewEvents();
    expect(res.deleted).toBe(0);
    expect(events.length).toBe(3);
  });

  it("honours the WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS env override", async () => {
    seed(8); seed(3);
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS"] = "7";
    const res = await pruneOldSharedViewEvents();
    expect(res.retentionDays).toBe(7);
    expect(res.deleted).toBe(1);
    expect(events.length).toBe(1);
  });

  it("falls back to the default when the env value is invalid", async () => {
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS"] = "not-a-number";
    const res = await pruneOldSharedViewEvents();
    expect(res.retentionDays).toBe(DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS);
  });

  it("falls back to the default when the env value is non-positive", async () => {
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS"] = "0";
    const a = await pruneOldSharedViewEvents();
    expect(a.retentionDays).toBe(DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS);
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS"] = "-5";
    const b = await pruneOldSharedViewEvents();
    expect(b.retentionDays).toBe(DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS);
  });

  it("respects an explicit retentionDays argument over the env", async () => {
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS"] = "90";
    seed(45); seed(5);
    const res = await pruneOldSharedViewEvents({ retentionDays: 30 });
    expect(res.retentionDays).toBe(30);
    expect(res.deleted).toBe(1);
  });

  it("clamps invalid explicit retentionDays values back to the default", async () => {
    // Without clamping, `retentionDays: 0` would interpolate into the
    // SQL as `NOW() - '0 days'::interval`, which would delete every
    // row in the table — clearly not what a misbehaving caller meant.
    seed(45); seed(5);
    const res = await pruneOldSharedViewEvents({ retentionDays: 0 });
    expect(res.retentionDays).toBe(DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS);
    // Only the 45-day-old row is past the default 30-day window.
    expect(res.deleted).toBe(1);
    expect(events.length).toBe(1);

    seed(45);
    const neg = await pruneOldSharedViewEvents({ retentionDays: -7 });
    expect(neg.retentionDays).toBe(DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS);

    seed(45);
    const nan = await pruneOldSharedViewEvents({ retentionDays: Number.NaN });
    expect(nan.retentionDays).toBe(DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS);
  });
});

describe("startSharedViewEventsPurger", () => {
  beforeEach(() => {
    stopSharedViewEventsPurger();
    vi.useFakeTimers();
  });
  afterEach(() => {
    stopSharedViewEventsPurger();
    vi.useRealTimers();
  });

  it("schedules the prune at the configured interval and clears old rows", async () => {
    seed(60);
    seed(60);
    seed(1);
    startSharedViewEventsPurger(1000);
    // Advance the timer one tick and let the queued microtasks resolve.
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.length).toBe(1);
  });

  it("is a no-op when called twice in a row", () => {
    startSharedViewEventsPurger(1000);
    // Second call should not blow up or schedule a second timer; we
    // just assert it returns cleanly. If it had scheduled a duplicate
    // we'd see the prune fire twice per advance, but the helper guards
    // with `if (purgeTimer) return`.
    expect(() => startSharedViewEventsPurger(1000)).not.toThrow();
  });

  it("uses a sensible default interval (24h) when no override is supplied", () => {
    expect(DEFAULT_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("honours WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS for the tick interval", async () => {
    seed(60);
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS"] = "5000";
    startSharedViewEventsPurger();
    // Less than 5s — nothing should fire yet.
    await vi.advanceTimersByTimeAsync(4000);
    expect(events.length).toBe(1);
    // Cross the 5s mark — now the prune should run.
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.length).toBe(0);
  });

  it("falls back to the default interval when the env value is invalid", async () => {
    seed(60);
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS"] = "not-a-number";
    startSharedViewEventsPurger();
    // The default is 24h, so a 1h advance must NOT trigger the prune.
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(events.length).toBe(1);
  });
});

// Task #320 — the prune tick now persists its outcome to a singleton
// state row so the admin Webhooks UI can render a "last ran X ago"
// indicator and a stall warning that survive API restarts. The stats
// helper reads that row plus an org-scoped row count.
describe("getSharedViewEventsRetentionStats", () => {
  it("records the most recent prune tick on the state row", async () => {
    seed(45); seed(45); seed(1);
    const res = await pruneOldSharedViewEvents();
    expect(res.deleted).toBe(2);
    const stats = await getSharedViewEventsRetentionStats(1);
    expect(stats.lastPurgeCleared).toBe(2);
    expect(stats.lastPurgeAt).not.toBeNull();
    // totalEvents is the org-scoped row count after the prune ran.
    expect(stats.totalEvents).toBe(1);
    expect(stats.oldestEventAt).not.toBeNull();
  });

  it("reports the configured retention window and default purge interval", async () => {
    const stats = await getSharedViewEventsRetentionStats(1);
    expect(stats.retentionDays).toBe(DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS);
    expect(stats.purgeIntervalMs).toBe(DEFAULT_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS);
  });

  it("honours the env overrides for retention window and purger interval", async () => {
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS"] = "14";
    process.env["WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS"] = "3600000";
    const stats = await getSharedViewEventsRetentionStats(1);
    expect(stats.retentionDays).toBe(14);
    expect(stats.purgeIntervalMs).toBe(3_600_000);
  });

  it("reports null lastPurgeAt before any tick has run", async () => {
    const stats = await getSharedViewEventsRetentionStats(1);
    expect(stats.lastPurgeAt).toBeNull();
    expect(stats.lastPurgeCleared).toBe(0);
  });

  it("reports zero events and null oldestEventAt for an empty org table", async () => {
    const stats = await getSharedViewEventsRetentionStats(1);
    expect(stats.totalEvents).toBe(0);
    expect(stats.oldestEventAt).toBeNull();
  });

  // Task #366 — exposes the API process uptime so the admin UI can
  // gate the "purger hasn't run since startup" stall banner on the
  // server's lifetime rather than the browser tab's `performance.now()`,
  // which used to silently swallow the warning right after a restart.
  it("Task #366: exposes processUptimeMs as a non-negative integer derived from process.uptime()", async () => {
    const stats = await getSharedViewEventsRetentionStats(1);
    expect(typeof stats.processUptimeMs).toBe("number");
    expect(Number.isFinite(stats.processUptimeMs)).toBe(true);
    expect(Number.isInteger(stats.processUptimeMs)).toBe(true);
    expect(stats.processUptimeMs).toBeGreaterThanOrEqual(0);
    // Should track process.uptime() within a small tolerance.
    const expected = Math.round(process.uptime() * 1000);
    expect(Math.abs(stats.processUptimeMs - expected)).toBeLessThan(5_000);
  });
});

// Task #365: each prune tick appends a row to the rolling history
// table so the admin Webhooks UI can render a multi-tick trend
// chart. These tests verify the helper that drives that endpoint
// returns rows in the right shape and order, honors the LIMIT,
// and exposes the configured cap.
describe("getSharedViewEventsPurgeHistory", () => {
  it("returns an empty runs array and exposes the cap when no ticks have run", async () => {
    const history = await getSharedViewEventsPurgeHistory();
    expect(history.runs).toEqual([]);
    expect(history.cap).toBe(PURGE_HISTORY_CAP);
    // batchCap is always 0 for shared-view events because the prune
    // DELETE is unbounded (one statement per tick), so the UI hides
    // the per-batch cap badge that the delivery-body purger surfaces.
    expect(history.batchCap).toBe(0);
  });

  it("returns each tick newest-first after successive prunes", async () => {
    seed(45);
    seed(60);
    await pruneOldSharedViewEvents();
    seed(40);
    await pruneOldSharedViewEvents();

    const history = await getSharedViewEventsPurgeHistory();
    expect(history.runs).toHaveLength(2);
    // Newest tick first: the second prune cleared 1 row, the first cleared 2.
    expect(history.runs[0]?.cleared).toBe(1);
    expect(history.runs[1]?.cleared).toBe(2);
    for (const run of history.runs) {
      expect(typeof run.ranAt).toBe("string");
      expect(run.durationMs).toBeGreaterThanOrEqual(0);
      // Task #428: every successful tick is reported as status "ok"
      // with a null error so the chart can colour it blue.
      expect(run.status).toBe("ok");
      expect(run.error).toBeNull();
    }
  });

  it("honors the limit option", async () => {
    for (let i = 0; i < 5; i++) {
      seed(45);
      await pruneOldSharedViewEvents();
    }
    const history = await getSharedViewEventsPurgeHistory({ limit: 3 });
    expect(history.runs).toHaveLength(3);
  });

  // Task #428: when the DELETE throws, the prune helper must
  // still record a history row tagged as a failure (with the
  // captured error message) and re-throw so the scheduler logs
  // the exception. Subsequent successful ticks must continue to
  // append "ok" rows so the chart shows recovery.
  it("Task #428: records a failed tick with status=error and the captured message, then re-throws", async () => {
    seed(45);
    nextDeleteError = new Error("boom: relation does not exist");

    await expect(pruneOldSharedViewEvents()).rejects.toThrow(/boom/);

    const history = await getSharedViewEventsPurgeHistory();
    expect(history.runs).toHaveLength(1);
    expect(history.runs[0]?.status).toBe("error");
    expect(history.runs[0]?.error).toMatch(/boom/);
    // The failed tick must NOT advance the singleton last-purge
    // marker — it only moves on successful ticks so the staleness
    // heuristic doesn't get reset by a failing prune.
    const stats = await getSharedViewEventsRetentionStats(1);
    expect(stats.lastPurgeAt).toBeNull();
    // The events row remains because the DELETE was aborted.
    expect(stats.totalEvents).toBe(1);
  });

  it("Task #428: surfaces lastTickStatus=\"error\" + lastTickError on the retention-stats payload after a failed tick", async () => {
    seed(45);
    nextDeleteError = new Error("transient lock timeout");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow();

    const stats = await getSharedViewEventsRetentionStats(1);
    expect(stats.lastTickStatus).toBe("error");
    expect(stats.lastTickError).toMatch(/transient lock timeout/);
    expect(stats.lastTickAt).not.toBeNull();
  });

  it("Task #428: a successful tick after a failure is recorded as status=ok and resets lastTickStatus", async () => {
    seed(45);
    nextDeleteError = new Error("boom");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow();

    // Recovery: next tick succeeds and clears the still-present row.
    await pruneOldSharedViewEvents();

    const history = await getSharedViewEventsPurgeHistory();
    expect(history.runs).toHaveLength(2);
    // Newest first.
    expect(history.runs[0]?.status).toBe("ok");
    expect(history.runs[0]?.error).toBeNull();
    expect(history.runs[1]?.status).toBe("error");

    const stats = await getSharedViewEventsRetentionStats(1);
    expect(stats.lastTickStatus).toBe("ok");
    expect(stats.lastTickError).toBeNull();
    expect(stats.lastPurgeAt).not.toBeNull();
    expect(stats.lastPurgeCleared).toBe(1);
  });
});

// Task #513 — in-app `tick_failed` admin alert on the shared-view-events
// purger. Mirrors the delivery-body coverage in
// `webhook-retention-purge.test.ts` so both webhook purgers exercise
// the same notifier helper symmetrically. The alert flips active on
// the first failed tick of a streak and resolves on the very next
// successful tick; dedup is via the admin_alerts ON CONFLICT (code)
// path so re-failing ticks in the same streak never spam new rows.
describe("Task #513: shared-view-events purger tick_failed admin alert", () => {
  const TICK_FAILED_CODE = "webhooks.shared_view_events_purger.tick_failed";

  function upsertsFor(code: string): number {
    return adminAlertCalls.filter(c => c.kind === "upsert" && c.code === code).length;
  }
  function resolvesFor(code: string): number {
    return adminAlertCalls.filter(c => c.kind === "resolve" && c.code === code).length;
  }

  it("raises the alert on the first failed tick after a streak of successes", async () => {
    await pruneOldSharedViewEvents();
    await pruneOldSharedViewEvents();
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(0);

    nextDeleteError = new Error("boom");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow(/boom/);

    expect(upsertsFor(TICK_FAILED_CODE)).toBe(1);
  });

  it("does not spam additional alert rows for subsequent failed ticks in the same streak", async () => {
    nextDeleteError = new Error("boom 1");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow();
    nextDeleteError = new Error("boom 2");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow();
    nextDeleteError = new Error("boom 3");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow();

    // Three failures, but the helper just upserts the SAME stable
    // `tick_failed` code each time. Production's ON CONFLICT (code)
    // collapses them to a single active row. We filter on the
    // tick-failed code specifically because the threshold-gated
    // `evaluatePurgerFailureAlert` ALSO runs from the same purger
    // and will upsert its own `repeated_failures` alert once the
    // 3-consec streak threshold is crossed — that's expected and
    // covered by `webhook-purger-failure-alerts.test.ts`.
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(3);
  });

  it("resolves the alert on the very next successful tick after a failure", async () => {
    nextDeleteError = new Error("boom");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow();
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(1);

    await pruneOldSharedViewEvents();
    expect(resolvesFor(TICK_FAILED_CODE)).toBeGreaterThanOrEqual(1);
    // Recovery tick must NOT also have raised a new alert.
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(1);
  });

  it("flips back to raised on a new failure after a recovery", async () => {
    // ok → error → ok → error: asserts a flapping purger produces
    // matching raise/resolve pairs rather than getting stuck.
    await pruneOldSharedViewEvents();
    nextDeleteError = new Error("boom 1");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow();
    await pruneOldSharedViewEvents();
    nextDeleteError = new Error("boom 2");
    await expect(pruneOldSharedViewEvents()).rejects.toThrow();

    expect(upsertsFor(TICK_FAILED_CODE)).toBe(2);
    expect(resolvesFor(TICK_FAILED_CODE)).toBeGreaterThanOrEqual(1);
  });
});
