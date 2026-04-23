import { describe, it, expect, beforeEach, vi } from "vitest";

type Delivery = {
  id: number;
  created_at: string;
  response_body: string | null;
  response_headers: Record<string, string> | null;
};

const deliveries: Delivery[] = [];
let nextId = 1;
let purgeState: { last_purge_at: Date | null; last_purge_cleared: number } = {
  last_purge_at: null,
  last_purge_cleared: 0,
};
type PurgeRun = { id: number; ran_at: Date; cleared: number; duration_ms: number };
const purgeRuns: PurgeRun[] = [];
let nextRunId = 1;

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
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // getDeliveryBodyRetentionStats: counts purged vs total for an org.
      // We ignore the org join (the in-memory table has no joins) and
      // just compute over the seeded deliveries.
      if (text.includes("count(*) filter") && text.includes("from webhook_deliveries d")) {
        const retentionDays = Number(params[0]);
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const total = deliveries.length;
        const purged = deliveries.filter(d =>
          new Date(d.created_at).getTime() < cutoff &&
          d.response_body === null && d.response_headers === null,
        ).length;
        return { rows: [{ total, purged }] };
      }

      // purgeOldDeliveryBodies CTE+UPDATE
      if (text.includes("with victims") && text.includes("update webhook_deliveries")) {
        // First param: retentionDays, second: batch limit
        const retentionDays = Number(params[0]);
        const batch = Number(params[1]);
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const victims = deliveries
          .filter(d =>
            new Date(d.created_at).getTime() < cutoff &&
            (d.response_body !== null || d.response_headers !== null),
          )
          .sort((a, b) => a.id - b.id)
          .slice(0, batch);
        for (const v of victims) {
          v.response_body = null;
          v.response_headers = null;
        }
        return { rows: victims.map(v => ({ id: v.id })) };
      }

      // Upsert into the singleton webhook_purge_state row.
      if (text.includes("insert into webhook_purge_state")) {
        purgeState = {
          last_purge_at: new Date(),
          last_purge_cleared: Number(params[0] ?? 0),
        };
        return { rows: [] };
      }

      // Read the singleton purge state row.
      if (text.includes("from webhook_purge_state")) {
        return {
          rows: [{
            last_purge_at: purgeState.last_purge_at,
            last_purge_cleared: purgeState.last_purge_cleared,
          }],
        };
      }

      // Append a row to the rolling purge-runs history.
      if (text.includes("insert into webhook_purge_runs")) {
        purgeRuns.push({
          id: nextRunId++,
          ran_at: new Date(),
          cleared: Number(params[0] ?? 0),
          duration_ms: Number(params[1] ?? 0),
        });
        return { rows: [] };
      }

      // Trim history beyond the cap.
      if (text.includes("delete from webhook_purge_runs")) {
        const offset = Number(params[0] ?? 0);
        const sorted = [...purgeRuns].sort((a, b) => b.id - a.id);
        const toDelete = new Set(sorted.slice(offset).map(r => r.id));
        for (let i = purgeRuns.length - 1; i >= 0; i--) {
          if (toDelete.has(purgeRuns[i]!.id)) purgeRuns.splice(i, 1);
        }
        return { rows: [] };
      }

      // Read recent purge-runs history (newest first).
      if (text.includes("from webhook_purge_runs")) {
        const limit = Number(params[0] ?? purgeRuns.length);
        const rows = [...purgeRuns]
          .sort((a, b) => b.id - a.id)
          .slice(0, limit)
          .map(r => ({
            ran_at: r.ran_at,
            cleared: r.cleared,
            duration_ms: r.duration_ms,
          }));
        return { rows };
      }

      return { rows: [] };
    }),
  },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import {
  purgeOldDeliveryBodies,
  getDeliveryBodyRetentionStats,
  getDeliveryBodyPurgeHistory,
} from "../services/public-api/webhooks";

function seed(daysAgo: number, hasBody = true): Delivery {
  const d: Delivery = {
    id: nextId++,
    created_at: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString(),
    response_body: hasBody ? "ok" : null,
    response_headers: hasBody ? { "content-type": "text/plain" } : null,
  };
  deliveries.push(d);
  return d;
}

beforeEach(() => {
  deliveries.length = 0;
  nextId = 1;
  purgeState = { last_purge_at: null, last_purge_cleared: 0 };
  purgeRuns.length = 0;
  nextRunId = 1;
});

