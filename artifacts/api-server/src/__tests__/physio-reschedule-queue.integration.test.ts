/**
 * Task #1104 — coordinator "patients waiting to reschedule" queue.
 *
 * Locks down the two endpoints the dashboard widget depends on:
 *
 *   GET  /api/physio/appointments/reschedule-queue
 *     - Returns scheduled appointments whose `reschedule_requested_at`
 *       is non-null, with the joined patient name + the request reason.
 *     - Excludes appointments that are not `scheduled` (cancelled /
 *       completed) even if a stale request timestamp lingers.
 *     - Excludes scheduled appointments with no open request.
 *     - Org/branch isolation: never leaks another org's rows.
 *     - 401 without a Bearer token.
 *
 *   POST /api/physio/appointments/:id/clear-reschedule
 *     - Nulls `reschedule_requested_at` + `reschedule_request_reason`
 *       so the row drops out of the queue ("Mark handled").
 *     - 404 for a cross-org id (no mutation).
 */
import "./setup";
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1104_${process.pid}`;

const ORG_ID = 1_104_001;
const OTHER_ORG_ID = 1_104_002;
const BRANCH_ID = 1_104_991;
const PHYSIO_USER_ID = 1_104_701;
const PATIENT_A = 1_104_801;
const PATIENT_B = 1_104_802;
const OTHER_ORG_PATIENT = 1_104_803;

let app: any;
let request: any;
let token = "";

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();

  for (const [pid, fn, ln] of [
    [PATIENT_A, "Asha", "Verma"],
    [PATIENT_B, "Bhavna", "Singh"],
    [OTHER_ORG_PATIENT, "Other", "Org"],
  ] as Array<[number, string, string]>) {
    await db.execute(sql`
      INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
      VALUES (${pid}, ${`O1104-${pid}`.slice(0, 20)}, ${fn}, ${ln}, '1990-01-01',
              'other', ${`+199998${pid}`}, ${`p${pid}@test.local`}, 'active')
      ON CONFLICT (id) DO NOTHING;
    `);
  }

  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${OTHER_ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    actingUserId: PHYSIO_USER_ID,
  });
  await updatePhysioSettings(OTHER_ORG_ID, {
    physioModuleEnabled: true,
    actingUserId: PHYSIO_USER_ID,
  });

  await db.execute(sql`
    UPDATE auth_sessions SET is_active = TRUE, last_active_at = NOW() WHERE id = 1
  `);
}

interface ApptOpts {
  id: number;
  orgId?: number;
  branchId?: number | null;
  patientId: number;
  status?: string;
  requested?: boolean;
  reason?: string | null;
}

async function seedAppointment(opts: ApptOpts): Promise<void> {
  await db.execute(sql`DELETE FROM physio_appointments WHERE id = ${opts.id};`);
  await db.execute(sql`
    INSERT INTO physio_appointments (
      id, org_id, branch_id, patient_id,
      appointment_date, start_time, end_time, appointment_type, appointment_status,
      reschedule_requested_at, reschedule_request_reason
    ) VALUES (
      ${opts.id}, ${opts.orgId ?? ORG_ID}, ${opts.branchId ?? BRANCH_ID}, ${opts.patientId},
      CURRENT_DATE, '10:00', '10:30', 'session', ${opts.status ?? "scheduled"},
      ${opts.requested ? sql`NOW()` : sql`NULL`},
      ${opts.reason ?? null}
    );
  `);
}

async function clearAppts(): Promise<void> {
  await db.execute(sql`
    DELETE FROM physio_appointments WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID});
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
      userId: PHYSIO_USER_ID,
      username: `phy-${TAG}`,
      // branch_admin is a coordinator-class role with the
      // physio_dashboard grant the endpoints require.
      role: "branch_admin",
      branchId: BRANCH_ID,
      orgId: ORG_ID,
      sessionId: 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(clearAppts);

