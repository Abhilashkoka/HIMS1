import { describe, it, expect, beforeEach, vi } from "vitest";

type Row = {
  id: number;
  org_id: number;
  surface: "deliveries" | "subscriptions";
  action: "shown" | "reset";
  filter_shape: Record<string, unknown>;
  filter_signature: string;
  created_at: Date;
  actor_user_id: number | null;
};

const stash: Row[] = [];
let nextId = 1;
// Tests that need to seed rows with controlled timestamps assign
// this before each insert; the mock falls back to `new Date()` when
// it's null so legacy tests keep working unchanged.
let currentNow: Date | null = null;

function flatten(q: any, text: string[], params: any[]): void {
  if (q === null || q === undefined) { text.push("?"); params.push(q); return; }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?"); params.push(q); return;
  }
  if (Array.isArray(q)) { for (const c of q) flatten(c, text, params); return; }
  if (q.value !== undefined && !Array.isArray(q.queryChunks)) {
    if (Array.isArray(q.value)) text.push(q.value.join(""));
    else text.push(String(q.value));
    return;
  }
  if (Array.isArray(q.queryChunks)) {
    for (const c of q.queryChunks) flatten(c, text, params);
    return;
  }
  text.push("?"); params.push(q);
}
function compile(q: any): { text: string; params: any[] } {
  const t: string[] = []; const p: any[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);

      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index") ||
        text.includes("drop index")
      ) {
        return { rows: [] };
      }

      if (text.includes("insert into webhook_filter_rescue_events")) {
        const [orgId, surface, action, shapeJson, sig, actor] = params as [
          number, "deliveries" | "subscriptions", "shown" | "reset", string, string,
          number | null,
        ];
        stash.push({
          id: nextId++,
          org_id: orgId,
          surface,
          action,
          filter_shape: JSON.parse(shapeJson),
          filter_signature: sig,
          created_at: currentNow ?? new Date(),
          actor_user_id: actor ?? null,
        });
        return { rows: [] };
      }

      // Timeseries: aggregate totals + distinct actors for a single
      // (org, surface, signature) combo.
      if (
        text.includes("from webhook_filter_rescue_events") &&
        text.includes("count(distinct actor_user_id)")
      ) {
        const [orgId, surface, sig, days] = params as [number, string, string, number];
        const cutoff = Date.now() - days * 24 * 3600 * 1000;
        let shown = 0, reset = 0, total = 0;
        let lastSeen: Date | null = null;
        const actors = new Set<number>();
        for (const r of stash) {
          if (r.org_id !== orgId) continue;
          if (r.surface !== surface) continue;
          if (r.filter_signature !== sig) continue;
          if (r.created_at.getTime() < cutoff) continue;
          total += 1;
          if (r.action === "shown") shown += 1;
          if (r.action === "reset") reset += 1;
          if (r.actor_user_id != null) actors.add(r.actor_user_id);
          if (!lastSeen || r.created_at > lastSeen) lastSeen = r.created_at;
        }
        return { rows: [{
          shown_count: shown,
          reset_count: reset,
          total_count: total,
          distinct_actors: actors.size,
          last_seen_at: lastSeen,
        }] };
      }

      // Timeseries: per-day bucket for a single combo.
      if (
        text.includes("from webhook_filter_rescue_events") &&
        text.includes("group by day")
      ) {
        const [orgId, surface, sig, days] = params as [number, string, string, number];
        const cutoff = Date.now() - days * 24 * 3600 * 1000;
        const buckets = new Map<string, { shown: number; reset: number; total: number }>();
        for (const r of stash) {
          if (r.org_id !== orgId) continue;
          if (r.surface !== surface) continue;
          if (r.filter_signature !== sig) continue;
          if (r.created_at.getTime() < cutoff) continue;
          const d = r.created_at;
          const key =
            `${d.getUTCFullYear()}-` +
            `${String(d.getUTCMonth() + 1).padStart(2, "0")}-` +
            `${String(d.getUTCDate()).padStart(2, "0")}`;
          const b = buckets.get(key) ?? { shown: 0, reset: 0, total: 0 };
          b.total += 1;
          if (r.action === "shown") b.shown += 1;
          if (r.action === "reset") b.reset += 1;
          buckets.set(key, b);
        }
        return {
          rows: [...buckets.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([day, b]) => ({
              day,
              shown_count: b.shown,
              reset_count: b.reset,
              total_count: b.total,
            })),
        };
      }

      // Timeseries: recent timestamps for a single combo.
      if (
        text.includes("from webhook_filter_rescue_events") &&
        text.includes("order by created_at desc")
      ) {
        const [orgId, surface, sig, days, limit] = params as [
          number, string, string, number, number,
        ];
        const cutoff = Date.now() - days * 24 * 3600 * 1000;
        const matches = stash
          .filter((r) =>
            r.org_id === orgId &&
            r.surface === surface &&
            r.filter_signature === sig &&
            r.created_at.getTime() >= cutoff,
          )
          .sort((a, b) => {
            const t = b.created_at.getTime() - a.created_at.getTime();
            return t !== 0 ? t : b.id - a.id;
          })
          .slice(0, limit);
        return { rows: matches.map((r) => ({ created_at: r.created_at })) };
      }

      if (
        text.includes("from webhook_filter_rescue_events") &&
        text.includes("group by surface") &&
        !text.includes("filter_signature")
      ) {
        const [orgId, days] = params as [number, number];
        const cutoff = Date.now() - days * 24 * 3600 * 1000;
        const counts: Record<string, number> = {};
        for (const r of stash) {
          if (r.org_id !== orgId) continue;
          if (r.created_at.getTime() < cutoff) continue;
          counts[r.surface] = (counts[r.surface] ?? 0) + 1;
        }
        return {
          rows: Object.entries(counts).map(([surface, n]) => ({ surface, n })),
        };
      }

      if (
        text.includes("from webhook_filter_rescue_events") &&
        text.includes("group by surface, filter_signature")
      ) {
        // params: [orgId, days, (optional surface), limit]
        const orgId = params[0] as number;
        const days = params[1] as number;
        let surfaceFilter: string | null = null;
        let limit: number;
        if (params.length === 4) {
          surfaceFilter = params[2] as string;
          limit = params[3] as number;
        } else {
          limit = params[2] as number;
        }
        const cutoff = Date.now() - days * 24 * 3600 * 1000;
        type Bucket = {
          surface: string;
          filter_signature: string;
          filter_shape: Record<string, unknown>;
          shown_count: number;
          reset_count: number;
          total_count: number;
          last_seen_at: Date;
          last_id: number;
        };
        const buckets = new Map<string, Bucket>();
        for (const r of stash) {
          if (r.org_id !== orgId) continue;
          if (r.created_at.getTime() < cutoff) continue;
          if (surfaceFilter && r.surface !== surfaceFilter) continue;
          const key = `${r.surface}|${r.filter_signature}`;
          const existing = buckets.get(key);
          if (!existing) {
            buckets.set(key, {
              surface: r.surface,
              filter_signature: r.filter_signature,
              filter_shape: r.filter_shape,
              shown_count: r.action === "shown" ? 1 : 0,
              reset_count: r.action === "reset" ? 1 : 0,
              total_count: 1,
              last_seen_at: r.created_at,
              last_id: r.id,
            });
          } else {
            existing.total_count += 1;
            if (r.action === "shown") existing.shown_count += 1;
            if (r.action === "reset") existing.reset_count += 1;
            if (r.created_at > existing.last_seen_at) existing.last_seen_at = r.created_at;
            // ARRAY_AGG ORDER BY id DESC then [1] picks the most recent shape
            if (r.id > existing.last_id) {
              existing.last_id = r.id;
              existing.filter_shape = r.filter_shape;
            }
          }
        }
        const sorted = [...buckets.values()].sort((a, b) => {
          if (b.total_count !== a.total_count) return b.total_count - a.total_count;
          return b.last_seen_at.getTime() - a.last_seen_at.getTime();
        });
        return {
          rows: sorted.slice(0, limit).map((b) => ({
            surface: b.surface,
            filter_signature: b.filter_signature,
            filter_shape: b.filter_shape,
            shown_count: b.shown_count,
            reset_count: b.reset_count,
            total_count: b.total_count,
            last_seen_at: b.last_seen_at,
          })),
        };
      }

      return { rows: [] };
    }),
  },
}));

