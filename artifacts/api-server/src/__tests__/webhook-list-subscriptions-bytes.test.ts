import { describe, it, expect, vi, beforeEach } from "vitest";

// In-memory subscriptions and deliveries used by the mock below.
// Keeps the test focused on listSubscriptions' new bytes_held column
// without dragging in the full retention purge mock surface.
type Sub = {
  id: number;
  org_id: number;
  branch_id: number | null;
  url: string;
  // Optional so existing test seeds (which only care about bytes/rows
  // sorts) stay terse. The mock falls back to a single-element wildcard
  // event_types when omitted, matching the original behaviour.
  event_types?: string[];
};
// Branch lookup used by the auth_branches LEFT JOIN. Tests that exercise
// the branch_* sorts populate this; everyone else leaves it empty so the
// production CASE expression falls through to its 'branch #<id>'
// fallback (or to '' for org-wide subs).
const branches = new Map<number, string>();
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
        // The pre-filter `total` deliberately ignores the URL filter
        // (it reflects org/branch scope size only). Mirror that here.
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

      // listSubscriptions filteredTotal — wraps the LEFT JOIN
      // subquery in `SELECT COUNT(*)::bigint`. Detect the outer COUNT
      // before falling into the row-query branch so the production
      // code's `fRow.total` read picks up a real number.
      const isFilteredCount =
        text.startsWith("select count(*)") &&
        text.includes("from webhook_subscriptions s") &&
        text.includes("left join");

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
        let nextParam = 1;
        const branchIds = branchScoped
          ? String(params[nextParam++] ?? "").replace(/[{}]/g, "").split(",").filter(Boolean).map(Number)
          : null;
        // URL filter — emitted as `s.url ilike ?` in the SQL inner
        // WHERE, immediately after the branch clause. Detect by text
        // and consume the next positional param so it lines up with
        // the threshold counter that follows.
        const hasUrl = text.includes("s.url ilike");
        const urlPattern: string | null = hasUrl
          ? String(params[nextParam++] ?? "")
          : null;
        const matchesUrl = (s: Sub) => {
          if (urlPattern == null) return true;
          // Strip the surrounding %s and the LIKE escapes the production
          // code added — the test data uses no special chars so a plain
          // case-insensitive substring match is equivalent.
          const needle = urlPattern.slice(1, -1).toLowerCase();
          return s.url.toLowerCase().includes(needle);
        };
        // Threshold filters: clauses are added in this order in the SQL
        // (bytes first, then rows), so consume their parameters in the
        // same order. Strict ">" — boundary rows are excluded.
        const hasMinBytes = text.includes("and bytes_held >");
        const minBytes = hasMinBytes ? Number(params[nextParam++]) : null;
        const hasMinRows = text.includes("and delivery_rows >");
        const minRows = hasMinRows ? Number(params[nextParam++]) : null;
        const mapped = subs
          .filter(s => s.org_id === orgId)
          .filter(s => branchIds == null
            || (s.branch_id != null && branchIds.includes(s.branch_id)))
          .filter(matchesUrl)
          .map(s => ({
            id: s.id,
            branch_id: s.branch_id,
            url: s.url,
            event_types: s.event_types ?? ["*"],
            active: true,
            created_at: new Date().toISOString(),
            bytes_held: bytesBySub.get(s.id) ?? 0,
            delivery_rows: rowsBySub.get(s.id) ?? 0,
          }))
          .filter(r => minBytes == null || r.bytes_held > minBytes)
          .filter(r => minRows == null || r.delivery_rows > minRows);
        // filteredTotal query: SELECT COUNT(*) wrapping the same
        // subquery. Return the count rather than the row list so the
        // production code's `fRow.total` read works. The count must
        // reflect every active filter (branch + url + thresholds).
        if (isFilteredCount) {
          return { rows: [{ total: mapped.length }] };
        }
        // Sort: mirror the production ORDER BY clauses. All non-default
        // sorts use `id DESC` as the tie-breaker.
        //
        // url/branch/events sorts (Task #354) join the existing
        // bytes/rows sorts. The mock recreates the SQL semantics in JS
        // so the tests assert against listSubscriptions' contract
        // rather than the SQL syntax: lower(...) for url, branch_id-
        // null grouping with lower(branch_name) tie-breaker for branch,
        // and event-count with lower(min event name) tie-breaker for
        // events.
        const branchSortKey = (s: Sub): string => {
          if (s.branch_id == null) return "";
          const name = branches.get(s.branch_id) ?? `branch #${s.branch_id}`;
          return name.toLowerCase();
        };
        const eventCount = (s: Sub): number => (s.event_types ?? []).length;
        const firstEvent = (s: Sub): string => {
          const evs = s.event_types ?? [];
          if (evs.length === 0) return "";
          let min = evs[0];
          for (let i = 1; i < evs.length; i++) {
            if (evs[i] < min) min = evs[i];
          }
          return min.toLowerCase();
        };
        const subById = new Map(subs.map(s => [s.id, s]));
        if (text.includes("order by bytes_held desc")) {
          mapped.sort((a, b) => (b.bytes_held - a.bytes_held) || (b.id - a.id));
        } else if (text.includes("order by bytes_held asc")) {
          mapped.sort((a, b) => (a.bytes_held - b.bytes_held) || (b.id - a.id));
        } else if (text.includes("order by delivery_rows desc")) {
          mapped.sort((a, b) => (b.delivery_rows - a.delivery_rows) || (b.id - a.id));
        } else if (text.includes("order by delivery_rows asc")) {
          mapped.sort((a, b) => (a.delivery_rows - b.delivery_rows) || (b.id - a.id));
        } else if (text.includes("order by lower(url) desc")) {
          mapped.sort((a, b) => {
            const av = a.url.toLowerCase();
            const bv = b.url.toLowerCase();
            if (av !== bv) return av < bv ? 1 : -1;
            return b.id - a.id;
          });
        } else if (text.includes("order by lower(url) asc")) {
          mapped.sort((a, b) => {
            const av = a.url.toLowerCase();
            const bv = b.url.toLowerCase();
            if (av !== bv) return av < bv ? -1 : 1;
            return b.id - a.id;
          });
        } else if (text.includes("order by (branch_id is null) desc")) {
          // branch_asc — org-wide first, then by branch name asc.
          mapped.sort((a, b) => {
            const aOrg = a.branch_id == null ? 1 : 0;
            const bOrg = b.branch_id == null ? 1 : 0;
            if (aOrg !== bOrg) return bOrg - aOrg;
            const an = branchSortKey(subById.get(a.id)!);
            const bn = branchSortKey(subById.get(b.id)!);
            if (an !== bn) return an < bn ? -1 : 1;
            return b.id - a.id;
          });
        } else if (text.includes("order by (branch_id is null) asc")) {
          // branch_desc — org-wide last, then by branch name desc.
          mapped.sort((a, b) => {
            const aOrg = a.branch_id == null ? 1 : 0;
            const bOrg = b.branch_id == null ? 1 : 0;
            if (aOrg !== bOrg) return aOrg - bOrg;
            const an = branchSortKey(subById.get(a.id)!);
            const bn = branchSortKey(subById.get(b.id)!);
            if (an !== bn) return an < bn ? 1 : -1;
            return b.id - a.id;
          });
        } else if (text.includes("order by event_count desc")) {
          mapped.sort((a, b) => {
            const ac = eventCount(subById.get(a.id)!);
            const bc = eventCount(subById.get(b.id)!);
            if (ac !== bc) return bc - ac;
            const an = firstEvent(subById.get(a.id)!);
            const bn = firstEvent(subById.get(b.id)!);
            if (an !== bn) return an < bn ? -1 : 1;
            return b.id - a.id;
          });
        } else if (text.includes("order by event_count asc")) {
          mapped.sort((a, b) => {
            const ac = eventCount(subById.get(a.id)!);
            const bc = eventCount(subById.get(b.id)!);
            if (ac !== bc) return ac - bc;
            const an = firstEvent(subById.get(a.id)!);
            const bn = firstEvent(subById.get(b.id)!);
            if (an !== bn) return an < bn ? -1 : 1;
            return b.id - a.id;
          });
        } else {
          mapped.sort((a, b) => b.id - a.id);
        }
        // Honour LIMIT/OFFSET when the production query includes them
        // (parameterised, so they appear in `params` in the order they
        // were appended to the SQL — always last, after any threshold
        // values).
        if (text.includes("limit ? offset ?")) {
          const lim = Number(params[params.length - 2]);
          const off = Number(params[params.length - 1]);
          return { rows: mapped.slice(off, off + lim) };
        }
        return { rows: mapped };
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
  branches.clear();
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

  describe("server-side sort", () => {
    // Three subs with deliberately distinct (bytes, rows) shapes so each
    // sort key produces an unambiguous order.
    //   sub 1 -> 100 bytes / 1 row
    //   sub 2 -> 500 bytes / 3 rows
    //   sub 3 -> 250 bytes / 5 rows
    function seedVaried(): void {
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://a.example/hook" });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://b.example/hook" });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://c.example/hook" });
      deliveries.push({ id: 1, subscription_id: 1, response_body: "x".repeat(100), response_headers: null });
      deliveries.push({ id: 2, subscription_id: 2, response_body: "y".repeat(500), response_headers: null });
      deliveries.push({ id: 3, subscription_id: 2, response_body: "", response_headers: null });
      deliveries.push({ id: 4, subscription_id: 2, response_body: "", response_headers: null });
      deliveries.push({ id: 5, subscription_id: 3, response_body: "z".repeat(250), response_headers: null });
      deliveries.push({ id: 6, subscription_id: 3, response_body: "", response_headers: null });
      deliveries.push({ id: 7, subscription_id: 3, response_body: "", response_headers: null });
      deliveries.push({ id: 8, subscription_id: 3, response_body: "", response_headers: null });
      deliveries.push({ id: 9, subscription_id: 3, response_body: "", response_headers: null });
    }

    it("bytes_desc orders by bytes_held descending", async () => {
      seedVaried();
      const out = await listSubscriptions(7, null, { sort: "bytes_desc" });
      const rows = out.rows as Array<{ id: number }>;
      expect(rows.map(r => r.id)).toEqual([2, 3, 1]);
    });

    it("bytes_asc orders by bytes_held ascending", async () => {
      seedVaried();
      const out = await listSubscriptions(7, null, { sort: "bytes_asc" });
      const rows = out.rows as Array<{ id: number }>;
      expect(rows.map(r => r.id)).toEqual([1, 3, 2]);
    });

    it("rows_desc orders by delivery_rows descending", async () => {
      seedVaried();
      const out = await listSubscriptions(7, null, { sort: "rows_desc" });
      const rows = out.rows as Array<{ id: number }>;
      expect(rows.map(r => r.id)).toEqual([3, 2, 1]);
    });

    it("rows_asc orders by delivery_rows ascending", async () => {
      seedVaried();
      const out = await listSubscriptions(7, null, { sort: "rows_asc" });
      const rows = out.rows as Array<{ id: number }>;
      expect(rows.map(r => r.id)).toEqual([1, 2, 3]);
    });

    // url/branch/events sorts (Task #354) — moved server-side so they
    // re-order the entire org-wide result set instead of just whatever
    // 25-row page the admin happened to be looking at. Each test seeds
    // the minimum data the comparator depends on (URL strings,
    // auth_branches.name, event_types arrays) and works across pages
    // so a regression to client-side sorting would surface here.
    it("url_asc orders by lower(url) ascending across the full result set", async () => {
      // Mixed-case URLs prove the lower(...) wrap is doing real work —
      // a naive ORDER BY url would put "Acme" before "alpha".
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://Charlie.example/hook" });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://alpha.example/hook" });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://Bravo.example/hook" });
      const out = await listSubscriptions(7, null, { sort: "url_asc" });
      const rows = out.rows as Array<{ id: number }>;
      expect(rows.map(r => r.id)).toEqual([2, 3, 1]);
    });

    it("url_desc orders by lower(url) descending", async () => {
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://Charlie.example/hook" });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://alpha.example/hook" });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://Bravo.example/hook" });
      const out = await listSubscriptions(7, null, { sort: "url_desc" });
      const rows = out.rows as Array<{ id: number }>;
      expect(rows.map(r => r.id)).toEqual([1, 3, 2]);
    });

    it("url_asc reorders the global result set, not just the current page", async () => {
      // Five subs with deliberately out-of-creation-order URLs. With
      // pagination at 2 rows/page, a client-side sort would only
      // touch the first two ids (5, 4) — the alphabetically-first
      // URL ("alpha") is on row id 1 and would never make page 1.
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://alpha.example/hook" });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://echo.example/hook" });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://bravo.example/hook" });
      subs.push({ id: 4, org_id: 7, branch_id: null, url: "https://delta.example/hook" });
      subs.push({ id: 5, org_id: 7, branch_id: null, url: "https://charlie.example/hook" });
      const page1 = await listSubscriptions(7, null, { sort: "url_asc", limit: 2, offset: 0 });
      // alpha (1), bravo (3) — server-side sort surfaces them on page 1.
      expect((page1.rows as Array<{ id: number }>).map(r => r.id)).toEqual([1, 3]);
    });

    it("branch_asc floats org-wide rows to the top, then sorts by branch name", async () => {
      branches.set(10, "Zulu Branch");
      branches.set(20, "Alpha Branch");
      branches.set(30, "Mike Branch");
      subs.push({ id: 1, org_id: 7, branch_id: 10, url: "https://x.example/1" });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://x.example/2" });
      subs.push({ id: 3, org_id: 7, branch_id: 20, url: "https://x.example/3" });
      subs.push({ id: 4, org_id: 7, branch_id: 30, url: "https://x.example/4" });
      subs.push({ id: 5, org_id: 7, branch_id: null, url: "https://x.example/5" });
      const out = await listSubscriptions(7, null, { sort: "branch_asc" });
      const rows = out.rows as Array<{ id: number; branch_id: number | null }>;
      // Org-wide first (5, 2 — id DESC tie-break), then Alpha (3),
      // Mike (4), Zulu (1).
      expect(rows.map(r => r.id)).toEqual([5, 2, 3, 4, 1]);
    });

    it("branch_desc sinks org-wide rows to the bottom and reverses branch names", async () => {
      branches.set(10, "Zulu Branch");
      branches.set(20, "Alpha Branch");
      branches.set(30, "Mike Branch");
      subs.push({ id: 1, org_id: 7, branch_id: 10, url: "https://x.example/1" });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://x.example/2" });
      subs.push({ id: 3, org_id: 7, branch_id: 20, url: "https://x.example/3" });
      subs.push({ id: 4, org_id: 7, branch_id: 30, url: "https://x.example/4" });
      subs.push({ id: 5, org_id: 7, branch_id: null, url: "https://x.example/5" });
      const out = await listSubscriptions(7, null, { sort: "branch_desc" });
      const rows = out.rows as Array<{ id: number }>;
      // Zulu (1), Mike (4), Alpha (3), then org-wide (5, 2).
      expect(rows.map(r => r.id)).toEqual([1, 4, 3, 5, 2]);
    });

    it("branch_asc falls back to 'branch #<id>' when the branches row is missing", async () => {
      // Sub points at branch_id 99 but the auth_branches row isn't
      // present (e.g. soft-deleted). The CASE in the SQL falls back
      // to lower('branch #99'), which sorts after "Alpha Branch" and
      // before any branch starting with 'c' or later.
      branches.set(20, "Alpha Branch");
      branches.set(30, "Charlie Branch");
      subs.push({ id: 1, org_id: 7, branch_id: 99, url: "https://x.example/1" });
      subs.push({ id: 2, org_id: 7, branch_id: 20, url: "https://x.example/2" });
      subs.push({ id: 3, org_id: 7, branch_id: 30, url: "https://x.example/3" });
      const out = await listSubscriptions(7, null, { sort: "branch_asc" });
      const rows = out.rows as Array<{ id: number }>;
      // Alpha (2), Branch #99 (1), Charlie (3) — alphabetical on
      // lower-cased name.
      expect(rows.map(r => r.id)).toEqual([2, 1, 3]);
    });

    it("events_desc orders by event_count descending with first-event tie-breaker", async () => {
      // sub 1: 3 events, min "appointment.created"
      // sub 2: 1 event,  min "appointment.created"
      // sub 3: 1 event,  min "patient.deleted"
      // sub 4: 3 events, min "billing.created"
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://x.example/1",
        event_types: ["appointment.created", "appointment.cancelled", "billing.created"] });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://x.example/2",
        event_types: ["appointment.created"] });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://x.example/3",
        event_types: ["patient.deleted"] });
      subs.push({ id: 4, org_id: 7, branch_id: null, url: "https://x.example/4",
        event_types: ["billing.created", "billing.refunded", "patient.created"] });
      const out = await listSubscriptions(7, null, { sort: "events_desc" });
      const rows = out.rows as Array<{ id: number }>;
      // Counts: 3 (subs 1, 4), then 1 (subs 2, 3). Within count=3,
      // tie-break by alphabetically-first event ASC: "appointment.cancelled" (1)
      // before "billing.created" (4). Within count=1: "appointment.created" (2)
      // before "patient.deleted" (3).
      expect(rows.map(r => r.id)).toEqual([1, 4, 2, 3]);
    });

    it("events_asc orders by event_count ascending with first-event tie-breaker (always ASC)", async () => {
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://x.example/1",
        event_types: ["appointment.created", "appointment.cancelled", "billing.created"] });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://x.example/2",
        event_types: ["appointment.created"] });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://x.example/3",
        event_types: ["patient.deleted"] });
      subs.push({ id: 4, org_id: 7, branch_id: null, url: "https://x.example/4",
        event_types: ["billing.created", "billing.refunded", "patient.created"] });
      const out = await listSubscriptions(7, null, { sort: "events_asc" });
      const rows = out.rows as Array<{ id: number }>;
      // Counts ASC: 1 (subs 2, 3), then 3 (subs 1, 4). Tie-break is
      // ALWAYS ASC on first event name (matches client comparator).
      expect(rows.map(r => r.id)).toEqual([2, 3, 1, 4]);
    });

    it("events_desc reorders the global result set, not just the current page", async () => {
      // Five subs, paginated at 2 rows. The chattiest (id 1, 5 events)
      // is on row id 1 — a client-side sort would have to wait until
      // page 3 to see it. The server-side sort surfaces it on page 1.
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://x.example/1",
        event_types: ["a", "b", "c", "d", "e"] });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://x.example/2",
        event_types: ["a"] });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://x.example/3",
        event_types: ["a", "b"] });
      subs.push({ id: 4, org_id: 7, branch_id: null, url: "https://x.example/4",
        event_types: ["a"] });
      subs.push({ id: 5, org_id: 7, branch_id: null, url: "https://x.example/5",
        event_types: ["a", "b", "c"] });
      const page1 = await listSubscriptions(7, null, {
        sort: "events_desc", limit: 2, offset: 0,
      });
      expect((page1.rows as Array<{ id: number }>).map(r => r.id)).toEqual([1, 5]);
    });
  });

  describe("server-side threshold filters", () => {
    function seedVaried(): void {
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://a.example/hook" });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://b.example/hook" });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://c.example/hook" });
      // sub 1: 100 bytes / 1 row, sub 2: 500 / 3, sub 3: 250 / 5
      deliveries.push({ id: 1, subscription_id: 1, response_body: "x".repeat(100), response_headers: null });
      deliveries.push({ id: 2, subscription_id: 2, response_body: "y".repeat(500), response_headers: null });
      deliveries.push({ id: 3, subscription_id: 2, response_body: "", response_headers: null });
      deliveries.push({ id: 4, subscription_id: 2, response_body: "", response_headers: null });
      deliveries.push({ id: 5, subscription_id: 3, response_body: "z".repeat(250), response_headers: null });
      deliveries.push({ id: 6, subscription_id: 3, response_body: "", response_headers: null });
      deliveries.push({ id: 7, subscription_id: 3, response_body: "", response_headers: null });
      deliveries.push({ id: 8, subscription_id: 3, response_body: "", response_headers: null });
      deliveries.push({ id: 9, subscription_id: 3, response_body: "", response_headers: null });
    }

    it("minBytes uses strict '>' — boundary row is hidden", async () => {
      seedVaried();
      // Threshold equal to sub 3's bytes (250). Strict ">" must drop it,
      // leaving only sub 2 (500 bytes).
      const out = await listSubscriptions(7, null, { minBytes: 250 });
      const rows = out.rows as Array<{ id: number; bytes_held: number }>;
      expect(rows.map(r => r.id).sort()).toEqual([2]);
      // total stays the unfiltered count for the org/branch scope.
      expect(out.total).toBe(3);
    });

    it("minRows uses strict '>' — boundary row is hidden", async () => {
      seedVaried();
      // Threshold equal to sub 2's row count (3). Strict ">" must drop
      // it, leaving only sub 3 (5 rows).
      const out = await listSubscriptions(7, null, { minRows: 3 });
      const rows = out.rows as Array<{ id: number; delivery_rows: number }>;
      expect(rows.map(r => r.id).sort()).toEqual([3]);
      expect(out.total).toBe(3);
    });

    it("minBytes and minRows combine; total stays at the pre-filter count", async () => {
      seedVaried();
      // bytes > 100 keeps {2, 3}; rows > 1 keeps {2, 3}; intersection {2, 3}.
      const out = await listSubscriptions(7, null, { minBytes: 100, minRows: 1 });
      const rows = out.rows as Array<{ id: number }>;
      expect(rows.map(r => r.id).sort()).toEqual([2, 3]);
      expect(out.total).toBe(3);
    });

    it("total reports unfiltered count even when filters narrow rows to zero", async () => {
      seedVaried();
      const out = await listSubscriptions(7, null, { minBytes: 10_000 });
      expect(out.rows).toEqual([]);
      expect(out.total).toBe(3);
    });
  });

  describe("server-side URL substring filter", () => {
    it("filters subscriptions by case-insensitive URL substring", async () => {
      subs.push({ id: 1, org_id: 7, branch_id: null, url: "https://acme.com/hooks/v1" });
      subs.push({ id: 2, org_id: 7, branch_id: null, url: "https://OTHER.example/in" });
      subs.push({ id: 3, org_id: 7, branch_id: null, url: "https://acme.com/billing" });

      // Case-insensitive substring matching just acme rows.
      const out = await listSubscriptions(7, null, { urlQuery: "ACME.com" });
      expect((out.rows as Array<{ id: number }>).map(r => r.id).sort()).toEqual([1, 3]);
      // total reflects org/branch scope (3), filteredTotal reflects the URL filter (2).
      expect(out.total).toBe(3);
      expect(out.filteredTotal).toBe(2);

      // Whitespace-only is treated as no filter.
      const noop = await listSubscriptions(7, null, { urlQuery: "   " });
      expect((noop.rows as Array<{ id: number }>).length).toBe(3);
      expect(noop.filteredTotal).toBe(3);

      // No matches — empty page, filteredTotal=0, total still 3.
      const none = await listSubscriptions(7, null, { urlQuery: "no-such-host" });
      expect((none.rows as Array<{ id: number }>).length).toBe(0);
      expect(none.total).toBe(3);
      expect(none.filteredTotal).toBe(0);
    });

    it("combines URL filter with limit/offset pagination", async () => {
      for (let i = 1; i <= 5; i++) {
        subs.push({ id: i, org_id: 7, branch_id: null, url: `https://acme.com/hook-${i}` });
      }
      subs.push({ id: 99, org_id: 7, branch_id: null, url: "https://other.example/hook" });

      const page1 = await listSubscriptions(7, null, { urlQuery: "acme", limit: 2, offset: 0 });
      expect((page1.rows as Array<{ id: number }>).map(r => r.id)).toEqual([5, 4]);
      expect(page1.total).toBe(6);
      expect(page1.filteredTotal).toBe(5);

      const page2 = await listSubscriptions(7, null, { urlQuery: "acme", limit: 2, offset: 2 });
      expect((page2.rows as Array<{ id: number }>).map(r => r.id)).toEqual([3, 2]);
    });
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

describe("listSubscriptions — retired event annotation (Task #783)", () => {
  type RetiredRow = {
    id: number;
    event_types: string[];
    retired_events?: { event: string; canonical: string }[];
  };

  it("flags rows whose event_types intersect RETIRED_EVENT_NAMES", async () => {
    subs.push({
      id: 1, org_id: 7, branch_id: null,
      url: "https://stale.example/hook",
      event_types: ["billing.posted", "patient.created"],
    });

    const out = await listSubscriptions(7);
    const row = (out.rows as RetiredRow[]).find(r => r.id === 1)!;
    expect(row.retired_events).toEqual([
      { event: "billing.posted", canonical: "bill.created" },
    ]);
  });

  it("flags multiple retired names on one row with their canonical replacements", async () => {
    subs.push({
      id: 2, org_id: 7, branch_id: null,
      url: "https://stale2.example/hook",
      event_types: ["billing.posted", "billing.paid"],
    });

    const out = await listSubscriptions(7);
    const row = (out.rows as RetiredRow[]).find(r => r.id === 2)!;
    expect(row.retired_events).toEqual([
      { event: "billing.posted", canonical: "bill.created" },
      { event: "billing.paid", canonical: "bill.paid" },
    ]);
  });

  it("omits retired_events on clean rows", async () => {
    subs.push({
      id: 3, org_id: 7, branch_id: null,
      url: "https://clean.example/hook",
      event_types: ["bill.created", "bill.paid"],
    });

    const out = await listSubscriptions(7);
    const row = (out.rows as RetiredRow[]).find(r => r.id === 3)!;
    expect(row.retired_events).toBeUndefined();
  });
});
