import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Redis } from "ioredis";
import {
  acquireStreamLease,
  refreshStreamLease,
  releaseStreamLease,
  __resetPresenceBusForTests,
  __setPresenceBusPublisherForTests,
} from "../realtime/presenceBus";

// Task #623: cross-replica live-stream lease tracker that gates the
// `clearAllSharedViewPresenceForUser` fast-clear from the SSE close
// handler. Tests cover both the in-process Map fallback (no Redis,
// single-process trivially correct) and the Redis-failure code path
// (must throw so the route fails closed and lets the TTL sweeper
// recover, never falsely evicting).

describe("Task #623: cross-replica stream lease (Map fallback)", () => {
  beforeEach(() => {
    __resetPresenceBusForTests();
  });

  it("release returns true only when this was the last lease for the user", async () => {
    const a = await acquireStreamLease({ orgId: 1, userId: 7 });
    const b = await acquireStreamLease({ orgId: 1, userId: 7 });
    const c = await acquireStreamLease({ orgId: 1, userId: 7 });

    expect(await releaseStreamLease({ orgId: 1, userId: 7, streamId: a }))
      .toBe(false);
    expect(await releaseStreamLease({ orgId: 1, userId: 7, streamId: b }))
      .toBe(false);
    expect(await releaseStreamLease({ orgId: 1, userId: 7, streamId: c }))
      .toBe(true);
  });

  it("3-replica scenario: tab on A closes while tabs on B and C are still alive — A does NOT see wasLast", async () => {
    // Each replica acquires its own opaque lease id; in single-process
    // the Map is shared and acts as the global source of truth.
    const onA = await acquireStreamLease({ orgId: 42, userId: 99 });
    const onB = await acquireStreamLease({ orgId: 42, userId: 99 });
    const onC = await acquireStreamLease({ orgId: 42, userId: 99 });

    expect(
      await releaseStreamLease({ orgId: 42, userId: 99, streamId: onA }),
    ).toBe(false);
    expect(
      await releaseStreamLease({ orgId: 42, userId: 99, streamId: onB }),
    ).toBe(false);
    // Only the LAST replica's release triggers the fast-clear.
    expect(
      await releaseStreamLease({ orgId: 42, userId: 99, streamId: onC }),
    ).toBe(true);
  });

  it("fails closed when releasing an unknown lease — must return false so the TTL sweeper handles eviction (Round 4 review)", async () => {
    // No prior acquire — the per-user Set does not exist. Releasing
    // a "ghost" stream id must NOT report wasLast: we have no proof
    // it was the last live stream and could be evicting surviving
    // tabs on another replica.
    expect(
      await releaseStreamLease({ orgId: 1, userId: 1, streamId: "ghost" }),
    ).toBe(false);
    // Subsequent normal acquire/release still works correctly.
    const id = await acquireStreamLease({ orgId: 1, userId: 1 });
    expect(await releaseStreamLease({ orgId: 1, userId: 1, streamId: id }))
      .toBe(true);
  });

  it("releasing the same lease twice reports wasLast only on the first call (the second is an unknown id and fails closed)", async () => {
    const id = await acquireStreamLease({ orgId: 1, userId: 1 });
    expect(await releaseStreamLease({ orgId: 1, userId: 1, streamId: id }))
      .toBe(true);
    expect(await releaseStreamLease({ orgId: 1, userId: 1, streamId: id }))
      .toBe(false);
  });

  it("releasing an unknown id while another lease is alive does NOT evict the live one", async () => {
    const live = await acquireStreamLease({ orgId: 1, userId: 1 });
    expect(
      await releaseStreamLease({ orgId: 1, userId: 1, streamId: "ghost" }),
    ).toBe(false);
    // Live lease is still tracked — its eventual release reports wasLast.
    expect(await releaseStreamLease({ orgId: 1, userId: 1, streamId: live }))
      .toBe(true);
  });

  it("isolates leases across (orgId,userId) tuples", async () => {
    const a = await acquireStreamLease({ orgId: 1, userId: 10 });
    const b = await acquireStreamLease({ orgId: 1, userId: 11 });
    const c = await acquireStreamLease({ orgId: 2, userId: 10 });

    expect(await releaseStreamLease({ orgId: 1, userId: 10, streamId: a }))
      .toBe(true);
    expect(await releaseStreamLease({ orgId: 1, userId: 11, streamId: b }))
      .toBe(true);
    expect(await releaseStreamLease({ orgId: 2, userId: 10, streamId: c }))
      .toBe(true);
  });

  it("refresh is a no-op for the local fallback (no TTL to bump)", async () => {
    const id = await acquireStreamLease({ orgId: 1, userId: 1 });
    await refreshStreamLease({ orgId: 1, userId: 1, streamId: id });
    expect(await releaseStreamLease({ orgId: 1, userId: 1, streamId: id }))
      .toBe(true);
  });
});

