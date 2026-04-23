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

      return { rows: [] };
    }),
  },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import { purgeOldDeliveryBodies, getDeliveryBodyRetentionStats } from "../services/public-api/webhooks";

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
