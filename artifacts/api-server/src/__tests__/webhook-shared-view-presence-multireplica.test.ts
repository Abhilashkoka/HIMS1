import "./setup";
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #405 — multi-replica fanout for the shared-view presence
// indicator. The cross-process bus is gated on REDIS_URL, so we drive
// the receiving-replica path directly via `applyRemotePresenceOp`
// instead of standing up a real Redis. That keeps the test hermetic
// while still exercising the exact code path the bus subscriber would
// hit when an op arrives from another API process.
//
// The invariants we lock in:
//   1. A "ping" op from a foreign replica adds the editor to THIS
//      replica's local map, and the local emit-on-change path fires
//      so the existing SSE forwarder publishes a presence frame to
//      connected clients on THIS replica.
//   2. A "clear" op from a foreign replica drops the editor and emits
//      the trimmed list (or empty when the last editor leaves), so a
//      Save dialog closing on replica A is reflected on replica B.
//   3. The receiving replica's TTL sweeper still evicts foreign-origin
//      pings if the publishing replica goes silent — so a crashed
//      publisher's editor drops out within (TTL + sweep tick) without
//      any explicit clear op being needed. This is the property that
//      keeps the indicator from getting stuck after a deploy/restart.
//   4. Receiving the SAME ping a second time is a silent heartbeat —
//      the editor set didn't change, so no extra presence frame is
//      emitted to local clients (matches the single-process behaviour
//      the existing unit tests assert on).
//   5. Org isolation still holds: a ping op for org A never surfaces
//      in org B's `listSharedViewPresenceForOrg` snapshot.

const TAG = `__svpres405u__${process.pid}`;
const ORG_A = 991_405;
const ORG_B = 991_406;

interface PresencePayload {
  orgId: number;
  viewName: string;
  editors: Array<{ userId: number; actorName: string | null }>;
  timestamp?: string;
}

