import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  bootstrapVisitsPatientsIndexes,
  _resetBootstrapForTests,
} from "../services/public-api/visits-patients-indexes";

/**
 * Task #253 + Task #266: Speed up partner date-range queries with the
 * right indexes, and keep them multi-tenant friendly under load.
 *
 * Verifies:
 *  1. The bootstrap creates the btree indexes:
 *       patients   (org_id, created_at)         → patients_org_created_at_idx
 *       opd_visits (visit_date)                 → opd_visits_visit_date_idx
 *       opd_visits (branch_id, visit_date)      → opd_visits_branch_visit_date_idx
 *  2. EXPLAIN on representative `/v1/patients?from=&to=` and
 *     `/v1/visits?from=&to=` style queries chooses an index scan over
 *     the new indexes instead of a sequential scan.
 *  3. The branch-scoped `/v1/visits?from=&to=` shape (with the extra
 *     `v.branch_id = $1` predicate the route adds for branch-scoped
 *     keys) is served by the `(branch_id, visit_date)` composite index,
 *     which is the whole point of Task #266.
 *
 * Modelled on `bills-date-range-index.integration.test.ts`. The EXPLAIN
 * assertion can't be 100% planner-deterministic on a tiny test table
 * (Postgres may legitimately prefer a seq scan when the relation is
 * small/empty), so we disable seq scan for the duration of the EXPLAIN
 * and just check the chosen plan references our new index by name —
 * proving it is a valid candidate the planner considers.
 */

const PATIENTS_INDEX = "patients_org_created_at_idx";
const VISITS_INDEX = "opd_visits_visit_date_idx";
const VISITS_BRANCH_INDEX = "opd_visits_branch_visit_date_idx";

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
  await bootstrapVisitsPatientsIndexes();
});

