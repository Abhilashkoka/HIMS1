/**
 * Integration tests for patient self-rebook (Task #1102):
 *   GET  /physio/public/my-appointments/:token/:apptId/slots
 *   POST .../my-appointments/:token/:apptId/rebook
 *
 * Covers: listing open slots for the appointment's physio, the
 * physio-unknown fallback (physioAvailable=false), status guards, the
 * happy-path rebook (old appointment cancelled + new confirmed row
 * created), the SLOT_TAKEN re-check race guard, past-slot rejection,
 * and the informational coordinator notification side-effect.
 *
 * Mounts only the public router so the test stays small and skips the
 * full server bootstrap.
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

const ORG_ID = 991_102;
const BRANCH_ID = 991_202;
const PATIENT_ID = 991_302;
const EPISODE_ID = 991_402;
const HEP_ID = 991_502;
// A physio with no other bookings, so the slot grid is fully open.
const PHYSIO_ID = 991_602;
// A second episode + appt whose physio is unknown, to exercise the
// call-me-back fallback path.
const EPISODE_NO_PHYSIO_ID = 991_403;
const HEP_NO_PHYSIO_ID = 991_503;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(physioPublicRouter);
  return app;
}

async function seedFixtures() {
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${"PHYSIO-1102-MRN"}, 'Rebook', 'Tester', '1985-01-01', 'other', '+19990001102', 'physio1102@test.local', 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO physio_care_episodes (id, org_id, branch_id, patient_id, primary_physio_id, episode_status)
    VALUES (${EPISODE_ID}, ${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, ${PHYSIO_ID}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO physio_care_episodes (id, org_id, branch_id, patient_id, episode_status)
    VALUES (${EPISODE_NO_PHYSIO_ID}, ${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO physio_hep_programs (id, org_id, episode_id, patient_id, hep_status, hep_version)
    VALUES (${HEP_ID}, ${ORG_ID}, ${EPISODE_ID}, ${PATIENT_ID}, 'active', 1)
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO physio_hep_programs (id, org_id, episode_id, patient_id, hep_status, hep_version)
    VALUES (${HEP_NO_PHYSIO_ID}, ${ORG_ID}, ${EPISODE_NO_PHYSIO_ID}, ${PATIENT_ID}, 'active', 1)
    ON CONFLICT (id) DO NOTHING;
  `);
}

interface ApptOpts {
  id: number;
  date: string;
  startTime?: string;
  status?: string;
  physioId?: number | null;
  episodeId?: number;
}

async function seedAppointment(opts: ApptOpts) {
  await db.execute(sql`DELETE FROM physio_appointments WHERE id = ${opts.id};`);
  await db.execute(sql`
    INSERT INTO physio_appointments (
      id, org_id, branch_id, patient_id, episode_id, physio_id,
      appointment_date, start_time, end_time, appointment_type, appointment_status
    ) VALUES (
      ${opts.id}, ${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID},
      ${opts.episodeId ?? EPISODE_ID}, ${opts.physioId === undefined ? PHYSIO_ID : opts.physioId},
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

async function waitForNotification(
  type: "physio_self_rebooked",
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
let tokenNoPhysio: string;

beforeAll(async () => {
  await ensurePhysioTables();
  await seedFixtures();
  app = buildApp();
  token = signHepToken(HEP_ID);
  tokenNoPhysio = signHepToken(HEP_NO_PHYSIO_ID);
});

beforeEach(async () => {
  await db.execute(sql`
    DELETE FROM physio_notifications_log
    WHERE recipient_id = ${PATIENT_ID}
      AND notification_type = 'physio_self_rebooked';
  `);
  // Clear out any stray bookings for the test physio so the slot grid
  // stays predictable between tests.
  await db.execute(sql`
    DELETE FROM physio_appointments
    WHERE physio_id = ${PHYSIO_ID} AND org_id = ${ORG_ID}
      AND id NOT BETWEEN 991900 AND 991999;
  `);
});

describe("GET /physio/public/my-appointments/:token/:apptId/slots", () => {
  it("rejects unknown tokens with 404", async () => {
    const r = await request(app).get(
      "/physio/public/my-appointments/not-a-real-token/1/slots",
    );
    expect(r.status).toBe(404);
    expect(r.body?.code).toBe("INVALID_HEP_TOKEN");
  });

  it("returns open slots for a scheduled appointment's physio", async () => {
    const apptId = 991_911;
    await seedAppointment({ id: apptId, date: isoDateOffset(3) });

    const r = await request(app).get(
      `/physio/public/my-appointments/${token}/${apptId}/slots`,
    );
    expect(r.status).toBe(200);
    expect(r.body.physioAvailable).toBe(true);
    expect(Array.isArray(r.body.slots)).toBe(true);
    expect(r.body.slots.length).toBeGreaterThan(0);
    expect(r.body.slots.length).toBeLessThanOrEqual(10);
    const first = r.body.slots[0];
    expect(first.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(first.startTime).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    // The grid starts from tomorrow — never a same-day slot.
    expect(first.date > isoDateOffset(0)).toBe(true);
  });

  it("returns physioAvailable=false when no physio can be resolved", async () => {
    const apptId = 991_912;
    await seedAppointment({
      id: apptId,
      date: isoDateOffset(3),
      physioId: null,
      episodeId: EPISODE_NO_PHYSIO_ID,
    });
    const r = await request(app).get(
      `/physio/public/my-appointments/${tokenNoPhysio}/${apptId}/slots`,
    );
    expect(r.status).toBe(200);
    expect(r.body.physioAvailable).toBe(false);
    expect(r.body.slots).toEqual([]);
  });

  it("404s for an appointment that doesn't belong to the patient", async () => {
    const r = await request(app).get(
      `/physio/public/my-appointments/${token}/987654/slots`,
    );
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("APPT_NOT_FOUND");
  });

  it("409s for a non-scheduled appointment", async () => {
    const apptId = 991_913;
    await seedAppointment({
      id: apptId,
      date: isoDateOffset(3),
      status: "completed",
    });
    const r = await request(app).get(
      `/physio/public/my-appointments/${token}/${apptId}/slots`,
    );
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("APPT_NOT_RESCHEDULABLE");
  });
});

describe("POST /physio/public/my-appointments/:token/:apptId/rebook", () => {
  async function firstOpenSlot(apptId: number) {
    const slotsRes = await request(app).get(
      `/physio/public/my-appointments/${token}/${apptId}/slots`,
    );
    expect(slotsRes.status).toBe(200);
    expect(slotsRes.body.slots.length).toBeGreaterThan(0);
    return slotsRes.body.slots[0] as {
      date: string;
      startTime: string;
      endTime: string;
    };
  }

  it("cancels the old appointment and creates a new confirmed one", async () => {
    const apptId = 991_921;
    await seedAppointment({ id: apptId, date: isoDateOffset(2) });
    const slot = await firstOpenSlot(apptId);

    const r = await request(app)
      .post(`/physio/public/my-appointments/${token}/${apptId}/rebook`)
      .send({ date: slot.date, startTime: slot.startTime, endTime: slot.endTime });
    expect(r.status).toBe(200);
    expect(r.body.appointment.appointmentStatus).toBe("scheduled");
    expect(r.body.appointment.patientConfirmedAt).toBeTruthy();
    expect(r.body.appointment.id).not.toBe(apptId);
    expect(r.body.appointment.appointmentDate).toBe(slot.date);

    // Old appointment is now cancelled with a reschedule reason.
    const oldRow = ((
      await db.execute(sql`
        SELECT appointment_status, cancellation_reason, reschedule_requested_at
        FROM physio_appointments WHERE id = ${apptId};
      `)
    ) as { rows?: any[] }).rows?.[0];
    expect(oldRow.appointment_status).toBe("cancelled");
    expect(String(oldRow.cancellation_reason)).toContain("Rescheduled by patient");
    expect(oldRow.reschedule_requested_at).toBeTruthy();

    // New appointment exists, scheduled + confirmed, at the chosen slot.
    const newRow = ((
      await db.execute(sql`
        SELECT appointment_status, patient_confirmed_at, physio_id, start_time
        FROM physio_appointments WHERE id = ${r.body.appointment.id};
      `)
    ) as { rows?: any[] }).rows?.[0];
    expect(newRow.appointment_status).toBe("scheduled");
    expect(newRow.patient_confirmed_at).toBeTruthy();
    expect(Number(newRow.physio_id)).toBe(PHYSIO_ID);

    const notes = await waitForNotification("physio_self_rebooked");
    expect(notes.length).toBeGreaterThan(0);
  });

  it("rejects a slot that was taken between listing and tapping", async () => {
    const apptId = 991_922;
    await seedAppointment({ id: apptId, date: isoDateOffset(2) });
    const slot = await firstOpenSlot(apptId);

    // Someone else grabs the slot first.
    const clashId = 991_923;
    await db.execute(sql`DELETE FROM physio_appointments WHERE id = ${clashId};`);
    await db.execute(sql`
      INSERT INTO physio_appointments (
        id, org_id, branch_id, patient_id, physio_id,
        appointment_date, start_time, end_time, appointment_type, appointment_status
      ) VALUES (
        ${clashId}, ${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, ${PHYSIO_ID},
        ${slot.date}, ${slot.startTime}, ${slot.endTime}, 'follow_up', 'scheduled'
      );
    `);

    const r = await request(app)
      .post(`/physio/public/my-appointments/${token}/${apptId}/rebook`)
      .send({ date: slot.date, startTime: slot.startTime, endTime: slot.endTime });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("SLOT_TAKEN");

    // Original appointment is untouched.
    const row = ((
      await db.execute(sql`
        SELECT appointment_status FROM physio_appointments WHERE id = ${apptId};
      `)
    ) as { rows?: any[] }).rows?.[0];
    expect(row.appointment_status).toBe("scheduled");

    await db.execute(sql`DELETE FROM physio_appointments WHERE id = ${clashId};`);
  });

  it("rejects a slot in the past", async () => {
    const apptId = 991_924;
    await seedAppointment({ id: apptId, date: isoDateOffset(2) });
    const r = await request(app)
      .post(`/physio/public/my-appointments/${token}/${apptId}/rebook`)
      .send({ date: isoDateOffset(-3), startTime: "10:00:00" });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("SLOT_IN_PAST");
  });

  it("rejects an invalid body", async () => {
    const apptId = 991_925;
    await seedAppointment({ id: apptId, date: isoDateOffset(2) });
    const r = await request(app)
      .post(`/physio/public/my-appointments/${token}/${apptId}/rebook`)
      .send({ date: "not-a-date" });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("INVALID_BODY");
  });

  it("409s NO_PHYSIO_FOR_REBOOK when no physio can be resolved", async () => {
    const apptId = 991_926;
    await seedAppointment({
      id: apptId,
      date: isoDateOffset(2),
      physioId: null,
      episodeId: EPISODE_NO_PHYSIO_ID,
    });
    const r = await request(app)
      .post(
        `/physio/public/my-appointments/${tokenNoPhysio}/${apptId}/rebook`,
      )
      .send({ date: isoDateOffset(3), startTime: "10:00:00" });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("NO_PHYSIO_FOR_REBOOK");
  });

  it("409s APPT_NOT_RESCHEDULABLE for a completed appointment", async () => {
    const apptId = 991_927;
    await seedAppointment({
      id: apptId,
      date: isoDateOffset(2),
      status: "completed",
    });
    const r = await request(app)
      .post(`/physio/public/my-appointments/${token}/${apptId}/rebook`)
      .send({ date: isoDateOffset(3), startTime: "10:00:00" });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("APPT_NOT_RESCHEDULABLE");
  });

  it("404s for an appointment that doesn't belong to the patient", async () => {
    const r = await request(app)
      .post(`/physio/public/my-appointments/${token}/987654/rebook`)
      .send({ date: isoDateOffset(3), startTime: "10:00:00" });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("APPT_NOT_FOUND");
  });

  it("rejects an off-grid slot the server never offers (SLOT_NOT_OFFERED)", async () => {
    const apptId = 991_928;
    await seedAppointment({ id: apptId, date: isoDateOffset(2) });

    // 06:30 is before the working window (09:00) so the generator never
    // offers it, and no appointment occupies it — so this is off-grid,
    // not a clash. The old appointment must be left untouched.
    const r = await request(app)
      .post(`/physio/public/my-appointments/${token}/${apptId}/rebook`)
      .send({ date: isoDateOffset(2), startTime: "06:30:00" });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("SLOT_NOT_OFFERED");

    const row = ((
      await db.execute(sql`
        SELECT appointment_status FROM physio_appointments WHERE id = ${apptId};
      `)
    ) as { rows?: any[] }).rows?.[0];
    expect(row.appointment_status).toBe("scheduled");
  });

  it("serialises concurrent rebooks for the same slot — one wins, one SLOT_TAKEN", async () => {
    // Two distinct scheduled appointments for the same patient/physio,
    // each on its own day so neither occupies the target slot. Both race
    // to claim the same open slot; the advisory lock must let exactly one
    // through and reject the other with SLOT_TAKEN (no double-booking).
    const apptA = 991_930;
    const apptB = 991_931;
    await seedAppointment({ id: apptA, date: isoDateOffset(2) });
    await seedAppointment({ id: apptB, date: isoDateOffset(4) });
    const slot = await firstOpenSlot(apptA);

    const [ra, rb] = await Promise.all([
      request(app)
        .post(`/physio/public/my-appointments/${token}/${apptA}/rebook`)
        .send({ date: slot.date, startTime: slot.startTime, endTime: slot.endTime }),
      request(app)
        .post(`/physio/public/my-appointments/${token}/${apptB}/rebook`)
        .send({ date: slot.date, startTime: slot.startTime, endTime: slot.endTime }),
    ]);

    const statuses = [ra.status, rb.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = ra.status === 409 ? ra : rb;
    expect(loser.body.code).toBe("SLOT_TAKEN");

    // Exactly one scheduled row now occupies the target slot.
    const liveAtSlot = ((
      await db.execute(sql`
        SELECT COUNT(*)::int AS n FROM physio_appointments
        WHERE org_id = ${ORG_ID} AND physio_id = ${PHYSIO_ID}
          AND appointment_date = ${slot.date}
          AND start_time = ${slot.startTime}::time
          AND appointment_status = 'scheduled';
      `)
    ) as { rows?: any[] }).rows?.[0];
    expect(Number(liveAtSlot.n)).toBe(1);
  });

  it("serialises concurrent rebooks of the same appointment to different slots — one wins, one rejected", async () => {
    // A single original appointment, two concurrent rebook requests
    // targeting two DIFFERENT open slots. The conditional source-claim
    // must let exactly one through; the other sees the source already
    // cancelled and is rejected, so one action can't spawn two live
    // appointments.
    const apptId = 991_932;
    await seedAppointment({ id: apptId, date: isoDateOffset(2) });
    const slotsRes = await request(app).get(
      `/physio/public/my-appointments/${token}/${apptId}/slots`,
    );
    expect(slotsRes.status).toBe(200);
    expect(slotsRes.body.slots.length).toBeGreaterThanOrEqual(2);
    const slotA = slotsRes.body.slots[0];
    const slotB = slotsRes.body.slots[1];

    const [ra, rb] = await Promise.all([
      request(app)
        .post(`/physio/public/my-appointments/${token}/${apptId}/rebook`)
        .send({ date: slotA.date, startTime: slotA.startTime, endTime: slotA.endTime }),
      request(app)
        .post(`/physio/public/my-appointments/${token}/${apptId}/rebook`)
        .send({ date: slotB.date, startTime: slotB.startTime, endTime: slotB.endTime }),
    ]);

    const statuses = [ra.status, rb.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = ra.status === 409 ? ra : rb;
    expect(loser.body.code).toBe("APPT_NOT_RESCHEDULABLE");

    // Exactly one new scheduled appointment was created from the source.
    const created = ((
      await db.execute(sql`
        SELECT COUNT(*)::int AS n FROM physio_appointments
        WHERE org_id = ${ORG_ID} AND physio_id = ${PHYSIO_ID}
          AND patient_id = ${PATIENT_ID}
          AND appointment_status = 'scheduled'
          AND id NOT BETWEEN 991900 AND 991999;
      `)
    ) as { rows?: any[] }).rows?.[0];
    expect(Number(created.n)).toBe(1);
  });
});
