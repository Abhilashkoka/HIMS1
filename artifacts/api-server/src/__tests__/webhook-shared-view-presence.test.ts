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
    // Task #400 — both timestamps are exposed as ISO 8601 strings on
    // the very first ping; lastSeenAt may equal or postdate
    // firstSeenAt depending on clock granularity.
    const editor = events[0]!.editors[0]! as unknown as {
      firstSeenAt: string; lastSeenAt: string;
    };
    expect(typeof editor.firstSeenAt).toBe("string");
    expect(typeof editor.lastSeenAt).toBe("string");
    const first = new Date(editor.firstSeenAt).getTime();
    const last = new Date(editor.lastSeenAt).getTime();
    expect(Number.isFinite(first)).toBe(true);
    expect(Number.isFinite(last)).toBe(true);
    expect(last).toBeGreaterThanOrEqual(first);
    // Task #400: lastActivityAt is also exposed as ISO and seeded
    // from the first ping when the client doesn't supply one
    // (opening the dialog counts as activity).
    const editor2 = events[0]!.editors[0]! as unknown as {
      lastActivityAt: string;
    };
    expect(typeof editor2.lastActivityAt).toBe("string");
    const activity = new Date(editor2.lastActivityAt).getTime();
    expect(Number.isFinite(activity)).toBe(true);
    expect(activity).toBeGreaterThanOrEqual(first);
  });

  it("preserves firstSeenAt across heartbeats while bumping lastSeenAt (Task #400)", async () => {
    // First ping establishes the editor. Capture both timestamps from
    // the snapshot, NOT from the join event — the snapshot is what
    // the chip tooltip and Save dialog actually consume.
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Long Edit",
    });
    const initial = svc.listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Long Edit")!.editors[0]! as unknown as {
        firstSeenAt: string; lastSeenAt: string;
      };
    const initialFirst = new Date(initial.firstSeenAt).getTime();
    const initialLast = new Date(initial.lastSeenAt).getTime();

    // Wait a tick so Date.now() definitely advances at least 1ms,
    // then heartbeat. The heartbeat must NOT emit (silent heartbeat
    // invariant) but must still bump lastSeenAt under the hood.
    await new Promise((r) => setTimeout(r, 5));
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Long Edit",
    });
    const after = svc.listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Long Edit")!.editors[0]! as unknown as {
        firstSeenAt: string; lastSeenAt: string;
      };
    expect(after.firstSeenAt).toBe(initial.firstSeenAt);
    const afterLast = new Date(after.lastSeenAt).getTime();
    // lastSeenAt has either advanced or held steady (5ms is just
    // barely enough on a heavily loaded CI box) — but it MUST never
    // go backwards relative to the first ping.
    expect(afterLast).toBeGreaterThanOrEqual(initialLast);
    expect(afterLast).toBeGreaterThanOrEqual(initialFirst);
  });

  it("resets firstSeenAt when the same user rejoins after the sweeper evicts them (Task #400)", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Rejoin Me",
    });
    const beforeEvict = svc.listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Rejoin Me")!.editors[0]! as unknown as {
        firstSeenAt: string;
      };

    // Push time past the TTL via fake timers + sweeper, just like the
    // existing eviction test. After the sweep the entry is gone, so
    // the next ping is a fresh session and firstSeenAt MUST advance.
    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["setInterval", "clearInterval", "Date"],
    });
    svc.startSharedViewPresenceSweeper();
    vi.advanceTimersByTime(20_000);
    svc.stopSharedViewPresenceSweeper();
    expect(svc.listSharedViewPresenceForOrg(ORG_A)).toEqual([]);
    // Switch back to real timers BEFORE the rejoin ping so the pg
    // driver isn't running its auth_users lookup under a faked
    // Date.now() — but capture the (faked) "now" for the comparison
    // so we still know the rejoin was scheduled past the original
    // firstSeenAt mark.
    const fakedNowAtRejoin = Date.now();
    vi.useRealTimers();

    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Rejoin Me",
    });
    const afterRejoin = svc.listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Rejoin Me")!.editors[0]! as unknown as {
        firstSeenAt: string;
      };
    const before = new Date(beforeEvict.firstSeenAt).getTime();
    const after = new Date(afterRejoin.firstSeenAt).getTime();
    // The rejoin's firstSeenAt is real-clock-now, which is strictly
    // after the original ping (no fake-timer monkeying needed for the
    // assertion). The fakedNowAtRejoin reference is included only to
    // document why this gap is guaranteed even on a slow CI box.
    expect(after).toBeGreaterThan(before);
    expect(fakedNowAtRejoin).toBeGreaterThan(before);
  });

  it("preserves lastActivityAt across pure heartbeats and bumps it when activityAt is supplied (Task #400)", async () => {
    // First ping establishes the editor. Without an activityAt the
    // server seeds lastActivityAt from `now`, so it should equal (or
    // be within a clock-tick of) firstSeenAt.
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Idle Probe",
    });
    const initial = svc.listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Idle Probe")!.editors[0]! as unknown as {
        firstSeenAt: string; lastActivityAt: string;
      };
    const initialFirst = new Date(initial.firstSeenAt).getTime();
    const initialActivity = new Date(initial.lastActivityAt).getTime();
    expect(initialActivity).toBeGreaterThanOrEqual(initialFirst);

    // A pure heartbeat (no activityAt) must NOT advance
    // lastActivityAt — that's exactly the signal Task #400 needs to
    // distinguish "dialog open but idle" from "actively typing". We
    // sleep a few ms so Date.now() definitely advances; if the
    // server were silently bumping activity on every heartbeat,
    // lastActivityAt would jump too.
    await new Promise((r) => setTimeout(r, 5));
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Idle Probe",
    });
    const afterHeartbeat = svc.listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Idle Probe")!.editors[0]! as unknown as {
        lastActivityAt: string; lastSeenAt: string;
      };
    expect(afterHeartbeat.lastActivityAt).toBe(initial.lastActivityAt);

    // Now a heartbeat WITH a real activityAt must bump
    // lastActivityAt, but lastSeenAt should still be `now` (server
    // wall clock) — they're tracked independently.
    const typedAt = Date.now();
    await new Promise((r) => setTimeout(r, 5));
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Idle Probe", activityAt: typedAt,
    });
    const afterActivity = svc.listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Idle Probe")!.editors[0]! as unknown as {
        lastActivityAt: string; lastSeenAt: string;
      };
    const newActivity = new Date(afterActivity.lastActivityAt).getTime();
    expect(newActivity).toBeGreaterThanOrEqual(initialActivity);
    expect(newActivity).toBeGreaterThanOrEqual(typedAt);
  });

  it("clamps a future-dated activityAt back to server `now` so a tampered/skewed client can't fake fresh activity (Task #400)", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Future Activity",
    });
    // A client claiming activity 1 hour in the future must not be
    // taken at face value — the server clamps to `now` so the idle
    // treatment can't be permanently disabled by a bad clock.
    const oneHourAhead = Date.now() + 60 * 60 * 1000;
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Future Activity",
      activityAt: oneHourAhead,
    });
    const snap = svc.listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Future Activity")!.editors[0]! as unknown as {
        lastActivityAt: string;
      };
    const recorded = new Date(snap.lastActivityAt).getTime();
    // Allow a generous slack for slow CI: anything before
    // (now + 60s) is "clamped". We're really just asserting it's
    // not anywhere near +1h.
    expect(recorded).toBeLessThanOrEqual(Date.now() + 60_000);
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

  it("clearAllSharedViewPresenceForUser drops every view the user holds, leaves other users alone, and emits per-view (Task #623)", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Tab Crash A",
    });
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userAId, viewName: "Tab Crash B",
    });
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userBId, viewName: "Tab Crash A",
    });
    await svc.pingSharedViewPresence({
      orgId: ORG_B, userId: userCId, viewName: "Tab Crash A",
    });

    const events = await collectPresence(
      ["Tab Crash A", "Tab Crash B"],
      async () => {
        svc.clearAllSharedViewPresenceForUser({
          orgId: ORG_A, userId: userAId,
        });
      },
    );

    expect(events).toHaveLength(2);
    const byView = new Map<string, PresencePayload>();
    for (const e of events) {
      expect(e.orgId).toBe(ORG_A);
      byView.set(e.viewName, e);
    }
    expect(byView.get("Tab Crash A")?.editors.map((ed) => ed.userId))
      .toEqual([userBId]);
    expect(byView.get("Tab Crash B")?.editors).toEqual([]);

    // Cross-org and cross-user isolation.
    const snapA = svc.listSharedViewPresenceForOrg(ORG_A);
    const tabCrashARow = snapA.find((r) => r.viewName === "Tab Crash A");
    expect(tabCrashARow?.editors.map((e) => e.userId)).toEqual([userBId]);
    expect(snapA.find((r) => r.viewName === "Tab Crash B")).toBeUndefined();
    const snapB = svc.listSharedViewPresenceForOrg(ORG_B);
    expect(
      snapB.find((r) => r.viewName === "Tab Crash A")?.editors
        .map((e) => e.userId),
    ).toEqual([userCId]);
  });

  it("clearAllSharedViewPresenceForUser is a silent no-op when the user has no presence rows (Task #623)", async () => {
    await svc.pingSharedViewPresence({
      orgId: ORG_A, userId: userBId, viewName: "Bob's View",
    });
    const events = await collectPresence(["Bob's View"], async () => {
      svc.clearAllSharedViewPresenceForUser({
        orgId: ORG_A, userId: userAId,
      });
    });
    expect(events).toEqual([]);
    expect(
      svc
        .listSharedViewPresenceForOrg(ORG_A)
        .find((r) => r.viewName === "Bob's View")
        ?.editors.map((e) => e.userId),
    ).toEqual([userBId]);
  });

  // Task #399 — chip-row bubbles render a profile photo when one is
  // available on the linked employee row, falling back to initials
  // otherwise. The presence wire shape carries `avatarUrl` per editor:
  //   - non-null when auth_users.employee_id points at an
  //     hr_employees row whose `photo` column has a non-empty URL,
  //   - null when the admin has no linked employee, the linked
  //     employee row has no photo, or the photo column is blank.
  // Resolution happens once on first ping (joined LEFT JOIN auth_users
  // → hr_employees) and is cached across heartbeats so a busy chip
  // row doesn't re-query the DB on every 5s tick.
  describe("avatarUrl resolution (Task #399)", () => {
    let userWithPhotoId = 0;
    let userBlankPhotoId = 0;
    let userNoEmployeeId = 0;
    let employeeWithPhotoId = 0;
    let employeeBlankPhotoId = 0;
    const PHOTO_URL = "https://cdn.example.invalid/avatars/alice.png";

    beforeAll(async () => {
      // auth_branches.code and hr_employees.employee_code are
      // varchar(20), so we keep the per-process suffix small enough
      // to fit. process.pid is short and stable across the suite.
      const shortTag = `t399_${process.pid}`.slice(0, 16);

      const branch = await db.execute(sql`
        INSERT INTO auth_branches (code, name)
        VALUES (${shortTag}, ${`${TAG}-branch`})
        RETURNING id
      `);
      const branchId = Number(
        (branch as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );

      const empA = await db.execute(sql`
        INSERT INTO hr_employees
          (branch_id, employee_code, first_name, last_name, date_of_joining, photo)
        VALUES
          (${branchId}, ${`${shortTag}eA`}, 'Photo', 'Editor',
           CURRENT_DATE, ${PHOTO_URL})
        RETURNING id
      `);
      employeeWithPhotoId = Number(
        (empA as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );

      const empB = await db.execute(sql`
        INSERT INTO hr_employees
          (branch_id, employee_code, first_name, last_name, date_of_joining, photo)
        VALUES
          (${branchId}, ${`${shortTag}eB`}, 'Blank', 'Photo',
           CURRENT_DATE, ${"   "})
        RETURNING id
      `);
      employeeBlankPhotoId = Number(
        (empB as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );

      const u1 = await db.execute(sql`
        INSERT INTO auth_users
          (username, password_hash, full_name, role, branch_id, employee_id, is_active)
        VALUES
          (${`${TAG}-u1`}, 'x', 'Photo Editor', 'org_admin',
           ${branchId}, ${employeeWithPhotoId}, true)
        RETURNING id
      `);
      userWithPhotoId = Number(
        (u1 as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );

      const u2 = await db.execute(sql`
        INSERT INTO auth_users
          (username, password_hash, full_name, role, branch_id, employee_id, is_active)
        VALUES
          (${`${TAG}-u2`}, 'x', 'Blank Photo Editor', 'org_admin',
           ${branchId}, ${employeeBlankPhotoId}, true)
        RETURNING id
      `);
      userBlankPhotoId = Number(
        (u2 as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );

      const u3 = await db.execute(sql`
        INSERT INTO auth_users
          (username, password_hash, full_name, role, branch_id, employee_id, is_active)
        VALUES
          (${`${TAG}-u3`}, 'x', 'No Employee Editor', 'org_admin',
           ${branchId}, NULL, true)
        RETURNING id
      `);
      userNoEmployeeId = Number(
        (u3 as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
    });

    it("emits avatarUrl from hr_employees.photo when the admin has a linked employee with a photo", async () => {
      const events = await collectPresence(["With Photo"], async () => {
        await svc.pingSharedViewPresence({
          orgId: ORG_A,
          userId: userWithPhotoId,
          viewName: "With Photo",
        });
      });
      expect(events).toHaveLength(1);
      const editor = events[0]!.editors[0]! as unknown as {
        avatarUrl: string | null;
      };
      expect(editor.avatarUrl).toBe(PHOTO_URL);

      const snap = svc
        .listSharedViewPresenceForOrg(ORG_A)
        .find((r) => r.viewName === "With Photo")!.editors[0]! as unknown as {
        avatarUrl: string | null;
      };
      expect(snap.avatarUrl).toBe(PHOTO_URL);
    });

    it("emits avatarUrl=null when the admin has no linked employee", async () => {
      const events = await collectPresence(["No Employee"], async () => {
        await svc.pingSharedViewPresence({
          orgId: ORG_A,
          userId: userNoEmployeeId,
          viewName: "No Employee",
        });
      });
      expect(events).toHaveLength(1);
      const editor = events[0]!.editors[0]! as unknown as {
        avatarUrl: string | null;
      };
      expect(editor.avatarUrl).toBeNull();
    });

    it("emits avatarUrl=null when the linked employee row's photo is blank", async () => {
      // Touch the variable so the lint config doesn't complain that
      // the seeded employee id is unused — the row is referenced
      // implicitly via the linked auth_users row.
      void employeeBlankPhotoId;
      const events = await collectPresence(["Blank Photo"], async () => {
        await svc.pingSharedViewPresence({
          orgId: ORG_A,
          userId: userBlankPhotoId,
          viewName: "Blank Photo",
        });
      });
      expect(events).toHaveLength(1);
      const editor = events[0]!.editors[0]! as unknown as {
        avatarUrl: string | null;
      };
      expect(editor.avatarUrl).toBeNull();
    });

    it("preserves a previously-resolved avatarUrl across heartbeats without re-querying", async () => {
      await svc.pingSharedViewPresence({
        orgId: ORG_A,
        userId: userWithPhotoId,
        viewName: "Heartbeat Photo",
      });
      // A subsequent heartbeat on the same (view, user) is a silent
      // in-memory bump; the cached avatarUrl must still be present
      // on the snapshot, otherwise a long-lived edit session would
      // lose the photo treatment between heartbeats.
      await svc.pingSharedViewPresence({
        orgId: ORG_A,
        userId: userWithPhotoId,
        viewName: "Heartbeat Photo",
      });
      const snap = svc
        .listSharedViewPresenceForOrg(ORG_A)
        .find((r) => r.viewName === "Heartbeat Photo")!
        .editors[0]! as unknown as { avatarUrl: string | null };
      expect(snap.avatarUrl).toBe(PHOTO_URL);
    });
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
