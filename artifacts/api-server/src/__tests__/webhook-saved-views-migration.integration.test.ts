import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #313 — verify the bootstrap migrates legacy JSONB-blob rows
// from the retired `webhook_saved_views` shape into the canonical
// per-row schema.

const ORG = 991_313;
const USER = 777_001;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

beforeAll(async () => {
  // Reset to legacy shape with a couple of seeded views.
  await exec(sql.raw(`DROP TABLE IF EXISTS webhook_saved_views`));
  await exec(sql.raw(`
    CREATE TABLE webhook_saved_views (
      user_id INTEGER PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 0,
      views JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `));
  const seeded = JSON.stringify([
    { name: "Heavy", subSort: "bytes_desc", minMb: "50", minRows: "", subUrlQuery: "" },
    { name: "Acme",  subSort: null,         minMb: "",   minRows: "100", subUrlQuery: "acme" },
  ]);
  await exec(sql`
    INSERT INTO webhook_saved_views (user_id, org_id, views)
    VALUES (${USER}, ${ORG}, ${seeded}::jsonb)
  `);
});

afterAll(async () => {
  try { await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG}`); } catch {}
});

describe("Task #313: legacy JSONB → per-row migration", () => {
  it("expands the JSONB array into per-row entries and drops the old shape", async () => {
    // Force a fresh import so the in-module `bootstrapped` cache resets.
    const { bootstrapSavedViews } = await import("../services/public-api/saved-views?migrate-test");
    await bootstrapSavedViews();

    const cols = await exec(sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'webhook_saved_views'
    `);
    const colNames = ((cols as unknown as { rows: Array<{ column_name: string }> }).rows)
      .map((r) => r.column_name).sort();
    expect(colNames).toContain("name");
    expect(colNames).toContain("scope");
    expect(colNames).toContain("sort_order");

    const r = await exec(sql`
      SELECT name, sub_sort, min_mb, min_rows, sub_url_query, sort_order, scope
      FROM webhook_saved_views
      WHERE org_id = ${ORG} AND user_id = ${USER}
      ORDER BY sort_order
    `);
    const rows = (r as unknown as { rows: Array<{
      name: string; sub_sort: string | null; min_mb: string;
      min_rows: string; sub_url_query: string; sort_order: number; scope: string;
    }> }).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      name: "Heavy", sub_sort: "bytes_desc", min_mb: "50",
      min_rows: "", sub_url_query: "", sort_order: 0, scope: "user",
    });
    expect(rows[1]).toMatchObject({
      name: "Acme", sub_sort: null, min_mb: "",
      min_rows: "100", sub_url_query: "acme", sort_order: 1, scope: "user",
    });
  });
});