describe("purgeOldDeliveryBodies", () => {
  it("clears bodies for deliveries older than the retention window", async () => {
    const old = seed(45);
    const recent = seed(5);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(res.cleared).toBe(1);
    expect(res.retentionDays).toBe(30);
    expect(old.response_body).toBeNull();
    expect(old.response_headers).toBeNull();
    expect(recent.response_body).toBe("ok");
    expect(recent.response_headers).not.toBeNull();
  });

  it("skips rows whose bodies have already been cleared", async () => {
    seed(60, /* hasBody */ false);
    seed(60, /* hasBody */ false);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(res.cleared).toBe(0);
  });

  it("respects the per-tick batch cap", async () => {
    for (let i = 0; i < 10; i++) seed(60);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30, batch: 4 });
    expect(res.cleared).toBe(4);
    // Older rows (lower ids) get cleared first
    expect(deliveries.filter(d => d.response_body === null).map(d => d.id).sort())
      .toEqual([1, 2, 3, 4]);
  });

  it("uses default 30-day retention when env is unset", async () => {
    const old = seed(31);
    const newish = seed(29);
    delete process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
    const res = await purgeOldDeliveryBodies();
    expect(res.retentionDays).toBe(30);
    expect(res.cleared).toBe(1);
    expect(old.response_body).toBeNull();
    expect(newish.response_body).toBe("ok");
  });

  it("honours WEBHOOK_DELIVERY_BODY_RETENTION_DAYS env override", async () => {
    seed(8);
    seed(3);
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "7";
    try {
      const res = await purgeOldDeliveryBodies();
      expect(res.retentionDays).toBe(7);
      expect(res.cleared).toBe(1);
    } finally {
      delete process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
    }
  });

  it("falls back to default for invalid env values", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "not-a-number";
    try {
      const res = await purgeOldDeliveryBodies();
      expect(res.retentionDays).toBe(30);
    } finally {
      delete process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
    }
  });
});

describe("getDeliveryBodyRetentionStats", () => {
  it("reports retention window, total, and purged-row count", async () => {
    seed(5);                       // recent, has body
    seed(60, /* hasBody */ false); // old + already cleared → purged
    seed(60, /* hasBody */ false); // old + already cleared → purged
    seed(60);                      // old + still has body → NOT counted as purged
    const stats = await getDeliveryBodyRetentionStats(123);
    expect(stats.retentionDays).toBe(30);
    expect(stats.totalDeliveries).toBe(4);
    expect(stats.purgedCount).toBe(2);
  });

  it("exposes the resolved purger interval so the UI can flag stalls", async () => {
    const prev = process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
    try {
      process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = "120000";
      const stats = await getDeliveryBodyRetentionStats(1);
      expect(stats.purgeIntervalMs).toBe(120_000);

      delete process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
      const def = await getDeliveryBodyRetentionStats(1);
      expect(def.purgeIntervalMs).toBe(60 * 60 * 1000);

      process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = "not-a-number";
      const fallback = await getDeliveryBodyRetentionStats(1);
      expect(fallback.purgeIntervalMs).toBe(60 * 60 * 1000);
    } finally {
      if (prev === undefined) delete process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
      else process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = prev;
    }
  });

  it("records lastPurgeAt and lastPurgeCleared after a purge tick", async () => {
    seed(60); seed(60); seed(60);
    const before = await getDeliveryBodyRetentionStats(1);
    expect(before.lastPurgeAt).toBeNull();
    expect(before.lastPurgeCleared).toBe(0);
    const t0 = Date.now();
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    const after = await getDeliveryBodyRetentionStats(1);
    expect(after.lastPurgeCleared).toBe(3);
    expect(after.lastPurgeAt).not.toBeNull();
    expect(new Date(after.lastPurgeAt!).getTime()).toBeGreaterThanOrEqual(t0);
  });
});

describe("getDeliveryBodyPurgeHistory", () => {
  it("returns empty history before any tick has run", async () => {
    const h = await getDeliveryBodyPurgeHistory();
    expect(h.runs).toEqual([]);
    expect(h.cap).toBe(200);
  });

  it("appends one history row per purge tick (newest first)", async () => {
    seed(60); seed(60);
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    seed(60);
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    await purgeOldDeliveryBodies({ retentionDays: 30 });

    const h = await getDeliveryBodyPurgeHistory();
    expect(h.runs.length).toBe(3);
    // Newest first: last tick cleared 0, then 1, then 2.
    expect(h.runs.map(r => r.cleared)).toEqual([0, 1, 2]);
    for (const r of h.runs) {
      expect(typeof r.ranAt).toBe("string");
      expect(Number.isFinite(new Date(r.ranAt).getTime())).toBe(true);
      expect(r.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("clamps the limit and respects newest-first ordering", async () => {
    for (let i = 0; i < 5; i++) {
      seed(60);
      await purgeOldDeliveryBodies({ retentionDays: 30 });
    }
    const h = await getDeliveryBodyPurgeHistory({ limit: 2 });
    expect(h.runs.length).toBe(2);
    expect(h.cap).toBe(200);
  });

  it("caps stored history at 200 most-recent runs", async () => {
    for (let i = 0; i < 205; i++) {
      await purgeOldDeliveryBodies({ retentionDays: 30 });
    }
    const h = await getDeliveryBodyPurgeHistory({ limit: 200 });
    expect(h.runs.length).toBe(200);
  });
});
