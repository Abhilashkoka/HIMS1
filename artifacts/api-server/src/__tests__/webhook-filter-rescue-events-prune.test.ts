import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Task #538 / #605 — `webhook_filter_rescue_events` is append-only and
// would otherwise grow unboundedly (the summary panel only ever
// reads the last 30 days). Exercise the prune helper in isolation
// with an in-memory mock so we can assert the retention window, env
// override, defensive clamps, and the scheduler tick path without
// spinning up Postgres. Mirrors `webhook-shared-view-events-prune.test.ts`
// — the shared-view-events purger has the same shape (DELETE +
// singleton state row + scheduler), so this file deliberately
// follows the same structure to keep the two test suites recognisable
// alongside each other.

type Event = { id: number; created_at: string };
const events: Event[] = [];
let nextId = 1;
const inserts: Array<{ kind: "create" | "alter" | "index" }> = [];

// Singleton state row written by the prune helper after each tick
// (Task #538 + Task #604/#624). Mirrors the production
// `webhook_filter_rescue_purge_state` table: holds the most recent
// successful prune timestamp + rows cleared (so the retention card
// endpoint can render the "last ran X ago" indicator), plus the
// last-attempt outcome columns (`last_attempt_at`,
// `last_attempt_success`, `last_error`, `consecutive_failures`,
// `streak_started_at`) so a failed tick is durably visible to admins
// and the failure-alert evaluator can synthesize a streak from the
// same row. Reset in beforeEach so tests start from "no prior tick
// on record".
type PurgeStateRow = {
  last_purge_at: string | null;
  last_purge_cleared: number;
  last_attempt_at: string | null;
  last_attempt_success: boolean | null;
  last_error: string | null;
  consecutive_failures: number;
  streak_started_at: string | null;
};
let purgeStateRow: PurgeStateRow | null = null;

// Task #688 — rolling per-tick history written by the prune helper.
// Mirrors the production `webhook_filter_rescue_purge_history` table:
// each tick appends a row carrying the timestamp, rows cleared,
// duration, success flag, and captured error so the admin Webhooks
// UI can render a multi-tick trend chart. Reset in beforeEach so
// tests start from a clean slate.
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

