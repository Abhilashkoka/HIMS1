import { describe, it, expect, vi, beforeEach } from "vitest";

// In-memory subscriptions and deliveries used by the mock below.
// Keeps the test focused on listSubscriptions' new bytes_held column
// without dragging in the full retention purge mock surface.
type Sub = { id: number; org_id: number; branch_id: number | null; url: string };
type Delivery = {
  id: number;
  subscription_id: number;
  response_body: string | null;
  response_headers: Record<string, string> | null;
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
      // bootstrap DDL — no-op.
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // listSubscriptions pre-filter total — a plain COUNT(*) over the
      // org/branch scope, no LEFT JOIN. Must come before the row-query
      // branch since both touch webhook_subscriptions.
      if (
        text.includes("select count(*)") &&
        text.includes("from webhook_subscriptions s") &&
        !text.includes("left join")
      ) {
        const orgId = Number(params[0]);
        const branchScoped = text.includes("= any(");
        const branchIds = branchScoped
          ? String(params[1] ?? "").replace(/[{}]/g, "").split(",").filter(Boolean).map(Number)
          : null;
        const total = subs
          .filter(s => s.org_id === orgId)
          .filter(s => branchIds == null
            || (s.branch_id != null && branchIds.includes(s.branch_id)))
          .length;
        return { rows: [{ total }] };
      }

      // listSubscriptions — recognise by the new LEFT JOIN aggregation
      // selecting bytes_held grouped from webhook_deliveries.
      if (
        text.includes("from webhook_subscriptions s") &&
        text.includes("bytes_held") &&
        text.includes("left join")
      ) {
        const orgId = Number(params[0]);
        // Aggregate per subscription using the same definition as the
        // production SQL: sum octet_length of body + headers::text,
        // NULLs counted as 0.
        const bytesBySub = new Map<number, number>();
        const rowsBySub = new Map<number, number>();
        for (const d of deliveries) {
          const body = d.response_body != null ? Buffer.byteLength(d.response_body, "utf8") : 0;
          const hdrs = d.response_headers != null
            ? Buffer.byteLength(JSON.stringify(d.response_headers), "utf8") : 0;
          bytesBySub.set(d.subscription_id, (bytesBySub.get(d.subscription_id) ?? 0) + body + hdrs);
          rowsBySub.set(d.subscription_id, (rowsBySub.get(d.subscription_id) ?? 0) + 1);
        }
        // Branch-scoped variant additionally has "= any(" in the text.
        const branchScoped = text.includes("= any(");
        const branchIds = branchScoped
          ? String(params[1] ?? "").replace(/[{}]/g, "").split(",").filter(Boolean).map(Number)
          : null;
        const filtered = subs
          .filter(s => s.org_id === orgId)
          .filter(s => branchIds == null
            || (s.branch_id != null && branchIds.includes(s.branch_id)))
          .sort((a, b) => b.id - a.id)
          .map(s => ({
            id: s.id,
            branch_id: s.branch_id,
            url: s.url,
            event_types: ["*"],
            active: true,
            created_at: new Date().toISOString(),
            bytes_held: bytesBySub.get(s.id) ?? 0,
            delivery_rows: rowsBySub.get(s.id) ?? 0,
          }));
        // Honour LIMIT/OFFSET when the production query includes them
        // (parameterised, so they appear in `params` in the order they
        // were appended to the SQL — after orgId and any branch-scope
        // array literal).
        const limMatch = text.match(/limit \? offset \?/);
        if (limMatch) {
          const lim = Number(params[params.length - 2]);
          const off = Number(params[params.length - 1]);
          return { rows: filtered.slice(off, off + lim) };
        }
        return { rows: filtered };
      }

      return { rows: [] };
    }),
  },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import { listSubscriptions } from "../services/public-api/webhooks";

beforeEach(() => {
  subs.length = 0;
  deliveries.length = 0;
});