import {
  recordFilterRescueEvent,
  getTopFilterRescueCombos,
  getFilterRescueComboTimeseries,
} from "../services/public-api/webhooks";

describe("webhook filter rescue events", () => {
  beforeEach(() => {
    stash.length = 0;
    nextId = 1;
    currentNow = null;
  });

  it("records a row per call with the supplied shape and signature", async () => {
    await recordFilterRescueEvent({
      orgId: 1,
      surface: "deliveries",
      action: "shown",
      filterShape: { status: "all", event: false, url: true, branch: "any" },
      filterSignature: "deliveries:{branch:any,event:false,status:all,url:true}",
    });
    await recordFilterRescueEvent({
      orgId: 1,
      surface: "deliveries",
      action: "reset",
      filterShape: { status: "all", event: false, url: true, branch: "any" },
      filterSignature: "deliveries:{branch:any,event:false,status:all,url:true}",
    });
    expect(stash).toHaveLength(2);
    expect(stash[0]?.surface).toBe("deliveries");
    expect(stash[0]?.action).toBe("shown");
    expect(stash[1]?.action).toBe("reset");
    expect(stash[0]?.filter_signature).toContain("deliveries:");
  });

  it("clamps the signature to 200 characters", async () => {
    await recordFilterRescueEvent({
      orgId: 7,
      surface: "subscriptions",
      action: "shown",
      filterShape: {},
      filterSignature: "x".repeat(500),
    });
    expect(stash[0]?.filter_signature.length).toBe(200);
  });

  it("returns the top combos sorted by total count desc and then recency", async () => {
    const sigA = "deliveries:{a}";
    const sigB = "deliveries:{b}";
    const sigC = "subscriptions:{c}";
    // 3 events for combo A
    for (let i = 0; i < 3; i += 1) {
      await recordFilterRescueEvent({
        orgId: 42, surface: "deliveries", action: i === 0 ? "shown" : "reset",
        filterShape: { tag: "A" }, filterSignature: sigA,
      });
    }
    // 5 events for combo B (the dead-end winner)
    for (let i = 0; i < 5; i += 1) {
      await recordFilterRescueEvent({
        orgId: 42, surface: "deliveries", action: "shown",
        filterShape: { tag: "B" }, filterSignature: sigB,
      });
    }
    // 1 event for combo C, different surface
    await recordFilterRescueEvent({
      orgId: 42, surface: "subscriptions", action: "shown",
      filterShape: { tag: "C" }, filterSignature: sigC,
    });
    // Noise from a different org — must not leak
    await recordFilterRescueEvent({
      orgId: 99, surface: "deliveries", action: "shown",
      filterShape: { tag: "OTHER" }, filterSignature: "leaked",
    });

    const result = await getTopFilterRescueCombos(42, { days: 30, limit: 3 });
    expect(result.windowDays).toBe(30);
    expect(result.totals).toEqual({ deliveries: 8, subscriptions: 1 });
    expect(result.combos).toHaveLength(3);
    expect(result.combos[0]?.filterSignature).toBe(sigB);
    expect(result.combos[0]?.totalCount).toBe(5);
    expect(result.combos[0]?.shownCount).toBe(5);
    expect(result.combos[0]?.resetCount).toBe(0);
    expect(result.combos[1]?.filterSignature).toBe(sigA);
    expect(result.combos[1]?.totalCount).toBe(3);
    expect(result.combos[1]?.shownCount).toBe(1);
    expect(result.combos[1]?.resetCount).toBe(2);
    // combo C is the tail
    expect(result.combos[2]?.filterSignature).toBe(sigC);
    // No org bleed
    expect(result.combos.find(c => c.filterSignature === "leaked")).toBeUndefined();
  });

  it("filters by surface when requested", async () => {
    await recordFilterRescueEvent({
      orgId: 5, surface: "deliveries", action: "shown",
      filterShape: {}, filterSignature: "deliveries:{}",
    });
    await recordFilterRescueEvent({
      orgId: 5, surface: "subscriptions", action: "shown",
      filterShape: {}, filterSignature: "subscriptions:{}",
    });
    const onlySubs = await getTopFilterRescueCombos(5, { surface: "subscriptions" });
    expect(onlySubs.combos.map(c => c.surface)).toEqual(["subscriptions"]);
  });

  it("clamps days and limit to safe bounds", async () => {
    const r = await getTopFilterRescueCombos(1, { days: 9999, limit: 9999 });
    expect(r.windowDays).toBeLessThanOrEqual(365);
    // limit clamp tested via mock — combos won't exceed 20 even with a huge ask
    expect(r.combos.length).toBeLessThanOrEqual(20);
  });

  // Task #596 — drill-down for a single (surface, signature) combo.
  describe("getFilterRescueComboTimeseries", () => {
    const sig = "deliveries:{status:failed}";

    it("returns null when no events match the combo", async () => {
      await recordFilterRescueEvent({
        orgId: 10, surface: "deliveries", action: "shown",
        filterShape: {}, filterSignature: "other",
      });
      const r = await getFilterRescueComboTimeseries(10, {
        surface: "deliveries", filterSignature: sig,
      });
      expect(r).toBeNull();
    });

    it("aggregates totals, distinct actors, daily counts and recent timestamps", async () => {
      // Seed 3 events on day-0 (today UTC), 2 on day-2, from 2 distinct admins
      const now = new Date();
      const dayMs = 24 * 3600 * 1000;
      const day0 = new Date(now);
      const day2 = new Date(now.getTime() - 2 * dayMs);

      currentNow = day0;
      await recordFilterRescueEvent({
        orgId: 7, surface: "deliveries", action: "shown",
        filterShape: { status: "failed" }, filterSignature: sig,
        actorUserId: 100,
      });
      await recordFilterRescueEvent({
        orgId: 7, surface: "deliveries", action: "shown",
        filterShape: { status: "failed" }, filterSignature: sig,
        actorUserId: 100,
      });
      await recordFilterRescueEvent({
        orgId: 7, surface: "deliveries", action: "reset",
        filterShape: { status: "failed" }, filterSignature: sig,
        actorUserId: 200,
      });
      currentNow = day2;
      await recordFilterRescueEvent({
        orgId: 7, surface: "deliveries", action: "shown",
        filterShape: { status: "failed" }, filterSignature: sig,
        actorUserId: 200,
      });
      await recordFilterRescueEvent({
        orgId: 7, surface: "deliveries", action: "shown",
        filterShape: { status: "failed" }, filterSignature: sig,
        actorUserId: null,
      });
      // Noise — different org, different combo, different surface
      currentNow = day0;
      await recordFilterRescueEvent({
        orgId: 999, surface: "deliveries", action: "shown",
        filterShape: {}, filterSignature: sig, actorUserId: 1,
      });
      await recordFilterRescueEvent({
        orgId: 7, surface: "subscriptions", action: "shown",
        filterShape: {}, filterSignature: sig, actorUserId: 1,
      });
      await recordFilterRescueEvent({
        orgId: 7, surface: "deliveries", action: "shown",
        filterShape: {}, filterSignature: "different", actorUserId: 1,
      });
      currentNow = null;

      const r = await getFilterRescueComboTimeseries(7, {
        surface: "deliveries", filterSignature: sig, days: 30,
      });
      expect(r).not.toBeNull();
      expect(r!.surface).toBe("deliveries");
      expect(r!.filterSignature).toBe(sig);
      expect(r!.windowDays).toBe(30);
      expect(r!.totalCount).toBe(5);
      expect(r!.shownCount).toBe(4);
      expect(r!.resetCount).toBe(1);
      // 100 and 200 — null actor doesn't count
      expect(r!.distinctActorCount).toBe(2);
      // Densified: one bucket per day in the window
      expect(r!.dailyCounts).toHaveLength(30);
      // Sum across the densified daily buckets must equal the total
      const summed = r!.dailyCounts.reduce((acc, d) => acc + d.totalCount, 0);
      expect(summed).toBe(5);
      // Last bucket is today; first is 29 days ago — ascending order
      const firstDate = r!.dailyCounts[0]?.date ?? "";
      const lastDate = r!.dailyCounts[r!.dailyCounts.length - 1]?.date ?? "";
      expect(firstDate < lastDate).toBe(true);
      // Recent timestamps surfaced, capped to default 10
      expect(r!.recentTimestamps.length).toBeGreaterThan(0);
      expect(r!.recentTimestamps.length).toBeLessThanOrEqual(10);
      // Sorted DESC by timestamp
      for (let i = 1; i < r!.recentTimestamps.length; i += 1) {
        expect(
          new Date(r!.recentTimestamps[i - 1]!).getTime() >=
            new Date(r!.recentTimestamps[i]!).getTime(),
        ).toBe(true);
      }
      expect(r!.lastSeenAt).not.toBeNull();
    });

    it("clamps days and recentLimit to safe bounds", async () => {
      await recordFilterRescueEvent({
        orgId: 5, surface: "subscriptions", action: "shown",
        filterShape: {}, filterSignature: "x", actorUserId: 1,
      });
      const r = await getFilterRescueComboTimeseries(5, {
        surface: "subscriptions", filterSignature: "x",
        days: 99999, recentLimit: 99999,
      });
      expect(r).not.toBeNull();
      expect(r!.windowDays).toBeLessThanOrEqual(365);
      expect(r!.recentTimestamps.length).toBeLessThanOrEqual(50);
    });

    it("returns null when the supplied signature is empty", async () => {
      const r = await getFilterRescueComboTimeseries(1, {
        surface: "deliveries", filterSignature: "",
      });
      expect(r).toBeNull();
    });

    it("does not leak events from other orgs", async () => {
      await recordFilterRescueEvent({
        orgId: 11, surface: "deliveries", action: "shown",
        filterShape: {}, filterSignature: "shared", actorUserId: 1,
      });
      await recordFilterRescueEvent({
        orgId: 22, surface: "deliveries", action: "shown",
        filterShape: {}, filterSignature: "shared", actorUserId: 2,
      });
      const r = await getFilterRescueComboTimeseries(11, {
        surface: "deliveries", filterSignature: "shared",
      });
      expect(r!.totalCount).toBe(1);
      expect(r!.distinctActorCount).toBe(1);
    });
  });
});
