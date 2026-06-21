/**
 * Physiotherapy auto-billing integration test (Task #1012, Section 11).
 *
 * Covers:
 *   - Sign-off on a `present` session writes a `patient_bills` row
 *     and stamps `physio_session_notes.billing_item_id`.
 *   - The bill amount honours `org_settings.physio_billing_rates` —
 *     `treatment_session` is per-30-min, IPD overrides the OPD rate.
 *   - Cancelled / no-show sessions sign cleanly with no bill.
 *   - Re-signing a session that already carries a billing_item_id is
 *     a no-op (no duplicate bills).
 *   - Package-linked sessions decrement `sessions_used`, mirror the
 *     package's bill id, and flip status to `consumed` on the last
 *     session.
 *
 * The patient_bills row is inspected directly via SQL because the
 * spec only requires that the row exists at the right amount; the
 * downstream finance reports are covered by their own tests.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1012_${process.pid}`;

// IDs are namespaced into the 1_012_xxx range so cleanup is precise
// and we don't collide with fixtures from other tests.
const ORG_ID = 1_012_001;
const BRANCH_ID = 1_012_991;
const DOCTOR_ID = 1_012_701;
const PATIENT_ID = 1_012_801;
const DEPT_ID = 1_012_501;
const USER_ID = 1_012_601;

let app: any;
let request: any;
let token = "";
let sessionId = 0;

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();
  // auth_users.branch_id has a FK to auth_branches, so seed the
  // branch row before inserting the user.
  await db.execute(sql`
    INSERT INTO auth_branches (id, code, name, branch_type, is_active)
    VALUES (${BRANCH_ID}, ${`PB-${TAG}`.slice(0, 20)}, ${`Physio Billing Branch ${TAG}`},
            'branch', true)
    ON CONFLICT (id) DO NOTHING;
  `);
  // Real auth_users + auth_sessions rows are required so
  // authenticateToken() in middleware/auth.ts accepts the JWT.
  // Without this, every request fails with
  // "Session expired or invalid" (401).
  await db.execute(sql`
    INSERT INTO auth_users (id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${USER_ID}, ${`phy-${TAG}`}, 'x', 'Physio Billing Test',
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
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Test Dept ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Phys', 'IO', 'Physiotherapy', ${DEPT_ID}, '+10000001012',
            ${`PHY-LIC-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-MRN-${TAG}`}, 'Phys', 'Patient', '1990-01-01',
            'other', '+19999991012', ${`p1012@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  // No manual org_settings seeding: the per-org row is created on first
  // use by updatePhysioSettings' `INSERT … ON CONFLICT (org_id)` upsert
  // (the guarantee Task #1110 hardens), and the org_id column + unique
  // index come from migration `0005_org_settings_org_id.sql`.
  //
  // Org must have physio module enabled so the feature guard lets
  // requests through. Test fixtures don't go through the
  // settings-toggle UI so we flip it directly.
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
  await db.execute(sql`
    DELETE FROM physio_session_notes
     WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM physio_billing_packages
     WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM physio_care_episodes
     WHERE org_id = ${ORG_ID};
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
  await db
    .execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`)
    .catch(() => {});
  if (sessionId) {
    await db
      .execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId};`)
      .catch(() => {});
  }
  await db
    .execute(sql`DELETE FROM auth_users WHERE id = ${USER_ID};`)
    .catch(() => {});
});

async function createSession(body: Record<string, unknown>, episodeId: number): Promise<number> {
  const res = await request()
    .post("/api/physio/sessions")
    .set("Authorization", `Bearer ${token}`)
    .send({ episodeId, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}

async function fetchBill(billId: number): Promise<Record<string, any> | null> {
  const r = await db.execute(sql`
    SELECT id, bill_type, net_amount, gst_amount, taxable_amount, payment_status, items
      FROM patient_bills WHERE id = ${billId}
  `);
  return ((r as unknown as { rows: Array<Record<string, unknown>> }).rows[0] as any) ?? null;
}

describe("Task #1012 — physio auto-billing on sign-off", () => {
  it("treatment session → flat 30-min unit rate × ceil(duration/30) and stamps billing_item_id", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      {
        sessionType: "treatment_session",
        durationMinutes: 45,
        attendanceStatus: "present",
        soapAssessment: "Good progress.",
      },
      epId,
    );
    const signRes = await request()
      .post(`/api/physio/sessions/${sid}/sign`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(signRes.status, JSON.stringify(signRes.body)).toBe(200);
    expect(signRes.body.signedAt).toBeTruthy();
    expect(signRes.body.billing.billId).toBeGreaterThan(0);
    expect(signRes.body.billing.rateKey).toBe("treatment_session");
    expect(signRes.body.billing.unitRate).toBe(800);
    expect(signRes.body.billing.quantity).toBe(2); // ceil(45/30)

    const bill = await fetchBill(Number(signRes.body.billing.billId));
    expect(bill).not.toBeNull();
    expect(String(bill!.bill_type)).toBe("physio_session");
    // 2 × 800 = 1600 taxable, +18% GST = 1888 net
    expect(Number(bill!.taxable_amount)).toBe(1600);
    expect(Number(bill!.gst_amount)).toBeCloseTo(288, 2);
    expect(Number(bill!.net_amount)).toBeCloseTo(1888, 2);

    const r = await db.execute<{ billing_item_id: number | null }>(sql`
      SELECT billing_item_id FROM physio_session_notes WHERE id = ${sid}
    `);
    expect(r.rows[0]!.billing_item_id).toBe(Number(signRes.body.billing.billId));
  });

  it("IPD bedside session uses ipd_session rate regardless of session_type", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      {
        sessionType: "treatment_session",
        durationMinutes: 30,
        ipdSession: true,
        attendanceStatus: "present",
        subjectiveNotes: "Bedside mobilisation.",
      },
      epId,
    );
    const signRes = await request()
      .post(`/api/physio/sessions/${sid}/sign`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(signRes.status).toBe(200);
    expect(signRes.body.billing.rateKey).toBe("ipd_session");
    expect(signRes.body.billing.unitRate).toBe(900);
    expect(signRes.body.billing.quantity).toBe(1);
  });

  it("initial_assessment uses its own rate at quantity 1 even with long duration", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      {
        sessionType: "initial_assessment",
        durationMinutes: 90,
        attendanceStatus: "present",
        soapAssessment: "Initial workup complete.",
      },
      epId,
    );
    const signRes = await request()
      .post(`/api/physio/sessions/${sid}/sign`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(signRes.status).toBe(200);
    expect(signRes.body.billing.rateKey).toBe("initial_assessment");
    expect(signRes.body.billing.unitRate).toBe(1500);
    expect(signRes.body.billing.quantity).toBe(1);
  });

  it("cancelled session signs without writing a bill", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      {
        sessionType: "treatment_session",
        attendanceStatus: "cancelled",
        cancellationReason: "patient unavailable",
      },
      epId,
    );
    const signRes = await request()
      .post(`/api/physio/sessions/${sid}/sign`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(signRes.status).toBe(200);
    expect(signRes.body.billing.skipped).toBe("non_present_attendance");
    expect(signRes.body.billing.billId).toBeUndefined();

    const r = await db.execute<{ c: string }>(sql`
      SELECT COUNT(*)::text AS c FROM patient_bills
       WHERE patient_id = ${PATIENT_ID} AND bill_type = 'physio_session'
    `);
    expect(Number(r.rows[0]!.c)).toBe(0);
  });

  it("does not double-bill a session whose billing_item_id is already set", async () => {
    const epId = await createEpisode();
    const sid = await createSession(
      {
        sessionType: "progress_review",
        attendanceStatus: "present",
        soapAssessment: "Progress reviewed.",
      },
      epId,
    );
    // Manually pre-stamp a billing_item_id to simulate a recovery
    // path (e.g. operator-restored bill on a previously signed note
    // that lost the timestamp). The auto-bill helper must respect
    // this and skip.
    await db.execute(sql`
      UPDATE physio_session_notes SET billing_item_id = 9_999_999 WHERE id = ${sid}
    `);
    const signRes = await request()
      .post(`/api/physio/sessions/${sid}/sign`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(signRes.status).toBe(200);
    expect(signRes.body.billing.skipped).toBe("already_billed");
    expect(signRes.body.billing.billId).toBe(9_999_999);

    const r = await db.execute<{ c: string }>(sql`
      SELECT COUNT(*)::text AS c FROM patient_bills
       WHERE patient_id = ${PATIENT_ID} AND bill_type = 'physio_session'
    `);
    expect(Number(r.rows[0]!.c)).toBe(0);
  });

  it("package-linked sessions decrement sessions_used and reuse the package bill id", async () => {
    const epId = await createEpisode();
    // Sell a 2-session package via the API so the package's purchase
    // bill is created the same way production does it.
    const pkgRes = await request()
      .post("/api/physio/packages")
      .set("Authorization", `Bearer ${token}`)
      .send({
        patientId: PATIENT_ID,
        packageName: "Knee Rehab x2",
        totalSessions: 2,
        priceAmount: 1500,
      });
    expect(pkgRes.status, JSON.stringify(pkgRes.body)).toBe(201);
    const packageId = Number(pkgRes.body.id);
    const packageBillId = Number(pkgRes.body.packageBillId ?? pkgRes.body.package_bill_id);
    expect(packageBillId).toBeGreaterThan(0);

    // Session 1 — package still has slots.
    const s1 = await createSession(
      {
        sessionType: "treatment_session",
        attendanceStatus: "present",
        soapAssessment: "Session 1 of package.",
        billingPackageId: packageId,
      },
      epId,
    );
    const sign1 = await request()
      .post(`/api/physio/sessions/${s1}/sign`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(sign1.status, JSON.stringify(sign1.body)).toBe(200);
    expect(sign1.body.billing.packageId).toBe(packageId);
    expect(sign1.body.billing.billId).toBe(packageBillId);
    expect(sign1.body.billing.sessionsRemaining).toBe(1);

    // Session 2 — should consume the last slot and flip to consumed.
    const s2 = await createSession(
      {
        sessionType: "treatment_session",
        attendanceStatus: "present",
        soapAssessment: "Session 2 of package.",
        billingPackageId: packageId,
      },
      epId,
    );
    const sign2 = await request()
      .post(`/api/physio/sessions/${s2}/sign`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(sign2.status, JSON.stringify(sign2.body)).toBe(200);
    expect(sign2.body.billing.sessionsRemaining).toBe(0);

    const pkg = await db.execute<{ sessions_used: number; status: string }>(sql`
      SELECT sessions_used, status FROM physio_billing_packages WHERE id = ${packageId}
    `);
    expect(pkg.rows[0]!.sessions_used).toBe(2);
    expect(pkg.rows[0]!.status).toBe("consumed");

    // Session 3 — package exhausted, sign should fail with the
    // package-not-consumable code instead of silently writing a
    // per-session bill (operator must explicitly switch to the OPD
    // billing path or sell a new package).
    const s3 = await createSession(
      {
        sessionType: "treatment_session",
        attendanceStatus: "present",
        soapAssessment: "Session 3 attempt.",
        billingPackageId: packageId,
      },
      epId,
    );
    const sign3 = await request()
      .post(`/api/physio/sessions/${s3}/sign`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(sign3.status).toBe(409);
    expect(sign3.body.code).toBe("PACKAGE_NOT_CONSUMABLE");

    // Only the original package bill should exist for this patient
    // — no per-session physio_session bills created.
    const r = await db.execute<{ c: string }>(sql`
      SELECT COUNT(*)::text AS c FROM patient_bills
       WHERE patient_id = ${PATIENT_ID} AND bill_type = 'physio_session'
    `);
    expect(Number(r.rows[0]!.c)).toBe(0);
  });

  it("two concurrent signs on the same session produce exactly one bill", async () => {
    // Regression for the race that an earlier review caught: the
    // sign route now wraps SELECT … FOR UPDATE + bill creation +
    // signed_at stamp in a single transaction, so a second
    // concurrent request must either lose the row lock and return
    // 409 ALREADY_SIGNED, or block until the winner commits and
    // then see signed_at != NULL.
    const epId = await createEpisode();
    const sid = await createSession(
      {
        sessionType: "treatment_session",
        attendanceStatus: "present",
        soapAssessment: "Concurrent sign race.",
      },
      epId,
    );
    const fire = () =>
      request()
        .post(`/api/physio/sessions/${sid}/sign`)
        .set("Authorization", `Bearer ${token}`)
        .send({});
    const [a, b] = await Promise.all([fire(), fire()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const winner = a.status === 200 ? a : b;
    const loser = a.status === 409 ? a : b;
    expect(winner.body.billing.billId).toBeGreaterThan(0);
    expect(loser.body.code).toBe("ALREADY_SIGNED");

    // Exactly one physio_session bill must exist for this patient
    // — duplicate insertion would mean the transaction guard
    // failed.
    const r = await db.execute<{ c: string }>(sql`
      SELECT COUNT(*)::text AS c FROM patient_bills
       WHERE patient_id = ${PATIENT_ID} AND bill_type = 'physio_session'
    `);
    expect(Number(r.rows[0]!.c)).toBe(1);

    const stamped = await db.execute<{ billing_item_id: number | null }>(sql`
      SELECT billing_item_id FROM physio_session_notes WHERE id = ${sid}
    `);
    expect(stamped.rows[0]!.billing_item_id).toBe(Number(winner.body.billing.billId));
  });

  it("PUT /physio/settings persists physio billing rates and gst", async () => {
    const res = await request()
      .put("/api/physio/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({
        physioBillingRates: { treatment_session: 950, ipd_session: 1100 },
        physioBillingGstRate: 12,
      });
    expect(res.status).toBe(200);
    expect(res.body.physioBillingRates.treatment_session).toBe(950);
    expect(res.body.physioBillingRates.ipd_session).toBe(1100);
    // The other rate keys should retain their seeded defaults.
    expect(res.body.physioBillingRates.initial_assessment).toBe(1500);
    expect(Number(res.body.physioBillingGstRate)).toBe(12);

    // Restore so other tests in this file see the original rates.
    await updatePhysioSettings(ORG_ID, {
      physioBillingRates: { treatment_session: 800, ipd_session: 900 },
      physioBillingGstRate: 18,
    });
  });
});
