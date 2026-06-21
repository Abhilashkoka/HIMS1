/**
 * Physio progress-review CRUD integration test (Task #1151).
 *
 * Sister coverage to `physio-reviews-reschedule.integration.test.ts`.
 * That file pinned down only the dedicated `PUT :id/reschedule` route;
 * this one covers the rest of the `/api/physio/reviews` router so a
 * regression to the J4 scheduler hand-off, sessions-since-last counter,
 * or branch-scope filter would surface in CI.
 *
 * Routes under test:
 *   - POST   /api/physio/reviews
 *       • Creates a `completed` review row.
 *       • DELETEs the prior `pending` placeholder for the episode.
 *       • Computes `sessionsSinceLast` from `present` session notes
 *         dated AFTER the previous completed review.
 *       • Schedules the next `pending` placeholder at
 *         `today + physio_progress_review_weeks` when the clinical
 *         decision is `continue` (default) or `modify_plan`.
 *       • Skips next-placeholder scheduling on `discharge` /
 *         `refer_back` (episode is winding down, J4 should not nag).
 *
 *   - PUT    /api/physio/reviews/:id  (clinical-field patch)
 *       • Patches only whitelisted clinical fields and returns row.
 *       • 400 INVALID_ID for non-numeric ids that fall through from
 *         the reschedule sub-route.
 *       • 404 NOT_FOUND for ids that do not exist for this org.
 *
 *   - GET    /api/physio/reviews/episode/:episodeId
 *       • Returns completed reviews under `reviews` (history list).
 *       • Surfaces the single open `pending` placeholder under
 *         `pending` (NOT polluted into the history list).
 *       • Branch-scope: a branch-A user cannot see an episode that
 *         lives in branch B (404 EPISODE_NOT_FOUND).
 *
 *   - GET    /api/physio/reviews/:id
 *       • Returns the matching row for in-scope callers.
 *       • Branch-scope: a branch-A user cannot fetch a review whose
 *         episode lives in branch B (404 NOT_FOUND).
 *
 * Mirrors the seeding / JWT pattern of `physio-reviews-reschedule`
 * and `physio-reports-outcomes-branch-isolation` (real auth_users +
 * auth_sessions rows so the RBAC engine's getUserBranchScope() falls
 * back to `auth_users.branch_id` and yields the intended scope).
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1151_${process.pid}`;

// IDs are namespaced into the 1_151_xxx range so cleanup is precise
// and we don't collide with sibling physio test fixtures.
const ORG_ID = 1_151_001;
const BRANCH_A = 1_151_991;
const BRANCH_B = 1_151_992;
const DEPT_ID = 1_151_501;
const DOCTOR_ID = 1_151_701;
const PATIENT_A = 1_151_801;
const PATIENT_B = 1_151_802;

// 6 weeks chosen as the test value so the assertion on the next
// pending placeholder's scheduled_date (today + 42 days) is robust
// against the default-of-4 changing in `DEFAULTS`.
const REVIEW_WEEKS = 6;

let app: any;
let request: any;
let branchAToken = "";
let branchAUserId = 0;
let branchASessionId = 0;

async function insertBranch(id: number, code: string, name: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO auth_branches (id, code, name, branch_type, is_active)
    VALUES (${id}, ${code}, ${name}, 'branch', true)
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();

  // `org_settings.org_id` + its unique index are now ensured by the
  // physio bootstrap (services/physio/bootstrap.ts) and migration 0005
  // (lib/db/drizzle/0005_org_settings_org_id.sql), so no in-test ALTER
  // is required here.

  await insertBranch(BRANCH_A, `PHY-BR-A-${TAG}`, `Physio Branch A ${TAG}`);
  await insertBranch(BRANCH_B, `PHY-BR-B-${TAG}`, `Physio Branch B ${TAG}`);

  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Reviews Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Phys', 'Rev', 'Physiotherapy', ${DEPT_ID}, '+10000001151',
            ${`PHY-REV-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_A}, ${`PHY-A-${TAG}`.slice(0, 20)}, 'Phys', 'PatA', '1990-01-01',
            'other', '+19999991151', ${`patA-${TAG}@test.local`}, 'active', ${BRANCH_A})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status, registration_branch_id)
    VALUES (${PATIENT_B}, ${`PHY-B-${TAG}`.slice(0, 20)}, 'Phys', 'PatB', '1990-01-01',
            'other', '+19999991152', ${`patB-${TAG}@test.local`}, 'active', ${BRANCH_B})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);

  // Physio module gate ON, and review interval set to a non-default
  // value so the assertion on the next-placeholder date is meaningful.
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    physioProgressReviewWeeks: REVIEW_WEEKS,
  });
}

async function createEpisode(branchId: number, patientId: number): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${branchId}, ${patientId}, 'outpatient', 'active', CURRENT_DATE, ${DOCTOR_ID})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function insertPendingReview(
  episodeId: number,
  patientId: number,
  scheduledDate = "2026-06-01",
): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
    VALUES
      (${ORG_ID}, ${episodeId}, ${patientId}, ${DOCTOR_ID}, ${scheduledDate}::date, 'pending')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function insertCompletedReview(
  episodeId: number,
  patientId: number,
  reviewDate?: string,
): Promise<number> {
  // `review_date` is NOT NULL DEFAULT NOW() — only override when the
  // test wants a specific anchor (e.g. the sessionsSinceLast counter
  // needs an older review to count "since"). Passing the override
  // through COALESCE keeps the default behaviour for callers that
  // don't care about the exact timestamp.
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, review_status, review_date)
    VALUES
      (${ORG_ID}, ${episodeId}, ${patientId}, ${DOCTOR_ID}, 'completed',
       COALESCE(${reviewDate ?? null}::timestamptz, NOW()))
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function insertSessionNote(args: {
  episodeId: number;
  patientId: number;
  sessionDate: string;
  attendance?: "present" | "absent" | "cancelled";
}): Promise<void> {
  await db.execute(sql`
    INSERT INTO physio_session_notes
      (org_id, branch_id, episode_id, patient_id, physio_id,
       session_date, attendance_status)
    VALUES
      (${ORG_ID}, ${BRANCH_A}, ${args.episodeId}, ${args.patientId}, ${DOCTOR_ID},
       ${args.sessionDate}::date, ${args.attendance ?? "present"})
  `);
}

async function createReferral(branchId: number, patientId: number): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_referrals
      (org_id, branch_id, patient_id, referral_source, referring_doctor_id, referral_status)
    VALUES
      (${ORG_ID}, ${branchId}, ${patientId}, 'opd', ${DOCTOR_ID}, 'in_progress')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function createEpisodeWithReferral(
  branchId: number,
  patientId: number,
  referralId: number,
): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, referral_id, episode_type, episode_status, start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${branchId}, ${patientId}, ${referralId}, 'outpatient', 'active', CURRENT_DATE, ${DOCTOR_ID})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function countFlaggedNotifications(episodeId: number): Promise<number> {
  const r = await db.execute<{ n: string }>(sql`
    SELECT COUNT(*)::text AS n FROM physio_notifications_log
     WHERE org_id = ${ORG_ID}
       AND episode_id = ${episodeId}
       AND notification_type = 'physio_review_flagged'
       AND recipient_type = 'doctor'
       AND recipient_id = ${DOCTOR_ID}
  `);
  return Number(r.rows[0]!.n);
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_progress_reviews WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_session_notes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_referrals WHERE org_id = ${ORG_ID};`);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();

  // Real auth_users + auth_sessions rows are required so the RBAC
  // engine's `getUserBranchScope()` returns BRANCH_A for this user
  // (the engine falls back to `auth_users.branch_id` when there are
  // no role assignments). Without this the JWT would be accepted but
  // the branch scope would resolve to `null` (all branches), masking
  // the cross-branch isolation tests.
  const u = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`phy-a-${TAG}`}, 'x', 'Physio Reviews Branch A', 'physiotherapist', ${BRANCH_A}, true)
    RETURNING id
  `);
  branchAUserId = Number(u.rows[0]!.id);
  const s = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${branchAUserId}, ${BRANCH_A}, NOW(), NOW() + INTERVAL '1 hour', true)
    RETURNING id
  `);
  branchASessionId = Number(s.rows[0]!.id);

  branchAToken = jwt.sign(
    {
      userId: branchAUserId,
      username: `phy-a-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_A,
      orgId: ORG_ID,
      sessionId: branchASessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(async () => {
  await clearOrgState();
});

afterAll(async () => {
  await clearOrgState();
  if (branchASessionId) {
    await db
      .execute(sql`DELETE FROM auth_sessions WHERE id = ${branchASessionId};`)
      .catch(() => {});
  }
  if (branchAUserId) {
    await db
      .execute(sql`DELETE FROM auth_users WHERE id = ${branchAUserId};`)
      .catch(() => {});
  }
  await db
    .execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM patients WHERE id IN (${PATIENT_A}, ${PATIENT_B});`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`)
    .catch(() => {});
});

describe("Task #1151 — POST /api/physio/reviews", () => {
  it("inserts a completed review, deletes the prior pending placeholder, and schedules the next one at today + physioProgressReviewWeeks", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    // A stale pending placeholder from a prior cycle that the POST
    // must clean up before scheduling the next one.
    const stalePendingId = await insertPendingReview(epId, PATIENT_A, "2026-01-15");

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({
        episodeId: epId,
        painScore: 4,
        clinicalDecision: "continue",
      });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(Number(res.body.episodeId)).toBe(epId);
    expect(String(res.body.reviewStatus)).toBe("completed");
    expect(Number(res.body.painScore)).toBe(4);
    expect(String(res.body.clinicalDecision)).toBe("continue");

    // The stale pending row is gone — DELETEd in the same transaction.
    const stillThere = await db.execute<{ n: string }>(sql`
      SELECT COUNT(*)::text AS n FROM physio_progress_reviews WHERE id = ${stalePendingId}
    `);
    expect(Number(stillThere.rows[0]!.n)).toBe(0);

    // Exactly one pending placeholder for this episode, dated
    // today + REVIEW_WEEKS * 7 days. We compute the expected date
    // server-side via SQL so timezone math matches the route's
    // `(CURRENT_DATE + N * INTERVAL '7 days')` exactly.
    const expected = await db.execute<{ d: string }>(sql`
      SELECT (CURRENT_DATE + (${REVIEW_WEEKS} * INTERVAL '7 days'))::date::text AS d
    `);
    const pending = await db.execute<{ id: number; scheduled_date: string }>(sql`
      SELECT id, scheduled_date::text AS scheduled_date
        FROM physio_progress_reviews
       WHERE org_id = ${ORG_ID}
         AND episode_id = ${epId}
         AND review_status = 'pending'
    `);
    expect(pending.rows.length).toBe(1);
    expect(pending.rows[0]!.scheduled_date).toBe(expected.rows[0]!.d);
  });

  it("schedules the next placeholder in the org's configured timezone, not the DB session timezone", async () => {
    // Regression for the cross-timezone date drift: the placeholder's
    // scheduled_date used `CURRENT_DATE` (DB session tz, here GMT/UTC).
    // For an org whose clinical day is in a far-east zone, "today" can
    // already be tomorrow relative to UTC — so the placeholder must be
    // anchored to the org's local calendar day. We use Kiritimati
    // (UTC+14), the largest positive offset, to maximise the window in
    // which the org-local date differs from the DB-session date.
    const ORG_TZ = "Pacific/Kiritimati";
    await updatePhysioSettings(ORG_ID, { physioReviewTimezone: ORG_TZ });

    const epId = await createEpisode(BRANCH_A, PATIENT_A);

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, painScore: 3, clinicalDecision: "continue" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    // Expected date computed in the ORG's timezone: "today" in that zone
    // plus REVIEW_WEEKS weeks. This mirrors the corrected route math and
    // pins the placeholder to the org-local calendar day.
    const expectedOrg = await db.execute<{ d: string }>(sql`
      SELECT (((NOW() AT TIME ZONE ${ORG_TZ})::date)
              + (${REVIEW_WEEKS} * INTERVAL '7 days'))::date::text AS d
    `);
    // The OLD (buggy) math: CURRENT_DATE in the DB session timezone.
    const sessionDate = await db.execute<{ d: string }>(sql`
      SELECT (CURRENT_DATE + (${REVIEW_WEEKS} * INTERVAL '7 days'))::date::text AS d
    `);

    const pending = await db.execute<{ scheduled_date: string }>(sql`
      SELECT scheduled_date::text AS scheduled_date
        FROM physio_progress_reviews
       WHERE org_id = ${ORG_ID}
         AND episode_id = ${epId}
         AND review_status = 'pending'
    `);
    expect(pending.rows.length).toBe(1);

    // Primary assertion: always lands on the org-local date.
    expect(pending.rows[0]!.scheduled_date).toBe(expectedOrg.rows[0]!.d);

    // Discriminating assertion: when the org-local "today" and the
    // DB-session "today" fall on different calendar days (true for
    // ~14h of every UTC day with this zone), the placeholder must NOT
    // match the old session-based date — proving the org tz is used.
    // Skipped only in the narrow band where both dates coincide, so the
    // test never flakes.
    if (expectedOrg.rows[0]!.d !== sessionDate.rows[0]!.d) {
      expect(pending.rows[0]!.scheduled_date).not.toBe(sessionDate.rows[0]!.d);
    }

    // Restore the default so later tests keep the UTC behaviour.
    await updatePhysioSettings(ORG_ID, { physioReviewTimezone: "UTC" });
  });

  it("does NOT schedule a next placeholder when the clinical decision is `discharge`", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    await insertPendingReview(epId, PATIENT_A, "2026-01-15");

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, clinicalDecision: "discharge" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    // Stale placeholder removed, AND no new one inserted — episode
    // is winding down, J4 should not nag for another review.
    const pending = await db.execute<{ n: string }>(sql`
      SELECT COUNT(*)::text AS n FROM physio_progress_reviews
       WHERE org_id = ${ORG_ID} AND episode_id = ${epId}
         AND review_status = 'pending'
    `);
    expect(Number(pending.rows[0]!.n)).toBe(0);
  });

  it("does NOT schedule a next placeholder when the clinical decision is `refer_back`", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    await insertPendingReview(epId, PATIENT_A, "2026-01-15");

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, clinicalDecision: "refer_back" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    const pending = await db.execute<{ n: string }>(sql`
      SELECT COUNT(*)::text AS n FROM physio_progress_reviews
       WHERE org_id = ${ORG_ID} AND episode_id = ${epId}
         AND review_status = 'pending'
    `);
    expect(Number(pending.rows[0]!.n)).toBe(0);
  });

  it("schedules the next placeholder when the clinical decision is `modify_plan` (continue-equivalent)", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, clinicalDecision: "modify_plan" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    const pending = await db.execute<{ n: string }>(sql`
      SELECT COUNT(*)::text AS n FROM physio_progress_reviews
       WHERE org_id = ${ORG_ID} AND episode_id = ${epId}
         AND review_status = 'pending'
    `);
    expect(Number(pending.rows[0]!.n)).toBe(1);
  });

  it("computes sessionsSinceLast from `present` session notes dated AFTER the previous completed review", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    // Previous completed review 30 days ago — anchor for the "since"
    // counter. Sessions before this date must NOT be counted.
    const lastReviewDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString();
    await insertCompletedReview(epId, PATIENT_A, lastReviewDate);

    // Two `present` sessions BEFORE the anchor (excluded) and three
    // AFTER (included). One `absent` session AFTER must also be
    // excluded because the SQL filter is attendance_status='present'.
    const beforeDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 10);
    const afterDate1 = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 10);
    const afterDate2 = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 10);
    const afterDate3 = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 10);
    await insertSessionNote({ episodeId: epId, patientId: PATIENT_A, sessionDate: beforeDate });
    await insertSessionNote({ episodeId: epId, patientId: PATIENT_A, sessionDate: beforeDate });
    await insertSessionNote({ episodeId: epId, patientId: PATIENT_A, sessionDate: afterDate1 });
    await insertSessionNote({ episodeId: epId, patientId: PATIENT_A, sessionDate: afterDate2 });
    await insertSessionNote({ episodeId: epId, patientId: PATIENT_A, sessionDate: afterDate3 });
    await insertSessionNote({
      episodeId: epId,
      patientId: PATIENT_A,
      sessionDate: afterDate3,
      attendance: "absent",
    });

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, clinicalDecision: "continue" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(Number(res.body.sessionsSinceLast)).toBe(3);
  });

  it("rejects an unknown body field with 400 INVALID_BODY (strict zod schema)", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, bogusField: "nope" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_BODY");
  });

  it("returns 404 EPISODE_NOT_FOUND when the episode does not exist for this org", async () => {
    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: 9_999_999, clinicalDecision: "continue" });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("EPISODE_NOT_FOUND");
  });
});

describe("Task #1162 — referring-doctor notification on flagged review", () => {
  it("does NOT notify the referring doctor or set the flag on a `continue` review", async () => {
    const referralId = await createReferral(BRANCH_A, PATIENT_A);
    const epId = await createEpisodeWithReferral(BRANCH_A, PATIENT_A, referralId);

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, clinicalDecision: "continue" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.referringDoctorNotified).toBe(false);

    expect(await countFlaggedNotifications(epId)).toBe(0);
  });

  it("notifies the referring doctor and sets the flag on a `refer_back` review", async () => {
    const referralId = await createReferral(BRANCH_A, PATIENT_A);
    const epId = await createEpisodeWithReferral(BRANCH_A, PATIENT_A, referralId);

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, clinicalDecision: "refer_back" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // Flag flipped automatically because a referring doctor was found
    // and the dispatch row was recorded.
    expect(res.body.referringDoctorNotified).toBe(true);

    // Exactly one audit row was queued for the referring doctor.
    expect(await countFlaggedNotifications(epId)).toBe(1);

    // Persisted, not just echoed.
    const row = await db.execute<{ referring_doctor_notified: boolean }>(sql`
      SELECT referring_doctor_notified FROM physio_progress_reviews WHERE id = ${Number(res.body.id)}
    `);
    expect(row.rows[0]!.referring_doctor_notified).toBe(true);
  });

  it("notifies the referring doctor when the AI trajectory is `deteriorating` even on a `continue` decision", async () => {
    const referralId = await createReferral(BRANCH_A, PATIENT_A);
    const epId = await createEpisodeWithReferral(BRANCH_A, PATIENT_A, referralId);

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({
        episodeId: epId,
        clinicalDecision: "continue",
        aiTrajectory: "deteriorating",
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.referringDoctorNotified).toBe(true);
    expect(await countFlaggedNotifications(epId)).toBe(1);
  });

  it("does NOT set the flag on `refer_back` when the episode has no referring doctor", async () => {
    // Episode without a referral → no referring doctor to close the
    // loop with, so nothing is dispatched and the flag stays false.
    const epId = await createEpisode(BRANCH_A, PATIENT_A);

    const res = await request()
      .post(`/api/physio/reviews`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ episodeId: epId, clinicalDecision: "refer_back" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.referringDoctorNotified).toBe(false);
    expect(await countFlaggedNotifications(epId)).toBe(0);
  });
});

describe("Task #1151 — PUT /api/physio/reviews/:id (clinical patch)", () => {
  it("patches whitelisted clinical fields and returns the updated row", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    const reviewId = await insertCompletedReview(epId, PATIENT_A);

    const res = await request()
      .put(`/api/physio/reviews/${reviewId}`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({
        painScore: 7,
        aiTrajectory: "improving",
        clinicalDecision: "modify_plan",
        planModificationNotes: "Increase resistance band tier.",
        referringDoctorNotified: true,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Number(res.body.id)).toBe(reviewId);
    expect(Number(res.body.painScore)).toBe(7);
    expect(String(res.body.aiTrajectory)).toBe("improving");
    expect(String(res.body.clinicalDecision)).toBe("modify_plan");
    expect(String(res.body.planModificationNotes)).toBe("Increase resistance band tier.");
    expect(res.body.referringDoctorNotified).toBe(true);

    // Persisted, not just echoed.
    const row = await db.execute<{ pain_score: number; ai_trajectory: string }>(sql`
      SELECT pain_score, ai_trajectory FROM physio_progress_reviews WHERE id = ${reviewId}
    `);
    expect(Number(row.rows[0]!.pain_score)).toBe(7);
    expect(String(row.rows[0]!.ai_trajectory)).toBe("improving");
  });

  it("returns 400 INVALID_ID for a non-numeric id (falls through from the reschedule sub-route)", async () => {
    // PUT /:id/reschedule does not match `abc`, so the request lands
    // on the generic PUT /:id handler whose Number() coercion yields
    // NaN → INVALID_ID guard.
    const res = await request()
      .put(`/api/physio/reviews/abc`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ painScore: 3 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_ID");
  });

  it("returns 404 NOT_FOUND for an id that does not exist for this org", async () => {
    const res = await request()
      .put(`/api/physio/reviews/9999999`)
      .set("Authorization", `Bearer ${branchAToken}`)
      .send({ painScore: 3 });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });
});

describe("Task #1151 — GET /api/physio/reviews/episode/:episodeId", () => {
  it("returns completed reviews under `reviews` and the open pending placeholder under `pending`", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    // Two completed history rows, one pending placeholder. The
    // history list must be ordered DESC by review_date and must NOT
    // contain the pending row.
    const olderDate = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const newerDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString();
    const olderId = await insertCompletedReview(epId, PATIENT_A, olderDate);
    const newerId = await insertCompletedReview(epId, PATIENT_A, newerDate);
    const pendingId = await insertPendingReview(epId, PATIENT_A, "2026-09-01");

    const res = await request()
      .get(`/api/physio/reviews/episode/${epId}`)
      .set("Authorization", `Bearer ${branchAToken}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Array.isArray(res.body.reviews)).toBe(true);
    expect(res.body.reviews.length).toBe(2);

    // Pending row must be hidden from the history list.
    const ids = res.body.reviews.map((r: any) => Number(r.id));
    expect(ids).toContain(olderId);
    expect(ids).toContain(newerId);
    expect(ids).not.toContain(pendingId);
    // Newest review first.
    expect(Number(res.body.reviews[0].id)).toBe(newerId);
    expect(Number(res.body.reviews[1].id)).toBe(olderId);

    // Pending surfaces under its own key with the right scheduled_date.
    expect(res.body.pending).not.toBeNull();
    expect(Number(res.body.pending.id)).toBe(pendingId);
    expect(String(res.body.pending.scheduledDate)).toBe("2026-09-01");
  });

  it("returns `pending: null` when the episode has no scheduled placeholder", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    await insertCompletedReview(epId, PATIENT_A);

    const res = await request()
      .get(`/api/physio/reviews/episode/${epId}`)
      .set("Authorization", `Bearer ${branchAToken}`);
    expect(res.status).toBe(200);
    expect(res.body.reviews.length).toBe(1);
    expect(res.body.pending).toBeNull();
  });

  it("returns 400 INVALID_EPISODE_ID for a non-numeric episode id", async () => {
    const res = await request()
      .get(`/api/physio/reviews/episode/not-a-number`)
      .set("Authorization", `Bearer ${branchAToken}`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_EPISODE_ID");
  });

  it("returns 404 EPISODE_NOT_FOUND when a branch-scoped user requests an episode that lives in another branch", async () => {
    // Episode lives in BRANCH_B; the JWT is BRANCH_A so the
    // branch-scope filter must hide its existence as a 404.
    const branchBEpisodeId = await createEpisode(BRANCH_B, PATIENT_B);
    await insertCompletedReview(branchBEpisodeId, PATIENT_B);

    const res = await request()
      .get(`/api/physio/reviews/episode/${branchBEpisodeId}`)
      .set("Authorization", `Bearer ${branchAToken}`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("EPISODE_NOT_FOUND");
  });
});

describe("Task #1151 — GET /api/physio/reviews/:id", () => {
  it("returns the review row when the caller's branch scope includes the parent episode", async () => {
    const epId = await createEpisode(BRANCH_A, PATIENT_A);
    const reviewId = await insertCompletedReview(epId, PATIENT_A);

    const res = await request()
      .get(`/api/physio/reviews/${reviewId}`)
      .set("Authorization", `Bearer ${branchAToken}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Number(res.body.id)).toBe(reviewId);
    expect(Number(res.body.episodeId)).toBe(epId);
  });

  it("returns 404 NOT_FOUND for an id that does not exist for this org", async () => {
    const res = await request()
      .get(`/api/physio/reviews/9999999`)
      .set("Authorization", `Bearer ${branchAToken}`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });

  it("returns 404 NOT_FOUND when the review's parent episode lives in another branch", async () => {
    const branchBEpisodeId = await createEpisode(BRANCH_B, PATIENT_B);
    const branchBReviewId = await insertCompletedReview(branchBEpisodeId, PATIENT_B);

    const res = await request()
      .get(`/api/physio/reviews/${branchBReviewId}`)
      .set("Authorization", `Bearer ${branchAToken}`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });
});
