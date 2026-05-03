import { describe, it, expect, vi, beforeEach } from "vitest";

// Captures every SQL statement bootstrapWebhooks fires so we can
// assert the indexes added in task-474 actually land in the
// bootstrap DDL. Without them the listSubscriptions(..., { sort:
// "url_*" | "bytes_*" | "rows_*" | "events_*" }) sorts hit the same
// external-sort cliff that #411 fixed for branch_*.
const captured: string[] = [];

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
function compile(q: any): string {
  const t: string[] = []; const p: any[] = [];
  flatten(q, t, p);
  return t.join("").toLowerCase().replace(/\s+/g, " ").trim();
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      captured.push(compile(q));
      return { rows: [] };
    }),
  },
}));

describe("bootstrapWebhooks non-default sort indexes (task-474)", () => {
  beforeEach(() => {
    captured.length = 0;
    vi.resetModules();
  });

  it("creates a functional index on webhook_subscriptions(lower(url)) for url_*", async () => {
    const mod = await import("../services/public-api/webhooks");
    await mod.bootstrapWebhooks();
    const all = captured.join("\n");
    // url_asc / url_desc run `ORDER BY lower(url)`. Without an
    // expression index Postgres external-sorts on every page request
    // for big-org listings.
    expect(all).toMatch(
      /create index if not exists webhook_subs_lower_url_idx\s+on webhook_subscriptions \(lower\(url\)\)/,
    );
  });

  it("creates an expression index on webhook_deliveries (subscription_id, octet_length expressions) for bytes_*/rows_*", async () => {
    const mod = await import("../services/public-api/webhooks");
    await mod.bootstrapWebhooks();
    const all = captured.join("\n");
    // bytes_*/rows_* sorts wrap webhook_deliveries in an aggregation
    // subquery grouped by subscription_id. Indexing the
    // precomputed octet_length expressions (compact integers)
    // alongside subscription_id lets the SUM be served index-only
    // without putting the full response_body / response_headers
    // payloads into the btree leaves (which would risk hitting the
    // per-tuple size limit).
    expect(all).toMatch(
      /create index if not exists webhook_deliv_sub_bytes_idx\s+on webhook_deliveries\s*\(\s*subscription_id,\s*\(coalesce\(octet_length\(response_body\), 0\)\),\s*\(coalesce\(octet_length\(response_headers::text\), 0\)\)\s*\)/,
    );
    // Guard against regression: response_body / response_headers
    // must NOT be INCLUDE-d directly in this index. response_body
    // is capped at 8 KB and partner headers can be similarly large,
    // so an INCLUDE of the raw payloads can break CREATE INDEX or
    // future writes when a tuple would exceed the btree page limit.
    const idxMatch = all.match(/create index if not exists webhook_deliv_sub_bytes_idx[^;]*/);
    expect(idxMatch).not.toBeNull();
    expect(idxMatch![0]).not.toMatch(/include/);
  });

  it("declares an IMMUTABLE webhook_subs_first_event(text[]) helper used by the events_* sort key", async () => {
    const mod = await import("../services/public-api/webhooks");
    await mod.bootstrapWebhooks();
    const all = captured.join("\n");
    // The events_* ORDER BY tie-breaks by the alphabetically-first
    // (lower-cased) event name. unnest + MIN is a subquery and so
    // can't appear directly in an expression index — we wrap it in
    // an IMMUTABLE SQL function that the expression indexes below
    // (and listSubscriptions' inner SELECT) reference.
    expect(all).toMatch(
      /create or replace function webhook_subs_first_event\(arr text\[\]\)/,
    );
    expect(all).toMatch(/immutable/);
  });

  it("creates btree indexes for both events_desc and events_asc sort directions", async () => {
    const mod = await import("../services/public-api/webhooks");
    await mod.bootstrapWebhooks();
    const all = captured.join("\n");
    // Postgres can scan a btree forward or backward but not in mixed
    // directions, so events_desc (count DESC, first ASC) and
    // events_asc (count ASC, first ASC) need separate indexes.
    expect(all).toMatch(
      /create index if not exists webhook_subs_events_desc_idx\s+on webhook_subscriptions/,
    );
    expect(all).toMatch(
      /create index if not exists webhook_subs_events_asc_idx\s+on webhook_subscriptions/,
    );
    // Both index expressions must reference the IMMUTABLE wrapper
    // exactly so the planner matches them against listSubscriptions'
    // first_event projection.
    expect(all).toMatch(/webhook_subs_first_event\(event_types\)/);
  });
});
