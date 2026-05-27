import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * Task #675 + Task #683 — single shared janitor that periodically
 * deletes expired rows from ALL THREE undo-staging tables on the
 * WebhookSubscriptions page:
 *
 *   - `webhook_default_view_undo_staging`
 *   - `webhook_shared_view_unhide_undo_staging`
 *   - `webhook_saved_view_undo_staging`             (Task #683)
 *
 * All three tables already have opportunistic in-line sweeps inside
 * their respective write paths, but a dormant org that stops issuing
 * those writes would leave its expired rows in place indefinitely.
 * This scheduler closes that gap and emits ONE structured log line per
 * tick (success or no-op) so an operator can see per-table counts +
 * durations without grepping for three independent sweepers.
 *
 * These tests stub all three sweep helpers so we can assert: the
 * janitor calls each on every tick, captures per-table failures
 * independently (one table failing doesn't suppress the others),
 * logs every tick with structured fields including zero-delete runs,
 * honours the configured cadence + env override, and is a no-op on
 * double-arm.
 */

const defaultViewSweep: ReturnType<typeof vi.fn> = vi.fn();
const unhideSweep: ReturnType<typeof vi.fn> = vi.fn();
const savedViewSweep: ReturnType<typeof vi.fn> = vi.fn();

vi.mock("../services/public-api/default-view", () => ({
  sweepExpiredUndoEntries: () => defaultViewSweep(),
}));
vi.mock("../services/public-api/saved-views", () => ({
  sweepExpiredUnhideUndoEntries: () => unhideSweep(),
  sweepExpiredSavedViewUndoEntries: () => savedViewSweep(),
}));

// Capture every logger.info / logger.error invocation so we can
// assert the structured fields on each tick. We mock the singleton
// before importing the janitor module so the import binds to our spy.
const loggerInfo = vi.fn();
const loggerWarn = vi.fn();
const loggerError = vi.fn();
vi.mock("../lib/logger", () => ({
  logger: {
    info: (...args: unknown[]) => loggerInfo(...args),
    warn: (...args: unknown[]) => loggerWarn(...args),
    error: (...args: unknown[]) => loggerError(...args),
    debug: vi.fn(),
  },
}));

import {
  runUndoStagingJanitorTick,
  startUndoStagingJanitor,
  stopUndoStagingJanitor,
  DEFAULT_UNDO_STAGING_JANITOR_INTERVAL_MS,
} from "../services/public-api/undo-staging-janitor";

beforeEach(() => {
  defaultViewSweep.mockReset();
  unhideSweep.mockReset();
  savedViewSweep.mockReset();
  savedViewSweep.mockResolvedValue(0);
  loggerInfo.mockReset();
  loggerWarn.mockReset();
  loggerError.mockReset();
  delete process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"];
});

describe("runUndoStagingJanitorTick", () => {
  it("calls all three sweep helpers and returns per-table counts", async () => {
    defaultViewSweep.mockResolvedValueOnce(3);
    unhideSweep.mockResolvedValueOnce(2);
    savedViewSweep.mockReset();
    savedViewSweep.mockResolvedValueOnce(5);
    const r = await runUndoStagingJanitorTick();
    expect(defaultViewSweep).toHaveBeenCalledTimes(1);
    expect(unhideSweep).toHaveBeenCalledTimes(1);
    expect(savedViewSweep).toHaveBeenCalledTimes(1);
    expect(r.defaultViewCleared).toBe(3);
    expect(r.unhideCleared).toBe(2);
    expect(r.savedViewCleared).toBe(5);
    expect(r.defaultViewSuccess).toBe(true);
    expect(r.unhideSuccess).toBe(true);
    expect(r.savedViewSuccess).toBe(true);
    expect(r.defaultViewError).toBeNull();
    expect(r.unhideError).toBeNull();
    expect(r.savedViewError).toBeNull();
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(r.durationMs)).toBe(true);
  });

  it("returns zeros + success on a no-op tick (empty tables)", async () => {
    defaultViewSweep.mockResolvedValueOnce(0);
    unhideSweep.mockResolvedValueOnce(0);
    const r = await runUndoStagingJanitorTick();
    expect(r.defaultViewCleared).toBe(0);
    expect(r.unhideCleared).toBe(0);
    expect(r.savedViewCleared).toBe(0);
    expect(r.defaultViewSuccess).toBe(true);
    expect(r.unhideSuccess).toBe(true);
    expect(r.savedViewSuccess).toBe(true);
  });

  it("captures a saved-view failure WITHOUT suppressing the other two sweeps", async () => {
    defaultViewSweep.mockResolvedValueOnce(1);
    unhideSweep.mockResolvedValueOnce(2);
    savedViewSweep.mockReset();
    savedViewSweep.mockRejectedValueOnce(new Error("boom: sv-fail"));
    const r = await runUndoStagingJanitorTick();
    expect(r.savedViewSuccess).toBe(false);
    expect(r.savedViewCleared).toBe(0);
    expect(r.savedViewError).toMatch(/boom: sv-fail/);
    expect(r.defaultViewSuccess).toBe(true);
    expect(r.defaultViewCleared).toBe(1);
    expect(r.unhideSuccess).toBe(true);
    expect(r.unhideCleared).toBe(2);
  });

  it("captures a default-view failure WITHOUT suppressing the unhide sweep", async () => {
    defaultViewSweep.mockRejectedValueOnce(new Error("boom: lock timeout"));
    unhideSweep.mockResolvedValueOnce(4);
    const r = await runUndoStagingJanitorTick();
    expect(r.defaultViewSuccess).toBe(false);
    expect(r.defaultViewCleared).toBe(0);
    expect(r.defaultViewError).toMatch(/boom: lock timeout/);
    // The other table still got swept and reported its count.
    expect(r.unhideSuccess).toBe(true);
    expect(r.unhideCleared).toBe(4);
    expect(r.unhideError).toBeNull();
  });

  it("captures an unhide-table failure WITHOUT suppressing the default-view sweep", async () => {
    defaultViewSweep.mockResolvedValueOnce(7);
    unhideSweep.mockRejectedValueOnce(new Error("boom: deadlock"));
    const r = await runUndoStagingJanitorTick();
    expect(r.unhideSuccess).toBe(false);
    expect(r.unhideCleared).toBe(0);
    expect(r.unhideError).toMatch(/boom: deadlock/);
    expect(r.defaultViewSuccess).toBe(true);
    expect(r.defaultViewCleared).toBe(7);
    expect(r.defaultViewError).toBeNull();
  });

  it("survives BOTH tables failing on the same tick", async () => {
    defaultViewSweep.mockRejectedValueOnce(new Error("dv-bad"));
    unhideSweep.mockRejectedValueOnce(new Error("uh-bad"));
    const r = await runUndoStagingJanitorTick();
    expect(r.defaultViewSuccess).toBe(false);
    expect(r.unhideSuccess).toBe(false);
    expect(r.defaultViewError).toMatch(/dv-bad/);
    expect(r.unhideError).toMatch(/uh-bad/);
    expect(r.defaultViewCleared).toBe(0);
    expect(r.unhideCleared).toBe(0);
  });

  it("truncates very long error messages on the result", async () => {
    const long = "x".repeat(2000);
    defaultViewSweep.mockRejectedValueOnce(new Error(long));
    unhideSweep.mockResolvedValueOnce(0);
    const r = await runUndoStagingJanitorTick();
    expect(r.defaultViewError).not.toBeNull();
    expect(r.defaultViewError!.length).toBeLessThan(550);
    expect(r.defaultViewError!.endsWith("…")).toBe(true);
  });
});

describe("startUndoStagingJanitor", () => {
  beforeEach(() => {
    stopUndoStagingJanitor();
    vi.useFakeTimers();
  });
  afterEach(() => {
    stopUndoStagingJanitor();
    vi.useRealTimers();
  });

  it("uses a 1-minute default cadence", () => {
    expect(DEFAULT_UNDO_STAGING_JANITOR_INTERVAL_MS).toBe(60 * 1000);
  });

  it("schedules ticks that call BOTH sweep helpers", async () => {
    defaultViewSweep.mockResolvedValue(0);
    unhideSweep.mockResolvedValue(0);
    startUndoStagingJanitor(1000);
    expect(defaultViewSweep).not.toHaveBeenCalled();
    expect(unhideSweep).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(defaultViewSweep).toHaveBeenCalledTimes(1);
    expect(unhideSweep).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(defaultViewSweep).toHaveBeenCalledTimes(2);
    expect(unhideSweep).toHaveBeenCalledTimes(2);
  });

  it("emits ONE structured log line per tick INCLUDING zero-delete runs", async () => {
    defaultViewSweep.mockResolvedValue(0);
    unhideSweep.mockResolvedValue(0);
    startUndoStagingJanitor(1000);
    // Drain the "armed" log line emitted at scheduler start so the
    // per-tick assertions below count only tick-driven logs.
    const armedCalls = loggerInfo.mock.calls.length;
    expect(armedCalls).toBeGreaterThan(0);
    expect(loggerInfo.mock.calls[0][0]).toMatchObject({ intervalMs: 1000 });

    await vi.advanceTimersByTimeAsync(1000);
    const tickCalls = loggerInfo.mock.calls.slice(armedCalls);
    expect(tickCalls).toHaveLength(1);
    const [fields, msg] = tickCalls[0];
    expect(msg).toMatch(/undo staging janitor tick/);
    expect(fields).toMatchObject({
      intervalMs: 1000,
      defaultViewCleared: 0,
      defaultViewSuccess: true,
      defaultViewError: null,
      unhideCleared: 0,
      unhideSuccess: true,
      unhideError: null,
      savedViewCleared: 0,
      savedViewSuccess: true,
      savedViewError: null,
    });
    expect(typeof (fields as { durationMs: unknown }).durationMs).toBe("number");
  });

  it("logs per-table counts when ticks actually delete rows", async () => {
    defaultViewSweep.mockResolvedValue(5);
    unhideSweep.mockResolvedValue(2);
    startUndoStagingJanitor(1000);
    const armedCalls = loggerInfo.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    const tickCalls = loggerInfo.mock.calls.slice(armedCalls);
    expect(tickCalls).toHaveLength(1);
    expect(tickCalls[0][0]).toMatchObject({
      defaultViewCleared: 5,
      unhideCleared: 2,
      defaultViewSuccess: true,
      unhideSuccess: true,
    });
  });

  it("logs failed ticks at WARN level so log-based alerting can route them differently", async () => {
    defaultViewSweep
      .mockRejectedValueOnce(new Error("boom-1"))
      .mockResolvedValueOnce(1);
    unhideSweep.mockResolvedValue(0);

    startUndoStagingJanitor(1000);
    const armedInfoCalls = loggerInfo.mock.calls.length;

    // First tick: default-view sweep throws, unhide succeeds — entire
    // tick is escalated to warn so a log-based alert can fire on the
    // structured `defaultViewSuccess: false` field.
    await vi.advanceTimersByTimeAsync(1000);
    expect(loggerWarn).toHaveBeenCalledTimes(1);
    expect(loggerInfo.mock.calls.length).toBe(armedInfoCalls);
    const warnFields = loggerWarn.mock.calls[0][0] as {
      defaultViewSuccess: boolean;
      defaultViewCleared: number;
      defaultViewError: string;
      unhideSuccess: boolean;
      unhideCleared: number;
      intervalMs: number;
    };
    expect(warnFields).toMatchObject({
      defaultViewSuccess: false,
      defaultViewCleared: 0,
      unhideSuccess: true,
      unhideCleared: 0,
      intervalMs: 1000,
    });
    expect(warnFields.defaultViewError).toMatch(/boom-1/);

    // Second tick: default-view recovers — proves the timer is still
    // armed after a failed tick AND the log level drops back to info
    // for the healthy outcome.
    await vi.advanceTimersByTimeAsync(1000);
    expect(loggerWarn).toHaveBeenCalledTimes(1);
    const recoveryInfo = loggerInfo.mock.calls.slice(armedInfoCalls);
    expect(recoveryInfo).toHaveLength(1);
    expect(recoveryInfo[0][0]).toMatchObject({
      defaultViewSuccess: true,
      defaultViewCleared: 1,
      unhideSuccess: true,
    });
  });

  it("is a no-op when called twice in a row (no double-scheduled timer)", async () => {
    defaultViewSweep.mockResolvedValue(0);
    unhideSweep.mockResolvedValue(0);
    startUndoStagingJanitor(1000);
    expect(() => startUndoStagingJanitor(1000)).not.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    // Each helper called exactly once on the single tick — not twice
    // from a duplicated timer.
    expect(defaultViewSweep).toHaveBeenCalledTimes(1);
    expect(unhideSweep).toHaveBeenCalledTimes(1);
  });

  it("honours WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS for the tick interval", async () => {
    defaultViewSweep.mockResolvedValue(0);
    unhideSweep.mockResolvedValue(0);
    process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"] = "5000";
    startUndoStagingJanitor();
    await vi.advanceTimersByTimeAsync(4000);
    expect(defaultViewSweep).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(defaultViewSweep).toHaveBeenCalledTimes(1);
    expect(unhideSweep).toHaveBeenCalledTimes(1);
  });

  it("falls back to the default interval when the env value is invalid", async () => {
    defaultViewSweep.mockResolvedValue(0);
    unhideSweep.mockResolvedValue(0);
    process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"] = "not-a-number";
    startUndoStagingJanitor();
    // The default is 60s, so a 30s advance must NOT trigger the tick.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(defaultViewSweep).not.toHaveBeenCalled();
    // Crossing the 60s mark fires the first tick.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(defaultViewSweep).toHaveBeenCalledTimes(1);
  });

  it("falls back to the default interval when the env value is non-positive", async () => {
    defaultViewSweep.mockResolvedValue(0);
    unhideSweep.mockResolvedValue(0);
    process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"] = "0";
    startUndoStagingJanitor();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(defaultViewSweep).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(defaultViewSweep).toHaveBeenCalledTimes(1);
  });
});
