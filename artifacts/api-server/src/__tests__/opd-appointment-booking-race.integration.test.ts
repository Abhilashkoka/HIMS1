import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
// Branch.code column is varchar(20) in this DB; keep TAG short so derived
// codes ("<TAG>-A", "<TAG>-B") fit inside the limit.
const TAG = `aprc${process.pid}`;

let app: any;
let request: any;

let branchAId = 0;
let branchBId = 0;
let branchAUserId = 0;
let branchBUserId = 0;
let branchAUserSessionId = 0;
let branchBUserSessionId = 0;
let aToken = "";
let bToken = "";

let doctorId = 0;
let scheduleAId = 0;
let scheduleBId = 0;
let patientIds: number[] = [];
const APPT_DATE = "2099-04-15"; // far-future Wednesday so day_of_week=3

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

function tokenFor(userId: number, username: string, role: string, branchId: number, sessionId: number) {
  return jwt.sign({ userId, username, role, branchId, sessionId, orgId: 1 }, JWT_SECRET, { expiresIn: "1h" });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message, err?.stack?.split("\n").slice(0, 3).join(" | "));
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Two branches with distinct codes (so per-branch appointment numbers are
  // visibly different).
  const ba = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${TAG + "-A"}, ${TAG + " A"}, 'branch', true) RETURNING id
  `);
  branchAId = Number((ba.rows[0] as any).id);
  const bb = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${TAG + "-B"}, ${TAG + " B"}, 'branch', true) RETURNING id
  `);
  branchBId = Number((bb.rows[0] as any).id);

  // Branch users + sessions + JWT
  const ua = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-uA"}, 'x', ${TAG + "-uA"}, 'reception', ${branchAId}, true) RETURNING id
  `);
  branchAUserId = Number((ua.rows[0] as any).id);
  const ub = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-uB"}, 'x', ${TAG + "-uB"}, 'reception', ${branchBId}, true) RETURNING id
  `);
  branchBUserId = Number((ub.rows[0] as any).id);

  const sa = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${branchAUserId}, ${branchAId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  branchAUserSessionId = Number((sa.rows[0] as any).id);
  const sb = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${branchBUserId}, ${branchBId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  branchBUserSessionId = Number((sb.rows[0] as any).id);

  aToken = tokenFor(branchAUserId, `${TAG}-uA`, "reception", branchAId, branchAUserSessionId);
  bToken = tokenFor(branchBUserId, `${TAG}-uB`, "reception", branchBId, branchBUserSessionId);

  // Doctor + per-branch schedules. The schedule covers the whole day so
  // multiple slot_starts are valid for booking under day_of_week=3.
  const dep = await exec(sql`
    INSERT INTO departments (name, description) VALUES (${TAG + "-dep"}, 'race') RETURNING id
  `).catch(async () =>
    exec(sql`INSERT INTO departments (name) VALUES (${TAG + "-dep"}) RETURNING id`),
  );
  const depId = Number((dep.rows[0] as any).id);
  const doc = await exec(sql`
    INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
    VALUES (${"Doc"}, ${TAG}, 'gen', ${depId}, '111', ${TAG + "-lic"}, true) RETURNING id
  `);
  doctorId = Number((doc.rows[0] as any).id);

  // day_of_week=3 (Wednesday) for 2099-04-15
  const schA = await exec(sql`
    INSERT INTO doctor_opd_schedules
      (doctor_id, branch_id, department_id, day_of_week, slot_start, slot_end,
       slot_duration_min, max_patients_per_slot, is_active)
    VALUES (${doctorId}, ${branchAId}, ${depId}, 3, '09:00:00', '17:00:00', 15, 5, true)
    RETURNING id
  `);
  scheduleAId = Number((schA.rows[0] as any).id);
  const schB = await exec(sql`
    INSERT INTO doctor_opd_schedules
      (doctor_id, branch_id, department_id, day_of_week, slot_start, slot_end,
       slot_duration_min, max_patients_per_slot, is_active)
    VALUES (${doctorId}, ${branchBId}, ${depId}, 3, '09:00:00', '17:00:00', 15, 5, true)
    RETURNING id
  `);
  scheduleBId = Number((schB.rows[0] as any).id);

  // Eight patients to cover the concurrent bookings.
  for (let i = 0; i < 8; i++) {
    const p = await exec(sql`
      INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
      VALUES (${TAG + "-p" + i}, ${"Pat"}, ${"Race" + i}, '1990-01-01', 'M', '0000000000', 'active', ${branchAId})
      RETURNING id
    `);
    patientIds.push(Number((p.rows[0] as any).id));
  }
});

