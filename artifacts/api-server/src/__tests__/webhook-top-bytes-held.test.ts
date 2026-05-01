import { describe, it, expect, vi, beforeEach } from "vitest";

// In-memory subs/deliveries for the noisiest-subscription panel
// query (Task #271). Mock kept small and focused — no need to drag
// in the full retention purger surface; the function under test is
// a single SELECT against the same two tables listSubscriptions
// already aggregates.
type Sub = {
  id: number;
  org_id: number;
  branch_id: number | null;
  url: string;
};
type Delivery = {
  id: number;
  subscription_id: number;
  response_body: string | null;
  response_headers: Record<string, string> | null;
  created_at: string;
};
const subs: Sub[] = [];
const deliveries: Delivery[] = [];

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

      // Match the production query for getTopBytesHeldSubscriptions:
      //   SELECT s.id, s.url, s.branch_id,
      //          SUM(octet_length(response_body))
      //          + SUM(octet_length(response_headers::text)) AS bytes_held,
      //          COUNT(d.id) AS delivery_rows,
      //          MAX(d.created_at) AS last_delivery_at
      //   FROM webhook_subscriptions s
      //   JOIN webhook_deliveries d ON d.subscription_id = s.id
      //   WHERE s.org_id = $1
      //   GROUP BY s.id, s.url, s.branch_id
      //   HAVING SUM(...) > 0
      //   ORDER BY bytes_held DESC, s.id DESC
      //   LIMIT $2
      if (
        text.includes("from webhook_subscriptions s") &&
        text.includes("join webhook_deliveries d") &&
        text.includes("group by s.id")
      ) {
        const orgId = Number(params[0]);
        const limit = Number(params[1]);
        const orgSubs = subs.filter(s => s.org_id === orgId);
        const rowsBySub = new Map<number, {
          bytes: number;
          rows: number;
          last: string | null;
        }>();
        for (const d of deliveries) {
          const sub = orgSubs.find(s => s.id === d.subscription_id);
          if (!sub) continue;
          const body = d.response_body != null
            ? Buffer.byteLength(d.response_body, "utf8") : 0;
          const hdrs = d.response_headers != null
            ? Buffer.byteLength(JSON.stringify(d.response_headers), "utf8") : 0;
          const cur = rowsBySub.get(d.subscription_id)
            ?? { bytes: 0, rows: 0, last: null };
          cur.bytes += body + hdrs;
          cur.rows += 1;
          if (cur.last == null || d.created_at > cur.last) cur.last = d.created_at;
          rowsBySub.set(d.subscription_id, cur);
        }
        const aggregated = orgSubs
          .filter(s => rowsBySub.has(s.id))
          .map(s => {
            const agg = rowsBySub.get(s.id)!;
            return {
              id: s.id,
              url: s.url,
              branch_id: s.branch_id,
              bytes_held: agg.bytes,
              delivery_rows: agg.rows,
              last_delivery_at: agg.last,
            };
          })
          .filter(r => r.bytes_held > 0)
          .sort((a, b) => (b.bytes_held - a.bytes_held) || (b.id - a.id))
          .slice(0, limit);
        return { rows: aggregated };
      }
      return { rows: [] };
    }),
  },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import { getTopBytesHeldSubscriptions } from "../services/public-api/webhooks";

beforeEach(() => {
  subs.length = 0;
  deliveries.length = 0;
});