describe("visits + patients date-range indexes (Task #253)", () => {
  it("creates a composite index on patients (org_id, created_at)", async () => {
    const rows = (await exec(sql`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'patients'
        AND indexname = ${PATIENTS_INDEX}
    `)) as unknown as { rows: Array<{ indexdef: string }> };
    expect(rows.rows.length).toBe(1);
    const def = rows.rows[0]!.indexdef.toLowerCase();
    expect(def).toContain("org_id");
    expect(def).toContain("created_at");
  });

  it("creates a btree index on opd_visits (visit_date)", async () => {
    const rows = (await exec(sql`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'opd_visits'
        AND indexname = ${VISITS_INDEX}
    `)) as unknown as { rows: Array<{ indexdef: string }> };
    expect(rows.rows.length).toBe(1);
    const def = rows.rows[0]!.indexdef.toLowerCase();
    expect(def).toContain("visit_date");
  });

  it("creates a composite btree index on opd_visits (branch_id, visit_date)", async () => {
    // Task #266: this is the multi-tenant-friendly index that lets the
    // planner do a tight range scan keyed on (this branch, this date
    // window) for branch-scoped partner keys before joining to patients.
    const rows = (await exec(sql`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'opd_visits'
        AND indexname = ${VISITS_BRANCH_INDEX}
    `)) as unknown as { rows: Array<{ indexdef: string }> };
    expect(rows.rows.length).toBe(1);
    const def = rows.rows[0]!.indexdef.toLowerCase();
    expect(def).toContain("branch_id");
    expect(def).toContain("visit_date");
    // branch_id must lead so the index is usable for `branch_id = $1`
    // equality probes — which is the whole point of the composite shape.
    // The indexdef name itself contains both column substrings (e.g.
    // `..._branch_visit_date_idx`) so we extract just the column list
    // between parens before checking order.
    const cols = def.slice(def.lastIndexOf("(") + 1, def.lastIndexOf(")"));
    const branchPos = cols.indexOf("branch_id");
    const datePos = cols.indexOf("visit_date");
    expect(branchPos).toBeGreaterThan(-1);
    expect(datePos).toBeGreaterThan(branchPos);
  });

  it("is idempotent — re-running bootstrap does not error", async () => {
    _resetBootstrapForTests();
    await expect(bootstrapVisitsPatientsIndexes()).resolves.toBeUndefined();
    // And calling it twice is a no-op (the latch short-circuits).
    await expect(bootstrapVisitsPatientsIndexes()).resolves.toBeUndefined();
  });

  it("EXPLAIN on the bounded /v1/patients query uses the new index", async () => {
    await exec(sql`SET enable_seqscan = off`);
    try {
      const plan = (await exec(sql`
        EXPLAIN
        SELECT p.id
        FROM patients p
        WHERE p.id > 0
          AND p.org_id = 1
          AND p.created_at >= '2026-01-01'::timestamptz
          AND p.created_at <= '2026-01-31'::timestamptz
        ORDER BY p.id ASC
        LIMIT 50
      `)) as unknown as { rows: Array<{ "QUERY PLAN": string }> };
      expect(planMentionsIndex(plan.rows, PATIENTS_INDEX)).toBe(true);
    } finally {
      await exec(sql`RESET enable_seqscan`);
    }
  });

  it("EXPLAIN on the bounded /v1/visits query uses the new index", async () => {
    // Mirrors the real `/v1/visits` route SQL shape: join to patients
    // for tenant scoping, cursor predicate on v.id, ORDER BY v.id ASC.
    await exec(sql`SET enable_seqscan = off`);
    try {
      const plan = (await exec(sql`
        EXPLAIN
        SELECT v.id
        FROM opd_visits v
        JOIN patients p ON p.id = v.patient_id
        WHERE v.id > 0
          AND p.org_id = 1
          AND v.visit_date >= '2026-01-01'::timestamptz
          AND v.visit_date <= '2026-01-31'::timestamptz
        ORDER BY v.id ASC
        LIMIT 50
      `)) as unknown as { rows: Array<{ "QUERY PLAN": string }> };
      expect(planMentionsIndex(plan.rows, VISITS_INDEX)).toBe(true);
    } finally {
      await exec(sql`RESET enable_seqscan`);
    }
  });

  it("backfills opd_visits.branch_id from patients.registration_branch_id when NULL", async () => {
    // Task #266: the route now adds an `AND v.branch_id = $1` predicate
    // for branch-scoped partner keys. Legacy rows where `v.branch_id`
    // was never populated would be silently dropped from partner
    // responses. The bootstrap's NULL-only backfill prevents that — it
    // copies the patient's registration branch onto the visit, but only
    // for rows that don't already have a value (so any other writer's
    // explicit branch assignment is preserved).
    const TAG = `__t266bf_${process.pid}_${Date.now().toString(36)}`;
    // Seed a fresh branch + doctor + patient + visit with NULL branch_id.
    const b = await exec(sql`
      INSERT INTO auth_branches (code, name, branch_type, is_active)
      VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true)
      RETURNING id
    `);
    const branchId = Number((b as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const dep = await exec(sql`INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id`);
    const departmentId = Number((dep as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const doc = await exec(sql`
      INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
      VALUES ('T', '266', 'gen', ${departmentId}, '0000000000', ${`${TAG}-lic`}, true) RETURNING id
    `);
    const doctorId = Number((doc as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const pat = await exec(sql`
      INSERT INTO patients
        (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
      VALUES
        (${`${TAG}-mrn`.slice(0, 20)}, 'T', '266', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
      RETURNING id
    `);
    const patientId = Number((pat as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    // Visit with branch_id intentionally NULL.
    const vis = await exec(sql`
      INSERT INTO opd_visits
        (patient_id, doctor_id, visit_status, status, visit_date, branch_id)
      VALUES
        (${patientId}, ${doctorId}, 'registered_paid', 'in_progress', '2026-01-15T10:00:00Z'::timestamptz, NULL)
      RETURNING id
    `);
    const visitId = Number((vis as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);

    try {
      // Pre-condition: branch_id is NULL.
      const before = await exec(sql`SELECT branch_id FROM opd_visits WHERE id = ${visitId}`);
      expect((before as unknown as { rows: Array<{ branch_id: number | null }> }).rows[0]!.branch_id).toBeNull();

      // Re-run bootstrap; backfill should populate the NULL.
      _resetBootstrapForTests();
      await bootstrapVisitsPatientsIndexes();

      const after = await exec(sql`SELECT branch_id FROM opd_visits WHERE id = ${visitId}`);
      expect(Number((after as unknown as { rows: Array<{ branch_id: number | null }> }).rows[0]!.branch_id)).toBe(branchId);
    } finally {
      await exec(sql`DELETE FROM opd_visits WHERE id = ${visitId}`);
      await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
      await exec(sql`DELETE FROM doctors WHERE id = ${doctorId}`);
      await exec(sql`DELETE FROM departments WHERE id = ${departmentId}`);
      await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
    }
  });

  it("backfill never overwrites an existing non-NULL branch_id (drift left intact)", async () => {
    // The backfill is intentionally NULL-only. If the visit already has
    // a branch_id that disagrees with the patient's registration branch
    // (data drift, or a row written by some other branch-aware writer),
    // we leave it alone — silently rewriting could break consumers that
    // depend on the existing value, and which side is "right" is a
    // data-quality decision outside this bootstrap's scope.
    // Tight on width — auth_branches.code is 20 chars, so put the
    // disambiguator first and keep the per-test suffix short.
    const TAG = `t266d_${Date.now().toString(36)}`;
    const b1 = await exec(sql`
      INSERT INTO auth_branches (code, name, branch_type, is_active)
      VALUES (${`a${TAG}`.slice(0, 20)}, ${`${TAG} br1`}, 'branch', true) RETURNING id
    `);
    const branchA = Number((b1 as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const b2 = await exec(sql`
      INSERT INTO auth_branches (code, name, branch_type, is_active)
      VALUES (${`b${TAG}`.slice(0, 20)}, ${`${TAG} br2`}, 'branch', true) RETURNING id
    `);
    const branchB = Number((b2 as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const dep = await exec(sql`INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id`);
    const departmentId = Number((dep as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const doc = await exec(sql`
      INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
      VALUES ('T', '266d', 'gen', ${departmentId}, '0000000000', ${`${TAG}-lic`}, true) RETURNING id
    `);
    const doctorId = Number((doc as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    // Patient registered at branchA, visit explicitly stamped branchB.
    const pat = await exec(sql`
      INSERT INTO patients
        (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
      VALUES
        (${`${TAG}-mrn`.slice(0, 20)}, 'T', '266d', '1990-01-01', 'M', '0000000000', 'active', ${branchA})
      RETURNING id
    `);
    const patientId = Number((pat as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const vis = await exec(sql`
      INSERT INTO opd_visits
        (patient_id, doctor_id, visit_status, status, visit_date, branch_id)
      VALUES
        (${patientId}, ${doctorId}, 'registered_paid', 'in_progress', '2026-01-15T10:00:00Z'::timestamptz, ${branchB})
      RETURNING id
    `);
    const visitId = Number((vis as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);

    try {
      _resetBootstrapForTests();
      await bootstrapVisitsPatientsIndexes();
      const after = await exec(sql`SELECT branch_id FROM opd_visits WHERE id = ${visitId}`);
      expect(Number((after as unknown as { rows: Array<{ branch_id: number | null }> }).rows[0]!.branch_id)).toBe(branchB);
    } finally {
      await exec(sql`DELETE FROM opd_visits WHERE id = ${visitId}`);
      await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
      await exec(sql`DELETE FROM doctors WHERE id = ${doctorId}`);
      await exec(sql`DELETE FROM departments WHERE id = ${departmentId}`);
      await exec(sql`DELETE FROM auth_branches WHERE id IN (${branchA}, ${branchB})`);
    }
  });

  it("EXPLAIN on the branch-scoped /v1/visits query uses the (branch_id, visit_date) index", async () => {
    // Task #266: the route adds an extra `v.branch_id = $1` predicate
    // for branch-scoped partner keys precisely so the planner can pick
    // the composite `opd_visits (branch_id, visit_date)` index instead
    // of scanning every visit in the date window across every tenant.
    // This test mirrors the SQL the route now emits and asserts the
    // planner picks the new composite index by name.
    await exec(sql`SET enable_seqscan = off`);
    try {
      const plan = (await exec(sql`
        EXPLAIN
        SELECT v.id
        FROM opd_visits v
        JOIN patients p ON p.id = v.patient_id
        WHERE v.id > 0
          AND v.branch_id = 1
          AND p.org_id = 1
          AND p.registration_branch_id = 1
          AND v.visit_date >= '2026-01-01'::timestamptz
          AND v.visit_date <= '2026-01-31'::timestamptz
        ORDER BY v.id ASC
        LIMIT 50
      `)) as unknown as { rows: Array<{ "QUERY PLAN": string }> };
      expect(planMentionsIndex(plan.rows, VISITS_BRANCH_INDEX)).toBe(true);
    } finally {
      await exec(sql`RESET enable_seqscan`);
    }
  });

  it("EXPLAIN on the branch-scoped /v1/patients query still uses an index", async () => {
    // Branch-scoped partner keys add a `registration_branch_id` predicate
    // on top of org_id; verify the planner still reaches for one of our
    // composite indexes instead of falling back to a seq scan. Either
    // the org-scoped `patients_org_created_at_idx` (this file's index)
    // or the more-specific `patients_org_branch_created_at_idx` added by
    // Task #914 is acceptable — the planner is free to pick either as
    // both are valid candidates for this predicate shape, and what we
    // care about is "no seq scan".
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
      expect(
        planMentionsIndex(plan.rows, PATIENTS_INDEX) ||
          planMentionsIndex(plan.rows, "patients_org_branch_created_at_idx"),
      ).toBe(true);
    } finally {
      await exec(sql`RESET enable_seqscan`);
    }
  });
});