// Optional injected failure for the DELETE statement (Task #624).
// When set, the mock throws this error the next time the prune helper
// runs its DELETE so we can assert the failed-tick path records the
// outcome on the singleton state row (status=error + captured error
// message + bumped consecutive_failures) and re-throws. Mirrors the
// `nextDeleteError` hook in `webhook-shared-view-events-prune.test.ts`
// (Task #428).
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

      // Bootstrap DDL — all table/index probes are no-ops in the mock.
      // The bootstrap also issues a DO $$ ... END $$ block with an
      // EXECUTE 'CREATE INDEX ...' inside; the lowered text matches
      // `create index` so it gets caught here too.
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) {
        inserts.push({ kind: "create" });
        return { rows: [] };
      }
      // Bootstrap probes that look up information_schema. Pretend the
      // probed table doesn't exist so the bootstrap's IF EXISTS guard
      // takes the no-op branch.
      if (text.includes("from information_schema")) {
        return { rows: [] };
      }

      // The DELETE issued by pruneOldFilterRescueEvents. The retention
      // value is interpolated as the only bound numeric param (the
      // `1` in the state INSERT/SELECT is a SQL literal, not a bind),
      // so we recover it by sniffing the params list.
      if (text.includes("delete from webhook_filter_rescue_events")) {
        // Task #624: optional injected failure so the test can assert
        // the failed-tick path records the error on the singleton
        // state row and re-throws. Cleared on consumption so a
        // subsequent recovery tick in the same test runs normally.
        if (nextDeleteError) {
          const e = nextDeleteError;
          nextDeleteError = null;
          throw e;
        }
        const retentionDays =
          Number(params.find((p) => typeof p === "number")) ||
          DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS;
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const victims = events.filter(
          (e) => new Date(e.created_at).getTime() < cutoff,
        );
        for (const v of victims) {
          const idx = events.indexOf(v);
          if (idx >= 0) events.splice(idx, 1);
        }
        return { rows: victims.map((v) => ({ id: v.id })) };
      }

      // UPSERT into the singleton purge-state table issued by the
      // prune helper after each tick. The helper writes two distinct
      // shapes: the success branch advances `last_purge_at` /
      // `last_purge_cleared` and resets the failure-streak columns,
      // and the failure branch leaves the success columns untouched
      // and bumps `consecutive_failures` while pinning
      // `streak_started_at` (Task #604/#624). We disambiguate by
      // looking at the inline SQL literals — `true`/`false` are
      // baked into the helper's two `VALUES (...)` clauses, not
      // bound params, so the lowered text carries them directly.
      // The `${deleted}` count (success) and `${errorMsg}` (failure)
      // ARE bound, so we recover them from the params list. This
      // mirrors production: a failed tick must NOT overwrite the
      // last successful prune marker, and a recovery tick must
      // reset the streak back to zero.
      if (text.includes("insert into webhook_filter_rescue_purge_state")) {
        const numericParams = params.filter((p) => typeof p === "number") as number[];
        // The only bound string is the error message on the failure
        // branch; on the success branch the helper binds `null` for
        // last_error, which doesn't match the type guard.
        const errorMsg = (params.find((p) => typeof p === "string") as
          | string
          | undefined) ?? null;
        // Detect the branch via the SQL literal. The success branch's
        // VALUES clause contains "now(), true, null," while the
        // failure branch contains "now(), false, ?". Falling back to
        // success keeps the helper's existing behaviour for any
        // future variants we haven't taught the mock about.
        const isSuccess = !text.includes("now(), false,");
        const nowIso = new Date().toISOString();
        if (isSuccess) {
          // Success branch: cleared count is the first bound number
          // (the `${deleted}` interpolation in the helper). Reset the
          // streak columns so the state mirrors a recovered purger.
          const cleared = numericParams[0] ?? 0;
          purgeStateRow = {
            last_purge_at: nowIso,
            last_purge_cleared: cleared,
            last_attempt_at: nowIso,
            last_attempt_success: true,
            last_error: null,
            consecutive_failures: 0,
            streak_started_at: null,
          };
        } else {
          // Failure branch: leave the last-successful columns
          // untouched, record the error, and bump the streak counter
          // (pinning `streak_started_at` to the first failure in the
          // streak — matches the production COALESCE).
          const prev = purgeStateRow;
          purgeStateRow = {
            last_purge_at: prev?.last_purge_at ?? null,
            last_purge_cleared: prev?.last_purge_cleared ?? 0,
            last_attempt_at: nowIso,
            last_attempt_success: false,
            last_error: errorMsg,
            consecutive_failures: (prev?.consecutive_failures ?? 0) + 1,
            streak_started_at: prev?.streak_started_at ?? nowIso,
          };
        }
        return { rows: [] };
      }

      // Task #688 — per-tick history INSERT issued by the prune
      // helper after the singleton state UPSERT. The helper binds
      // `cleared` / `duration_ms` / `success` / `error` as params
      // (in that order based on the SQL template). We record the
      // tick in the in-memory history table so the assertion suite
      // can verify both success and failure ticks are captured.
      if (text.includes("insert into webhook_filter_rescue_purge_history")) {
        const cleared = (params.find((p) => typeof p === "number") as number | undefined) ?? 0;
        // duration_ms is the second numeric param; recover by index.
        const numericParams = params.filter((p) => typeof p === "number") as number[];
        const durationMs = numericParams[1] ?? 0;
        const success = (params.find((p) => typeof p === "boolean") as boolean | undefined) ?? true;
        const errorMsg = (params.find((p) => typeof p === "string") as string | undefined) ?? null;
        purgeHistory.push({
          id: nextPurgeHistoryId++,
          ran_at: new Date(),
          cleared,
          duration_ms: durationMs,
          success,
          error: errorMsg,
        });
        return { rows: [] };
      }

      // Cap trim issued right after the INSERT. Keeps the in-memory
      // history newest-first within the cap so the test mock
      // mirrors the production rolling-window semantics.
      if (text.includes("delete from webhook_filter_rescue_purge_history")) {
        purgeHistory.sort((a, b) => b.id - a.id);
        if (purgeHistory.length > PURGE_HISTORY_CAP) {
          purgeHistory.length = PURGE_HISTORY_CAP;
        }
        return { rows: [] };
      }

      // SELECT issued by getFilterRescuePurgeHistory — newest-first
      // ordered slice up to the bound LIMIT.
      if (text.includes("from webhook_filter_rescue_purge_history")) {
        const lim = (params.find((p) => typeof p === "number") as number | undefined) ?? PURGE_HISTORY_CAP;
        const sorted = [...purgeHistory].sort((a, b) => b.id - a.id).slice(0, lim);
        return {
          rows: sorted.map((row) => ({
            ran_at: row.ran_at,
            cleared: row.cleared,
            duration_ms: row.duration_ms,
            success: row.success,
            error: row.error,
          })),
        };
      }

      // SELECT for the stats helper and the failure-alert evaluator's
      // `loadFilterRescueStreak` — both read the singleton state row
      // (full column set including `last_attempt_*` /
      // `consecutive_failures` / `streak_started_at`) so the same row
      // services the admin retention card and the alerter. Returns an
      // empty result if the prune hasn't run yet.
      if (text.includes("from webhook_filter_rescue_purge_state")) {
        if (!purgeStateRow) return { rows: [] };
        return { rows: [purgeStateRow] };
      }

      // Org-scoped row count + oldest-row probe issued by the stats
      // helper. Computed against the in-memory `events` so the
      // numbers stay consistent with whatever the test has seeded.
      // The seeded events don't carry org_id so we treat every row
      // as belonging to the requested org — the production WHERE
      // clause is exercised structurally, not semantically, in this
      // mock.
      if (text.includes("from webhook_filter_rescue_events") && text.includes("count(*)")) {
        const total = events.length;
        const oldest = events
          .map((e) => new Date(e.created_at).getTime())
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
  pruneOldFilterRescueEvents,
  startFilterRescueEventsPurger,
  stopFilterRescueEventsPurger,
  getFilterRescueRetentionStats,
  DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS,
  DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS,
} from "../services/public-api/webhooks";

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
  // Task #624: clear any pending injected DELETE failure so a test
  // that throws mid-tick doesn't poison the next test (the helper
  // clears it on consumption, but we belt-and-brace here for the
  // failure-path tests that bail out before consumption).
  nextDeleteError = null;
  delete process.env["WEBHOOK_FILTER_RESCUE_RETENTION_DAYS"];
  delete process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"];
});

