import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #313 — when an environment somehow ended up with BOTH the
// legacy JSONB-blob `webhook_saved_views` table (admin endpoints) and
// the per-row `webhook_saved_views_v2` fallback (public-api), the
// promotion must preserve the union of both stores. `_v2` wins
// deterministic conflicts on (org_id, user_id, name) because it's the
// active per-row store the frontend reads/writes through.

const ORG = 991_3133;
const USER = 777_003;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

beforeAll(async () => {
  await exec(sql.raw(`DROP TABLE IF EXISTS webhook_saved_views`));
  await exec(sql.raw(`DROP TABLE IF EXISTS webhook_saved_views_v2`));
  // Legacy JSONB shape with two views; one will collide with `_v2`.
  await exec(sql.raw(`
    CREATE TABLE webhook_saved_views (
      user_id INTEGER PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 0,
      views JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `));
  const seeded = JSON.stringify([
    { name: "Shared name", subSort: "bytes_asc", minMb: "10", minRows: "", subUrlQuery: "from-legacy" },
    { name: "Legacy only", subSort: null,        minMb: "",   minRows: "5", subUrlQuery: "legacy" },
  ]);
  await exec(sql`
    INSERT INTO webhook_saved_views (user_id, org_id, views)
    VALUES (${USER}, ${ORG}, ${seeded}::jsonb)
  `);
  // `_v2` per-row table with two views; one collides with legacy.
  await exec(sql.raw(`
    CREATE TABLE webhook_saved_views_v2 (
      org_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      sub_sort TEXT,
      min_mb TEXT NOT NULL DEFAULT '',
      min_rows TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      scope TEXT NOT NULL DEFAULT 'user',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    )
  `));
  await exec(sql`
    INSERT INTO webhook_saved_views_v2
      (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, sort_order, scope)
    VALUES
      (${ORG}, ${USER}, 'Shared name', 'bytes_desc', '99', '', 'from-v2', 0, 'user'),
      (${ORG}, ${USER}, 'V2 only',     NULL,         '',   '7', 'v2', 1, 'user')
  `);
});

afterAll(async () => {
  try { await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG}`); } catch {}
  try { await exec(sql.raw(`DROP TABLE IF EXISTS webhook_saved_views_v2`)); } catch {}
});

describe("Task #313: mixed legacy + _v2 promotion preserves union", () => {
  it("merges both stores onto canonical with _v2 winning collisions", async () => {
    const { bootstrapSavedViews } = await import("../services/public-api/saved-views?mixed-state-test");
    await bootstrapSavedViews();

    const v2Still = await exec(sql`
      SELECT 1 FROM information_schema.tables
      WHERE table_name = 'webhook_saved_views_v2' LIMIT 1
    `);
    expect((v2Still as unknown as { rows: unknown[] }).rows.length).toBe(0);

    const r = await exec(sql`
      SELECT name, sub_sort, min_mb, min_rows, sub_url_query
      FROM webhook_saved_views
      WHERE org_id = ${ORG} AND user_id = ${USER}
      ORDER BY name
    `);
    const rows = (r as unknown as { rows: Array<{
      name: string; sub_sort: string | null; min_mb: string;
      min_rows: string; sub_url_query: string;
    }> }).rows;
    expect(rows.map((x) => x.name)).toEqual(["Legacy only", "Shared name", "V2 only"]);
    // Collision: `_v2`'s row wins (active per-row store).
    const shared = rows.find((x) => x.name === "Shared name")!;
    expect(shared).toMatchObject({
      sub_sort: "bytes_desc", min_mb: "99", sub_url_query: "from-v2",
    });
    // Legacy-only row was preserved.
    const legacy = rows.find((x) => x.name === "Legacy only")!;
    expect(legacy).toMatchObject({
      sub_sort: null, min_rows: "5", sub_url_query: "legacy",
    });
  });
});
