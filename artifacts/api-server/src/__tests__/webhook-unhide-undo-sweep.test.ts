import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Task #702 — the bulk-unhide sweeper (`sweepExpiredUnhideUndoEntries`)
 * is driven by the shared janitor in `undo-staging-janitor.ts`. Prior
 * to this task it returned only a row count, so a stalled sweep was
 * invisible to admins outside server logs. The sweeper now records
 * every tick (success OR failure) into the singleton
 * `webhook_shared_view_unhide_undo_sweep_state` row, and
 * `getUnhideUndoSweepStats` exposes it for the admin Webhooks UI.
 *
 * These tests exercise the new state-write + stats helper against an
 * in-memory `db.execute` mock — mirroring the equivalent default-view
 * tests — so we can assert the success/failure recording, the
 * org-scoped staging-row probe, and that a failed DELETE still
 * writes the state row before re-throwing for the janitor to log.
 */

type StagingRow = { token: string; expires_at: Date };
const rows: StagingRow[] = [];

type SweepStateRow = {
  last_ran_at: Date;
  last_success: boolean;
  last_cleared: number;
  last_duration_ms: number;
  last_error: string | null;
};
let sweepStateRow: SweepStateRow | null = null;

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

      // Bootstrap DDL is a no-op in the mock.
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) {
        return { rows: [] };
      }

      // The DELETE issued by sweepExpiredUnhideUndoEntries against the
      // bulk-unhide staging table.
      if (text.startsWith("delete from webhook_shared_view_unhide_undo_staging")) {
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

      // UPSERT into the singleton sweep-state table. The helper inlines
      // the boolean success flag as a literal in the SQL text (not a
      // bound param), so we pick it out of the SQL text first and
      // fall back to a param sniff for any future variant.
      if (text.includes("insert into webhook_shared_view_unhide_undo_sweep_state")) {
        const successFromSql = text.includes(", false,")
          ? false
          : text.includes(", true,")
            ? true
            : undefined;
        const successFromParam = params.find((p) => typeof p === "boolean") as
          | boolean | undefined;
        const success = successFromSql ?? successFromParam;
        const numericParams = params.filter(
          (p) => typeof p === "number",
        ) as number[];
        const cleared = numericParams[0] ?? 0;
        const durationMs = numericParams[1] ?? 0;
        const errorMsg = (params.find((p) => typeof p === "string") as
          | string | undefined) ?? null;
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
      if (text.includes("from webhook_shared_view_unhide_undo_sweep_state")) {
        if (!sweepStateRow) return { rows: [] };
        return { rows: [sweepStateRow] };
      }

      // Org-scoped row count + oldest expires_at probe issued by
      // `getUnhideUndoSweepStats`. Computed against the in-memory
      // `rows` array; tests treat all seeded rows as belonging to the
      // single org under test.
      if (
        text.includes("from webhook_shared_view_unhide_undo_staging") &&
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

// The saved-views module pulls in a few cross-module helpers at import
// time; stub them so the test doesn't drag in unrelated machinery.
vi.mock("../services/public-api/purger-failure-alerts", () => ({
  evaluatePurgerFailureAlert: vi.fn(async () => ({})),
  notifyPurgerTickOutcome: vi.fn(async () => undefined),
}));

import {
  sweepExpiredUnhideUndoEntries,
  getUnhideUndoSweepStats,
} from "../services/public-api/saved-views";

function seed(token: string, expiresInMs: number): void {
  rows.push({ token, expires_at: new Date(Date.now() + expiresInMs) });
}

beforeEach(() => {
  rows.length = 0;
  sweepStateRow = null;
  nextDeleteError = null;
  delete process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"];
});

describe("sweepExpiredUnhideUndoEntries (Task #702 state row)", () => {
  it("records a successful tick on the singleton state row", async () => {
    seed("dead-1", -1);
    seed("dead-2", -10);
    seed("alive", 5_000);
    const deleted = await sweepExpiredUnhideUndoEntries();
    expect(deleted).toBe(2);
    expect(sweepStateRow).not.toBeNull();
    expect(sweepStateRow!.last_success).toBe(true);
    expect(sweepStateRow!.last_cleared).toBe(2);
    expect(sweepStateRow!.last_error).toBeNull();
    expect(sweepStateRow!.last_duration_ms).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(sweepStateRow!.last_duration_ms)).toBe(true);
  });

  it("records a zero-cleared successful tick on an empty table", async () => {
    const deleted = await sweepExpiredUnhideUndoEntries();
    expect(deleted).toBe(0);
    expect(sweepStateRow).not.toBeNull();
    expect(sweepStateRow!.last_success).toBe(true);
    expect(sweepStateRow!.last_cleared).toBe(0);
    expect(sweepStateRow!.last_error).toBeNull();
  });

  it("records a failed tick with the captured error and re-throws", async () => {
    seed("dead", -1);
    nextDeleteError = new Error("simulated lock timeout");
    await expect(sweepExpiredUnhideUndoEntries()).rejects.toThrow(
      /simulated lock timeout/,
    );
    expect(sweepStateRow).not.toBeNull();
    expect(sweepStateRow!.last_success).toBe(false);
    expect(sweepStateRow!.last_cleared).toBe(0);
    expect(sweepStateRow!.last_error).toMatch(/simulated lock timeout/);
    // The row that would have been swept is still present because the
    // DELETE threw before the in-memory mock removed anything.
    expect(rows.map(r => r.token)).toEqual(["dead"]);
  });

  it("truncates very long error messages to 500 chars + ellipsis", async () => {
    nextDeleteError = new Error("x".repeat(2000));
    await expect(sweepExpiredUnhideUndoEntries()).rejects.toThrow();
    expect(sweepStateRow).not.toBeNull();
    expect(sweepStateRow!.last_error).not.toBeNull();
    expect(sweepStateRow!.last_error!.length).toBeLessThan(550);
    expect(sweepStateRow!.last_error!.endsWith("…")).toBe(true);
  });
});

describe("getUnhideUndoSweepStats", () => {
  it("returns nulls when the sweep has never run", async () => {
    const stats = await getUnhideUndoSweepStats(1);
    expect(stats.lastRanAt).toBeNull();
    expect(stats.lastSuccess).toBeNull();
    expect(stats.lastCleared).toBe(0);
    expect(stats.lastError).toBeNull();
    expect(stats.totalStagingRows).toBe(0);
    expect(stats.oldestExpiresAt).toBeNull();
    expect(stats.sweepIntervalMs).toBe(60_000);
    expect(stats.processUptimeMs).toBeGreaterThanOrEqual(0);
  });

  it("returns the recorded successful tick + org-scoped staging count", async () => {
    seed("alive-1", 5_000);
    seed("alive-2", 8_000);
    seed("dead", -1);
    await sweepExpiredUnhideUndoEntries();
    const stats = await getUnhideUndoSweepStats(1);
    expect(stats.lastSuccess).toBe(true);
    expect(stats.lastCleared).toBe(1);
    expect(stats.lastRanAt).not.toBeNull();
    expect(stats.totalStagingRows).toBe(2);
    expect(stats.oldestExpiresAt).not.toBeNull();
  });

  it("returns the recorded failed tick + captured error", async () => {
    nextDeleteError = new Error("boom: stats-failure");
    await expect(sweepExpiredUnhideUndoEntries()).rejects.toThrow();
    const stats = await getUnhideUndoSweepStats(1);
    expect(stats.lastSuccess).toBe(false);
    expect(stats.lastError).toMatch(/boom: stats-failure/);
  });

  it("honours WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS for sweepIntervalMs", async () => {
    process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"] = "5000";
    const stats = await getUnhideUndoSweepStats(1);
    expect(stats.sweepIntervalMs).toBe(5000);
  });

  it("falls back to the default interval when the env value is invalid", async () => {
    process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"] = "not-a-number";
    const stats = await getUnhideUndoSweepStats(1);
    expect(stats.sweepIntervalMs).toBe(60_000);
  });

  it("falls back to the default interval when the env value is non-positive", async () => {
    process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"] = "0";
    const stats = await getUnhideUndoSweepStats(1);
    expect(stats.sweepIntervalMs).toBe(60_000);
  });
});
