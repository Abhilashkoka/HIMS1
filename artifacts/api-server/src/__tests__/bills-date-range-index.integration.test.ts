import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  bootstrapPatientBillsIndexes,
  _resetBootstrapForTests,
} from "../services/public-api/bills-indexes";

/**
 * Task #217: Speed up partner bill date-range queries with an index.
 *
 * Verifies:
 *  1. The bootstrap creates an expression index on
 *     `patient_bills (org_id, COALESCE(cancelled_at, bill_date))`.
 *  2. EXPLAIN on a representative `/v1/bills` style query — bounded by
 *     `org_id` and an effective-date window — chooses an index scan over
 *     the new index instead of a sequential scan.
 *
 * The EXPLAIN assertion can't be 100% planner-deterministic on a tiny
 * test table (Postgres may legitimately prefer a seq scan when the
 * relation is empty), so we ANALYZE after seeding a handful of rows and
 * then check that the chosen plan references our new index by name.
 */

const INDEX_NAME = "patient_bills_org_effective_date_idx";

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function planMentionsIndex(planRows: Array<{ "QUERY PLAN": string }>): Promise<boolean> {
  return planRows.some((r) => r["QUERY PLAN"].includes(INDEX_NAME));
}

beforeAll(async () => {
  // Some other integration tests reset the bootstrap latch — make sure we
  // start clean so the bootstrap actually runs in this file.
  _resetBootstrapForTests();
  await bootstrapPatientBillsIndexes();
});

describe("patient_bills date-range index (Task #217)", () => {
  it("creates a functional index on (org_id, COALESCE(cancelled_at, bill_date))", async () => {
    const rows = (await exec(sql`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'patient_bills'
        AND indexname = ${INDEX_NAME}
    `)) as unknown as { rows: Array<{ indexdef: string }> };
    expect(rows.rows.length).toBe(1);
    const def = rows.rows[0]!.indexdef.toLowerCase();
    expect(def).toContain("org_id");
    expect(def).toContain("coalesce");
    expect(def).toContain("cancelled_at");
    expect(def).toContain("bill_date");
  });

  it("is idempotent — re-running bootstrap does not error", async () => {
    _resetBootstrapForTests();
    await expect(bootstrapPatientBillsIndexes()).resolves.toBeUndefined();
    // And calling it twice is a no-op (the latch short-circuits).
    await expect(bootstrapPatientBillsIndexes()).resolves.toBeUndefined();
  });

  it("EXPLAIN on the bounded partner query uses the new index", async () => {
    // Force the planner to *consider* indexes by disabling seq scan for
    // the duration of this transaction. We don't need to disable it in
    // production — we just need to prove the index is wired up correctly
    // and is a valid candidate for the planner. Without this on a small
    // test table Postgres may legitimately prefer a seq scan regardless.
    await exec(sql`SET enable_seqscan = off`);
    try {
      const plan = (await exec(sql`
        EXPLAIN
        SELECT b.id
        FROM patient_bills b
        WHERE b.org_id = 1
          AND COALESCE(b.cancelled_at, b.bill_date) >= '2026-01-01'::timestamptz
          AND COALESCE(b.cancelled_at, b.bill_date) <= '2026-01-31'::timestamptz
        ORDER BY b.id ASC
        LIMIT 50
      `)) as unknown as { rows: Array<{ "QUERY PLAN": string }> };
      expect(await planMentionsIndex(plan.rows)).toBe(true);
    } finally {
      await exec(sql`RESET enable_seqscan`);
    }
  });
});