describe("listSubscriptions — per-subscription bytes_held", () => {
  it("sums response_body + response_headers bytes per subscription", async () => {
    subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://a.example/hook" });
    subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://b.example/hook" });
    // sub 1: two deliveries — one with body+headers, one body-only.
    deliveries.push({
      id: 1, subscription_id: 1,
      response_body: "x".repeat(100),
      response_headers: { "content-type": "application/json" },
    });
    deliveries.push({
      id: 2, subscription_id: 1,
      response_body: "y".repeat(50),
      response_headers: null,
    });
    // sub 2: one big body, headers already purged (NULL).
    deliveries.push({
      id: 3, subscription_id: 2,
      response_body: "z".repeat(1000),
      response_headers: null,
    });

    const out = await listSubscriptions(7);
    const rows = out.rows as Array<{ id: number; bytes_held: number; delivery_rows: number }>;
    expect(out.total).toBe(2);
    const bySub = new Map(rows.map(r => [r.id, { bytes: Number(r.bytes_held), rows: Number(r.delivery_rows) }]));

    const sub1Headers = Buffer.byteLength(JSON.stringify({ "content-type": "application/json" }), "utf8");
    expect(bySub.get(1)?.bytes).toBe(100 + sub1Headers + 50);
    expect(bySub.get(1)?.rows).toBe(2);
    expect(bySub.get(2)?.bytes).toBe(1000);
    expect(bySub.get(2)?.rows).toBe(1);
  });

  it("returns 0 for subscriptions with no deliveries", async () => {
    subs.push({ id: 9, org_id: 7, branch_id: null, url: "https://lonely.example/hook" });

    const out = await listSubscriptions(7);
    const rows = out.rows as Array<{ id: number; bytes_held: number; delivery_rows: number }>;
    expect(rows).toHaveLength(1);
    expect(out.total).toBe(1);
    expect(Number(rows[0]!.bytes_held)).toBe(0);
    expect(Number(rows[0]!.delivery_rows)).toBe(0);
  });

  it("ignores NULL (already-purged) bodies and headers", async () => {
    subs.push({ id: 5, org_id: 7, branch_id: null, url: "https://purged.example/hook" });
    deliveries.push({
      id: 10, subscription_id: 5,
      response_body: null, response_headers: null,
    });

    const out = await listSubscriptions(7);
    const rows = out.rows as Array<{ id: number; bytes_held: number }>;
    expect(Number(rows[0]!.bytes_held)).toBe(0);
  });

  it("paginates with limit/offset and exposes filteredTotal", async () => {
    // 5 subs, no thresholds active → filteredTotal == total == 5,
    // and the page slice respects limit/offset.
    for (let i = 1; i <= 5; i++) {
      subs.push({ id: i, org_id: 7, branch_id: null, url: `https://e${i}.example/hook` });
    }
    const page1 = await listSubscriptions(7, null, { limit: 2, offset: 0 });
    expect(page1.total).toBe(5);
    expect(page1.filteredTotal).toBe(5);
    expect(page1.limit).toBe(2);
    expect(page1.offset).toBe(0);
    expect((page1.rows as Array<{ id: number }>).map(r => r.id)).toEqual([5, 4]);

    const page2 = await listSubscriptions(7, null, { limit: 2, offset: 2 });
    expect((page2.rows as Array<{ id: number }>).map(r => r.id)).toEqual([3, 2]);

    const page3 = await listSubscriptions(7, null, { limit: 2, offset: 4 });
    expect((page3.rows as Array<{ id: number }>).map(r => r.id)).toEqual([1]);
  });

  it("returns all rows when limit is omitted (backwards compatible)", async () => {
    for (let i = 1; i <= 3; i++) {
      subs.push({ id: i, org_id: 7, branch_id: null, url: `https://e${i}.example/hook` });
    }
    const out = await listSubscriptions(7);
    expect((out.rows as unknown[]).length).toBe(3);
    expect(out.limit).toBeNull();
    expect(out.offset).toBe(0);
    expect(out.filteredTotal).toBe(3);
  });

  it("scopes per-subscription bytes to the caller's branches", async () => {
    subs.push({ id: 1, org_id: 7, branch_id: 100, url: "https://a.example/hook" });
    subs.push({ id: 2, org_id: 7, branch_id: 200, url: "https://b.example/hook" });
    deliveries.push({
      id: 1, subscription_id: 1,
      response_body: "x".repeat(10), response_headers: null,
    });
    deliveries.push({
      id: 2, subscription_id: 2,
      response_body: "y".repeat(99), response_headers: null,
    });

    const out = await listSubscriptions(7, [100]);
    const rows = out.rows as Array<{ id: number; bytes_held: number }>;
    expect(rows.map(r => r.id)).toEqual([1]);
    expect(out.total).toBe(1);
    expect(Number(rows[0]!.bytes_held)).toBe(10);
  });
});
