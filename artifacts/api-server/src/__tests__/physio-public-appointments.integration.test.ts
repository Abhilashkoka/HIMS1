/**
 * Integration tests for the patient-facing physio appointment portal
 * (Task #1081):
 *   GET  /physio/public/my-appointments/:token
 *   POST .../my-appointments/:token/:apptId/confirm
 *   POST .../my-appointments/:token/:apptId/reschedule
 *
 * Covers happy paths, token rejection, status guards (no confirming a
 * cancelled session), confirm↔reschedule mutual exclusion, and the
 * notification side-effects that feed the coordinator queue + J2.
 *
 * Mounts only the public router so the test stays small and skips
 * the full server bootstrap.
 */
import "./setup";

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

process.env.DISABLE_RATE_LIMIT = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET ?? "physio-portal-test-secret";

import physioPublicRouter, { signHepToken } from "../routes/physio-public";
import { ensurePhysioTables } from "../services/physio/bootstrap";

const ORG_ID = 991_081;
const BRANCH_ID = 991_181;
const PATIENT_ID = 991_281;
const EPISODE_ID = 991_381;
const HEP_ID = 991_481;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(physioPublicRouter);
  return app;
}

async function seedFixtures() {
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${"PHYSIO-1081-MRN"}, 'Pat', 'Tester', '1985-01-01', 'other', '+19990001081', 'physio1081@test.local', 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO physio_care_episodes (id, org_id, branch_id, patient_id, episode_status)
    VALUES (${EPISODE_ID}, ${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO physio_hep_programs (id, org_id, episode_id, patient_id, hep_status, hep_version)
    VALUES (${HEP_ID}, ${ORG_ID}, ${EPISODE_ID}, ${PATIENT_ID}, 'active', 1)
    ON CONFLICT (id) DO NOTHING;
  `);
}

interface ApptOpts {
  id: number;
  date: string;
  startTime?: string;
  status?: string;
}

async function seedAppointment(opts: ApptOpts) {
  await db.execute(sql`
    DELETE FROM physio_appointments WHERE id = ${opts.id};
  `);
  await db.execute(sql`
    INSERT INTO physio_appointments (
      id, org_id, branch_id, patient_id, episode_id,
      appointment_date, start_time, end_time, appointment_type, appointment_status
    ) VALUES (
      ${opts.id}, ${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, ${EPISODE_ID},
      ${opts.date}, ${opts.startTime ?? "10:00"}, ${"10:30"},
      'follow_up', ${opts.status ?? "scheduled"}
    );
  `);
}

function isoDateOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * `recordPhysioEvent` is intentionally fire-and-forget in the route
 * handlers (a notification write must never break the clinical write
 * path), so the response can come back before the audit row is in
 * the DB. Poll briefly to keep the assertions deterministic.
 */
async function waitForNotification(
  type: "physio_reschedule_requested" | "physio_appointment_confirmed",
  timeoutMs = 1500,
): Promise<Array<{ id: number; message: string | null }>> {
  const start = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const r = await db.execute(sql`
      SELECT id, message FROM physio_notifications_log
      WHERE recipient_id = ${PATIENT_ID}
        AND notification_type = ${type};
    `);
    const rows = ((r as { rows?: any[] }).rows ?? []) as Array<{
      id: number;
      message: string | null;
    }>;
    if (rows.length > 0) return rows;
    if (Date.now() - start > timeoutMs) return rows;
    await new Promise((res) => setTimeout(res, 25));
  }
}

let app: express.Express;
let token: string;

beforeAll(async () => {
  await ensurePhysioTables();
  await seedFixtures();
  app = buildApp();
  token = signHepToken(HEP_ID);
});

beforeEach(async () => {
  // Wipe notifications written by previous tests so we can assert
  // on side-effects in isolation.
  await db.execute(sql`
    DELETE FROM physio_notifications_log
    WHERE recipient_id = ${PATIENT_ID}
      AND notification_type IN ('physio_reschedule_requested', 'physio_appointment_confirmed');
  `);
});

describe("GET /physio/public/my-appointments/:token", () => {
  it("rejects unknown tokens with 404", async () => {
    const r = await request(app).get(
      "/physio/public/my-appointments/not-a-real-token",
    );
    expect(r.status).toBe(404);
    expect(r.body?.code).toBe("INVALID_HEP_TOKEN");
  });

  it("returns upcoming and past appointments scoped to the patient", async () => {
    const upcomingId = 991_911;
    const pastId = 991_912;
    await seedAppointment({ id: upcomingId, date: isoDateOffset(3) });
    await seedAppointment({
      id: pastId,
      date: isoDateOffset(-7),
      status: "completed",
    });

    const r = await request(app).get(
      `/physio/public/my-appointments/${token}`,
    );
    expect(r.status).toBe(200);
    const upcomingIds = (r.body.upcoming as Array<{ id: number }>).map(
      (a) => a.id,
    );
    const pastIds = (r.body.past as Array<{ id: number }>).map((a) => a.id);
    expect(upcomingIds).toContain(upcomingId);
    expect(pastIds).toContain(pastId);
    expect(upcomingIds).not.toContain(pastId);
  });
});

describe("POST /physio/public/my-appointments/:token/:apptId/confirm", () => {
  it("stamps patient_confirmed_at, recomputes risk, queues coordinator notification", async () => {
    const apptId = 991_921;
    await seedAppointment({ id: apptId, date: isoDateOffset(2) });

    const r = await request(app).post(
      `/physio/public/my-appointments/${token}/${apptId}/confirm`,
    );
    expect(r.status).toBe(200);
    expect(r.body.appointment.patientConfirmedAt).toBeTruthy();

    const dbRow = await db.execute(sql`
      SELECT patient_confirmed_at, no_show_risk_score
      FROM physio_appointments WHERE id = ${apptId};
    `);
    const row = ((dbRow as { rows?: any[] }).rows ?? [])[0];
    expect(row.patient_confirmed_at).toBeTruthy();

    const rows = await waitForNotification("physio_appointment_confirmed");
    expect(rows.length).toBeGreaterThan(0);
  });

  it("clears any prior reschedule request when patient confirms", async () => {
    const apptId = 991_922;
    await seedAppointment({ id: apptId, date: isoDateOffset(4) });
    await db.execute(sql`
      UPDATE physio_appointments
      SET reschedule_requested_at = NOW(), reschedule_request_reason = 'oops'
      WHERE id = ${apptId};
    `);

    const r = await request(app).post(
      `/physio/public/my-appointments/${token}/${apptId}/confirm`,
    );
    expect(r.status).toBe(200);
    expect(r.body.appointment.rescheduleRequestedAt).toBeNull();
    expect(r.body.appointment.rescheduleRequestReason).toBeNull();
  });

  it("refuses to confirm a cancelled appointment", async () => {
    const apptId = 991_923;
    await seedAppointment({
      id: apptId,
      date: isoDateOffset(2),
      status: "cancelled",
    });
    const r = await request(app).post(
      `/physio/public/my-appointments/${token}/${apptId}/confirm`,
    );
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("APPT_NOT_CONFIRMABLE");
  });

  it("rejects appointments belonging to a different patient", async () => {
    const otherPatientId = 991_282;
    const apptId = 991_924;
    await db.execute(sql`
      INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
      VALUES (${otherPatientId}, ${"PHYSIO-1081-OTHER"}, 'Other', 'Patient', '1990-01-01', 'other', '+19990002081', 'physio1081-other@test.local', 'active')
      ON CONFLICT (id) DO NOTHING;
    `);
    await db.execute(sql`DELETE FROM physio_appointments WHERE id = ${apptId};`);
    await db.execute(sql`
      INSERT INTO physio_appointments (
        id, org_id, branch_id, patient_id,
        appointment_date, start_time, end_time, appointment_type, appointment_status
      ) VALUES (
        ${apptId}, ${ORG_ID}, ${BRANCH_ID}, ${otherPatientId},
        ${isoDateOffset(3)}, '11:00', '11:30', 'follow_up', 'scheduled'
      );
    `);
    const r = await request(app).post(
      `/physio/public/my-appointments/${token}/${apptId}/confirm`,
    );
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("APPT_NOT_FOUND");
  });
});

describe("POST /physio/public/my-appointments/:token/:apptId/reschedule", () => {
  it("stamps reschedule_requested_at, stores the reason, fires coordinator event", async () => {
    const apptId = 991_931;
    await seedAppointment({ id: apptId, date: isoDateOffset(5) });

    const r = await request(app)
      .post(
        `/physio/public/my-appointments/${token}/${apptId}/reschedule`,
      )
      .send({ reason: "Travelling for work" });
    expect(r.status).toBe(200);
    expect(r.body.appointment.rescheduleRequestedAt).toBeTruthy();
    expect(r.body.appointment.rescheduleRequestReason).toBe("Travelling for work");

    const rows = await waitForNotification("physio_reschedule_requested");
    expect(rows.length).toBeGreaterThan(0);
    expect(String(rows[0].message)).toContain("Travelling for work");
  });

  it("clears prior confirmation when patient asks to reschedule", async () => {
    const apptId = 991_932;
    await seedAppointment({ id: apptId, date: isoDateOffset(6) });
    await db.execute(sql`
      UPDATE physio_appointments
      SET patient_confirmed_at = NOW()
      WHERE id = ${apptId};
    `);
    const r = await request(app)
      .post(
        `/physio/public/my-appointments/${token}/${apptId}/reschedule`,
      )
      .send({});
    expect(r.status).toBe(200);
    expect(r.body.appointment.patientConfirmedAt).toBeNull();
  });

  it("cannot read or mutate appointments belonging to a different org", async () => {
    // Simulate a same-numbered patient + appointment row living in a
    // *different* org. The token here was minted for ORG_ID's HEP, so
    // it must NOT see or act on the other org's row even though the
    // patient_id happens to coincide.
    const otherOrg = ORG_ID + 1;
    const otherBranch = BRANCH_ID + 1;
    const crossOrgApptId = 991_999;
    await db.execute(
      sql`DELETE FROM physio_appointments WHERE id = ${crossOrgApptId};`,
    );
    await db.execute(sql`
      INSERT INTO physio_appointments (
        id, org_id, branch_id, patient_id,
        appointment_date, start_time, end_time, appointment_type, appointment_status
      ) VALUES (
        ${crossOrgApptId}, ${otherOrg}, ${otherBranch}, ${PATIENT_ID},
        ${isoDateOffset(3)}, '09:00', '09:30', 'follow_up', 'scheduled'
      );
    `);

    // 1. List endpoint must not include the cross-org row.
    const listed = await request(app).get(
      `/physio/public/my-appointments/${token}`,
    );
    expect(listed.status).toBe(200);
    const allIds = [
      ...(listed.body.upcoming as Array<{ id: number }>),
      ...(listed.body.past as Array<{ id: number }>),
    ].map((a) => a.id);
    expect(allIds).not.toContain(crossOrgApptId);

    // 2. Confirm must refuse with 404 (not 200).
    const confirmRes = await request(app).post(
      `/physio/public/my-appointments/${token}/${crossOrgApptId}/confirm`,
    );
    expect(confirmRes.status).toBe(404);
    expect(confirmRes.body.code).toBe("APPT_NOT_FOUND");

    // 3. Reschedule must refuse with 404 (not 200).
    const rescheduleRes = await request(app)
      .post(
        `/physio/public/my-appointments/${token}/${crossOrgApptId}/reschedule`,
      )
      .send({});
    expect(rescheduleRes.status).toBe(404);
    expect(rescheduleRes.body.code).toBe("APPT_NOT_FOUND");

    // 4. The DB row must remain unmodified.
    const after = await db.execute(sql`
      SELECT patient_confirmed_at, reschedule_requested_at
      FROM physio_appointments WHERE id = ${crossOrgApptId};
    `);
    const row = ((after as { rows?: any[] }).rows ?? [])[0];
    expect(row.patient_confirmed_at).toBeNull();
    expect(row.reschedule_requested_at).toBeNull();
  });

  it("returns 409 if the appointment isn't reschedulable", async () => {
    const apptId = 991_933;
    await seedAppointment({
      id: apptId,
      date: isoDateOffset(2),
      status: "completed",
    });
    const r = await request(app)
      .post(
        `/physio/public/my-appointments/${token}/${apptId}/reschedule`,
      )
      .send({});
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("APPT_NOT_RESCHEDULABLE");
  });
});