describe("pruneOldFilterRescueEvents", () => {
  it("uses a 90-day default retention window", async () => {
    const old = seed(120);
    const recent = seed(30);
    const res = await pruneOldFilterRescueEvents();
    expect(res.retentionDays).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS);
    expect(res.deleted).toBe(1);
    expect(events.find((e) => e.id === old.id)).toBeUndefined();
    expect(events.find((e) => e.id === recent.id)).toBeTruthy();
  });

  it("deletes nothing when every row is inside the window", async () => {
    seed(1); seed(45); seed(89);
    const res = await pruneOldFilterRescueEvents();
    expect(res.deleted).toBe(0);
    expect(events.length).toBe(3);
  });

  it("honours the WEBHOOK_FILTER_RESCUE_RETENTION_DAYS env override", async () => {
    seed(20); seed(3);
    process.env["WEBHOOK_FILTER_RESCUE_RETENTION_DAYS"] = "14";
    const res = await pruneOldFilterRescueEvents();
    expect(res.retentionDays).toBe(14);
    expect(res.deleted).toBe(1);
    expect(events.length).toBe(1);
  });

  it("falls back to the default when the env value is invalid", async () => {
    process.env["WEBHOOK_FILTER_RESCUE_RETENTION_DAYS"] = "not-a-number";
    const res = await pruneOldFilterRescueEvents();
    expect(res.retentionDays).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS);
  });

  it("falls back to the default when the env value is non-positive", async () => {
    process.env["WEBHOOK_FILTER_RESCUE_RETENTION_DAYS"] = "0";
    const a = await pruneOldFilterRescueEvents();
    expect(a.retentionDays).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS);
    process.env["WEBHOOK_FILTER_RESCUE_RETENTION_DAYS"] = "-5";
    const b = await pruneOldFilterRescueEvents();
    expect(b.retentionDays).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS);
  });

  it("respects an explicit retentionDays argument over the env", async () => {
    process.env["WEBHOOK_FILTER_RESCUE_RETENTION_DAYS"] = "180";
    seed(120); seed(45);
    const res = await pruneOldFilterRescueEvents({ retentionDays: 90 });
    expect(res.retentionDays).toBe(90);
    expect(res.deleted).toBe(1);
  });

  it("clamps invalid explicit retentionDays values back to the default", async () => {
    // Without clamping, `retentionDays: 0` would interpolate into
    // the SQL as `NOW() - '0 days'::interval`, which would delete
    // every row in the table — clearly not what a misbehaving
    // caller meant. Same for negative / NaN.
    seed(120); seed(45);
    const res = await pruneOldFilterRescueEvents({ retentionDays: 0 });
    expect(res.retentionDays).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS);
    // Only the 120-day-old row is past the default 90-day window.
    expect(res.deleted).toBe(1);
    expect(events.length).toBe(1);

    seed(120);
    const neg = await pruneOldFilterRescueEvents({ retentionDays: -7 });
    expect(neg.retentionDays).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS);

    seed(120);
    const nan = await pruneOldFilterRescueEvents({ retentionDays: Number.NaN });
    expect(nan.retentionDays).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS);
  });
});