describe("Task #405: cross-replica shared-view presence fanout", () => {
  let svc: typeof import("../services/public-api/saved-views");
  let emitter: typeof import("../realtime/realtimeEmitter").default;
  let SHARED_VIEW_PRESENCE_CHANNEL: string;

  let userAId = 0;
  let userBId = 0;

  beforeAll(async () => {
    svc = await import("../services/public-api/saved-views");
    emitter = (await import("../realtime/realtimeEmitter")).default;
    SHARED_VIEW_PRESENCE_CHANNEL = svc.SHARED_VIEW_PRESENCE_CHANNEL;
    await svc.bootstrapSavedViews();

    const ua = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-a`}, 'x', ${"Alice OnReplicaA"}, 'org_admin', NULL, true)
      RETURNING id
    `);
    userAId = Number((ua as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);

    const ub = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-b`}, 'x', ${"Bob OnReplicaB"}, 'org_admin', NULL, true)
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

  it("applies a remote ping op to the local map and emits to local SSE listeners", async () => {
    // Simulate replica A publishing a ping op for Alice. THIS replica
    // (the receiver) must:
    //   - add Alice to its local presenceMap so listSharedViewPresenceForOrg
    //     returns her on a hydrate poll, AND
    //   - emit on the local presence channel so any SSE-connected admin
    //     on this replica gets the editor list update within ~1s.
    const events = await collectPresence(["Editing on Replica A"], () => {
      svc.applyRemotePresenceOp({
        kind: "ping",
        orgId: ORG_A,
        userId: userAId,
        viewName: "Editing on Replica A",
        actorName: "Alice OnReplicaA",
      });
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.orgId).toBe(ORG_A);
    expect(events[0]!.viewName).toBe("Editing on Replica A");
    expect(events[0]!.editors).toHaveLength(1);
    expect(events[0]!.editors[0]!.userId).toBe(userAId);
    expect(events[0]!.editors[0]!.actorName).toBe("Alice OnReplicaA");

    // The seed/reconnect path on this replica should now show Alice
    // even though she only ever pinged on the foreign replica.
    const snap = svc.listSharedViewPresenceForOrg(ORG_A);
    expect(snap).toHaveLength(1);
    expect(snap[0]!.viewName).toBe("Editing on Replica A");
    expect(snap[0]!.editors.map((e) => e.userId)).toEqual([userAId]);
  });

  it("applies a remote clear op and emits the trimmed editor list", async () => {
    // Stage two editors — one local (the route entry-point) and one
    // remote (the bus subscriber path) — then have the remote one
    // clear. The local emit must reflect ONLY the local editor that
    // remains so SSE clients on this replica don't see Alice linger
    // after she closed her Save dialog on replica A.
    await svc.pingSharedViewPresence({
      orgId: ORG_A,
      userId: userBId,
      viewName: "Two Replicas",
    });
    svc.applyRemotePresenceOp({
      kind: "ping",
      orgId: ORG_A,
      userId: userAId,
      viewName: "Two Replicas",
      actorName: "Alice OnReplicaA",
    });
    expect(
      svc.listSharedViewPresenceForOrg(ORG_A).find((r) => r.viewName === "Two Replicas")
        ?.editors.length,
    ).toBe(2);

    const events = await collectPresence(["Two Replicas"], () => {
      svc.applyRemotePresenceOp({
        kind: "clear",
        orgId: ORG_A,
        userId: userAId,
        viewName: "Two Replicas",
      });
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.editors.map((e) => e.userId)).toEqual([userBId]);

    const snap = svc
      .listSharedViewPresenceForOrg(ORG_A)
      .find((r) => r.viewName === "Two Replicas");
    expect(snap?.editors.map((e) => e.userId)).toEqual([userBId]);
  });

  it("evicts a foreign-replica editor via the local TTL sweeper after the publisher goes silent", async () => {
    // Receive a single foreign ping, then stop applying new ops (the
    // publisher has crashed / a heartbeat blackhole). The local TTL
    // sweeper must still evict the entry within the TTL window and
    // emit an empty-editors frame so the indicator clears for clients
    // on THIS replica without any cross-replica handshake.
    svc.applyRemotePresenceOp({
      kind: "ping",
      orgId: ORG_A,
      userId: userAId,
      viewName: "Crashed Publisher",
      actorName: "Alice OnReplicaA",
    });
    expect(svc.listSharedViewPresenceForOrg(ORG_A)).toHaveLength(1);

    // Switch to fake timers AFTER the apply so the only timing we
    // affect is the sweeper's interval — no DB driver clock to worry
    // about here since applyRemotePresenceOp is purely synchronous.
    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["setInterval", "clearInterval", "Date"],
    });

    const events = await collectPresence(["Crashed Publisher"], async () => {
      svc.startSharedViewPresenceSweeper();
      // Sweep ticks every 5s; TTL is 12s. 20s comfortably covers a
      // sweep tick where (now - lastSeenAt) > TTL fires the eviction.
      vi.advanceTimersByTime(20_000);
    });
    svc.stopSharedViewPresenceSweeper();

    expect(events.length).toBeGreaterThanOrEqual(1);
    const last = events[events.length - 1]!;
    expect(last.editors).toEqual([]);
    expect(last.viewName).toBe("Crashed Publisher");
    expect(svc.listSharedViewPresenceForOrg(ORG_A)).toEqual([]);
  });

  it("does NOT re-emit when a duplicate remote ping arrives for the same editor (silent heartbeat)", async () => {
    // First op enters the local map (and emits — captured separately).
    svc.applyRemotePresenceOp({
      kind: "ping",
      orgId: ORG_A,
      userId: userAId,
      viewName: "Heartbeat From A",
      actorName: "Alice OnReplicaA",
    });

    // Subsequent identical pings only bump lastSeenAt — the editor set
    // didn't change, so no extra frame should reach SSE listeners.
    const events = await collectPresence(["Heartbeat From A"], () => {
      svc.applyRemotePresenceOp({
        kind: "ping",
        orgId: ORG_A,
        userId: userAId,
        viewName: "Heartbeat From A",
        actorName: "Alice OnReplicaA",
      });
      svc.applyRemotePresenceOp({
        kind: "ping",
        orgId: ORG_A,
        userId: userAId,
        viewName: "Heartbeat From A",
        actorName: "Alice OnReplicaA",
      });
    });
    expect(events).toHaveLength(0);
  });

  it("does NOT emit a presence frame when a remote clear targets an entry that was never present locally", async () => {
    // Mirrors the single-process clearSharedViewPresence semantics —
    // a clear with no matching entry is a silent no-op so a delayed
    // clear from a crashed peer can't fabricate empty-editor frames
    // for views nobody is editing.
    const events = await collectPresence(["Phantom Remote Clear"], () => {
      svc.applyRemotePresenceOp({
        kind: "clear",
        orgId: ORG_A,
        userId: userAId,
        viewName: "Phantom Remote Clear",
      });
    });
    expect(events).toHaveLength(0);
  });

  it("isolates remote pings between organisations — a ping for ORG_A never surfaces in ORG_B's snapshot", async () => {
    svc.applyRemotePresenceOp({
      kind: "ping",
      orgId: ORG_A,
      userId: userAId,
      viewName: "Same View Name",
      actorName: "Alice OnReplicaA",
    });
    svc.applyRemotePresenceOp({
      kind: "ping",
      orgId: ORG_B,
      userId: userBId,
      viewName: "Same View Name",
      actorName: "Bob OnReplicaB",
    });

    const a = svc.listSharedViewPresenceForOrg(ORG_A);
    expect(a).toHaveLength(1);
    expect(a[0]!.editors.map((e) => e.userId)).toEqual([userAId]);

    const b = svc.listSharedViewPresenceForOrg(ORG_B);
    expect(b).toHaveLength(1);
    expect(b[0]!.editors.map((e) => e.userId)).toEqual([userBId]);
  });

});
