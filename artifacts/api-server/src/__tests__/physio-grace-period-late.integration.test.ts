/**
 * Physiotherapy grace-period late check-in tagging (Task #1092).
 *
 * Wires the configured `physioGracePeriodMinutes` setting into the
 * physio booking / check-in flow:
 *   - When a session note is created with `attendanceStatus='present'`
 *     and the recorded `sessionTime` is more than the grace window
 *     past the matching scheduled appointment's `start_time`, the
 *     server auto-promotes the session to `late` and pins
 *     `late_by_minutes` onto the appointment.
 *   - On-time check-ins inside the window stay `present` with NULL
 *     `late_by_minutes`.
 *   - The grace threshold comes from
 *     `getPhysioSettings(orgId).physioGracePeriodMinutes` and editing
 *     the setting changes the cutoff.
 *   - PUT /sessions re-evaluates lateness when the time/attendance
 *     fields change, including dropping a `late` session back to
 *     `present` when the time moves inside the window.
 *   - Episode counters (`sessions_completed`) treat `late` as
 *     attended.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
// Keep TAG short so derived values (e.g. patients.mrn varchar(20)) stay
// inside their column limits. `${process.pid}` alone is enough to
// disambiguate parallel test runs.
const TAG = `92${process.pid}`;

// Namespaced into the 1_092_xxx range so cleanup is precise and
// fixtures don't collide with other physio tests.
const ORG_ID = 1_092_001;
const BRANCH_ID = 1_092_991;
const DOCTOR_ID = 1_092_701;
const PATIENT_ID = 1_092_801;
const DEPT_ID = 1_092_501;

let app: any;
let request: any;
let token = "";
let userId = 0;
let sessionId = 0;

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();
  // Some test environments only have `org_settings.id` (the orgs PK),
  // while production has the `org_id` column the physio settings
  // helpers write to. Add it idempotently so updatePhysioSettings can
  // INSERT … ON CONFLICT (org_id) without crashing the suite.
  await db.execute(sql`
    ALTER TABLE org_settings
      ADD COLUMN IF NOT EXISTS org_id INTEGER
  `);
  // ON CONFLICT (org_id) needs a non-partial unique index. NULL
  // values in unique indexes are not de-duplicated by Postgres so
  // pre-existing rows with NULL org_id (the orgs PK convention) do
  // not block creation here.
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS org_settings_org_id_unique_idx
      ON org_settings(org_id)
  `);
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Late Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Late', 'Phys', 'Physiotherapy', ${DEPT_ID}, '+10000001092',
            ${`PHY-LT-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-${TAG}`}, 'Late', 'Patient', '1990-01-01',
            'other', '+19999991092', ${`p1092@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    physioGracePeriodMinutes: 10,
  });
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

async function createAppointment(args: {
  episodeId: number;
  date: string;
  startTime: string;
}): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_appointments
      (org_id, branch_id, episode_id, patient_id, physio_id, appointment_type,
       appointment_date, start_time, duration_minutes, appointment_status)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${args.episodeId}, ${PATIENT_ID}, ${DOCTOR_ID},
       'session', ${args.date}, ${args.startTime}, 30, 'scheduled')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function fetchAppointment(id: number): Promise<{
  late_by_minutes: number | null;
  session_note_id: number | null;
} | null> {
  const r = await db.execute(sql`
    SELECT late_by_minutes, session_note_id
      FROM physio_appointments
     WHERE id = ${id}
  `);
  return ((r as unknown as { rows: Array<Record<string, unknown>> }).rows[0] as any) ?? null;
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`
    DELETE FROM physio_session_notes
     WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM physio_appointments
     WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM physio_care_episodes
     WHERE org_id = ${ORG_ID};
  `);
  // Reset the grace setting between tests so each test starts from
  // the documented default.
  await updatePhysioSettings(ORG_ID, {
    physioGracePeriodMinutes: 10,

  });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();
  // requireAuth needs a real auth_users + auth_sessions row backing the
  // JWT, so we provision one rather than minting an unbacked token.
  const u = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`phy-${TAG}`}, 'x', 'Physio Late', 'physiotherapist', NULL, true)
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
  if (sessionId) {
    await db
      .execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId};`)
      .catch(() => {});
  }
  if (userId) {
    await db
      .execute(sql`DELETE FROM auth_users WHERE id = ${userId};`)
      .catch(() => {});
  }
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
});

describe("Task #1092 — physio grace-period late tagging", () => {
  it("auto-promotes present → late and stamps late_by_minutes when check-in exceeds the grace window", async () => {
    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const apptId = await createAppointment({
      episodeId: epId,
      date: today,
      startTime: "09:00:00",
    });

    // Default grace = 10 min. Check in at 09:25 → 25 min late > 10 ⇒ late.
    const res = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "09:25",
        attendanceStatus: "present",
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.attendanceStatus).toBe("late");

    const appt = await fetchAppointment(apptId);
    expect(appt).not.toBeNull();
    expect(appt!.late_by_minutes).toBe(25);
    expect(appt!.session_note_id).toBe(Number(res.body.id));

    // Episode counter — `late` still counts as attended.
    const epRow = await db.execute<{ sessions_completed: number }>(sql`
      SELECT sessions_completed FROM physio_care_episodes WHERE id = ${epId}
    `);
    expect(Number(epRow.rows[0]!.sessions_completed)).toBe(1);
  });

  it("keeps present and leaves late_by_minutes NULL when check-in is inside the grace window", async () => {
    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const apptId = await createAppointment({
      episodeId: epId,
      date: today,
      startTime: "10:00:00",
    });

    // Default grace = 10 min. Check in at 10:08 → inside window ⇒ on-time.
    const res = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "10:08",
        attendanceStatus: "present",
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.attendanceStatus).toBe("present");

    const appt = await fetchAppointment(apptId);
    expect(appt!.late_by_minutes).toBeNull();
    expect(appt!.session_note_id).toBe(Number(res.body.id));
  });

  it("uses the org's configured physioGracePeriodMinutes as the threshold", async () => {
    // Widen the grace window so a 25-minute-late check-in is on-time.
    await updatePhysioSettings(ORG_ID, {
      physioGracePeriodMinutes: 30,
  
    });

    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const apptId = await createAppointment({
      episodeId: epId,
      date: today,
      startTime: "11:00:00",
    });

    const res = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "11:25",
        attendanceStatus: "present",
      });
    expect(res.status).toBe(201);
    expect(res.body.attendanceStatus).toBe("present");

    const appt = await fetchAppointment(apptId);
    expect(appt!.late_by_minutes).toBeNull();
  });

  it("PUT /sessions re-evaluates lateness when the session time changes", async () => {
    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const apptId = await createAppointment({
      episodeId: epId,
      date: today,
      startTime: "14:00:00",
    });

    // Start on-time, then push the time past the grace window.
    const create = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "14:05",
        attendanceStatus: "present",
      });
    expect(create.status).toBe(201);
    expect(create.body.attendanceStatus).toBe("present");

    const sid = Number(create.body.id);
    const update = await request()
      .put(`/api/physio/sessions/${sid}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ sessionTime: "14:40" });
    expect(update.status, JSON.stringify(update.body)).toBe(200);
    expect(update.body.attendanceStatus).toBe("late");

    const appt = await fetchAppointment(apptId);
    expect(appt!.late_by_minutes).toBe(40);

    // Pulling the time back inside the window drops it back to on-time.
    const fix = await request()
      .put(`/api/physio/sessions/${sid}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ sessionTime: "14:07" });
    expect(fix.status).toBe(200);
    expect(fix.body.attendanceStatus).toBe("present");

    const appt2 = await fetchAppointment(apptId);
    expect(appt2!.late_by_minutes).toBeNull();
  });

  it("does nothing when there is no matching scheduled appointment", async () => {
    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    // No appointment created — session note is a walk-in.

    const res = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "16:30",
        attendanceStatus: "present",
      });
    expect(res.status).toBe(201);
    // Without an appointment to compare against, attendance stays as
    // the caller submitted it.
    expect(res.body.attendanceStatus).toBe("present");
  });
});
