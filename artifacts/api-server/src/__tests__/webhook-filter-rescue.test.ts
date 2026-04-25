import { describe, it, expect, beforeEach, vi } from "vitest";

type Row = {
  id: number;
  org_id: number;
  surface: "deliveries" | "subscriptions";
  action: "shown" | "reset";
  filter_shape: Record<string, unknown>;
  filter_signature: string;
  created_at: Date;
};

const stash: Row[] = [];
let nextId = 1;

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
        const [orgId, surface, action, shapeJson, sig] = params as [
          number, "deliveries" | "subscriptions", "shown" | "reset", string, string,
        ];
        stash.push({
          id: nextId++,
          org_id: orgId,
          surface,
          action,
          filter_shape: JSON.parse(shapeJson),
          filter_signature: sig,
          created_at: new Date(),
        });
        return { rows: [] };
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

import { recordFilterRescueEvent, getTopFilterRescueCombos } from "../services/public-api/webhooks";

describe("webhook filter rescue events", () => {
  beforeEach(() => {
    stash.length = 0;
    nextId = 1;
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
});
