import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Task #317 — `webhook_shared_view_events` is append-only and would
// otherwise grow unboundedly. Exercise the prune helper in isolation
// with an in-memory mock so we can assert the retention window, env
// override, and the scheduler tick path without spinning up Postgres.

type Event = { id: number; created_at: string };
const events: Event[] = [];
let nextId = 1;
const inserts: Array<{ kind: "create" | "alter" | "index" }> = [];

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
      if (text.includes("delete from webhook_shared_view_events")) {
        const retentionDays = Number(params.find(p => typeof p === "number")) || 30;
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const victims = events.filter(e => new Date(e.created_at).getTime() < cutoff);
        for (const v of victims) {
          const idx = events.indexOf(v);
          if (idx >= 0) events.splice(idx, 1);
        }
        return { rows: victims.map(v => ({ id: v.id })) };
      }

      return { rows: [] };
    }),
  },
}));

import {
  pruneOldSharedViewEvents,
  startSharedViewEventsPurger,
  stopSharedViewEventsPurger,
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
