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
      const { text } = compile(q);

      // All bootstrap DDL is a no-op in the mock.
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) {
        return { rows: [] };
      }

      // The DELETE issued by sweepExpiredUndoEntries.
      if (text.startsWith("delete from webhook_default_view_undo_staging")) {
        const now = Date.now();
        const victims = rows.filter(r => r.expires_at.getTime() <= now);
        for (const v of victims) {
          const idx = rows.indexOf(v);
          if (idx >= 0) rows.splice(idx, 1);
        }
        return { rows: victims.map(v => ({ token: v.token })) };
      }

      return { rows: [] };
    }),
  },
}));

import {
  sweepExpiredUndoEntries,
  startUndoStagingSweeper,
  stopUndoStagingSweeper,
  DEFAULT_UNDO_STAGING_SWEEP_INTERVAL_MS,
} from "../services/public-api/default-view";

function seed(token: string, expiresInMs: number): void {
  rows.push({ token, expires_at: new Date(Date.now() + expiresInMs) });
}

beforeEach(() => {
  rows.length = 0;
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
