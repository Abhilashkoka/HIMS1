/**
 * Physiotherapy outcomes report — branch-isolation regression test
 * (Task #1114).
 *
 * The /api/physio/reports/outcomes endpoint exposes two aggregations
 * (per-score totals AND per-bucket trend points). Both join
 * physio_outcome_scores → physio_care_episodes on episode_id and
 * apply the caller's branch scope through `e.branch_id`. There were
 * previously no integration tests for the physio reports router, so
 * a future tweak to the SQL or `branch-scope` helper could silently
 * leak another branch's measurements into the trend chart.
 *
 * What this test pins down:
 *   • Scores live in two branches (A = caller's branch, B = other).
 *     A branch-scoped physiotherapist sees ONLY branch A counts in
 *     `byScore` and ONLY branch A buckets in `byBucket`.
 *   • An org_admin sees both branches' rows merged (sample counts
 *     equal A + B), proving the branch filter is the only thing
 *     scoping the result — and not, say, a stray `org_id` mismatch.
 *   • The response surfaces the new `bucket` field, and the bucket
 *     grain auto-selects (`week` for ≈30-day default span, `day`
 *     for a 7-day span) so the trend chart stays legible without a
 *     UI control.
 *
 * Auth: real auth_users + auth_sessions rows are inserted so the
 * RBAC engine's `getUserBranchScope()` returns the intended scope
 * (the engine falls back to `auth_users.branch_id` when the user
 * has no role assignments). The setup file mocks `hasPermission`
 * to always allow, so we don't need to seed `physio_reports`
 * permissions to drive the route.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1114_${process.pid}`;

// Namespaced into the 1_114_xxx range so cleanup is precise and we
// don't collide with sibling physio test fixtures.
const ORG_ID = 1_114_001;
const BRANCH_A = 1_114_991;
const BRANCH_B = 1_114_992;
const DEPT_ID = 1_114_501;
const DOCTOR_ID = 1_114_701;
const PATIENT_A = 1_114_801;
const PATIENT_B = 1_114_802;
const USER_BRANCH_A = 1_114_601;
const USER_ORG_ADMIN = 1_114_602;

let app: any;
let request: any;
let branchAToken = "";
let orgAdminToken = "";
let branchASessionId = 0;
let orgAdminSessionId = 0;
let episodeAId = 0;
let episodeBId = 0;

async function insertBranch(id: number, code: string, name: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO auth_branches (id, code, name, branch_type, is_active)
    VALUES (${id}, ${code}, ${name}, 'branch', true)
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function insertUser(
  id: number, username: string, role: string, branchId: number | null,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO auth_users (id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${id}, ${username}, 'x', ${username}, ${role}, ${branchId}, true)
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function insertSession(userId: number, branchId: number | null): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, NOW(), NOW() + INTERVAL '1 hour', true)
    RETURNING id
  `);
  return Number((r as any).rows[0].id);
}

async function insertEpisode(branchId: number, patientId: number): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${branchId}, ${patientId}, 'outpatient', 'active', CURRENT_DATE, ${DOCTOR_ID})
    RETURNING id
  `);
  return Number((r as any).rows[0].id);
}

async function insertOutcomeScore(
  episodeId: number,
  patientId: number,
  scoreName: string,
  rawScore: number,
  daysAgo: number,
  opts: { mcid?: boolean; change?: number } = {},
): Promise<void> {
  const measuredAt = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
  await db.execute(sql`
    INSERT INTO physio_outcome_scores
      (org_id, episode_id, patient_id, physio_id, score_date, measurement_point,
       score_name, raw_score, max_score, change_from_baseline, mcid_achieved)
    VALUES
      (${ORG_ID}, ${episodeId}, ${patientId}, ${DOCTOR_ID}, ${measuredAt}, 'interim',
       ${scoreName}, ${rawScore}, 10, ${opts.change ?? null}, ${opts.mcid ?? null})
  `);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  await ensurePhysioTables();

  // Fixtures: two branches, two patients (one per branch), one shared
  // doctor, two active care episodes (one per branch).
  await insertBranch(BRANCH_A, `PHY-BR-A-${TAG}`, `Physio Branch A ${TAG}`);
  await insertBranch(BRANCH_B, `PHY-BR-B-${TAG}`, `Physio Branch B ${TAG}`);

  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Test Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Phys', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001114',
            ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_A}, ${`PHY-A-MRN-${TAG}`}, 'PatA', 'Test', '1990-01-01',
            'other', '+19999991141', ${`patA-${TAG}@test.local`}, 'active', ${BRANCH_A})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_B}, ${`PHY-B-MRN-${TAG}`}, 'PatB', 'Test', '1990-01-01',
            'other', '+19999991142', ${`patB-${TAG}@test.local`}, 'active', ${BRANCH_B})
    ON CONFLICT (id) DO NOTHING;
  `);

  episodeAId = await insertEpisode(BRANCH_A, PATIENT_A);
  episodeBId = await insertEpisode(BRANCH_B, PATIENT_B);

  // Seed outcome rows in both branches across the last ~28 days so
  // there's at least one row in 3 distinct weekly buckets for the
  // bucketing assertion. Branch A: 3 NPRS rows (one MCID-achieved)
  // + 1 ODI row. Branch B: 4 NPRS rows + 1 ODI row, all of which
  // must be EXCLUDED from the branch-A view.
  await insertOutcomeScore(episodeAId, PATIENT_A, "NPRS", 7, 25);
  await insertOutcomeScore(episodeAId, PATIENT_A, "NPRS", 5, 12, { mcid: true, change: -2 });
  await insertOutcomeScore(episodeAId, PATIENT_A, "NPRS", 4, 2);
  await insertOutcomeScore(episodeAId, PATIENT_A, "ODI", 30, 5);

  await insertOutcomeScore(episodeBId, PATIENT_B, "NPRS", 8, 22);
  await insertOutcomeScore(episodeBId, PATIENT_B, "NPRS", 6, 15, { mcid: true });
  await insertOutcomeScore(episodeBId, PATIENT_B, "NPRS", 6, 8);
  await insertOutcomeScore(episodeBId, PATIENT_B, "NPRS", 5, 1);
  await insertOutcomeScore(episodeBId, PATIENT_B, "ODI", 25, 4);

  // Auth users + sessions. The branch-A user gets `physiotherapist`
  // (a non-admin role) so getUserBranchScope falls back to
  // `auth_users.branch_id`. The org-admin user gets the all-branches
  // shortcut directly in resolveRequestBranchScope.
  await insertUser(USER_BRANCH_A, `phy-a-${TAG}`, "physiotherapist", BRANCH_A);
  await insertUser(USER_ORG_ADMIN, `phy-org-${TAG}`, "org_admin", null);
  branchASessionId = await insertSession(USER_BRANCH_A, BRANCH_A);
  orgAdminSessionId = await insertSession(USER_ORG_ADMIN, null);

  branchAToken = jwt.sign(
    {
      userId: USER_BRANCH_A,
      username: `phy-a-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_A,
      orgId: ORG_ID,
      sessionId: branchASessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
  orgAdminToken = jwt.sign(
    {
      userId: USER_ORG_ADMIN,
      username: `phy-org-${TAG}`,
      role: "org_admin",
      branchId: null,
      orgId: ORG_ID,
      sessionId: orgAdminSessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterAll(async () => {
  await db
    .execute(sql`DELETE FROM physio_outcome_scores WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_sessions WHERE id IN (${branchASessionId}, ${orgAdminSessionId});`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_users WHERE id IN (${USER_BRANCH_A}, ${USER_ORG_ADMIN});`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM patients WHERE id IN (${PATIENT_A}, ${PATIENT_B});`)
    .catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_branches WHERE id IN (${BRANCH_A}, ${BRANCH_B});`)
    .catch(() => {});
});

describe("Task #1114 — /physio/reports/outcomes branch isolation", () => {
  it("branch-scoped physiotherapist sees only their own branch in byScore and byBucket", async () => {
    const res = await request()
      .get("/api/physio/reports/outcomes")
      .set("Authorization", `Bearer ${branchAToken}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // The new bucket field is exposed and auto-selects to weekly for
    // the default ~30-day window (>14d, ≤120d).
    expect(res.body.bucket).toBe("week");
    expect(Array.isArray(res.body.byScore)).toBe(true);
    expect(Array.isArray(res.body.byBucket)).toBe(true);

    // byScore: branch A has 3 NPRS rows + 1 ODI row. None of branch
    // B's 5 rows must show up — even though they share org_id, they
    // belong to a branch the caller is not allowed to see.
    const byScore = res.body.byScore as Array<{
      scoreName: string;
      samples: number;
      mcidAchievementRate: number;
    }>;
    const nprs = byScore.find((r) => r.scoreName === "NPRS");
    const odi = byScore.find((r) => r.scoreName === "ODI");
    expect(nprs).toBeDefined();
    expect(nprs!.samples).toBe(3);
    // 1 of 3 NPRS rows had mcid_achieved=true → 33.3% rate. If
    // branch B's NPRS rows leaked, samples would be 7 and the rate
    // would round differently.
    expect(nprs!.mcidAchievementRate).toBeCloseTo(33.3, 1);
    expect(odi).toBeDefined();
    expect(odi!.samples).toBe(1);

    // byBucket: every row must trace back to branch A's NPRS or ODI
    // counts. Sum the per-bucket sample counts per score and check
    // they match what we seeded — this is the cleanest way to catch
    // a SQL change that leaks branch B's bucket points into the
    // trend chart.
    const byBucket = res.body.byBucket as Array<{
      bucket: string;
      scoreName: string;
      samples: number;
    }>;
    const bucketTotals = byBucket.reduce<Record<string, number>>((acc, row) => {
      acc[row.scoreName] = (acc[row.scoreName] ?? 0) + row.samples;
      return acc;
    }, {});
    expect(bucketTotals.NPRS).toBe(3);
    expect(bucketTotals.ODI).toBe(1);
    // No score name beyond what branch A actually has should appear.
    expect(Object.keys(bucketTotals).sort()).toEqual(["NPRS", "ODI"].sort());

    // Bucket strings are ISO yyyy-mm-dd, so weekly grain → distinct
    // ISO Mondays. Branch A has rows in three different weeks
    // (≈25d, ≈12d, ≈2d ago) → 3 distinct NPRS buckets.
    const nprsBuckets = new Set(
      byBucket.filter((r) => r.scoreName === "NPRS").map((r) => r.bucket),
    );
    expect(nprsBuckets.size).toBe(3);
  });

  it("org_admin sees both branches merged in byScore and byBucket", async () => {
    const res = await request()
      .get("/api/physio/reports/outcomes")
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const byScore = res.body.byScore as Array<{ scoreName: string; samples: number }>;
    const nprs = byScore.find((r) => r.scoreName === "NPRS");
    const odi = byScore.find((r) => r.scoreName === "ODI");
    // Branch A (3) + Branch B (4) = 7 NPRS rows, A (1) + B (1) = 2 ODI.
    expect(nprs?.samples).toBe(7);
    expect(odi?.samples).toBe(2);

    const byBucket = res.body.byBucket as Array<{ scoreName: string; samples: number }>;
    const bucketTotals = byBucket.reduce<Record<string, number>>((acc, row) => {
      acc[row.scoreName] = (acc[row.scoreName] ?? 0) + row.samples;
      return acc;
    }, {});
    expect(bucketTotals.NPRS).toBe(7);
    expect(bucketTotals.ODI).toBe(2);
  });

  it("auto-selects daily bucket grain for a short (≤14-day) window", async () => {
    const to = new Date();
    const from = new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
    const res = await request()
      .get("/api/physio/reports/outcomes")
      .query({ from: from.toISOString(), to: to.toISOString() })
      .set("Authorization", `Bearer ${branchAToken}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.bucket).toBe("day");

    // Branch isolation must hold for the daily grain too. Branch A
    // has 2 NPRS rows (12d ago is OUTSIDE the 7d window, so only
    // 2d-ago counts) and 1 ODI row (5d ago) inside this window.
    const byBucket = res.body.byBucket as Array<{ scoreName: string; samples: number }>;
    const bucketTotals = byBucket.reduce<Record<string, number>>((acc, row) => {
      acc[row.scoreName] = (acc[row.scoreName] ?? 0) + row.samples;
      return acc;
    }, {});
    expect(bucketTotals.NPRS).toBe(1);
    expect(bucketTotals.ODI).toBe(1);
  });
});
