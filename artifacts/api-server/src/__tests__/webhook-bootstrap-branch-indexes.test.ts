import { describe, it, expect, vi, beforeEach } from "vitest";

// Captures every SQL statement bootstrapWebhooks fires so we can assert
// the new indexes added in task-411 (branch_id btree + auth_branches
// lower(name) functional) actually land in the bootstrap DDL — without
// them the listSubscriptions(..., { sort: "branch_asc" }) join + sort
// regresses to a sort spill on big orgs (Task #354).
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

describe("bootstrapWebhooks branch sort indexes", () => {
  beforeEach(() => {
    captured.length = 0;
    vi.resetModules();
  });

  it("creates a non-partial btree index on webhook_subscriptions.branch_id", async () => {
    const mod = await import("../services/public-api/webhooks");
    await mod.bootstrapWebhooks();
    const all = captured.join("\n");
    // Idempotent index DDL — the same call must be safe to run on every
    // restart, so we check the IF NOT EXISTS clause is present.
    expect(all).toMatch(
      /create index if not exists webhook_subs_branch_id_all_idx\s+on webhook_subscriptions \(branch_id\)/,
    );
    // The new index is intentionally distinct from the existing
    // `webhook_subs_branch_idx ... WHERE active` partial index — that
    // partial one is unusable here because listSubscriptions doesn't
    // filter by active. The new index must NOT carry a WHERE clause.
    const branchIdxMatch = all.match(
      /create index if not exists webhook_subs_branch_id_all_idx[^;]*/,
    );
    expect(branchIdxMatch).not.toBeNull();
    expect(branchIdxMatch![0]).not.toMatch(/where/);
  });

  it("creates a functional index on auth_branches(lower(name)) guarded by table existence", async () => {
    const mod = await import("../services/public-api/webhooks");
    await mod.bootstrapWebhooks();
    const all = captured.join("\n");
    // The functional index drives the ORDER BY lower(br.name) used by
    // sort=branch_asc/desc — without it a big org pays a full external
    // sort on every page request.
    expect(all).toMatch(
      /create index if not exists auth_branches_lower_name_idx on auth_branches \(lower\(name\)\)/,
    );
    // Wrapped in a DO block + information_schema check so an unusual
    // init order (public-API request landing before the schema migration
    // finishes) skips the index instead of aborting bootstrap.
    expect(all).toMatch(/do \$\$/);
    expect(all).toMatch(/information_schema\.tables/);
    expect(all).toMatch(/where table_name = 'auth_branches'/);
  });

  it("is idempotent — running bootstrap twice does not re-issue DDL", async () => {
    const mod = await import("../services/public-api/webhooks");
    await mod.bootstrapWebhooks();
    const firstCount = captured.length;
    expect(firstCount).toBeGreaterThan(0);
    await mod.bootstrapWebhooks();
    // The `bootstrapped` latch short-circuits subsequent calls so the
    // production code path doesn't re-fire the DDL on every webhook
    // operation. Without it a busy server would send the index probes
    // on every public-API request.
    expect(captured.length).toBe(firstCount);
  });
});
