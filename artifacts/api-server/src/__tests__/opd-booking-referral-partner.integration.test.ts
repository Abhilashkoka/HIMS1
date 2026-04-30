import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Task #89: bookings tagged with a non-existent referral_partner_id are
 * rejected (404) at the route handler, and a DB-level FK guards against
 * direct INSERTs that would bypass the handler.
 */

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
// Keep TAG short — `appointment_number` is VARCHAR(30) and is built as
// `APT/<YYYY>/<branch.code>/<7-digit-seq>`, so branch.code must stay small.
const TAG = `t89_${process.pid}`;
const ORG_ID = 991_089;

let app: any;
let request: any;
let supertest: any;

let branchId = 0;
let userId = 0;
let sessionId = 0;
let token = "";
let patientId = 0;
let doctorId = 0;
let validPartnerId = 0;
let inactivePartnerId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    // eslint-disable-next-line no-console
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // ── Branch / user / session ───────────────────────────────────────────
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-u`}, 'x', ${`${TAG}-u`}, 'reception_user', ${branchId}, true) RETURNING id
  `);
  userId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionId = Number((s.rows[0] as any).id);
  token = jwt.sign(
    {
      userId,
      username: `${TAG}-u`,
      role: "reception_user",
      branchId,
      sessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // ── Patient ───────────────────────────────────────────────────────────
  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`}, 'Test', 'Patient', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // ── Doctor + department + open schedule covering 10:00-12:00 every day ─
  const dep = await exec(sql`
    INSERT INTO departments (name) VALUES (${`${TAG}-dep`}) RETURNING id
  `);
  const depId = Number((dep.rows[0] as any).id);
  const d = await exec(sql`
    INSERT INTO doctors (first_name, last_name, specialization, department_id, phone, license_number, is_available)
    VALUES ('Doc', ${TAG}, 'gen', ${depId}, '111', ${`${TAG}-lic`}, true) RETURNING id
  `);
  doctorId = Number((d.rows[0] as any).id);

  // Insert a schedule for every day-of-week so any future date works.
  for (let dow = 0; dow < 7; dow++) {
    await exec(sql`
      INSERT INTO doctor_opd_schedules
        (doctor_id, branch_id, department_id, day_of_week, slot_start, slot_end,
         slot_duration_min, max_patients_per_slot, is_active)
      VALUES (${doctorId}, ${branchId}, ${depId}, ${dow}, '10:00', '12:00', 15, 5, true)
      ON CONFLICT (doctor_id, branch_id, day_of_week, slot_start) DO NOTHING
    `);
  }

  // ── Referral partners (one valid + active, one valid + inactive) ──────
  const rp = await exec(sql`
    INSERT INTO referral_partners
      (org_id, branch_id, partner_code, partner_name, partner_type, phone, is_active)
    VALUES (${ORG_ID}, ${branchId}, ${`${TAG}-rp`}, 'Active Partner', 'clinic', '999', true)
    RETURNING id
  `);
  validPartnerId = Number((rp.rows[0] as any).id);

  const rp2 = await exec(sql`
    INSERT INTO referral_partners
      (org_id, branch_id, partner_code, partner_name, partner_type, phone, is_active)
    VALUES (${ORG_ID}, ${branchId}, ${`${TAG}-rp-x`}, 'Inactive Partner', 'clinic', '888', false)
    RETURNING id
  `);
  inactivePartnerId = Number((rp2.rows[0] as any).id);
});

afterAll(async () => {
  // Clean only what this test created (TAG-scoped).
  try {
    await exec(sql`DELETE FROM opd_appointments WHERE patient_id = ${patientId}`);
    await exec(sql`DELETE FROM referral_transactions WHERE patient_id = ${patientId}`);
    await exec(sql`DELETE FROM doctor_opd_schedules WHERE doctor_id = ${doctorId}`);
    await exec(sql`DELETE FROM doctors WHERE id = ${doctorId}`);
    await exec(sql`DELETE FROM referral_partners WHERE id IN (${validPartnerId}, ${inactivePartnerId})`);
    await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
    await exec(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${userId}`);
    await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
  } catch {}
  await pool.end?.().catch(() => {});
});