afterAll(async () => {
  await exec(sql`DELETE FROM opd_appointments WHERE doctor_id = ${doctorId}`).catch(() => {});
  await exec(sql`DELETE FROM doctor_opd_schedules WHERE doctor_id = ${doctorId}`).catch(() => {});
  await exec(sql`DELETE FROM doctors WHERE id = ${doctorId}`).catch(() => {});
  await exec(sql`DELETE FROM patients WHERE id = ANY(${patientIds}::int[])`).catch(() => {});
  await exec(sql`DELETE FROM opd_appointment_branch_counters WHERE branch_id IN (${branchAId}, ${branchBId})`).catch(() => {});
  await exec(sql`DELETE FROM auth_sessions WHERE id IN (${branchAUserSessionId}, ${branchBUserSessionId})`).catch(() => {});
  await exec(sql`DELETE FROM auth_users WHERE id IN (${branchAUserId}, ${branchBUserId})`).catch(() => {});
  await exec(sql`DELETE FROM auth_branches WHERE id IN (${branchAId}, ${branchBId})`).catch(() => {});
  await pool.end();
}, 60000);

function post(path: string, token: string, body: any) {
  return request().post(path).set("Authorization", `Bearer ${token}`).send(body);
}

describe("OPD booking race-safety (Task #90)", () => {
  it("two simultaneous bookings for the same doctor+date in DIFFERENT slots produce DIFFERENT token numbers", async () => {
    // The original bug: advisory lock keyed on doctor|date|slot serialized
    // only same-slot bookings, but token allocation reads MAX(token) over the
    // whole day across all slots — so two parallel bookings in different
    // slots could compute the same MAX+1.
    const [r1, r2] = await Promise.all([
      post("/api/opd/appointments/book", aToken, {
        patient_id: patientIds[0],
        doctor_id: doctorId,
        branch_id: branchAId,
        appointment_date: APPT_DATE,
        slot_start: "09:00:00",
        slot_end: "09:15:00",
      }),
      post("/api/opd/appointments/book", aToken, {
        patient_id: patientIds[1],
        doctor_id: doctorId,
        branch_id: branchAId,
        appointment_date: APPT_DATE,
        slot_start: "09:15:00",
        slot_end: "09:30:00",
      }),
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const t1 = Number(r1.body.token_number);
    const t2 = Number(r2.body.token_number);
    expect(t1).toBeGreaterThan(0);
    expect(t2).toBeGreaterThan(0);
    expect(t1).not.toBe(t2);
  });

  it("many simultaneous bookings into the SAME slot all get distinct token numbers", async () => {
    // Three concurrent bookings into the same slot (capacity = 5). Each must
    // receive a unique token even though they race through the same code path.
    const [a, b, c] = await Promise.all([
      post("/api/opd/appointments/book", aToken, {
        patient_id: patientIds[2],
        doctor_id: doctorId,
        branch_id: branchAId,
        appointment_date: APPT_DATE,
        slot_start: "10:00:00",
        slot_end: "10:15:00",
      }),
      post("/api/opd/appointments/book", aToken, {
        patient_id: patientIds[3],
        doctor_id: doctorId,
        branch_id: branchAId,
        appointment_date: APPT_DATE,
        slot_start: "10:00:00",
        slot_end: "10:15:00",
      }),
      post("/api/opd/appointments/book", aToken, {
        patient_id: patientIds[4],
        doctor_id: doctorId,
        branch_id: branchAId,
        appointment_date: APPT_DATE,
        slot_start: "10:00:00",
        slot_end: "10:15:00",
      }),
    ]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(c.status).toBe(201);
    const tokens = [a.body.token_number, b.body.token_number, c.body.token_number].map(Number);
    expect(new Set(tokens).size).toBe(3);
  });

  it("appointment numbers are predictable per branch (each branch starts at 0000001 and increments densely)", async () => {
    // Branch A's first two bookings above already consumed seq 1 and 2 for
    // branch A. Verify branch B's first booking starts at seq 1 (per-branch
    // counter, not a shared global sequence) — and that A and B do not share
    // the counter.
    const r = await post("/api/opd/appointments/book", bToken, {
      patient_id: patientIds[5],
      doctor_id: doctorId,
      branch_id: branchBId,
      appointment_date: APPT_DATE,
      slot_start: "11:00:00",
      slot_end: "11:15:00",
    });
    expect(r.status).toBe(201);
    const aptNum: string = r.body.appointment_number;
    expect(aptNum).toMatch(new RegExp(`^APT/\\d{4}/${TAG}-B/0000001$`));

    // Branch A's next booking should be its 6th (we made 5 above: 2 in the
    // first test + 3 in the second).
    const r2 = await post("/api/opd/appointments/book", aToken, {
      patient_id: patientIds[6],
      doctor_id: doctorId,
      branch_id: branchAId,
      appointment_date: APPT_DATE,
      slot_start: "11:30:00",
      slot_end: "11:45:00",
    });
    expect(r2.status).toBe(201);
    const aptNumA: string = r2.body.appointment_number;
    expect(aptNumA).toMatch(new RegExp(`^APT/\\d{4}/${TAG}-A/0000006$`));
  });

  it("counter backfill seeds last_seq from existing appointment numbers so the next booking does not collide", async () => {
    // Simulate a database where the legacy global appointment_seq already
    // produced numbers for this branch+year — for example a deployment
    // upgrading from the old code. The new counter table starts at 0, so
    // without a backfill the first post-deploy booking would regenerate
    // APT/<year>/<code>/0000001 and collide on the existing UNIQUE constraint
    // on appointment_number, looping forever on the same value.
    const { bootstrapAppointmentSafety } = await import("../routes/opd-appointments");

    // Pre-seed an existing appointment using a high sequence number for branch B,
    // current year, that did NOT come from the new counter table.
    const year = new Date().getFullYear();
    const fakeNum = `APT/${year}/${TAG}-B/0000099`;
    const seedPatient = patientIds[7];
    await exec(sql`
      INSERT INTO opd_appointments
        (appointment_number, patient_id, doctor_id, branch_id,
         appointment_date, slot_start, slot_end, status, token_number)
      VALUES (${fakeNum}, ${seedPatient}, ${doctorId}, ${branchBId},
              '2099-04-22', '09:00:00', '09:15:00', 'completed', 999)
    `);

    // Reset the counter so we can prove the bootstrap rebuilds it.
    await exec(sql`DELETE FROM opd_appointment_branch_counters WHERE branch_id = ${branchBId} AND year = ${year}`);

    // Re-run the bootstrap (it's idempotent and reads existing rows).
    await bootstrapAppointmentSafety();

    const counterRow = await exec(sql`
      SELECT last_seq FROM opd_appointment_branch_counters
      WHERE branch_id = ${branchBId} AND year = ${year}
    `);
    expect(Number((counterRow.rows[0] as any).last_seq)).toBe(99);

    // Re-running the bootstrap is a no-op (does not double-increment).
    await bootstrapAppointmentSafety();
    const counterRow2 = await exec(sql`
      SELECT last_seq FROM opd_appointment_branch_counters
      WHERE branch_id = ${branchBId} AND year = ${year}
    `);
    expect(Number((counterRow2.rows[0] as any).last_seq)).toBe(99);

    // Clean up the seed row before subsequent tests; the FK from this test's
    // patient is fine to leave but we don't want the orphan appointment row.
    await exec(sql`DELETE FROM opd_appointments WHERE appointment_number = ${fakeNum}`);
  });

  it("token uniqueness is enforced even if a future code path skips the advisory lock (partial unique index)", async () => {
    // Backstop check: insert a row directly (bypassing the route) with a
    // token number that already exists for an active appointment. The unique
    // partial index should reject the insert.
    const existing = await exec(sql`
      SELECT token_number FROM opd_appointments
      WHERE doctor_id = ${doctorId} AND appointment_date = ${APPT_DATE}
        AND status NOT IN ('cancelled','rescheduled')
      ORDER BY token_number LIMIT 1
    `);
    const existingToken = Number((existing.rows[0] as any).token_number);

    let threw = false;
    let errMsg = "";
    let errCode: string | undefined;
    try {
      // Use the raw pool directly so the original Postgres error surfaces
      // with its `.code` intact (drizzle's `db.execute` wraps errors).
      await pool.query(
        `INSERT INTO opd_appointments
          (appointment_number, patient_id, doctor_id, branch_id,
           appointment_date, slot_start, slot_end, status, token_number)
        VALUES ($1, $2, $3, $4, $5, '14:00:00', '14:15:00', 'booked', $6)`,
        [TAG + "-dup", patientIds[7], doctorId, branchAId, APPT_DATE, existingToken],
      );
    } catch (e: any) {
      threw = true;
      errMsg = String(e?.message ?? "");
      errCode = e?.code ?? e?.cause?.code;
    }
    expect(threw).toBe(true);
    // Either the modern code property or the message text proves the partial
    // unique index fired.
    expect(errCode === "23505" || /duplicate key/i.test(errMsg)).toBe(true);
  });
});
