/**
 * Physio progress-review reschedule integration test (Task #1121).
 *
 * Locks down the `PUT /api/physio/reviews/:id/reschedule` route which
 * is currently exercised only via a front-end network mock. The route
 * is deliberately narrow — it edits ONLY the `scheduled_date` of a
 * `pending` placeholder row — so the test focuses on the contract:
 *
 *   - Happy path: rescheduling a pending row updates `scheduled_date`
 *     and returns the row, leaving `review_status = 'pending'`.
 *   - 409 NOT_PENDING when the target row is already `completed`
 *     (completed reviews represent performed clinical work, the
 *     scheduled_date column is meaningless on them).
 *   - 400 INVALID_BODY for both syntactically broken dates and
 *     calendar-invalid dates like 2026-02-30.
 *   - 400 INVALID_ID for non-numeric path ids that still match the
 *     reschedule sub-route.
 *   - 401 when the request carries no Bearer token (auth fence).
 *   - 403 when the RBAC engine denies the `physio_assessments.edit`
 *     action for the caller's role.
 *   - 404 when the id does not exist for this org.
 *
 * Mirrors the seeding / JWT pattern of `physio-billing.integration.test.ts`.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import * as rbacEngine from "../services/rbac/engine";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1121_${process.pid}`;

// IDs are namespaced into the 1_121_xxx range so cleanup is precise
// and we don't collide with fixtures from other tests sharing the
// default org row.
const ORG_ID = 1_121_001;
const BRANCH_ID = 1_121_991;
const DOCTOR_ID = 1_121_701;
const PATIENT_ID = 1_121_801;
const DEPT_ID = 1_121_501;
const USER_ID = 1_121_601;

let app: any;
let request: any;
let token = "";

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();

  // The original org_settings table was a single-row config and didn't
  // have an `org_id` column. The multi-tenant physio settings helpers
  // expect to read/write per-org rows keyed on org_id, so make sure
  // the column + uniqueness exist before seeding. ALTER ... IF NOT
  // EXISTS makes this safe to run on every test boot.
  await db.execute(sql`
    ALTER TABLE org_settings
      ADD COLUMN IF NOT EXISTS org_id INTEGER;
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS org_settings_org_id_uq
      ON org_settings(org_id);
  `);

  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Reschedule Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Phys', 'Resched', 'Physiotherapy', ${DEPT_ID}, '+10000001121',
            ${`PHY-RES-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`R1121-${process.pid}`.slice(0, 20)}, 'Phys', 'Reschedule', '1992-04-04',
            'other', '+19999991121', ${`p1121@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  // Physio module must be on for `physioFeatureGuard` to allow the
  // request through. Test fixtures bypass the settings UI so we flip
  // the toggle directly.
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    actingUserId: USER_ID,
  });

  // The shared admin session (id=1) is inactive in the seed DB which
  // makes `requireAuth` return 401 even when the JWT verifies. Bring
  // it back online and refresh `last_active_at` so the inactivity
  // timer doesn't trip mid-suite.
  await db.execute(sql`
    UPDATE auth_sessions
       SET is_active = TRUE, last_active_at = NOW()
     WHERE id = 1
  `);
}

async function createEpisode(): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'outpatient', 'active', CURRENT_DATE, ${DOCTOR_ID})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function insertPendingReview(episodeId: number, scheduledDate = "2026-06-01"): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
    VALUES
      (${ORG_ID}, ${episodeId}, ${PATIENT_ID}, ${DOCTOR_ID}, ${scheduledDate}::date, 'pending')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function insertCompletedReview(episodeId: number): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, review_status)
    VALUES
      (${ORG_ID}, ${episodeId}, ${PATIENT_ID}, ${DOCTOR_ID}, 'completed')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`
    DELETE FROM physio_progress_reviews WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};
  `);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();
  token = jwt.sign(
    {
      userId: USER_ID,
      username: `phy-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_ID,
      orgId: ORG_ID,
      sessionId: 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(async () => {
  await clearOrgState();
});

afterEach(() => {
  // Reset the rbac mock between tests so a per-test deny does not
  // leak into the next case (which expects allow-all).
  (rbacEngine.hasPermission as any).mockImplementation(async () => ({ allowed: true }));
});

afterAll(async () => {
  await clearOrgState();
  await db
    .execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`)
    .catch(() => {});
});

describe("Task #1121 — PUT /api/physio/reviews/:id/reschedule", () => {
  it("rescheduling a pending row updates scheduled_date and returns the row", async () => {
    const epId = await createEpisode();
    const reviewId = await insertPendingReview(epId, "2026-06-01");

    const res = await request()
      .put(`/api/physio/reviews/${reviewId}/reschedule`)
      .set("Authorization", `Bearer ${token}`)
      .send({ scheduledDate: "2026-07-15" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Number(res.body.id)).toBe(reviewId);
    expect(String(res.body.scheduledDate)).toBe("2026-07-15");
    expect(String(res.body.reviewStatus)).toBe("pending");

    // Persisted in the DB, not just echoed in the JSON envelope.
    const row = await db.execute<{ scheduled_date: string; review_status: string }>(sql`
      SELECT scheduled_date::text AS scheduled_date, review_status
        FROM physio_progress_reviews WHERE id = ${reviewId}
    `);
    expect(row.rows[0]!.scheduled_date).toBe("2026-07-15");
    expect(row.rows[0]!.review_status).toBe("pending");
  });

  it("returns 409 NOT_PENDING when the target row is already completed", async () => {
    const epId = await createEpisode();
    const reviewId = await insertCompletedReview(epId);

    const res = await request()
      .put(`/api/physio/reviews/${reviewId}/reschedule`)
      .set("Authorization", `Bearer ${token}`)
      .send({ scheduledDate: "2026-08-01" });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NOT_PENDING");

    // Completed rows have a NULL scheduled_date — the reschedule
    // attempt must not have written anything.
    const row = await db.execute<{ scheduled_date: string | null }>(sql`
      SELECT scheduled_date::text AS scheduled_date
        FROM physio_progress_reviews WHERE id = ${reviewId}
    `);
    expect(row.rows[0]!.scheduled_date).toBeNull();
  });

  it("rejects bad date formats with 400 INVALID_BODY", async () => {
    const epId = await createEpisode();
    const reviewId = await insertPendingReview(epId);

    const res = await request()
      .put(`/api/physio/reviews/${reviewId}/reschedule`)
      .set("Authorization", `Bearer ${token}`)
      .send({ scheduledDate: "15-07-2026" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_BODY");
  });

  it("rejects calendar-invalid dates (e.g. 2026-02-30) with 400 INVALID_BODY", async () => {
    const epId = await createEpisode();
    const reviewId = await insertPendingReview(epId);

    const res = await request()
      .put(`/api/physio/reviews/${reviewId}/reschedule`)
      .set("Authorization", `Bearer ${token}`)
      .send({ scheduledDate: "2026-02-30" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_BODY");
  });

  it("rejects non-numeric ids on the reschedule sub-route with 400 INVALID_ID", async () => {
    // The reschedule path is `:id/reschedule`, so `abc/reschedule`
    // still matches the route — guard returns INVALID_ID rather than
    // falling through to a 404.
    const res = await request()
      .put(`/api/physio/reviews/abc/reschedule`)
      .set("Authorization", `Bearer ${token}`)
      .send({ scheduledDate: "2026-07-15" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_ID");
  });

  it("returns 401 when the request has no Bearer token", async () => {
    const res = await request()
      .put(`/api/physio/reviews/9999999/reschedule`)
      .send({ scheduledDate: "2026-07-15" });

    expect(res.status).toBe(401);
  });

  it("returns 403 when RBAC denies the physio_assessments edit action", async () => {
    const epId = await createEpisode();
    const reviewId = await insertPendingReview(epId);

    // Deny only the edit action for this test; allow everything else
    // so the route reaches the requireRbac gate cleanly.
    (rbacEngine.hasPermission as any).mockImplementation(async (
      _u: number, _o: number, _m: string, _s: any, _t: any, action: string,
    ) => ({ allowed: action !== "edit" }));

    // Use a non-admin role token so requireRbac does not bypass the
    // hasPermission check (super_admin / org_admin are bypassed).
    const denyToken = jwt.sign(
      {
        userId: USER_ID,
        username: `phy-deny-${TAG}`,
        role: "physiotherapist",
        branchId: BRANCH_ID,
        orgId: ORG_ID,
        sessionId: 1,
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );

    const res = await request()
      .put(`/api/physio/reviews/${reviewId}/reschedule`)
      .set("Authorization", `Bearer ${denyToken}`)
      .send({ scheduledDate: "2026-07-15" });

    expect(res.status).toBe(403);
    // Row must remain at its original scheduled_date.
    const row = await db.execute<{ scheduled_date: string }>(sql`
      SELECT scheduled_date::text AS scheduled_date
        FROM physio_progress_reviews WHERE id = ${reviewId}
    `);
    expect(row.rows[0]!.scheduled_date).toBe("2026-06-01");
  });

  it("returns 404 NOT_FOUND for an id that does not exist for this org", async () => {
    const res = await request()
      .put(`/api/physio/reviews/9999999/reschedule`)
      .set("Authorization", `Bearer ${token}`)
      .send({ scheduledDate: "2026-07-15" });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
  });
});
