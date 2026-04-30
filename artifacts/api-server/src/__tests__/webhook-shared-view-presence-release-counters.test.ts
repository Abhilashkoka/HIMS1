import "./setup";
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #684 — verifies that the per-replica release-path counters
// stay accurate as presence rows clear via the SSE-close fast path
// vs. the TTL safety-net sweeper, and that the snapshot returned by
// getSharedViewPresenceReleaseCounters() reflects what actually
// happened.
//
// We also pin down the contract that the route hands back to admins:
//   - lifetime totals start at 0 on a fresh process
//   - candidates that were already swept don't double-count (the
//     fast path has to actually remove a row to bump the counter)
//   - sweeperShare is 0 when total === 0 (so a brand-new replica
//     doesn't render as 100% sweeper) and otherwise equals
//     ttlSweep / total
//   - the `since` field is an ISO timestamp set on reset

const TAG = `__svpres684u__${process.pid}`;
const ORG_A = 991_684;

describe("Task #684: shared-view presence release-path counters", () => {
  let svc: typeof import("../services/public-api/saved-views");

  let userAId = 0;
  let userBId = 0;

  beforeAll(async () => {
    svc = await import("../services/public-api/saved-views");
    await svc.bootstrapSavedViews();

    const ua = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-a`}, 'x', ${"Alice Editor"}, 'org_admin', NULL, true)
      RETURNING id
    `);
    userAId = Number((ua as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);

    const ub = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-b`}, 'x', ${"Bob Editor"}, 'org_admin', NULL, true)
      RETURNING id
    `);
    userBId = Number((ub as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
  });

  beforeEach(() => {
    svc.__resetSharedViewPresenceForTests();
    svc.stopSharedViewPresenceSweeper();
  });

  afterEach(() => {
    vi.useRealTimers();
    svc.stopSharedViewPresenceSweeper();
    svc.__resetSharedViewPresenceForTests();
  });

  it("starts at zero with sweeperShare === 0 so a fresh replica isn't misread as 100% sweeper", () => {
    const c = svc.getSharedViewPresenceReleaseCounters();
    expect(c.fastPath).toBe(0);
    expect(c.ttlSweep).toBe(0);
    expect(c.total).toBe(0);
    expect(c.sweeperShare).toBe(0);
    // since is a parseable ISO string set during reset.
    expect(typeof c.since).toBe("string");
    expect(Number.isFinite(new Date(c.since).getTime())).toBe(true);
  });

  it("bumps fastPath by the number of rows the SSE-close hook actually removed (not by candidates that were already gone)", async () => {
    // Two different shared views, same user — exactly the scenario
    // an admin with two Save dialogs open in the same tab produces.
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "View 1",
    });
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "View 2",
    });

    svc.clearAllSharedViewPresenceForUser({
      orgId: ORG_A,
      userId: userAId,
    });

    const c1 = svc.getSharedViewPresenceReleaseCounters();
    expect(c1.fastPath).toBe(2);
    expect(c1.ttlSweep).toBe(0);
    expect(c1.total).toBe(2);
    expect(c1.sweeperShare).toBe(0);

    // Calling again with no rows present must NOT bump the counter —
    // bookkeeping calls (e.g. the lease release firing for a tab
    // that never opened a Save dialog) should be silent so the
    // counter accurately reflects reality.
    svc.clearAllSharedViewPresenceForUser({
      orgId: ORG_A,
      userId: userAId,
    });
    const c2 = svc.getSharedViewPresenceReleaseCounters();
    expect(c2.fastPath).toBe(2);
    expect(c2.ttlSweep).toBe(0);
  });

  it("bumps ttlSweep when the safety-net sweeper evicts a stale entry", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Stale",
    });
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userBId, viewName: "Stale",
    });
    expect(svc.getSharedViewPresenceReleaseCounters().ttlSweep).toBe(0);

    // Run the sweeper past TTL with fake timers, mirroring the
    // existing eviction tests' setup.
    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["setInterval", "clearInterval", "Date"],
    });
    svc.startSharedViewPresenceSweeper();
    vi.advanceTimersByTime(20_000);
    svc.stopSharedViewPresenceSweeper();
    vi.useRealTimers();

    const c = svc.getSharedViewPresenceReleaseCounters();
    expect(c.fastPath).toBe(0);
    // Both editors should have been evicted in the same tick.
    expect(c.ttlSweep).toBe(2);
    expect(c.total).toBe(2);
    expect(c.sweeperShare).toBe(1);
  });

  it("computes sweeperShare as ttlSweep / total when both paths have fired", async () => {
    // Fast path: clear one editor cleanly.
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Fast",
    });
    svc.clearAllSharedViewPresenceForUser({
      orgId: ORG_A,
      userId: userAId,
    });
    expect(svc.getSharedViewPresenceReleaseCounters().fastPath).toBe(1);

    // Slow path: let a different editor age out via the sweeper.
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userBId, viewName: "Slow",
    });
    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["setInterval", "clearInterval", "Date"],
    });
    svc.startSharedViewPresenceSweeper();
    vi.advanceTimersByTime(20_000);
    svc.stopSharedViewPresenceSweeper();
    vi.useRealTimers();

    const c = svc.getSharedViewPresenceReleaseCounters();
    expect(c.fastPath).toBe(1);
    expect(c.ttlSweep).toBe(1);
    expect(c.total).toBe(2);
    // 1 / 2 — exactly the kind of unhealthy ratio (50% sweeper) the
    // canary in saved-views.ts warns about. Asserted exactly so a
    // future change to the snapshot computation can't silently
    // round or truncate the share.
    expect(c.sweeperShare).toBeCloseTo(0.5, 6);
  });
});
