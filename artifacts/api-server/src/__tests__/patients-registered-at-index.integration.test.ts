import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  bootstrapPatientsRegisteredAtIndexes,
  _resetBootstrapForTests,
} from "../services/public-api/patients-registered-at-indexes";

/**
 * Task #914: Speed up partner `/v1/patients?dateField=registered_at`
 * (and the alternate `dateField=created_at`) queries on large hospitals
 * with the right composite indexes.
 *
 * Verifies:
 *  1. The bootstrap creates the three composite btree indexes:
 *       patients (org_id, registered_at)
 *         → patients_org_registered_at_idx
 *       patients (org_id, registration_branch_id, registered_at)
 *         → patients_org_branch_registered_at_idx
 *       patients (org_id, registration_branch_id, created_at)
 *         → patients_org_branch_created_at_idx
 *  2. EXPLAIN on representative `/v1/patients?dateField=registered_at`
 *     queries (org-scoped and branch-scoped) chooses an index scan that
 *     references the new index by name.
 *  3. EXPLAIN on the branch-scoped `/v1/patients?dateField=created_at`
 *     query uses the new branch+created_at composite (the existing
 *     `patients_org_created_at_idx` covers the org-scoped variant).
 *  4. The bootstrap is idempotent.
 *
 * Modelled on `visits-patients-date-range-index.integration.test.ts`.
 * The EXPLAIN assertion can't be 100% planner-deterministic on a tiny
 * test table (Postgres may legitimately prefer a seq scan when the
 * relation is small/empty), so we disable seq scan for the duration of
 * the EXPLAIN and just check the chosen plan references our new index
 * by name — proving it is a valid candidate the planner considers.
 */

const ORG_REG_INDEX = "patients_org_registered_at_idx";
const ORG_BRANCH_REG_INDEX = "patients_org_branch_registered_at_idx";
const ORG_BRANCH_CREATED_INDEX = "patients_org_branch_created_at_idx";

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

function planMentionsIndex(
  planRows: Array<{ "QUERY PLAN": string }>,
  indexName: string,
): boolean {
  return planRows.some((r) => r["QUERY PLAN"].includes(indexName));
}

beforeAll(async () => {
  // Some other integration tests reset the bootstrap latch — make sure we
  // start clean so the bootstrap actually runs in this file.
  _resetBootstrapForTests();
  await bootstrapPatientsRegisteredAtIndexes();
});