describe("Task #623: stream lease — Redis-failure must fail closed", () => {
  // Build a minimal stub publisher that lets us simulate Redis being
  // up (`hsetReturn=1`) or down (any op throws). The route MUST treat
  // a thrown error as "no fast-clear" rather than fall back to a
  // local count — falling back would re-introduce the cross-replica
  // false-eviction the lease model exists to prevent.
  type StubMode =
    | { kind: "ok"; hdelReturn: number; hlenAfterRelease: number }
    | { kind: "throw_on_acquire" }
    | { kind: "throw_on_refresh" }
    | { kind: "throw_on_release" }
    | { kind: "exec_returns_null" };

  let delCalls: string[] = [];

  const makeStubPublisher = (mode: StubMode): Redis => {
    const error = new Error("simulated redis blip");
    const pipe = {
      hset: () => pipe,
      expire: () => pipe,
      hdel: () => pipe,
      hlen: () => pipe,
      exec: async (): Promise<Array<[Error | null, unknown]> | null> => {
        if (mode.kind === "throw_on_acquire") throw error;
        if (mode.kind === "throw_on_refresh") throw error;
        if (mode.kind === "throw_on_release") throw error;
        if (mode.kind === "exec_returns_null") return null;
        return [
          [null, mode.kind === "ok" ? mode.hdelReturn : 1],
          [null, mode.kind === "ok" ? mode.hlenAfterRelease : 1],
        ];
      },
    };
    return {
      multi: () => pipe,
      del: async (key: string) => {
        delCalls.push(key);
        return 1;
      },
    } as unknown as Redis;
  };

  afterEach(() => {
    __setPresenceBusPublisherForTests(null);
    delCalls = [];
  });

  it("acquire throws when the Redis pipeline rejects", async () => {
    __setPresenceBusPublisherForTests(makeStubPublisher({ kind: "throw_on_acquire" }));
    await expect(
      acquireStreamLease({ orgId: 1, userId: 1 }),
    ).rejects.toThrow("simulated redis blip");
  });

  it("acquire throws when the Redis pipeline returns null (no MULTI)", async () => {
    __setPresenceBusPublisherForTests(makeStubPublisher({ kind: "exec_returns_null" }));
    await expect(
      acquireStreamLease({ orgId: 1, userId: 1 }),
    ).rejects.toThrow(/redis pipeline returned no results/);
  });

  it("release throws when Redis is down (route MUST fail closed, not fall back to local)", async () => {
    __setPresenceBusPublisherForTests(makeStubPublisher({ kind: "throw_on_release" }));
    await expect(
      releaseStreamLease({ orgId: 1, userId: 1, streamId: "x" }),
    ).rejects.toThrow("simulated redis blip");
  });

  it("refresh throws when Redis is down (heartbeat skips fast-clear gating intact)", async () => {
    __setPresenceBusPublisherForTests(makeStubPublisher({ kind: "throw_on_refresh" }));
    await expect(
      refreshStreamLease({ orgId: 1, userId: 1, streamId: "x" }),
    ).rejects.toThrow("simulated redis blip");
  });

  it("release reports wasLast=true ONLY when HDEL removed our field AND HLEN==0", async () => {
    __setPresenceBusPublisherForTests(
      makeStubPublisher({ kind: "ok", hdelReturn: 1, hlenAfterRelease: 0 }),
    );
    expect(
      await releaseStreamLease({ orgId: 1, userId: 1, streamId: "x" }),
    ).toBe(true);
  });

  it("release reports wasLast=false when other live streams remain (HLEN>0)", async () => {
    __setPresenceBusPublisherForTests(
      makeStubPublisher({ kind: "ok", hdelReturn: 1, hlenAfterRelease: 2 }),
    );
    expect(
      await releaseStreamLease({ orgId: 1, userId: 1, streamId: "x" }),
    ).toBe(false);
  });

  it("release fails closed (wasLast=false) when HDEL=0 even with HLEN=0 (Round 4 review: missing field after eviction/restart MUST NOT trigger fast clear)", async () => {
    __setPresenceBusPublisherForTests(
      makeStubPublisher({ kind: "ok", hdelReturn: 0, hlenAfterRelease: 0 }),
    );
    expect(
      await releaseStreamLease({ orgId: 1, userId: 1, streamId: "x" }),
    ).toBe(false);
  });

  it("release fails closed (wasLast=false) when HDEL=0 and HLEN>0 (field already gone, other tabs still alive)", async () => {
    __setPresenceBusPublisherForTests(
      makeStubPublisher({ kind: "ok", hdelReturn: 0, hlenAfterRelease: 3 }),
    );
    expect(
      await releaseStreamLease({ orgId: 1, userId: 1, streamId: "x" }),
    ).toBe(false);
  });

  it("does NOT issue a follow-up DEL after HLEN reaches zero (Round 4 review: no race-prone post-release wipe of a newly-acquired lease)", async () => {
    __setPresenceBusPublisherForTests(
      makeStubPublisher({ kind: "ok", hdelReturn: 1, hlenAfterRelease: 0 }),
    );
    await releaseStreamLease({ orgId: 1, userId: 1, streamId: "x" });
    expect(delCalls).toEqual([]);
  });
});