function dateInDays(offsetDays: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function bookPayload(extra: Record<string, any> = {}) {
  return {
    patient_id: patientId,
    doctor_id: doctorId,
    branch_id: branchId,
    appointment_date: dateInDays(7),
    slot_start: "10:00",
    slot_end: "10:15",
    appointment_type: "new",
    booking_source: "walk_in",
    ...extra,
  };
}

describe("OPD booking — referral_partner_id validation (Task #89)", () => {
  it("rejects a non-existent referral_partner_id with 404 (not a saved appointment)", async () => {
    // Pick an id that absolutely does not exist.
    const ghost = await exec(sql`SELECT COALESCE(MAX(id), 0) + 9999 AS g FROM referral_partners`);
    const ghostId = Number((ghost.rows[0] as any).g);

    const before = await exec(sql`SELECT COUNT(*)::int AS c FROM opd_appointments WHERE patient_id = ${patientId}`);

    const res = await request()
      .post("/api/opd/appointments/book")
      .set("Authorization", `Bearer ${token}`)
      .send(bookPayload({ referral_partner_id: ghostId }));

    expect(res.status).toBe(404);
    expect(res.body?.error).toMatch(/referral partner not found/i);

    const after = await exec(sql`SELECT COUNT(*)::int AS c FROM opd_appointments WHERE patient_id = ${patientId}`);
    expect((after.rows[0] as any).c).toBe((before.rows[0] as any).c);
  });

  it("rejects an inactive referral_partner_id with 400", async () => {
    const before = await exec(sql`SELECT COUNT(*)::int AS c FROM opd_appointments WHERE patient_id = ${patientId}`);

    const res = await request()
      .post("/api/opd/appointments/book")
      .set("Authorization", `Bearer ${token}`)
      .send(bookPayload({ referral_partner_id: inactivePartnerId }));

    expect(res.status).toBe(400);
    expect(res.body?.error).toMatch(/inactive/i);

    const after = await exec(sql`SELECT COUNT(*)::int AS c FROM opd_appointments WHERE patient_id = ${patientId}`);
    expect((after.rows[0] as any).c).toBe((before.rows[0] as any).c);
  });

  it("accepts a booking with a valid, active referral_partner_id", async () => {
    const res = await request()
      .post("/api/opd/appointments/book")
      .set("Authorization", `Bearer ${token}`)
      .send(bookPayload({
        referral_partner_id: validPartnerId,
        appointment_date: dateInDays(8),
        slot_start: "10:15", slot_end: "10:30",
      }));

    expect(res.status).toBe(201);
    expect(Number(res.body?.referral_partner_id)).toBe(validPartnerId);

    const persisted = await exec(sql`
      SELECT referral_partner_id FROM opd_appointments WHERE id = ${res.body.id}
    `);
    expect(Number((persisted.rows[0] as any).referral_partner_id)).toBe(validPartnerId);
  });

  it("accepts a booking with no referral_partner_id (back-compat: walk-ins)", async () => {
    const res = await request()
      .post("/api/opd/appointments/book")
      .set("Authorization", `Bearer ${token}`)
      .send(bookPayload({
        appointment_date: dateInDays(9),
        slot_start: "10:30", slot_end: "10:45",
      }));

    expect(res.status).toBe(201);
    expect(res.body?.referral_partner_id).toBeNull();
  });

  it("has a database-level FK protecting opd_appointments.referral_partner_id", async () => {
    const fk = await exec(sql`
      SELECT pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conname = 'opd_appointments_referral_partner_fk'
    `);
    expect(fk.rows.length).toBe(1);
    const def = String((fk.rows[0] as any).def);
    expect(def).toMatch(/FOREIGN KEY \(referral_partner_id\) REFERENCES referral_partners\(id\)/i);
    expect(def).toMatch(/ON DELETE SET NULL/i);

    // And the FK actually rejects a direct INSERT bypassing the route handler.
    const ghost = await exec(sql`SELECT COALESCE(MAX(id), 0) + 9999 AS g FROM referral_partners`);
    const ghostId = Number((ghost.rows[0] as any).g);
    await expect(
      exec(sql`
        INSERT INTO opd_appointments
          (appointment_number, patient_id, doctor_id, branch_id, appointment_date,
           slot_start, slot_end, status, referral_partner_id)
        VALUES (${`${TAG}-DIRECT`}, ${patientId}, ${doctorId}, ${branchId},
                ${dateInDays(10)}, '11:00', '11:15', 'booked', ${ghostId})
      `),
    ).rejects.toThrow();
  });
});