describe("patients registered_at indexes (Task #914)", () => {
  it("creates a composite index on patients (org_id, registered_at)", async () => {
    const rows = (await exec(sql`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'patients'
        AND indexname = ${ORG_REG_INDEX}
    `)) as unknown as { rows: Array<{ indexdef: string }> };
    expect(rows.rows.length).toBe(1);
    const def = rows.rows[0]!.indexdef.toLowerCase();
    const cols = def.slice(def.lastIndexOf("(") + 1, def.lastIndexOf(")"));
    const orgPos = cols.indexOf("org_id");
    const regPos = cols.indexOf("registered_at");
    expect(orgPos).toBeGreaterThan(-1);
    expect(regPos).toBeGreaterThan(orgPos);
  });

  it("creates a composite index on patients (org_id, registration_branch_id, registered_at)", async () => {
    const rows = (await exec(sql`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'patients'
        AND indexname = ${ORG_BRANCH_REG_INDEX}
    `)) as unknown as { rows: Array<{ indexdef: string }> };
    expect(rows.rows.length).toBe(1);
    const def = rows.rows[0]!.indexdef.toLowerCase();
    const cols = def.slice(def.lastIndexOf("(") + 1, def.lastIndexOf(")"));
    // org_id leads, then registration_branch_id (the equality probe for
    // branch-scoped partner keys), then registered_at as the range key.
    const orgPos = cols.indexOf("org_id");
    const branchPos = cols.indexOf("registration_branch_id");
    const regPos = cols.indexOf("registered_at");
    expect(orgPos).toBeGreaterThan(-1);
    expect(branchPos).toBeGreaterThan(orgPos);
    expect(regPos).toBeGreaterThan(branchPos);
  });

  it("creates a composite index on patients (org_id, registration_branch_id, created_at)", async () => {
    const rows = (await exec(sql`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'patients'
        AND indexname = ${ORG_BRANCH_CREATED_INDEX}
    `)) as unknown as { rows: Array<{ indexdef: string }> };
    expect(rows.rows.length).toBe(1);
    const def = rows.rows[0]!.indexdef.toLowerCase();
    const cols = def.slice(def.lastIndexOf("(") + 1, def.lastIndexOf(")"));
    const orgPos = cols.indexOf("org_id");
    const branchPos = cols.indexOf("registration_branch_id");
    const createdPos = cols.indexOf("created_at");
    expect(orgPos).toBeGreaterThan(-1);
    expect(branchPos).toBeGreaterThan(orgPos);
    expect(createdPos).toBeGreaterThan(branchPos);
  });

  it("is idempotent — re-running bootstrap does not error", async () => {
    _resetBootstrapForTests();
    await expect(bootstrapPatientsRegisteredAtIndexes()).resolves.toBeUndefined();
    // And calling it twice is a no-op (the latch short-circuits).
    await expect(bootstrapPatientsRegisteredAtIndexes()).resolves.toBeUndefined();
  });

  it("EXPLAIN on the org-scoped /v1/patients?dateField=registered_at query uses the new index", async () => {
    await exec(sql`SET enable_seqscan = off`);
    try {
      const plan = (await exec(sql`
        EXPLAIN
        SELECT p.id
        FROM patients p
        WHERE p.id > 0
          AND p.org_id = 1
          AND p.registered_at >= '2026-01-01'::timestamptz
          AND p.registered_at <= '2026-01-31'::timestamptz
        ORDER BY p.id ASC
        LIMIT 50
      `)) as unknown as { rows: Array<{ "QUERY PLAN": string }> };
      expect(planMentionsIndex(plan.rows, ORG_REG_INDEX)).toBe(true);
    } finally {
      await exec(sql`RESET enable_seqscan`);
    }
  });

  it("EXPLAIN on the branch-scoped /v1/patients?dateField=registered_at query uses the (org_id, registration_branch_id, registered_at) index", async () => {
    await exec(sql`SET enable_seqscan = off`);
    try {
      const plan = (await exec(sql`
        EXPLAIN
        SELECT p.id
        FROM patients p
        WHERE p.id > 0
          AND p.org_id = 1
          AND p.registration_branch_id = 1
          AND p.registered_at >= '2026-01-01'::timestamptz
          AND p.registered_at <= '2026-01-31'::timestamptz
        ORDER BY p.id ASC
        LIMIT 50
      `)) as unknown as { rows: Array<{ "QUERY PLAN": string }> };
      expect(planMentionsIndex(plan.rows, ORG_BRANCH_REG_INDEX)).toBe(true);
    } finally {
      await exec(sql`RESET enable_seqscan`);
    }
  });

  it("EXPLAIN on the branch-scoped /v1/patients?dateField=created_at query uses the (org_id, registration_branch_id, created_at) index", async () => {
    await exec(sql`SET enable_seqscan = off`);
    try {
      const plan = (await exec(sql`
        EXPLAIN
        SELECT p.id
        FROM patients p
        WHERE p.id > 0
          AND p.org_id = 1
          AND p.registration_branch_id = 1
          AND p.created_at >= '2026-01-01'::timestamptz
          AND p.created_at <= '2026-01-31'::timestamptz
        ORDER BY p.id ASC
        LIMIT 50
      `)) as unknown as { rows: Array<{ "QUERY PLAN": string }> };
      expect(planMentionsIndex(plan.rows, ORG_BRANCH_CREATED_INDEX)).toBe(true);
    } finally {
      await exec(sql`RESET enable_seqscan`);
    }
  });
});
