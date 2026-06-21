/**
 * Physiotherapy HEP in-place edit integration test (Task #1078).
 *
 * PUT /api/physio/hep/:id now accepts an optional `exercises` array.
 * When present, it replaces the line items transactionally on the
 * SAME row (no version bump) — but only while the HEP is `active` and
 * `sent_to_patient = false`. We cover:
 *   1. Header + exercises replaced in place — version stays, the old
 *      exercise rows are gone, the new ones are persisted, and an
 *      audit_trail_tpa row records the swap.
 *   2. A header-only PUT (no `exercises` key) leaves the existing
 *      exercise rows untouched (back-compat).
 *   3. Editing exercises on an already-sent HEP is rejected with 409
 *      HEP_ALREADY_SENT and leaves the rows untouched.
 *   4. Editing a superseded version is rejected with 409 HEP_LOCKED.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1078_${process.pid}`;

const ORG_ID = 1_078_001;
const BRANCH_ID = 1_078_991;
const DOCTOR_ID = 1_078_701;
const PATIENT_ID = 1_078_801;
const DEPT_ID = 1_078_501;

let app: any;
let request: any;
let token = "";
let userId = 0;
let sessionId = 0;

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();
  // audit_trail_tpa.branch_id has an FK to auth_branches(id), and
  // auth_branches.org_id has an FK to auth_organizations(id), so the
  // in-place edit audit write needs a real org + branch row.
  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${`${TAG}-org`}, ${`${TAG.slice(-15)}`}, true)
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO auth_branches (id, org_id, code, name, branch_type, is_active)
    VALUES (${BRANCH_ID}, ${ORG_ID}, ${`${TAG}-br`}, ${`Physio HEP Edit ${TAG}`}, 'branch', true)
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio HEP Edit ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Phys', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001078',
            ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status,
                          registration_branch_id)
    VALUES (${PATIENT_ID}, ${`PHY-MRN-${TAG}`}, 'Asha', 'Patient', '1990-01-01',
            'other', '+19999991078', ${`p1078@test.local`}, 'active', ${BRANCH_ID})
    ON CONFLICT (id) DO UPDATE SET first_name = EXCLUDED.first_name;
  `);
  // The PUT /hep/:id route is gated by physioFeatureGuard, which reads
  // `physio_module_enabled` from org_settings (not module_toggles).
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG_ID}, true)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = true;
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

async function createHep(
  episodeId: number,
  opts: { status?: string; sent?: boolean; version?: number } = {},
): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_hep_programs
      (org_id, episode_id, patient_id, physio_id, hep_name, hep_version, hep_status,
       sent_to_patient)
    VALUES
      (${ORG_ID}, ${episodeId}, ${PATIENT_ID}, ${DOCTOR_ID}, ${`Knee Recovery ${TAG}`},
       ${opts.version ?? 1}, ${opts.status ?? "active"}, ${opts.sent ?? false})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function seedExercise(hepId: number, name: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO physio_hep_exercises (hep_id, exercise_name, sets, reps, display_order)
    VALUES (${hepId}, ${name}, 3, 10, 0)
  `);
}

async function fetchExerciseNames(hepId: number): Promise<string[]> {
  const r = await db.execute(sql`
    SELECT exercise_name FROM physio_hep_exercises
     WHERE hep_id = ${hepId}
     ORDER BY display_order ASC, id ASC
  `);
  return (r as unknown as { rows: Array<{ exercise_name: string }> }).rows.map(
    (x) => x.exercise_name,
  );
}

async function fetchHep(hepId: number) {
  const r = await db.execute(sql`
    SELECT hep_version, hep_status, hep_name FROM physio_hep_programs WHERE id = ${hepId}
  `);
  return (r as unknown as {
    rows: Array<{ hep_version: number; hep_status: string; hep_name: string }>;
  }).rows[0];
}

async function fetchAuditRows(hepId: number) {
  const r = await db.execute(sql`
    SELECT action, field_name, new_value FROM audit_trail_tpa
     WHERE entity_type = 'physio_hep' AND entity_id = ${hepId}
     ORDER BY id ASC
  `);
  return (r as unknown as {
    rows: Array<{ action: string; field_name: string | null; new_value: string | null }>;
  }).rows;
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_hep_exercises
                        WHERE hep_id IN (SELECT id FROM physio_hep_programs WHERE org_id = ${ORG_ID});`);
  // audit_trail_tpa is append-only (immutability trigger), so we never
  // delete from it. Audit assertions key off each test's fresh hep id,
  // so leftover rows from prior tests can't bleed into a new hep id.
  await db.execute(sql`DELETE FROM physio_hep_programs WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();

  const u = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`phy-${TAG}`}, 'x', 'Physio Edit', 'physiotherapist', NULL, true)
    RETURNING id
  `);
  userId = Number(u.rows[0]!.id);
  const s = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionId = Number(s.rows[0]!.id);
  token = jwt.sign(
    {
      userId,
      username: `phy-${TAG}`,
      role: "physiotherapist",
      branchId: null,
      orgId: ORG_ID,
      sessionId,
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
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
});

describe("Task #1078 — physio HEP in-place exercise edit", () => {
  it("replaces exercises in place without bumping the version + writes an audit row", async () => {
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId);
    await seedExercise(hepId, "Old quad set");

    const res = await request()
      .put(`/api/physio/hep/${hepId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        hepName: `Knee Recovery v1.1 ${TAG}`,
        exercises: [
          { exerciseName: "Heel slides", sets: 3, reps: 12, displayOrder: 0 },
          { exerciseName: "Wall squats", sets: 2, reps: 8, displayOrder: 1 },
        ],
      });

    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const hep = await fetchHep(hepId);
    expect(hep!.hep_version).toBe(1); // not bumped
    expect(hep!.hep_status).toBe("active");
    expect(hep!.hep_name).toBe(`Knee Recovery v1.1 ${TAG}`);

    const names = await fetchExerciseNames(hepId);
    expect(names).toEqual(["Heel slides", "Wall squats"]); // old row gone

    const audit = await fetchAuditRows(hepId);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.action).toBe("update");
    expect(audit[0]!.field_name).toBe("exercises");
    expect(audit[0]!.new_value).toContain("2 exercise");
  });

  it("leaves exercises untouched for a header-only PUT (no exercises key) + no audit row", async () => {
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId);
    await seedExercise(hepId, "Keep me");

    const res = await request()
      .put(`/api/physio/hep/${hepId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ overallFrequency: "3x daily" });

    expect(res.status).toBe(200);
    const names = await fetchExerciseNames(hepId);
    expect(names).toEqual(["Keep me"]);
    const audit = await fetchAuditRows(hepId);
    expect(audit).toHaveLength(0);
  });

  it("rejects exercise edits once the HEP has been sent (409 HEP_ALREADY_SENT)", async () => {
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId, { sent: true });
    await seedExercise(hepId, "Locked exercise");

    const res = await request()
      .put(`/api/physio/hep/${hepId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ exercises: [{ exerciseName: "Should not apply" }] });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("HEP_ALREADY_SENT");
    const names = await fetchExerciseNames(hepId);
    expect(names).toEqual(["Locked exercise"]);
  });

  it("rejects edits on a superseded version (409 HEP_LOCKED)", async () => {
    const episodeId = await createEpisode();
    const hepId = await createHep(episodeId, { status: "superseded" });

    const res = await request()
      .put(`/api/physio/hep/${hepId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ exercises: [{ exerciseName: "Nope" }] });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("HEP_LOCKED");
  });
});
