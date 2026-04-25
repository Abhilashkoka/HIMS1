import "./setup";
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #351 — unit tests for the in-memory shared-view presence service.
//
// The presence map has subtle, time-sensitive behaviour (12s TTL, 5s
// sweeper, emit-on-change) that's easy to regress silently if a future
// refactor flips a constant or an early-return. Each test exercises
// one invariant in isolation:
//   - emit-on-change vs. silent-heartbeat
//   - cross-org isolation in listSharedViewPresenceForOrg
//   - clear() emits only when an entry actually existed
//   - sweeper evicts past-TTL entries and emits an empty-editors frame
//
// Time-based assertions use vi.useFakeTimers() *after* the (real-time)
// DB-touching ping so the pg driver isn't disturbed mid-query.

const TAG = `__svpres351u__${process.pid}`;
const ORG_A = 991_351;
const ORG_B = 991_352;

interface PresencePayload {
  orgId: number;
  viewName: string;
  editors: Array<{ userId: number; actorName: string | null }>;
  timestamp?: string;
}

describe("Task #351: shared-view presence service", () => {
  let svc: typeof import("../services/public-api/saved-views");
  let emitter: typeof import("../realtime/realtimeEmitter").default;
  let SHARED_VIEW_PRESENCE_CHANNEL: string;

  let userAId = 0;
  let userBId = 0;
  let userCId = 0;

  beforeAll(async () => {
    svc = await import("../services/public-api/saved-views");
    emitter = (await import("../realtime/realtimeEmitter")).default;
    SHARED_VIEW_PRESENCE_CHANNEL = svc.SHARED_VIEW_PRESENCE_CHANNEL;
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

    const uc = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-c`}, 'x', ${"Carol Editor"}, 'org_admin', NULL, true)
      RETURNING id
    `);
    userCId = Number((uc as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
  });

  beforeEach(() => {
    svc.__resetSharedViewPresenceForTests();
    svc.stopSharedViewPresenceSweeper();
  });

  afterEach(() => {
    // Make sure no test leaks a fake-timer state or running sweeper
    // into a sibling test, since this whole suite shares one process.
    vi.useRealTimers();
    svc.stopSharedViewPresenceSweeper();
    svc.__resetSharedViewPresenceForTests();
  });

  // Helper: collect every presence payload published while `body` runs.
  // Filters by viewName so unrelated cross-test bleed (a stray sweep
  // tick from a previous test's leftover state) can never match.
  const collectPresence = async (
    viewNames: string[],
    body: () => Promise<void> | void,
  ): Promise<PresencePayload[]> => {
    const matches = new Set(viewNames);
    const events: PresencePayload[] = [];
    const handler = (p: PresencePayload) => {
      if (matches.has(p.viewName)) events.push(p);
    };
    emitter.on(SHARED_VIEW_PRESENCE_CHANNEL, handler);
    try {
      await body();
    } finally {
      emitter.off(SHARED_VIEW_PRESENCE_CHANNEL, handler);
    }
    return events;
  };

  it("emits a presence event on the first ping for a (view, user) pair and resolves the actor name from auth_users", async () => {
    const events = await collectPresence(["First Join"], async () => {
      await svc.pingSharedViewPresence({
        orgId: ORG_A, userId: userAId, viewName: "First Join",
      });
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.orgId).toBe(ORG_A);
    expect(events[0]!.viewName).toBe("First Join");
    expect(events[0]!.editors).toHaveLength(1);
    expect(events[0]!.editors[0]!.userId).toBe(userAId);
    expect(events[0]!.editors[0]!.actorName).toBe("Alice Editor");
  });

  it("does NOT re-emit on a heartbeat ping when the editor set is unchanged (silent heartbeat)", async () => {
    // Establish presence first (this emits — captured by the join test
    // above; here we only care about the silence on follow-up pings).
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Heartbeat View",
    });
    const events = await collectPresence(["Heartbeat View"], async () => {
      await svc.pingSharedViewPresence({
        orgId: ORG_A, userId: userAId, viewName: "Heartbeat View",
      });
      await svc.pingSharedViewPresence({
        orgId: ORG_A, userId: userAId, viewName: "Heartbeat View",
      });
    });
    expect(events).toHaveLength(0);
  });

  it("emits exactly once when a second user joins the editor set for the same view", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Two Editors",
    });
    const events = await collectPresence(["Two Editors"], async () => {
      await svc.pingSharedViewPresence({
        orgId: ORG_A, userId: userBId, viewName: "Two Editors",
      });
    });
    expect(events).toHaveLength(1);
    const ids = events[0]!.editors.map((e) => e.userId).sort();
    expect(ids).toEqual([userAId, userBId].sort());
    const names = events[0]!.editors.map((e) => e.actorName).sort();
    expect(names).toEqual(["Alice Editor", "Bob Editor"].sort());
  });

  it("isolates presence between organisations — same view name in two orgs never bleeds across", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Same Name",
    });
    await svc.pingSharedViewPresence({
      orgId: ORG_B, userId: userBId, viewName: "Same Name",
    });
    await svc.pingSharedViewPresence({
      orgId: ORG_B, userId: userCId, viewName: "Other View",
    });

    const a = svc.listSharedViewPresenceForOrg(ORG_A);
    expect(a).toHaveLength(1);
    expect(a[0]!.viewName).toBe("Same Name");
    expect(a[0]!.editors.map((e) => e.userId)).toEqual([userAId]);

    const b = svc.listSharedViewPresenceForOrg(ORG_B);
    expect(b).toHaveLength(2);
    const byView = new Map(
      b.map((r) => [r.viewName, r.editors.map((e) => e.userId)] as const),
    );
    expect(byView.get("Same Name")).toEqual([userBId]);
    expect(byView.get("Other View")).toEqual([userCId]);

    // A third org with no pings sees nothing — confirms the prefix
    // filter doesn't accidentally leak the "Same Name" key from ORG_A
    // into a numerically-overlapping org id.
    expect(svc.listSharedViewPresenceForOrg(123_456)).toEqual([]);
  });

  it("clearSharedViewPresence removes the user, leaves the rest, and emits the trimmed editor list", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Clearable",
    });
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userBId, viewName: "Clearable",
    });
    const events = await collectPresence(["Clearable"], async () => {
      svc.clearSharedViewPresence({
        orgId: ORG_A, userId: userAId, viewName: "Clearable",
      });
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.editors.map((e) => e.userId)).toEqual([userBId]);

    const remaining = svc
      .listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Clearable");
    expect(remaining?.editors.map((e) => e.userId)).toEqual([userBId]);
  });

  it("clearSharedViewPresence is a silent no-op when the entry is already gone (sweep beat the client)", async () => {
    const events = await collectPresence(["Phantom View"], async () => {
      svc.clearSharedViewPresence({
        orgId: ORG_A, userId: userAId, viewName: "Phantom View",
      });
    });
    expect(events).toHaveLength(0);
  });

  it("clearing the last editor empties the editors list AND removes the view from the org listing", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Solo",
    });
    const events = await collectPresence(["Solo"], async () => {
      svc.clearSharedViewPresence({
        orgId: ORG_A, userId: userAId, viewName: "Solo",
      });
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.editors).toEqual([]);
    // listSharedViewPresenceForOrg skips entries with size 0, so the
    // view should disappear entirely from the org snapshot.
    expect(
      svc.listSharedViewPresenceForOrg(ORG_A).find((r) => r.viewName === "Solo"),
    ).toBeUndefined();
  });

  it("evicts entries past the TTL via the sweeper and emits a presence change with editors=[]", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "TTL Victim",
    });
    expect(svc.listSharedViewPresenceForOrg(ORG_A)).toHaveLength(1);

    // Switch to fake timers AFTER the (real-time) ping/DB lookup so
    // the pg driver's own internal timeouts aren't affected. We only
    // fake setInterval/clearInterval/Date — setTimeout stays real so
    // any pending microtask plumbing is unchanged.
    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["setInterval", "clearInterval", "Date"],
    });

    const events = await collectPresence(["TTL Victim"], async () => {
      svc.startSharedViewPresenceSweeper();
      // Sweep ticks every 5s; TTL is 12s. Advancing 20s guarantees a
      // sweep tick where (now - lastSeenAt) > TTL fires the eviction.
      vi.advanceTimersByTime(20_000);
    });
    svc.stopSharedViewPresenceSweeper();

    expect(events.length).toBeGreaterThanOrEqual(1);
    const last = events[events.length - 1]!;
    expect(last.editors).toEqual([]);
    expect(last.viewName).toBe("TTL Victim");
    expect(last.orgId).toBe(ORG_A);
    expect(svc.listSharedViewPresenceForOrg(ORG_A)).toEqual([]);
  });

  it("sweeper does NOT evict entries that are still within the TTL window", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Within TTL",
    });

    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["setInterval", "clearInterval", "Date"],
    });

    const events = await collectPresence(["Within TTL"], async () => {
      svc.startSharedViewPresenceSweeper();
      // 10s — past one sweep tick at +5s, but well under the 12s TTL.
      // The entry should survive and no eviction event should fire.
      vi.advanceTimersByTime(10_000);
    });
    svc.stopSharedViewPresenceSweeper();

    expect(events).toEqual([]);
    const snap = svc.listSharedViewPresenceForOrg(ORG_A);
    expect(snap.find((r) => r.viewName === "Within TTL")?.editors).toHaveLength(1);
  });

  it("startSharedViewPresenceSweeper is idempotent — calling twice does not double-sweep", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Idempotent Sweep",
    });

    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["setInterval", "clearInterval", "Date"],
    });

    const events = await collectPresence(["Idempotent Sweep"], async () => {
      svc.startSharedViewPresenceSweeper();
      svc.startSharedViewPresenceSweeper();
      svc.startSharedViewPresenceSweeper();
      vi.advanceTimersByTime(20_000);
    });
    svc.stopSharedViewPresenceSweeper();

    // Exactly one eviction event — not three. Without idempotence the
    // duplicate sweepers would each evict-and-emit, but the second
    // round would see size=0 and bail; with idempotence we get one.
    expect(events).toHaveLength(1);
    expect(events[0]!.editors).toEqual([]);
  });
});