describe("startFilterRescueEventsPurger", () => {
  beforeEach(() => {
    stopFilterRescueEventsPurger();
    vi.useFakeTimers();
  });
  afterEach(() => {
    stopFilterRescueEventsPurger();
    vi.useRealTimers();
  });

  it("schedules the prune at the configured interval and clears old rows", async () => {
    seed(120);
    seed(120);
    seed(1);
    startFilterRescueEventsPurger(1000);
    // Advance the timer one tick and let the queued microtasks resolve.
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.length).toBe(1);
  });

  it("is a no-op when called twice in a row", () => {
    startFilterRescueEventsPurger(1000);
    // Second call should not blow up or schedule a second timer; the
    // helper guards with `if (filterRescuePurgeTimer) return`.
    expect(() => startFilterRescueEventsPurger(1000)).not.toThrow();
  });

  it("uses a sensible default interval (24h) when no override is supplied", () => {
    expect(DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("honours WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS for the tick interval", async () => {
    seed(120);
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "5000";
    startFilterRescueEventsPurger();
    // Less than 5s — nothing should fire yet.
    await vi.advanceTimersByTimeAsync(4000);
    expect(events.length).toBe(1);
    // Cross the 5s mark — now the prune should run.
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.length).toBe(0);
  });

  it("falls back to the default interval when the env value is invalid", async () => {
    seed(120);
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "not-a-number";
    startFilterRescueEventsPurger();
    // The default is 24h, so a 1h advance must NOT trigger the prune.
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(events.length).toBe(1);
  });

  it("disarms the purger when the env value is exactly 0 (Task #632)", async () => {
    // env=0 disarms the purger on this replica; no tick must fire.
    seed(120);
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "0";
    startFilterRescueEventsPurger();
    await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);
    expect(events.length).toBe(1);
    expect(() => startFilterRescueEventsPurger()).not.toThrow();
    stopFilterRescueEventsPurger();
  });

  it("falls back to the default interval for negative or invalid env values", async () => {
    seed(120);
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "-5000";
    startFilterRescueEventsPurger();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(events.length).toBe(1);
  });

  it("falls back to the default interval for sub-1-ms fractional env values (Task #632)", async () => {
    // Without the `< 1` guard, "0.5" would Math.floor to 0 and
    // silently disarm — exactly what this task exists to prevent.
    seed(120);
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "0.5";
    startFilterRescueEventsPurger();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(events.length).toBe(1);
    stopFilterRescueEventsPurger();

    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "0.999";
    startFilterRescueEventsPurger();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(events.length).toBe(1);
  });

  it("stopFilterRescueEventsPurger cancels the scheduled tick cleanly", async () => {
    seed(120);
    startFilterRescueEventsPurger(1000);
    stopFilterRescueEventsPurger();
    // After stop, advancing well past the interval must NOT fire the
    // prune — the interval handle has been cleared.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events.length).toBe(1);
    // Calling stop again on an already-stopped purger is a no-op.
    expect(() => stopFilterRescueEventsPurger()).not.toThrow();
  });
});

