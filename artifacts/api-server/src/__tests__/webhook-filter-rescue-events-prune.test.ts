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
// (Task #538). Mirrors the production
// `webhook_filter_rescue_purge_state` table: holds the most recent
// prune timestamp + rows cleared so the retention card endpoint can
// return them. Reset in beforeEach so tests start from "no prior
// tick on record".
let purgeStateRow: { last_purge_at: string; last_purge_cleared: number } | null = null;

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
      // prune helper after each tick. We capture the tick's `cleared`
      // count so the test can assert that the state table mirrors the
      // prune outcome.
      if (text.includes("insert into webhook_filter_rescue_purge_state")) {
        const cleared = Number(params.find((p) => typeof p === "number")) || 0;
        purgeStateRow = {
          last_purge_at: new Date().toISOString(),
          last_purge_cleared: cleared,
        };
        return { rows: [] };
      }

      // SELECT for the stats helper — returns the captured row, or
      // an empty result if the prune hasn't run yet.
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
});