describe("GET /api/physio/appointments/reschedule-queue", () => {
  it("returns 401 without a Bearer token", async () => {
    const r = await request().get("/api/physio/appointments/reschedule-queue");
    expect(r.status).toBe(401);
  });

  it("lists only scheduled appointments with an open reschedule request", async () => {
    const openId = 1_104_911;
    const noReqId = 1_104_912;
    const cancelledId = 1_104_913;
    await seedAppointment({
      id: openId,
      patientId: PATIENT_A,
      requested: true,
      reason: "Travelling for work",
    });
    await seedAppointment({ id: noReqId, patientId: PATIENT_B, requested: false });
    await seedAppointment({
      id: cancelledId,
      patientId: PATIENT_B,
      status: "cancelled",
      requested: true,
      reason: "stale",
    });

    const r = await request()
      .get("/api/physio/appointments/reschedule-queue")
      .set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(200);
    const ids = (r.body.appointments as Array<{ id: number }>).map((a) => a.id);
    expect(ids).toContain(openId);
    expect(ids).not.toContain(noReqId);
    expect(ids).not.toContain(cancelledId);
    expect(r.body.count).toBe(ids.length);

    const row = (r.body.appointments as Array<any>).find((a) => a.id === openId);
    expect(row.patientName).toBe("Asha Verma");
    expect(row.rescheduleRequestReason).toBe("Travelling for work");
    expect(row.rescheduleRequestedAt).toBeTruthy();
  });

  it("does not leak another org's reschedule requests", async () => {
    const mineId = 1_104_921;
    const theirsId = 1_104_922;
    await seedAppointment({ id: mineId, patientId: PATIENT_A, requested: true });
    await seedAppointment({
      id: theirsId,
      orgId: OTHER_ORG_ID,
      branchId: BRANCH_ID + 1,
      patientId: OTHER_ORG_PATIENT,
      requested: true,
    });

    const r = await request()
      .get("/api/physio/appointments/reschedule-queue")
      .set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(200);
    const ids = (r.body.appointments as Array<{ id: number }>).map((a) => a.id);
    expect(ids).toContain(mineId);
    expect(ids).not.toContain(theirsId);
  });
});

describe("POST /api/physio/appointments/:id/clear-reschedule", () => {
  it("clears the request so the row drops out of the queue", async () => {
    const apptId = 1_104_931;
    await seedAppointment({
      id: apptId,
      patientId: PATIENT_A,
      requested: true,
      reason: "Need an evening slot",
    });

    const cleared = await request()
      .post(`/api/physio/appointments/${apptId}/clear-reschedule`)
      .set("Authorization", `Bearer ${token}`);
    expect(cleared.status).toBe(200);
    expect(cleared.body.rescheduleRequestedAt).toBeNull();
    expect(cleared.body.rescheduleRequestReason).toBeNull();

    const after = await request()
      .get("/api/physio/appointments/reschedule-queue")
      .set("Authorization", `Bearer ${token}`);
    const ids = (after.body.appointments as Array<{ id: number }>).map((a) => a.id);
    expect(ids).not.toContain(apptId);
  });

  it("returns 404 for a cross-org id without mutating it", async () => {
    const theirsId = 1_104_941;
    await seedAppointment({
      id: theirsId,
      orgId: OTHER_ORG_ID,
      branchId: BRANCH_ID + 1,
      patientId: OTHER_ORG_PATIENT,
      requested: true,
      reason: "leave me alone",
    });

    const r = await request()
      .post(`/api/physio/appointments/${theirsId}/clear-reschedule`)
      .set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(404);

    const dbRow = await db.execute(sql`
      SELECT reschedule_requested_at FROM physio_appointments WHERE id = ${theirsId};
    `);
    const row = ((dbRow as { rows?: any[] }).rows ?? [])[0];
    expect(row.reschedule_requested_at).toBeTruthy();
  });
});