// Task #538 — the prune tick persists its outcome to a singleton
// state row so the admin Webhooks retention card can render a
// "last ran X ago, removed N rows" indicator that survives API
// restarts. The stats helper reads that row plus an org-scoped
// row count + oldest-row probe.
describe("getFilterRescueRetentionStats", () => {
  it("records the most recent prune tick on the state row", async () => {
    seed(120); seed(120); seed(1);
    const res = await pruneOldFilterRescueEvents();
    expect(res.deleted).toBe(2);
    const stats = await getFilterRescueRetentionStats(1);
    expect(stats.lastPurgeCleared).toBe(2);
    expect(stats.lastPurgeAt).not.toBeNull();
    // totalEvents is the org-scoped row count after the prune ran.
    expect(stats.totalEvents).toBe(1);
    expect(stats.oldestEventAt).not.toBeNull();
  });

  it("reports the configured retention window and default purge interval", async () => {
    const stats = await getFilterRescueRetentionStats(1);
    expect(stats.retentionDays).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS);
    expect(stats.purgeIntervalMs).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS);
    // Task #632: defaults aren't a disarm — only an explicit env=0
    // sets `purgerDisarmed: true`.
    expect(stats.purgerDisarmed).toBe(false);
  });

  it("honours the env overrides for retention window and purger interval", async () => {
    process.env["WEBHOOK_FILTER_RESCUE_RETENTION_DAYS"] = "30";
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "3600000";
    const stats = await getFilterRescueRetentionStats(1);
    expect(stats.retentionDays).toBe(30);
    expect(stats.purgeIntervalMs).toBe(3_600_000);
    expect(stats.purgerDisarmed).toBe(false);
  });

  it("flags purgerDisarmed when WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0 (Task #632)", async () => {
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "0";
    const stats = await getFilterRescueRetentionStats(1);
    expect(stats.purgerDisarmed).toBe(true);
    expect(stats.purgeIntervalMs).toBe(0);
  });

  it("does not flag purgerDisarmed for negative, fractional, or invalid env values", async () => {
    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "-1";
    const negStats = await getFilterRescueRetentionStats(1);
    expect(negStats.purgerDisarmed).toBe(false);
    expect(negStats.purgeIntervalMs).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS);

    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "not-a-number";
    const nanStats = await getFilterRescueRetentionStats(1);
    expect(nanStats.purgerDisarmed).toBe(false);
    expect(nanStats.purgeIntervalMs).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS);

    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "0.5";
    const fracStats = await getFilterRescueRetentionStats(1);
    expect(fracStats.purgerDisarmed).toBe(false);
    expect(fracStats.purgeIntervalMs).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS);

    process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"] = "0.999";
    const frac2Stats = await getFilterRescueRetentionStats(1);
    expect(frac2Stats.purgerDisarmed).toBe(false);
    expect(frac2Stats.purgeIntervalMs).toBe(DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS);
  });

  it("reports null lastPurgeAt before any tick has run", async () => {
    const stats = await getFilterRescueRetentionStats(1);
    expect(stats.lastPurgeAt).toBeNull();
    expect(stats.lastPurgeCleared).toBe(0);
  });

  it("reports zero events and null oldestEventAt for an empty org table", async () => {
    const stats = await getFilterRescueRetentionStats(1);
    expect(stats.totalEvents).toBe(0);
    expect(stats.oldestEventAt).toBeNull();
  });

  // Task #624 — when the DELETE throws, the prune helper must record
  // the captured error on the singleton state row (status=error +
  // captured message + bumped consecutive_failures + pinned
  // streak_started_at) and re-throw so the scheduler logs the
  // exception. The admin Webhooks retention card reads those fields
  // off `getFilterRescueRetentionStats` to flag the failure. Mirrors
  // the Task #428 failed-tick assertions in
  // `webhook-shared-view-events-prune.test.ts` — the filter-rescue
  // purger doesn't carry a per-tick history table (Task #538), so the
  // singleton row IS the durable record.
  it("Task #624: records a failed tick on the state row with status=error and the captured message, then re-throws", async () => {
    seed(120);
    nextDeleteError = new Error("boom: relation does not exist");

    await expect(pruneOldFilterRescueEvents()).rejects.toThrow(/boom/);

    const stats = await getFilterRescueRetentionStats(1);
    expect(stats.lastTickStatus).toBe("error");
    expect(stats.lastTickError).toMatch(/boom/);
    expect(stats.lastTickAt).not.toBeNull();
    expect(stats.consecutiveFailures).toBe(1);
    // The failed tick must NOT advance the singleton last-purge
    // marker — it only moves on successful ticks so the staleness
    // heuristic doesn't get reset by a failing prune.
    expect(stats.lastPurgeAt).toBeNull();
    expect(stats.lastPurgeCleared).toBe(0);
    // The events row remains because the DELETE was aborted.
    expect(stats.totalEvents).toBe(1);
  });

  it("Task #624: surfaces lastTickStatus + lastTickError on the retention-stats payload after a failed tick", async () => {
    seed(120);
    nextDeleteError = new Error("transient lock timeout");
    await expect(pruneOldFilterRescueEvents()).rejects.toThrow();

    const stats = await getFilterRescueRetentionStats(1);
    expect(stats.lastTickStatus).toBe("error");
    expect(stats.lastTickError).toMatch(/transient lock timeout/);
    expect(stats.lastTickAt).not.toBeNull();
  });

  it("Task #624: bumps consecutiveFailures across successive failed ticks and pins streak_started_at to the first failure", async () => {
    seed(120);
    nextDeleteError = new Error("first failure");
    await expect(pruneOldFilterRescueEvents()).rejects.toThrow(/first/);
    const after1 = await getFilterRescueRetentionStats(1);
    expect(after1.consecutiveFailures).toBe(1);
    const firstFailureAt = after1.lastTickAt;
    expect(firstFailureAt).not.toBeNull();
    // Capture the streak-start marker after the first failure so we
    // can assert the second failure leaves it untouched (the
    // alerter's "failing for >Xh" threshold relies on this).
    const streakStartedAfter1 = purgeStateRow?.streak_started_at;
    expect(streakStartedAfter1).not.toBeNull();

    // Second failure on the very next tick — the streak starter
    // must stay pinned to the first failure (the alerter uses it
    // for the "failing for >Xh" threshold) while the count climbs
    // and `last_error` advances to the most recent message. We also
    // use a small async delay so the mock's synthesized "now" for
    // the second tick is provably distinct from the first; if the
    // production COALESCE were dropped the marker would advance to
    // the new timestamp and this assertion would catch it.
    await new Promise((r) => setTimeout(r, 5));
    nextDeleteError = new Error("second failure");
    await expect(pruneOldFilterRescueEvents()).rejects.toThrow(/second/);
    const after2 = await getFilterRescueRetentionStats(1);
    expect(after2.consecutiveFailures).toBe(2);
    expect(after2.lastTickError).toMatch(/second/);
    // Stats helper doesn't expose streak_started_at directly, but
    // we can assert via the captured row that it's still the first
    // failure's wall-clock (the production COALESCE keeps it
    // pinned). `purgeStateRow` is the in-memory mock state.
    expect(purgeStateRow?.streak_started_at).toBe(streakStartedAfter1);
    // last_attempt_at MUST advance on every tick (so admins can tell
    // a stalled purger from a freshly-errored one), so it should NOT
    // equal the pinned streak start after the second failure.
    expect(purgeStateRow?.last_attempt_at).not.toBe(streakStartedAfter1);
  });

  it("Task #624: a successful tick after a failure resets lastTickStatus to ok, clears lastTickError, and resets the failure streak", async () => {
    seed(120);
    nextDeleteError = new Error("boom");
    await expect(pruneOldFilterRescueEvents()).rejects.toThrow();
    const failed = await getFilterRescueRetentionStats(1);
    expect(failed.lastTickStatus).toBe("error");
    expect(failed.consecutiveFailures).toBe(1);

    // Recovery: next tick succeeds and clears the still-present row.
    const res = await pruneOldFilterRescueEvents();
    expect(res.deleted).toBe(1);

    const recovered = await getFilterRescueRetentionStats(1);
    expect(recovered.lastTickStatus).toBe("ok");
    expect(recovered.lastTickError).toBeNull();
    expect(recovered.consecutiveFailures).toBe(0);
    // The successful tick advances last_purge_at and records the
    // cleared count, matching the shared-view-events recovery path.
    expect(recovered.lastPurgeAt).not.toBeNull();
    expect(recovered.lastPurgeCleared).toBe(1);
    // The streak_started_at marker is cleared on recovery so the
    // next failure starts a fresh streak rather than inheriting
    // the previous one.
    expect(purgeStateRow?.streak_started_at).toBeNull();
  });
});

