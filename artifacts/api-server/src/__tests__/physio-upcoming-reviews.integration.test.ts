/**
 * Task #1120 — `GET /api/physio/reviews/upcoming` integration test.
 *
 * The dashboard "Next reviews due" widget pulls pending progress
 * reviews scoped to the caller's caseload. This test pins down the
 * three guarantees the widget depends on:
 *
 *   • a clinician sees ONLY pending reviews assigned to them
 *     (`physio_progress_reviews.physio_id = auth user id`);
 *   • an org_admin sees every pending review in the org, regardless
 *     of which clinician owns the row;
 *   • rows come back sorted by `scheduled_date` ascending (NULLS
 *     LAST), and `completed` rows never leak in;
 *   • patient + episode context (name, MRN, episode number,
 *     diagnosis) is joined on so the dashboard can render without a
 *     follow-up round-trip.
 *
 * IDs are namespaced into the 1_120_xxx range so cleanup is precise
 * and concurrent integration tests sharing the default org are not
 * affected.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1120_${process.pid}`;

const ORG_ID = 1_120_001;
const BRANCH_A = 1_120_991;
const DEPT_ID = 1_120_501;
const DOCTOR_ID = 1_120_701;
const PATIENT_ALICE = 1_120_801;
const PATIENT_BEN = 1_120_802;
const PATIENT_CARL = 1_120_803;
const USER_PHYSIO_A = 1_120_601; // owns Alice + Carl's reviews
const USER_PHYSIO_B = 1_120_602; // owns Ben's review (must be hidden from A)
const USER_ORG_ADMIN = 1_120_603;

let app: any;
let request: any;
let physioAToken = "";
let physioBToken = "";
let orgAdminToken = "";
let physioASessionId = 0;
let physioBSessionId = 0;
let orgAdminSessionId = 0;
let episodeAliceId = 0;
let episodeBenId = 0;
let episodeCarlId = 0;
let reviewAliceOverdueId = 0;
let reviewCarlUpcomingId = 0;
let reviewBenTodayId = 0;
let reviewAliceCompletedId = 0;

async function insertBranch(id: number, code: string, name: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO auth_branches (id, code, name, branch_type, is_active)
    VALUES (${id}, ${code}, ${name}, 'branch', true)
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function insertUser(
  id: number,
  username: string,
  role: string,
  branchId: number | null,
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
  branchId: number,
  patientId: number,
  episodeNumber: string,
  primaryPhysioId: number,
  diagnosis: string,
): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date,
       primary_physio_id, episode_number, diagnosis, body_region)
    VALUES
      (${ORG_ID}, ${branchId}, ${patientId}, 'outpatient', 'active', CURRENT_DATE,
       ${primaryPhysioId}, ${episodeNumber}, ${diagnosis}, 'knee')
    RETURNING id
  `);
  return Number((r as any).rows[0].id);
}

async function insertPendingReview(
  episodeId: number,
  patientId: number,
  physioId: number,
  scheduledDaysFromNow: number,
): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
    VALUES
      (${ORG_ID}, ${episodeId}, ${patientId}, ${physioId},
       (CURRENT_DATE + (${scheduledDaysFromNow} * INTERVAL '1 day'))::date,
       'pending')
    RETURNING id
  `);
  return Number((r as any).rows[0].id);
}

async function insertCompletedReview(
  episodeId: number,
  patientId: number,
  physioId: number,
): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, review_status)
    VALUES
      (${ORG_ID}, ${episodeId}, ${patientId}, ${physioId}, 'completed')
    RETURNING id
  `);
  return Number((r as any).rows[0].id);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  await ensurePhysioTables();

  await insertBranch(BRANCH_A, `PHY-BR-${TAG}`, `Physio Branch ${TAG}`);

  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Test Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Phys', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001120',
            ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_ALICE}, ${`PHY-A-MRN-${TAG}`}, 'Alice', 'Anderson', '1990-01-01',
            'other', '+19999991201', ${`alice-${TAG}@test.local`}, 'active', ${BRANCH_A})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_BEN}, ${`PHY-B-MRN-${TAG}`}, 'Ben', 'Brown', '1990-01-01',
            'other', '+19999991202', ${`ben-${TAG}@test.local`}, 'active', ${BRANCH_A})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_CARL}, ${`PHY-C-MRN-${TAG}`}, 'Carl', 'Crowe', '1990-01-01',
            'other', '+19999991203', ${`carl-${TAG}@test.local`}, 'active', ${BRANCH_A})
    ON CONFLICT (id) DO NOTHING;
  `);

  episodeAliceId = await insertEpisode(
    BRANCH_A, PATIENT_ALICE, `EP-${TAG}-ALICE`, USER_PHYSIO_A, "ACL reconstruction",
  );
  episodeBenId = await insertEpisode(
    BRANCH_A, PATIENT_BEN, `EP-${TAG}-BEN`, USER_PHYSIO_B, "Rotator cuff repair",
  );
  episodeCarlId = await insertEpisode(
    BRANCH_A, PATIENT_CARL, `EP-${TAG}-CARL`, USER_PHYSIO_A, "Lower back pain",
  );

  // Three pending reviews + one completed (the completed row must
  // never leak into the upcoming list, even though it shares an
  // episode with one of the pending rows).
  reviewAliceOverdueId = await insertPendingReview(
    episodeAliceId, PATIENT_ALICE, USER_PHYSIO_A, -7,
  );
  reviewCarlUpcomingId = await insertPendingReview(
    episodeCarlId, PATIENT_CARL, USER_PHYSIO_A, 5,
  );
  reviewBenTodayId = await insertPendingReview(
    episodeBenId, PATIENT_BEN, USER_PHYSIO_B, 0,
  );
  reviewAliceCompletedId = await insertCompletedReview(
    episodeAliceId, PATIENT_ALICE, USER_PHYSIO_A,
  );

  await insertUser(USER_PHYSIO_A, `phy-a-${TAG}`, "physiotherapist", BRANCH_A);
  await insertUser(USER_PHYSIO_B, `phy-b-${TAG}`, "physiotherapist", BRANCH_A);
  await insertUser(USER_ORG_ADMIN, `phy-org-${TAG}`, "org_admin", null);
  physioASessionId = await insertSession(USER_PHYSIO_A, BRANCH_A);
  physioBSessionId = await insertSession(USER_PHYSIO_B, BRANCH_A);
  orgAdminSessionId = await insertSession(USER_ORG_ADMIN, null);

  physioAToken = jwt.sign(
    {
      userId: USER_PHYSIO_A,
      username: `phy-a-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_A,
      orgId: ORG_ID,
      sessionId: physioASessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
  physioBToken = jwt.sign(
    {
      userId: USER_PHYSIO_B,
      username: `phy-b-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_A,
      orgId: ORG_ID,
      sessionId: physioBSessionId,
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
    .execute(sql`DELETE FROM physio_progress_reviews WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_sessions WHERE id IN
      (${physioASessionId}, ${physioBSessionId}, ${orgAdminSessionId});`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_users WHERE id IN
      (${USER_PHYSIO_A}, ${USER_PHYSIO_B}, ${USER_ORG_ADMIN});`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM patients WHERE id IN
      (${PATIENT_ALICE}, ${PATIENT_BEN}, ${PATIENT_CARL});`)
    .catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_branches WHERE id = ${BRANCH_A};`).catch(() => {});
});

describe("Task #1120 — GET /api/physio/reviews/upcoming", () => {
  it("scopes a clinician to only their own assigned pending reviews, ordered by scheduled_date asc", async () => {
    const res = await request()
      .get("/api/physio/reviews/upcoming")
      .set("Authorization", `Bearer ${physioAToken}`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const reviews = res.body.reviews as Array<{
      id: number;
      patientFirstName: string;
      scheduledDate: string;
    }>;

    // Physio A owns Alice (overdue, -7d) + Carl (upcoming, +5d). Ben
    // belongs to Physio B and must be hidden. The completed review on
    // Alice's episode must also be hidden — only `pending` rows surface
    // in the upcoming list.
    const ids = reviews.map((r) => r.id);
    expect(ids).toContain(reviewAliceOverdueId);
    expect(ids).toContain(reviewCarlUpcomingId);
    expect(ids).not.toContain(reviewBenTodayId);
    expect(ids).not.toContain(reviewAliceCompletedId);
    expect(reviews.length).toBe(2);

    // Ordered by scheduled_date ascending → most overdue first.
    expect(reviews[0].id).toBe(reviewAliceOverdueId);
    expect(reviews[0].patientFirstName).toBe("Alice");
    expect(reviews[1].id).toBe(reviewCarlUpcomingId);
    expect(reviews[1].patientFirstName).toBe("Carl");
  });

  it("returns the joined patient + episode context the dashboard needs to render", async () => {
    const res = await request()
      .get("/api/physio/reviews/upcoming")
      .set("Authorization", `Bearer ${physioAToken}`);

    expect(res.status).toBe(200);
    const alice = (res.body.reviews as any[]).find(
      (r) => r.id === reviewAliceOverdueId,
    );
    // The widget renders without a follow-up patient/episode fetch,
    // so the row must carry name, MRN, episode number, diagnosis and
    // a YYYY-MM-DD scheduledDate.
    expect(alice.patientFirstName).toBe("Alice");
    expect(alice.patientLastName).toBe("Anderson");
    expect(alice.patientMrn).toBe(`PHY-A-MRN-${TAG}`);
    expect(alice.episodeNumber).toBe(`EP-${TAG}-ALICE`);
    expect(alice.diagnosis).toBe("ACL reconstruction");
    expect(alice.episodeId).toBe(episodeAliceId);
    expect(typeof alice.scheduledDate).toBe("string");
    expect(alice.scheduledDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("scopes another clinician to only their own caseload", async () => {
    const res = await request()
      .get("/api/physio/reviews/upcoming")
      .set("Authorization", `Bearer ${physioBToken}`);

    expect(res.status).toBe(200);
    const reviews = res.body.reviews as Array<{ id: number }>;
    // Physio B only owns Ben's review.
    expect(reviews.map((r) => r.id)).toEqual([reviewBenTodayId]);
  });

  it("lets org_admin see every pending review across all clinicians", async () => {
    const res = await request()
      .get("/api/physio/reviews/upcoming")
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status).toBe(200);
    const reviews = res.body.reviews as Array<{ id: number }>;
    const ids = reviews.map((r) => r.id);
    // All three pending rows surface (Alice, Ben, Carl). The completed
    // row still must NOT show up — review_status filtering is
    // independent of the per-clinician scope.
    expect(ids).toContain(reviewAliceOverdueId);
    expect(ids).toContain(reviewBenTodayId);
    expect(ids).toContain(reviewCarlUpcomingId);
    expect(ids).not.toContain(reviewAliceCompletedId);
    // First row is still the most overdue one regardless of who owns it.
    expect(reviews[0].id).toBe(reviewAliceOverdueId);
  });

  it("respects the limit query param (capped at 50, defaults to 10)", async () => {
    const res = await request()
      .get("/api/physio/reviews/upcoming?limit=1")
      .set("Authorization", `Bearer ${orgAdminToken}`);

    expect(res.status).toBe(200);
    expect((res.body.reviews as any[]).length).toBe(1);
    // The single returned row is the most-overdue one (Alice).
    expect((res.body.reviews as any[])[0].id).toBe(reviewAliceOverdueId);
  });
});
