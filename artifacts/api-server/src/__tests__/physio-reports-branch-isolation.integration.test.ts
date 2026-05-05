/**
 * Physiotherapy reports — branch-isolation regression tests for the
 * remaining /api/physio/reports/* endpoints (Task #1137).
 *
 * Task #1114 covered /reports/outcomes. The same router exposes
 * several other aggregations (summary, attendance, ipd-rehab,
 * hep-compliance, physio-performance, ai-weekly) that filter on
 * `physio_session_notes.branch_id`, `physio_referrals.branch_id`,
 * or join through `physio_care_episodes.branch_id`. A future tweak
 * to the shared `branch-scope` helper or to one of those SQL
 * queries could silently leak another branch's rows into a
 * non-admin physiotherapist's dashboard with no test catching it.
 *
 * What each test pins down:
 *   • A branch-scoped physiotherapist sees ONLY branch A's counts.
 *   • An org_admin sees the merged A + B counts, proving the branch
 *     filter — and not, say, an `org_id` mismatch — is the only
 *     thing scoping the result.
 *
 * Auth follows task-1114's pattern: real `auth_users` + `auth_sessions`
 * rows so the RBAC engine's `getUserBranchScope()` falls back to
 * `auth_users.branch_id` for the non-admin user. The test setup file
 * already mocks `hasPermission` to always allow, so we don't need to
 * seed the physio_reports permission to drive the route.
 *
 * Note on `physio_discharge_summaries`: the /reports/summary
 * aggregation joins this table for the discharges KPI, but the
 * shared bootstrap creates `physio_discharge_assessments` instead.
 * To keep this test focused on branch isolation (not on the
 * unrelated naming bug) we materialise a minimal compatible table
 * via CREATE TABLE IF NOT EXISTS in the fixture. Without it the
 * /summary endpoint would 500 on the missing relation and we
 * couldn't observe what the branch filter is actually doing.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1137_${process.pid}`;

// Namespaced into the 1_137_xxx range so cleanup is precise and we
// don't collide with sibling physio test fixtures (1_012, 1_114, …).
const ORG_ID = 1_137_001;
const BRANCH_A = 1_137_991;
const BRANCH_B = 1_137_992;
const DEPT_ID = 1_137_501;
const DOCTOR_A = 1_137_701;
const DOCTOR_B = 1_137_702;
const PATIENT_A = 1_137_801;
const PATIENT_B = 1_137_802;
const USER_BRANCH_A = 1_137_601;
const USER_ORG_ADMIN = 1_137_602;

let app: any;
let request: any;
let branchAToken = "";
let orgAdminToken = "";
let branchASessionId = 0;
let orgAdminSessionId = 0;
let episodeA1 = 0;
let episodeA2 = 0;
let episodeB1 = 0;
let episodeB2 = 0;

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

async function insertEpisode(
  branchId: number, patientId: number, type: "outpatient" | "inpatient",
  primaryPhysioId: number,
): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${branchId}, ${patientId}, ${type}, 'active', CURRENT_DATE, ${primaryPhysioId})
    RETURNING id
  `);
  return Number((r as any).rows[0].id);
}

async function insertReferral(
  branchId: number, patientId: number, status: string, diagnosis: string,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO physio_referrals
      (org_id, branch_id, patient_id, referral_source, urgency, referral_status, diagnosis)
    VALUES
      (${ORG_ID}, ${branchId}, ${patientId}, 'opd', 'routine', ${status}, ${diagnosis})
  `);
}

async function insertSession_Note(
  branchId: number, episodeId: number, patientId: number, physioId: number,
  daysAgo: number, attendance: string,
  opts: {
    hep?: string | null;
    pain?: number | null;
    adverse?: boolean;
  } = {},
): Promise<void> {
  // Compute the date in JS so we don't fight Postgres parameter typing
  // around `CURRENT_DATE - $n::int` (drizzle binds the integer as a
  // numeric param and the implicit cast collapses to integer–integer).
  const d = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  await db.execute(sql`
    INSERT INTO physio_session_notes
      (org_id, branch_id, episode_id, patient_id, physio_id,
       session_date, attendance_status, hep_compliance, pain_score, adverse_reaction)
    VALUES
      (${ORG_ID}, ${branchId}, ${episodeId}, ${patientId}, ${physioId},
       ${d}::date, ${attendance}, ${opts.hep ?? null},
       ${opts.pain ?? null}, ${opts.adverse ?? false})
  `);
}

async function insertDischargeSummary(
  episodeId: number, daysAgo: number,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO physio_discharge_summaries (org_id, episode_id, signed_at)
    VALUES (${ORG_ID}, ${episodeId}, NOW() - (${daysAgo} || ' days')::interval)
  `);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  await ensurePhysioTables();

  // Materialise the legacy `physio_discharge_summaries` table the
  // /summary route still references (see header comment). Idempotent.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_discharge_summaries (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL,
      episode_id INTEGER NOT NULL,
      signed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await insertBranch(BRANCH_A, `PHY-BR-A-${TAG}`, `Physio Branch A ${TAG}`);
  await insertBranch(BRANCH_B, `PHY-BR-B-${TAG}`, `Physio Branch B ${TAG}`);

  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Test Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  // Two physios — one per branch — so /physio-performance returns
  // a single row for the branch-A caller and two rows for org_admin.
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_A}, 'PhysA', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001137',
            ${`PHY-LIC-A-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_B}, 'PhysB', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001138',
            ${`PHY-LIC-B-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_A}, ${`PHY-A-MRN-${TAG}`}, 'PatA', 'Test', '1990-01-01',
            'other', '+19999991137', ${`patA-${TAG}@test.local`}, 'active', ${BRANCH_A})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_B}, ${`PHY-B-MRN-${TAG}`}, 'PatB', 'Test', '1990-01-01',
            'other', '+19999991138', ${`patB-${TAG}@test.local`}, 'active', ${BRANCH_B})
    ON CONFLICT (id) DO NOTHING;
  `);

  // Two episodes per branch (one outpatient + one inpatient) so
  // /ipd-rehab's `GROUP BY episode_type` has multiple buckets and
  // would visibly leak if branch B's rows weren't filtered out.
  episodeA1 = await insertEpisode(BRANCH_A, PATIENT_A, "outpatient", DOCTOR_A);
  episodeA2 = await insertEpisode(BRANCH_A, PATIENT_A, "inpatient",  DOCTOR_A);
  episodeB1 = await insertEpisode(BRANCH_B, PATIENT_B, "outpatient", DOCTOR_B);
  episodeB2 = await insertEpisode(BRANCH_B, PATIENT_B, "inpatient",  DOCTOR_B);

  // Referrals — A gets fewer rows than B with a distinct diagnosis so
  // /ai-weekly's "top diagnosis" flips between branch-A view (Knee A)
  // and org-admin view (Back B). All created_at default to NOW(), so
  // they're inside both the 7-day (ai-weekly) and 30-day (summary)
  // windows.
  await insertReferral(BRANCH_A, PATIENT_A, "pending",  "Knee A");
  await insertReferral(BRANCH_A, PATIENT_A, "pending",  "Knee A");
  await insertReferral(BRANCH_A, PATIENT_A, "accepted", "Knee A");

  await insertReferral(BRANCH_B, PATIENT_B, "pending",  "Back B");
  await insertReferral(BRANCH_B, PATIENT_B, "pending",  "Back B");
  await insertReferral(BRANCH_B, PATIENT_B, "pending",  "Back B");
  await insertReferral(BRANCH_B, PATIENT_B, "accepted", "Back B");
  await insertReferral(BRANCH_B, PATIENT_B, "accepted", "Back B");

  // Sessions — branch A on day-2, branch B on day-1 so /attendance's
  // `GROUP BY session_date` produces distinct dates a branch-scoped
  // caller would never share with the other branch. Distinct hep and
  // pain values let /hep-compliance and /physio-performance both
  // verify isolation in the same fixture set.
  // Branch A: 4 sessions total — 3 attended, 1 no_show; hep done×2 + partial×1; 1 alert
  await insertSession_Note(BRANCH_A, episodeA1, PATIENT_A, DOCTOR_A, 2, "present", { hep: "done",    pain: 4 });
  await insertSession_Note(BRANCH_A, episodeA1, PATIENT_A, DOCTOR_A, 2, "present", { hep: "done",    pain: 3 });
  await insertSession_Note(BRANCH_A, episodeA1, PATIENT_A, DOCTOR_A, 2, "no_show", { hep: null,      pain: null });
  await insertSession_Note(BRANCH_A, episodeA2, PATIENT_A, DOCTOR_A, 2, "present", { hep: "partial", pain: 6, adverse: true });

  // Branch B: 7 sessions total — 5 attended, 2 no_show; hep done×4; 1 alert
  await insertSession_Note(BRANCH_B, episodeB1, PATIENT_B, DOCTOR_B, 1, "present", { hep: "done", pain: 5 });
  await insertSession_Note(BRANCH_B, episodeB1, PATIENT_B, DOCTOR_B, 1, "present", { hep: "done", pain: 5 });
  await insertSession_Note(BRANCH_B, episodeB1, PATIENT_B, DOCTOR_B, 1, "present", { hep: "done", pain: 4 });
  await insertSession_Note(BRANCH_B, episodeB1, PATIENT_B, DOCTOR_B, 1, "present", { hep: "done", pain: 6 });
  await insertSession_Note(BRANCH_B, episodeB1, PATIENT_B, DOCTOR_B, 1, "no_show", { hep: null,   pain: null });
  await insertSession_Note(BRANCH_B, episodeB1, PATIENT_B, DOCTOR_B, 1, "no_show", { hep: null,   pain: null });
  await insertSession_Note(BRANCH_B, episodeB2, PATIENT_B, DOCTOR_B, 1, "present", { hep: null,   pain: 7, adverse: true });

  // Discharges — 1 in branch A, 2 in branch B. The route's discharge
  // subquery joins through episodes for branch scope, so leakage here
  // would be the most subtle of the bunch.
  await insertDischargeSummary(episodeA1, 1);
  await insertDischargeSummary(episodeB1, 1);
  await insertDischargeSummary(episodeB2, 1);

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
    .execute(sql`DELETE FROM physio_discharge_summaries WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM physio_session_notes WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM physio_referrals WHERE org_id = ${ORG_ID};`)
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
  await db
    .execute(sql`DELETE FROM doctors WHERE id IN (${DOCTOR_A}, ${DOCTOR_B});`)
    .catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_branches WHERE id IN (${BRANCH_A}, ${BRANCH_B});`)
    .catch(() => {});
});

describe("Task #1137 — /physio/reports/* branch isolation", () => {
  // ── /summary ────────────────────────────────────────────────────
  describe("GET /physio/reports/summary", () => {
    it("branch-scoped physiotherapist sees only their own branch's KPIs", async () => {
      const res = await request()
        .get("/api/physio/reports/summary")
        .set("Authorization", `Bearer ${branchAToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);

      // Referrals: A has 2 pending + 1 accepted = 3 total. None of
      // B's 5 rows should show up — the same diagnosis is used
      // intentionally distinct so leakage is impossible to mistake
      // for an org_id collision.
      expect(res.body.referrals.pending).toBe(2);
      expect(res.body.referrals.accepted).toBe(1);
      expect(res.body.referrals.newInPeriod).toBe(3);

      // Episodes: branch A has 2 active episodes (outpatient +
      // inpatient). Branch B's 2 episodes must NOT appear.
      expect(res.body.episodes.active).toBe(2);
      expect(res.body.episodes.startedInPeriod).toBe(2);

      // Sessions: 4 total in branch A (3 attended, 1 no_show) →
      // 75% attendance, 25% no-show.
      expect(res.body.sessions.total).toBe(4);
      expect(res.body.sessions.attended).toBe(3);
      expect(res.body.sessions.noShows).toBe(1);
      expect(res.body.sessions.attendanceRate).toBe(75);
      expect(res.body.sessions.noShowRate).toBe(25);

      // Discharges: 1 in branch A, joined through episode.branch_id.
      expect(res.body.discharges.total).toBe(1);

      // Safety: the lone branch-A adverse_reaction row must be
      // counted, branch B's separate alert row must not.
      expect(res.body.safety.openAlerts).toBe(1);
    });

    it("org_admin sees both branches merged in summary KPIs", async () => {
      const res = await request()
        .get("/api/physio/reports/summary")
        .set("Authorization", `Bearer ${orgAdminToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // 2+3 pending, 1+2 accepted across both branches.
      expect(res.body.referrals.pending).toBe(5);
      expect(res.body.referrals.accepted).toBe(3);
      expect(res.body.referrals.newInPeriod).toBe(8);
      expect(res.body.episodes.active).toBe(4);
      expect(res.body.sessions.total).toBe(11);
      expect(res.body.sessions.attended).toBe(8);
      expect(res.body.sessions.noShows).toBe(3);
      // 1 + 2 discharges from both branches.
      expect(res.body.discharges.total).toBe(3);
      // 1 alert per branch.
      expect(res.body.safety.openAlerts).toBe(2);
    });
  });

  // ── /attendance ─────────────────────────────────────────────────
  describe("GET /physio/reports/attendance", () => {
    it("branch-scoped physiotherapist sees only their own branch's day buckets", async () => {
      const res = await request()
        .get("/api/physio/reports/attendance")
        .set("Authorization", `Bearer ${branchAToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const byDay = res.body.byDay as Array<{
        date: string; attended: number; noShows: number;
      }>;
      // Branch A sessions all live on day-2; branch B's day-1
      // bucket would also appear if scoping were broken.
      expect(byDay.length).toBe(1);
      const totals = byDay.reduce(
        (acc, r) => ({ a: acc.a + r.attended, n: acc.n + r.noShows }),
        { a: 0, n: 0 },
      );
      expect(totals).toEqual({ a: 3, n: 1 });
    });

    it("org_admin sees both branches' day buckets", async () => {
      const res = await request()
        .get("/api/physio/reports/attendance")
        .set("Authorization", `Bearer ${orgAdminToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const byDay = res.body.byDay as Array<{ attended: number; noShows: number }>;
      expect(byDay.length).toBe(2);
      const totals = byDay.reduce(
        (acc, r) => ({ a: acc.a + r.attended, n: acc.n + r.noShows }),
        { a: 0, n: 0 },
      );
      expect(totals).toEqual({ a: 8, n: 3 });
    });
  });

  // ── /ipd-rehab ──────────────────────────────────────────────────
  describe("GET /physio/reports/ipd-rehab", () => {
    it("branch-scoped physiotherapist sees only their own branch's episode types", async () => {
      const res = await request()
        .get("/api/physio/reports/ipd-rehab")
        .set("Authorization", `Bearer ${branchAToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const byType = res.body.byType as Array<{
        episodeType: string; episodes: number;
      }>;
      const out = byType.find((r) => r.episodeType === "outpatient");
      const ipd = byType.find((r) => r.episodeType === "inpatient");
      // 1 outpatient + 1 inpatient seeded in branch A. If branch
      // B leaked through, both buckets would jump to 2.
      expect(out?.episodes).toBe(1);
      expect(ipd?.episodes).toBe(1);
    });

    it("org_admin sees both branches' episodes summed per type", async () => {
      const res = await request()
        .get("/api/physio/reports/ipd-rehab")
        .set("Authorization", `Bearer ${orgAdminToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const byType = res.body.byType as Array<{
        episodeType: string; episodes: number;
      }>;
      expect(byType.find((r) => r.episodeType === "outpatient")?.episodes).toBe(2);
      expect(byType.find((r) => r.episodeType === "inpatient")?.episodes).toBe(2);
    });
  });

  // ── /hep-compliance ─────────────────────────────────────────────
  describe("GET /physio/reports/hep-compliance", () => {
    it("branch-scoped physiotherapist sees only their own branch's compliance buckets", async () => {
      const res = await request()
        .get("/api/physio/reports/hep-compliance")
        .set("Authorization", `Bearer ${branchAToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const distribution = res.body.distribution as Array<{
        compliance: string; sessions: number;
      }>;
      const done = distribution.find((d) => d.compliance === "done");
      const partial = distribution.find((d) => d.compliance === "partial");
      // Branch A: hep=done × 2, hep=partial × 1. Branch B's 4
      // done rows would collapse this into done=6 if leaked.
      expect(done?.sessions).toBe(2);
      expect(partial?.sessions).toBe(1);
      // (2 done + 1 partial × 0.5) / 3 total → ≈83.3%
      expect(res.body.complianceRate).toBeCloseTo(83.3, 1);
    });

    it("org_admin sees both branches' compliance buckets merged", async () => {
      const res = await request()
        .get("/api/physio/reports/hep-compliance")
        .set("Authorization", `Bearer ${orgAdminToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const distribution = res.body.distribution as Array<{
        compliance: string; sessions: number;
      }>;
      // hep_compliance IS NULL rows are excluded by the query, so
      // only A(2)+B(4)=6 done and A(1)+B(0)=1 partial.
      expect(distribution.find((d) => d.compliance === "done")?.sessions).toBe(6);
      expect(distribution.find((d) => d.compliance === "partial")?.sessions).toBe(1);
    });
  });

  // ── /physio-performance ─────────────────────────────────────────
  describe("GET /physio/reports/physio-performance", () => {
    it("branch-scoped physiotherapist sees only their own branch's physios", async () => {
      const res = await request()
        .get("/api/physio/reports/physio-performance")
        .set("Authorization", `Bearer ${branchAToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const byPhysio = res.body.byPhysio as Array<{
        physioId: number; sessionsTotal: number; sessionsAttended: number;
      }>;
      // Only DOCTOR_A's row should appear; DOCTOR_B's row would
      // sneak in if the branch filter on session_notes were lost.
      const ids = byPhysio.map((r) => r.physioId);
      expect(ids).toContain(DOCTOR_A);
      expect(ids).not.toContain(DOCTOR_B);
      const a = byPhysio.find((r) => r.physioId === DOCTOR_A)!;
      expect(a.sessionsTotal).toBe(4);
      expect(a.sessionsAttended).toBe(3);
    });

    it("org_admin sees both physios with their own per-branch counts", async () => {
      const res = await request()
        .get("/api/physio/reports/physio-performance")
        .set("Authorization", `Bearer ${orgAdminToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const byPhysio = res.body.byPhysio as Array<{
        physioId: number; sessionsTotal: number; sessionsAttended: number;
      }>;
      const ids = byPhysio.map((r) => r.physioId);
      expect(ids).toContain(DOCTOR_A);
      expect(ids).toContain(DOCTOR_B);
      expect(byPhysio.find((r) => r.physioId === DOCTOR_A)!.sessionsTotal).toBe(4);
      expect(byPhysio.find((r) => r.physioId === DOCTOR_B)!.sessionsTotal).toBe(7);
    });
  });

  // ── /ai-weekly ──────────────────────────────────────────────────
  describe("GET /physio/reports/ai-weekly", () => {
    it("branch-scoped physiotherapist sees only their own branch's metrics + top diagnosis", async () => {
      const res = await request()
        .get("/api/physio/reports/ai-weekly")
        .set("Authorization", `Bearer ${branchAToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // Branch A within the 7-day default window: 4 sessions, 3
      // attended → 75% attendance, 3/4 hep "done"|"partial" → 75%.
      expect(res.body.metrics.totalSessions).toBe(4);
      expect(res.body.metrics.attendanceRate).toBe(75);
      expect(res.body.metrics.hepComplianceRate).toBe(75);
      // Branch B's 5 "Back B" referrals would otherwise dominate
      // the LIMIT 1 top-diagnosis selection.
      expect(res.body.metrics.topDiagnosis).toBe("Knee A");
    });

    it("org_admin sees merged metrics and the org-wide top diagnosis", async () => {
      const res = await request()
        .get("/api/physio/reports/ai-weekly")
        .set("Authorization", `Bearer ${orgAdminToken}`);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // 11 sessions total, 8 attended → 8/11 ≈ 72.7%.
      expect(res.body.metrics.totalSessions).toBe(11);
      expect(res.body.metrics.attendanceRate).toBeCloseTo(72.7, 1);
      // hep done|partial counted for both branches: A(2 done + 1
      // partial) + B(4 done) = 7 / 11 ≈ 63.6%.
      expect(res.body.metrics.hepComplianceRate).toBeCloseTo(63.6, 1);
      // Branch B has more "Back B" referrals than A has "Knee A".
      expect(res.body.metrics.topDiagnosis).toBe("Back B");
    });
  });
});