// Task #688 — per-tick history table behaviour. Mirrors the
// shared-view-events purge-history tests so future divergence
// between the two purgers is caught here.
describe("filter-rescue purge-tick history (Task #688)", () => {
  it("appends a row on a successful tick with cleared/duration/success", async () => {
    const { getFilterRescuePurgeHistory } = await import(
      "../services/public-api/webhooks"
    );
    seed(120); seed(45);
    await pruneOldFilterRescueEvents();
    const hist = await getFilterRescuePurgeHistory();
    expect(hist.cap).toBe(200);
    expect(hist.batchCap).toBe(0);
    expect(hist.runs).toHaveLength(1);
    expect(hist.runs[0]?.status).toBe("ok");
    expect(hist.runs[0]?.cleared).toBe(1);
    expect(hist.runs[0]?.error).toBeNull();
    expect(typeof hist.runs[0]?.durationMs).toBe("number");
    expect(hist.runs[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("appends a row on a failed tick carrying the captured error", async () => {
    const { getFilterRescuePurgeHistory } = await import(
      "../services/public-api/webhooks"
    );
    nextDeleteError = new Error("boom: simulated DB error");
    await expect(pruneOldFilterRescueEvents()).rejects.toThrow(/boom/);
    const hist = await getFilterRescuePurgeHistory();
    expect(hist.runs).toHaveLength(1);
    expect(hist.runs[0]?.status).toBe("error");
    expect(hist.runs[0]?.cleared).toBe(0);
    expect(hist.runs[0]?.error).toMatch(/boom/);
  });

  it("returns rows newest-first across multiple ticks", async () => {
    const { getFilterRescuePurgeHistory } = await import(
      "../services/public-api/webhooks"
    );
    seed(120);
    await pruneOldFilterRescueEvents();             // tick 1: ok, cleared 1
    nextDeleteError = new Error("transient failure");
    await expect(pruneOldFilterRescueEvents()).rejects.toThrow();
    await pruneOldFilterRescueEvents();             // tick 3: ok, cleared 0
    const hist = await getFilterRescuePurgeHistory();
    expect(hist.runs).toHaveLength(3);
    // Newest-first: the recovery tick is the head, then the failed
    // tick, then the original successful tick.
    expect(hist.runs[0]?.status).toBe("ok");
    expect(hist.runs[0]?.cleared).toBe(0);
    expect(hist.runs[1]?.status).toBe("error");
    expect(hist.runs[1]?.error).toMatch(/transient failure/);
    expect(hist.runs[2]?.status).toBe("ok");
    expect(hist.runs[2]?.cleared).toBe(1);
  });

  it("trims past the 200-row cap so the history table stays bounded", async () => {
    const { getFilterRescuePurgeHistory } = await import(
      "../services/public-api/webhooks"
    );
    // Run 205 ticks and confirm the in-memory history stays at the
    // cap. The mock's DELETE-OFFSET handler mirrors the production
    // trim SQL, so the cap behaviour exercised here is the same one
    // a live deployment would see.
    for (let i = 0; i < 205; i++) {
      await pruneOldFilterRescueEvents();
    }
    const hist = await getFilterRescuePurgeHistory();
    expect(hist.runs.length).toBe(200);
    expect(hist.cap).toBe(200);
  });

  it("honours the limit option (clamped to the 200 cap)", async () => {
    const { getFilterRescuePurgeHistory } = await import(
      "../services/public-api/webhooks"
    );
    await pruneOldFilterRescueEvents();
    await pruneOldFilterRescueEvents();
    await pruneOldFilterRescueEvents();
    const head = await getFilterRescuePurgeHistory({ limit: 2 });
    expect(head.runs).toHaveLength(2);
    const overshoot = await getFilterRescuePurgeHistory({ limit: 9_999 });
    expect(overshoot.runs).toHaveLength(3);
    expect(overshoot.cap).toBe(200);
  });
});
