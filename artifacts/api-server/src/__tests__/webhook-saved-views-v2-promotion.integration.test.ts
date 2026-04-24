import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Task #313 — verify the bootstrap promotes data sitting in the
// transitional `webhook_saved_views_v2` fallback table (created by the
// previous bootstrap when it found the legacy JSONB shape squatting the
// canonical name) onto `webhook_saved_views` without data loss.

const ORG = 991_3132;
const USER = 777_002;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

beforeAll(async () => {
  // Reset to a state that mimics the previous bootstrap's `_v2`
  // fallback: legacy JSONB table at canonical name, real per-row data
  // sitting in `_v2`.
  await exec(sql.raw(`DROP TABLE IF EXISTS webhook_saved_views`));
  await exec(sql.raw(`DROP TABLE IF EXISTS webhook_saved_views_v2`));
  await exec(sql.raw(`
    CREATE TABLE webhook_saved_views (
      user_id INTEGER PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 0,
      views JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `));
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
      (${ORG}, ${USER}, 'Heavy v2', 'bytes_desc', '50', '', '', 0, 'user'),
      (${ORG}, ${USER}, 'Acme v2',  NULL,         '',   '100', 'acme', 1, 'user')
  `);
});

afterAll(async () => {
  try { await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG}`); } catch {}
  try { await exec(sql.raw(`DROP TABLE IF EXISTS webhook_saved_views_v2`)); } catch {}
});

describe("Task #313: webhook_saved_views_v2 → canonical promotion", () => {
  it("preserves _v2 rows on the canonical table and removes _v2", async () => {
    const { bootstrapSavedViews } = await import("../services/public-api/saved-views?v2-promote-test");
    await bootstrapSavedViews();

    const v2Still = await exec(sql`
      SELECT 1 FROM information_schema.tables
      WHERE table_name = 'webhook_saved_views_v2' LIMIT 1
    `);
    expect((v2Still as unknown as { rows: unknown[] }).rows.length).toBe(0);

    const r = await exec(sql`
      SELECT name, sub_sort, min_mb, min_rows, sub_url_query, sort_order
      FROM webhook_saved_views
      WHERE org_id = ${ORG} AND user_id = ${USER}
      ORDER BY sort_order
    `);
    const rows = (r as unknown as { rows: Array<{
      name: string; sub_sort: string | null; min_mb: string;
      min_rows: string; sub_url_query: string; sort_order: number;
    }> }).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ name: "Heavy v2", sub_sort: "bytes_desc", min_mb: "50", sort_order: 0 });
    expect(rows[1]).toMatchObject({ name: "Acme v2", sub_sort: null, min_rows: "100", sub_url_query: "acme", sort_order: 1 });
  });
});
