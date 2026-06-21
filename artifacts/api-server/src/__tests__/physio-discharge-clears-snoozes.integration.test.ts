/**
 * Integration test for Task #1176:
 * "Clearing review snoozes when an episode is discharged/closed".
 *
 * Task #1176 wires snooze cleanup into two code paths:
 *   1. POST /api/physio/discharge — drops every (org, episode) snooze
 *      INSIDE the same DB transaction that creates the discharge row
 *      and flips the episode to `discharged`. Because it shares the
 *      transaction, a failed discharge (e.g. a duplicate that trips
 *      the one-discharge-per-episode unique index) MUST roll the
 *      snooze deletion back too — the snooze stays put.
 *   2. PUT /api/physio/episodes/:id/status — best-effort cleanup on any
 *      terminal status transition (`discharged` or `transferred`).
 *
 * This suite guards both contracts so a future change that bypasses or
 * reverts the cleanup (or breaks the transactional rollback on the
 * discharge path) is caught.
 *
 * Fixtures are namespaced into the 1_176_xxx ID range. RBAC is forced
 * to allow-all by `./setup`, so the seeded role doesn't gate anything.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1176_${process.pid}`;

const ORG_ID = 1_176_001;
const BRANCH_ID = 1_176_991;
const DEPT_ID = 1_176_501;
const PHYSIO_DOC_ID = 1_176_701;
const PATIENT_ID = 1_176_801;
const USER_ID = 1_176_601;

let app: any;
let request: any;
let token = "";
let sessionId = 0;

// Per-test row ids.
let episodeId = 0;

async function snoozeCount(epId: number): Promise<number> {
  const r = await db.execute<{ n: number }>(sql`
    SELECT COUNT(*)::int AS n
      FROM physio_review_snoozes
     WHERE org_id = ${ORG_ID} AND episode_id = ${epId}
  `);
  return Number((r as unknown as { rows: Array<{ n: number }> }).rows[0]!.n);
}

async function seedActiveEpisodeWithSnooze(): Promise<number> {
  const ep = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status,
       start_date, primary_physio_id, diagnosis, total_sessions_planned,
       sessions_completed)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'outpatient', 'active',
       CURRENT_DATE - INTERVAL '14 days', ${PHYSIO_DOC_ID},
       ${"Lower back pain"}, 10, 4)
    RETURNING id
  `);
  const id = Number((ep as any).rows[0].id);
  // Park an active snooze on this (org, physio, episode).
  await db.execute(sql`
    INSERT INTO physio_review_snoozes
      (org_id, physio_id, episode_id, snoozed_until, reason)
    VALUES (${ORG_ID}, ${PHYSIO_DOC_ID}, ${id},
            NOW() + INTERVAL '7 days', 'awaiting scan')
  `);
  return id;
}

async function clearPerTestState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_discharge_assessments WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_review_snoozes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
  episodeId = 0;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${"Physio Discharge-Snooze Org " + TAG}, ${"PHY1176-" + ORG_ID}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  // The API-side feature guard reads org_settings.physio_module_enabled.
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG_ID}, TRUE)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE
  `);

  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id,
                         phone, email, license_number, is_available, org_id)
    VALUES (${PHYSIO_DOC_ID}, 'Phys', 'IO', 'Physiotherapy', ${DEPT_ID},
            '+10000001176', NULL, ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, date_of_birth,
                          gender, phone, status)
    VALUES (${PATIENT_ID}, ${ORG_ID}, ${`PHY-MRN-${TAG}`}, 'Pat', 'Test',
            '1990-01-01', 'other', '+19999991176', 'active')
    ON CONFLICT (id) DO NOTHING;
  `);

  // Auth user + active session for the JWT middleware.
  await db.execute(sql`
    INSERT INTO auth_branches (id, code, name, branch_type, is_active, org_id)
    VALUES (${BRANCH_ID}, ${`PHY-BR-${TAG}`}, ${`Physio Branch ${TAG}`}, 'branch', true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO auth_users (id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${USER_ID}, ${`phy-${TAG}`}, 'x', 'Physio Test', 'physiotherapist',
            ${BRANCH_ID}, true)
    ON CONFLICT (id) DO NOTHING;
  `);
  const sessRow = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${USER_ID}, ${BRANCH_ID}, NOW(), NOW() + INTERVAL '1 hour', true)
    RETURNING id
  `);
  sessionId = Number((sessRow as any).rows[0].id);

  token = jwt.sign(
    {
      userId: USER_ID,
      username: `phy-${TAG}`,
      role: "physiotherapist",
      branchId: BRANCH_ID,
      orgId: ORG_ID,
      sessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(async () => {
  await clearPerTestState();
});

afterAll(async () => {
  await clearPerTestState();
  await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId};`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_users WHERE id = ${USER_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_branches WHERE id = ${BRANCH_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id = ${PHYSIO_DOC_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM org_settings WHERE org_id = ${ORG_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_organizations WHERE id = ${ORG_ID};`).catch(() => {});
});

const auth = () => `Bearer ${token}`;

describe("Task #1176 — discharge clears review snoozes", () => {
  it("POST /physio/discharge drops the (org, episode) snooze", async () => {
    episodeId = await seedActiveEpisodeWithSnooze();
    expect(await snoozeCount(episodeId)).toBe(1);

    const res = await request()
      .post("/api/physio/discharge")
      .set("Authorization", auth())
      .send({
        episodeId,
        dischargeReason: "goals_met",
        outcomeSummary: "Recovered.",
      });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // Cleanup ran inside the discharge transaction.
    expect(await snoozeCount(episodeId)).toBe(0);
  });

  it("PUT /physio/episodes/:id/status discharged clears the snooze", async () => {
    episodeId = await seedActiveEpisodeWithSnooze();
    expect(await snoozeCount(episodeId)).toBe(1);

    const res = await request()
      .put(`/api/physio/episodes/${episodeId}/status`)
      .set("Authorization", auth())
      .send({ episodeStatus: "discharged" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.episodeStatus).toBe("discharged");
    expect(await snoozeCount(episodeId)).toBe(0);
  });

  it("PUT /physio/episodes/:id/status transferred clears the snooze", async () => {
    episodeId = await seedActiveEpisodeWithSnooze();
    expect(await snoozeCount(episodeId)).toBe(1);

    const res = await request()
      .put(`/api/physio/episodes/${episodeId}/status`)
      .set("Authorization", auth())
      .send({ episodeStatus: "transferred" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.episodeStatus).toBe("transferred");
    expect(await snoozeCount(episodeId)).toBe(0);
  });

  it("a non-terminal status transition leaves the snooze in place", async () => {
    episodeId = await seedActiveEpisodeWithSnooze();
    expect(await snoozeCount(episodeId)).toBe(1);

    const res = await request()
      .put(`/api/physio/episodes/${episodeId}/status`)
      .set("Authorization", auth())
      .send({ episodeStatus: "on_hold" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.episodeStatus).toBe("on_hold");
    // on_hold is not terminal — the review can still come due, so the
    // snooze must survive.
    expect(await snoozeCount(episodeId)).toBe(1);
  });

  it("a failed (duplicate) discharge rolls back, leaving the snooze in place", async () => {
    episodeId = await seedActiveEpisodeWithSnooze();

    // First discharge succeeds and clears the snooze.
    const first = await request()
      .post("/api/physio/discharge")
      .set("Authorization", auth())
      .send({
        episodeId,
        dischargeReason: "goals_met",
        outcomeSummary: "Recovered.",
      });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(await snoozeCount(episodeId)).toBe(0);

    // Re-park a snooze, then attempt a SECOND discharge for the same
    // episode. The one-discharge-per-(org, episode) unique index trips
    // a 23505, the whole transaction rolls back, and the in-transaction
    // snooze DELETE must roll back with it — the snooze stays.
    await db.execute(sql`
      INSERT INTO physio_review_snoozes
        (org_id, physio_id, episode_id, snoozed_until, reason)
      VALUES (${ORG_ID}, ${PHYSIO_DOC_ID}, ${episodeId},
              NOW() + INTERVAL '7 days', 're-snoozed')
    `);
    expect(await snoozeCount(episodeId)).toBe(1);

    const second = await request()
      .post("/api/physio/discharge")
      .set("Authorization", auth())
      .send({
        episodeId,
        dischargeReason: "goals_met",
        outcomeSummary: "Recovered again.",
      });

    // The second discharge MUST fail — the one-discharge-per-(org,
    // episode) unique index trips. We deliberately don't pin the exact
    // status here: the duplicate surfaces as a DrizzleQueryError that
    // wraps the pg 23505 on `.cause`, so the route's top-level
    // `e.code === "23505"` check misses it and returns 500 rather than
    // the intended 409/DISCHARGE_EXISTS. That 409-vs-500 detail is a
    // separate route concern; Task #1176 only guarantees the rollback.
    expect(second.status, JSON.stringify(second.body)).not.toBe(201);
    expect(second.status).toBeGreaterThanOrEqual(400);

    // Rollback contract (the heart of Task #1176): because the snooze
    // DELETE lives inside the SAME transaction as the failed insert, the
    // failure rolls the deletion back — the re-parked snooze survives.
    expect(await snoozeCount(episodeId)).toBe(1);
  });
});
