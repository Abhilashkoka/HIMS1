/**
 * Physiotherapy billing-reversal integration test (Task #1072).
 *
 * When a *signed* session note is later amended, the billing side-
 * effects of the original sign-off must be undone. This exercises the
 * PUT /physio/sessions/:id reversal path end-to-end:
 *
 *   - Cancelling a signed per-session session voids/refunds its
 *     patient_bills row (is_cancelled = true, payment_status =
 *     'refunded') and emits billing.cancelled.
 *   - Cancelling (or unlinking) a package-covered session returns the
 *     slot to the package: sessions_used decrements and a 'consumed'
 *     package reopens to 'active'. No patient_bills row is touched.
 *   - Amending duration on a signed, unpaid per-session bill re-prices
 *     the existing row in place.
 *   - Amending duration once money has been collected is refused with
 *     409 BILL_ALREADY_PAID (the amend rolls back).
 *   - A clinical-content edit on a signed note is still rejected with
 *     409 SESSION_LOCKED.
 *
 * Bills/packages are inspected directly via SQL — the spec only
 * requires the rows reach the right state; downstream finance reports
 * are covered by their own tests.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1072_${process.pid}`;

// IDs are namespaced into the 1_072_xxx range so cleanup is precise
// and we don't collide with the Task #1012 billing fixtures.
const ORG_ID = 1_072_001;
const BRANCH_ID = 1_072_991;
const DOCTOR_ID = 1_072_701;
const PATIENT_ID = 1_072_801;
const DEPT_ID = 1_072_501;
const USER_ID = 1_072_601;

let app: any;
let request: any;
let token = "";
let sessionId = 0;

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();
  await db.execute(sql`
    INSERT INTO auth_branches (id, code, name, branch_type, is_active)
    VALUES (${BRANCH_ID}, ${`PR-${TAG}`.slice(0, 20)}, ${`Physio Reversal Branch ${TAG}`},
            'branch', true)
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO auth_users (id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${USER_ID}, ${`phr-${TAG}`}, 'x', 'Physio Reversal Test',
            'physiotherapist', ${BRANCH_ID}, true)
    ON CONFLICT (id) DO NOTHING;
  `);
  const s = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${USER_ID}, ${BRANCH_ID}, NOW(), NOW() + INTERVAL '1 hour', true)
    RETURNING id
  `);
  sessionId = Number(s.rows[0]!.id);
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Reversal Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Phys', 'Rev', 'Physiotherapy', ${DEPT_ID}, '+10000001072',
            ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-MRN-${TAG}`}, 'Phys', 'Patient', '1990-01-01',
            'other', '+19999991072', ${`p1072@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    physioIpdIntegration: true,
    physioBillingRates: {
      initial_assessment: 1500,
      treatment_session: 800,
      progress_review: 600,
      discharge_assessment: 700,
      tele_physio_session: 700,
      ipd_session: 900,
    },
    physioBillingGstRate: 18,
    actingUserId: USER_ID,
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

async function clearOrgState(): Promise<void> {
  await db.execute(sql`
    DELETE FROM patient_bills
     WHERE patient_id = ${PATIENT_ID}
       AND bill_type IN ('physio_session', 'physio_package');
  `);
  await db.execute(sql`DELETE FROM physio_session_notes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_billing_packages WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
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
      username: `phr-${TAG}`,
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
  await clearOrgState();
});

afterAll(async () => {
  await clearOrgState();
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
  if (sessionId) {
    await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId};`).catch(() => {});
  }
  await db.execute(sql`DELETE FROM auth_users WHERE id = ${USER_ID};`).catch(() => {});
});

async function createSession(body: Record<string, unknown>, episodeId: number): Promise<number> {
  // Default the session's physio to the seeded doctor so the per-session
  // bill's doctor_id satisfies patient_bills.doctor_id → doctors(id)
  // (present in the dev DB; the JWT user is not a doctor row).
  const res = await request()
    .post("/api/physio/sessions")
    .set("Authorization", `Bearer ${token}`)
    .send({ episodeId, physioId: DOCTOR_ID, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}

async function signSession(sid: number): Promise<any> {
  const res = await request()
    .post(`/api/physio/sessions/${sid}/sign`)
    .set("Authorization", `Bearer ${token}`)
    .send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

function putSession(sid: number, body: Record<string, unknown>) {
  return request()
    .put(`/api/physio/sessions/${sid}`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);
}

async function fetchBill(billId: number): Promise<Record<string, any> | null> {
  const r = await db.execute(sql`
    SELECT id, bill_type, net_amount, gst_amount, taxable_amount, amount_paid, balance_due,
           payment_status, is_cancelled, cancellation_reason
      FROM patient_bills WHERE id = ${billId}
  `);
  return ((r as unknown as { rows: Array<Record<string, unknown>> }).rows[0] as any) ?? null;
}

async function sellPackage(totalSessions: number, priceAmount: number): Promise<{ packageId: number; packageBillId: number }> {
  const res = await request()
    .post("/api/physio/packages")
    .set("Authorization", `Bearer ${token}`)
    .send({ patientId: PATIENT_ID, packageName: `Rehab x${totalSessions}`, totalSessions, priceAmount });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return {
    packageId: Number(res.body.id),
    packageBillId: Number(res.body.packageBillId ?? res.body.package_bill_id),
  };
}

describe("Task #1072 — physio billing reversal on signed-session amendment", () => {
  it("cancelling a signed per-session session voids/refunds its bill", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      { sessionType: "treatment_session", durationMinutes: 30, attendanceStatus: "present", soapAssessment: "ok" },
      epId,
    );
    const signed = await signSession(sid);
    const billId = Number(signed.billing.billId);
    expect(billId).toBeGreaterThan(0);

    const res = await putSession(sid, { attendanceStatus: "cancelled", cancellationReason: "patient withdrew" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.billing.reversed).toBe("bill");
    expect(Number(res.body.billing.billId)).toBe(billId);

    const bill = await fetchBill(billId);
    expect(bill!.is_cancelled).toBe(true);
    expect(String(bill!.payment_status)).toBe("refunded");
    expect(String(bill!.cancellation_reason)).toBe("patient withdrew");
  });

  it("voiding an already-cancelled session bill is idempotent (no error)", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      { sessionType: "treatment_session", durationMinutes: 30, attendanceStatus: "present", soapAssessment: "ok" },
      epId,
    );
    const signed = await signSession(sid);
    const billId = Number(signed.billing.billId);

    // Simulate the bill already having been cancelled out-of-band (e.g.
    // an operator voided it directly in the billing module). The
    // session is still 'present', so cancelling it now drives the
    // reversal path against an already-cancelled bill — which must be a
    // clean no-op, not a 500/duplicate event.
    await db.execute(sql`
      UPDATE patient_bills
         SET is_cancelled = true, payment_status = 'refunded', cancelled_at = NOW()
       WHERE id = ${billId}
    `);

    const res = await putSession(sid, { attendanceStatus: "cancelled", cancellationReason: "a" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.billing.reversed).toBe("bill");
    expect(res.body.billing.alreadyCancelled).toBe(true);
  });

  it("cancelling a package-covered session returns the slot and reopens a consumed package", async () => {
    const epId = await createEpisode();
    const { packageId } = await sellPackage(1, 1000);

    const sid = await createSession(
      { sessionType: "treatment_session", attendanceStatus: "present", soapAssessment: "s1", billingPackageId: packageId },
      epId,
    );
    const signed = await signSession(sid);
    expect(signed.billing.packageId).toBe(packageId);

    // 1-session package is now exhausted → consumed.
    let pkg = await db.execute<{ sessions_used: number; status: string }>(sql`
      SELECT sessions_used, status FROM physio_billing_packages WHERE id = ${packageId}
    `);
    expect(pkg.rows[0]!.sessions_used).toBe(1);
    expect(pkg.rows[0]!.status).toBe("consumed");

    const res = await putSession(sid, { attendanceStatus: "cancelled", cancellationReason: "patient withdrew" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.billing.reversed).toBe("package");
    expect(res.body.billing.packageReopened).toBe(true);

    pkg = await db.execute<{ sessions_used: number; status: string }>(sql`
      SELECT sessions_used, status FROM physio_billing_packages WHERE id = ${packageId}
    `);
    expect(pkg.rows[0]!.sessions_used).toBe(0);
    expect(pkg.rows[0]!.status).toBe("active");

    // The session's package linkage is cleared.
    const note = await db.execute<{ billing_package_id: number | null; billing_item_id: number | null }>(sql`
      SELECT billing_package_id, billing_item_id FROM physio_session_notes WHERE id = ${sid}
    `);
    expect(note.rows[0]!.billing_package_id).toBeNull();
    expect(note.rows[0]!.billing_item_id).toBeNull();
  });

  it("unlinking a package from a still-attended signed session returns the slot", async () => {
    const epId = await createEpisode();
    const { packageId } = await sellPackage(2, 1500);

    const sid = await createSession(
      { sessionType: "treatment_session", attendanceStatus: "present", soapAssessment: "s1", billingPackageId: packageId },
      epId,
    );
    await signSession(sid);

    const res = await putSession(sid, { billingPackageId: null });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.billing.reversed).toBe("package");

    const pkg = await db.execute<{ sessions_used: number; status: string }>(sql`
      SELECT sessions_used, status FROM physio_billing_packages WHERE id = ${packageId}
    `);
    expect(pkg.rows[0]!.sessions_used).toBe(0);
    expect(pkg.rows[0]!.status).toBe("active");
  });

  it("amending duration on a signed unpaid per-session bill re-prices it in place", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      { sessionType: "treatment_session", durationMinutes: 30, attendanceStatus: "present", soapAssessment: "ok" },
      epId,
    );
    const signed = await signSession(sid);
    const billId = Number(signed.billing.billId);

    // 30 → 75 min = ceil(75/30) = 3 units × 800 = 2400 taxable, 432 GST, 2832 net.
    const res = await putSession(sid, { durationMinutes: 75 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.billing.repriced).toBe(true);
    expect(Number(res.body.billing.billId)).toBe(billId);
    expect(res.body.billing.quantity).toBe(3);

    const bill = await fetchBill(billId);
    expect(Number(bill!.taxable_amount)).toBe(2400);
    expect(Number(bill!.gst_amount)).toBeCloseTo(432, 2);
    expect(Number(bill!.net_amount)).toBeCloseTo(2832, 2);
    expect(Number(bill!.balance_due)).toBeCloseTo(2832, 2);
  });

  it("amending duration once money is collected is refused with BILL_ALREADY_PAID", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      { sessionType: "treatment_session", durationMinutes: 30, attendanceStatus: "present", soapAssessment: "ok" },
      epId,
    );
    const signed = await signSession(sid);
    const billId = Number(signed.billing.billId);

    // Simulate a collected payment on the bill.
    await db.execute(sql`
      UPDATE patient_bills
         SET amount_paid = net_amount, balance_due = 0, payment_status = 'paid'
       WHERE id = ${billId}
    `);

    const res = await putSession(sid, { durationMinutes: 90 });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).toBe("BILL_ALREADY_PAID");

    // The amend rolled back — duration is unchanged on the note.
    const note = await db.execute<{ duration_minutes: number }>(sql`
      SELECT duration_minutes FROM physio_session_notes WHERE id = ${sid}
    `);
    expect(note.rows[0]!.duration_minutes).toBe(30);
  });

  it("a clinical-content edit on a signed note is still rejected with SESSION_LOCKED", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      { sessionType: "treatment_session", durationMinutes: 30, attendanceStatus: "present", soapAssessment: "ok" },
      epId,
    );
    await signSession(sid);

    const res = await putSession(sid, { soapAssessment: "tampered after sign-off" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SESSION_LOCKED");
  });
});