describe("getTopBytesHeldSubscriptions", () => {
  it("returns subscriptions sorted by bytes_held descending", async () => {
    subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://a.example/hook" });
    subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://b.example/hook" });
    subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://c.example/hook" });
    deliveries.push({
      id: 1, subscription_id: 1,
      response_body: "x".repeat(100), response_headers: null,
      created_at: "2026-01-01T00:00:00.000Z",
    });
    deliveries.push({
      id: 2, subscription_id: 2,
      response_body: "y".repeat(5000), response_headers: null,
      created_at: "2026-01-02T00:00:00.000Z",
    });
    deliveries.push({
      id: 3, subscription_id: 3,
      response_body: "z".repeat(1000), response_headers: null,
      created_at: "2026-01-03T00:00:00.000Z",
    });

    const out = await getTopBytesHeldSubscriptions(7);
    expect(out.rows.map(r => r.id)).toEqual([2, 3, 1]);
    expect(out.rows[0]!.bytesHeld).toBe(5000);
    expect(out.rows[0]!.url).toBe("https://b.example/hook");
    expect(out.rows[0]!.deliveryRows).toBe(1);
    expect(out.rows[0]!.lastDeliveryAt).toBe("2026-01-02T00:00:00.000Z");
  });

  it("sums response_body + response_headers bytes per subscription", async () => {
    subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://a.example/hook" });
    deliveries.push({
      id: 1, subscription_id: 1,
      response_body: "x".repeat(100),
      response_headers: { "content-type": "application/json" },
      created_at: "2026-01-01T00:00:00.000Z",
    });
    deliveries.push({
      id: 2, subscription_id: 1,
      response_body: "y".repeat(50),
      response_headers: null,
      created_at: "2026-01-02T00:00:00.000Z",
    });

    const out = await getTopBytesHeldSubscriptions(7);
    const headers = Buffer.byteLength(
      JSON.stringify({ "content-type": "application/json" }), "utf8");
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.bytesHeld).toBe(100 + headers + 50);
    expect(out.rows[0]!.deliveryRows).toBe(2);
    // Most recent delivery wins.
    expect(out.rows[0]!.lastDeliveryAt).toBe("2026-01-02T00:00:00.000Z");
  });

  it("excludes subscriptions whose deliveries have already been purged", async () => {
    // Sub with deliveries but their bodies and headers are NULL —
    // contributes 0 bytes and should be filtered out by HAVING > 0
    // so the panel doesn't list quiet integrations as "noisy".
    subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://purged.example/hook" });
    subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://noisy.example/hook" });
    deliveries.push({
      id: 1, subscription_id: 1,
      response_body: null, response_headers: null,
      created_at: "2026-01-01T00:00:00.000Z",
    });
    deliveries.push({
      id: 2, subscription_id: 2,
      response_body: "x".repeat(10), response_headers: null,
      created_at: "2026-01-02T00:00:00.000Z",
    });

    const out = await getTopBytesHeldSubscriptions(7);
    expect(out.rows.map(r => r.id)).toEqual([2]);
  });

  it("scopes results to the requesting org", async () => {
    subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://org7.example/hook" });
    subs.push({ id: 2, org_id: 8, branch_id: null, url: "https://org8.example/hook" });
    deliveries.push({
      id: 1, subscription_id: 1,
      response_body: "x".repeat(50), response_headers: null,
      created_at: "2026-01-01T00:00:00.000Z",
    });
    deliveries.push({
      id: 2, subscription_id: 2,
      response_body: "y".repeat(9999), response_headers: null,
      created_at: "2026-01-02T00:00:00.000Z",
    });

    const out = await getTopBytesHeldSubscriptions(7);
    expect(out.rows.map(r => r.id)).toEqual([1]);
    // The huge cross-org sub never leaks into this org's view.
    expect(out.rows.every(r => r.url.includes("org7"))).toBe(true);
  });

  it("clamps the limit and defaults to 5", async () => {
    for (let i = 1; i <= 30; i++) {
      subs.push({
        id: i, org_id: 7, branch_id: null, url: `https://e${i}.example/hook`,
      });
      deliveries.push({
        id: i, subscription_id: i,
        // Decreasing payload size so the "top N" rows have a
        // deterministic order — id 1 is biggest, id 30 is smallest.
        response_body: "x".repeat(1000 - i),
        response_headers: null,
        created_at: "2026-01-01T00:00:00.000Z",
      });
    }
    const def = await getTopBytesHeldSubscriptions(7);
    expect(def.limit).toBe(5);
    expect(def.rows).toHaveLength(5);
    // 1, 2, 3, 4, 5 (largest payloads) at the top.
    expect(def.rows.map(r => r.id)).toEqual([1, 2, 3, 4, 5]);

    const custom = await getTopBytesHeldSubscriptions(7, { limit: 3 });
    expect(custom.limit).toBe(3);
    expect(custom.rows).toHaveLength(3);

    // Asking for the world is clamped down to MAX_TOP_BYTES_HELD_LIMIT (25).
    const huge = await getTopBytesHeldSubscriptions(7, { limit: 9999 });
    expect(huge.limit).toBe(25);
    expect(huge.rows).toHaveLength(25);

    // Garbage / non-positive falls back to the default.
    const bad = await getTopBytesHeldSubscriptions(7, { limit: -1 });
    expect(bad.limit).toBe(5);
  });

  it("returns an empty array when no subscriptions hold any bytes", async () => {
    subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://lonely.example/hook" });
    const out = await getTopBytesHeldSubscriptions(7);
    expect(out.rows).toEqual([]);
    expect(out.limit).toBe(5);
  });
});
