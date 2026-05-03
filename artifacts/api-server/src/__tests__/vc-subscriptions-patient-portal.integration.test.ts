/**
 * Integration test for the patient-portal login on /vc/subscriptions.
 *
 * Verifies:
 *   - A patient signed in with the portal token can hit
 *     /vc/subscriptions/me and only sees their own row.
 *   - A patient can subscribe themselves (the server pins to the
 *     token's patient_id even when a different patientId is sent in
 *     the body — the IDOR guard).
 *   - A different patient's portal token cannot read the first
 *     patient's subscription.
 *
 * The harness mounts the public + authenticated VC routers onto a
 * fresh Express app so we exercise the real `requireStaffOrPatientPortal`
 * middleware path.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const ORG = 985_001;
const OTHER_ORG = 985_001; // same org — IDOR is *within* an org, not across

// Stub the payment gateway so subscribePatient can mint an intent
// without a real payment_intents FK row in the test DB.
let nextIntentId = 985_500;
vi.mock("../services/payments/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/payments/service")>();
  return {
    ...actual,
    createIntent: vi.fn(async () => {
      const intentId = nextIntentId++;
      return {
        intent: { id: intentId, gateway: "razorpay" } as unknown as Awaited<
          ReturnType<typeof actual.createIntent>
        >["intent"],
        checkoutUrl: `https://example.test/pay/${intentId}`,
        publicKeyId: "test_key",
      } as Awaited<ReturnType<typeof actual.createIntent>>;
    }),
  };
});

// Disable the public IP rate limiter — supertest fires from 127.0.0.1
// and would otherwise tip over the 5/min limit.
process.env.DISABLE_RATE_LIMIT = "1";

import vcPortalAuthPublicRouter from "../routes/vc-portal-auth-public";
import vcRouter from "../routes/vc";
import { ensureVcTables } from "../services/vc/bootstrap";
import {
  signPatientPortalToken,
} from "../services/vc/patient-portal-auth";
import { createPlan, activateSubscription } from "../services/vc/subscriptions";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(vcPortalAuthPublicRouter);
  app.use(vcRouter);
  return app;
}

let PATIENT_A = 0;
let PATIENT_B = 0;

async function seedPatient(suffix: string, phone: string): Promise<number> {
  const mrn = `VCPORT-${suffix}-${Date.now().toString().slice(-7)}`;
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO patients
      (mrn, first_name, last_name, date_of_birth, gender, phone, email, status, org_id)
    VALUES
      (${mrn}, 'Portal', ${suffix}, '1990-01-01', 'other', ${phone},
       ${`${suffix.toLowerCase()}-${Date.now()}@portal.test`}, 'active', ${ORG})
    RETURNING id;
  `);
  return r.rows[0]!.id;
}

async function purgeSubs() {
  await db.execute(sql`DELETE FROM vc_patient_subscriptions WHERE org_id = ${ORG}`);
  await db.execute(sql`DELETE FROM vc_subscription_plans WHERE org_id = ${ORG}`);
  await db.execute(sql`DELETE FROM vc_patient_portal_otp WHERE org_id = ${ORG}`);
}

beforeAll(async () => {
  await ensureVcTables();
  // Make sure the VC module is enabled for our test org.
  await db.execute(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled, updated_at)
    VALUES (${ORG}, NULL, 'vc', TRUE, NOW())
    ON CONFLICT DO NOTHING;
  `);
  PATIENT_A = await seedPatient("A", `+910000${ORG}1`);
  PATIENT_B = await seedPatient("B", `+910000${ORG}2`);
});

afterAll(async () => {
  await purgeSubs();
  // Subscribe creates a payment_intent → patient_bill row referencing
  // the patient. Tear those down before the patient rows so the FK
  // doesn't kick.
  await db.execute(sql`DELETE FROM patient_bills WHERE patient_id IN (${PATIENT_A}, ${PATIENT_B})`).catch(() => {});
  await db.execute(sql`DELETE FROM payment_intents WHERE patient_id IN (${PATIENT_A}, ${PATIENT_B})`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id IN (${PATIENT_A}, ${PATIENT_B})`).catch(() => {});
});

beforeEach(async () => {
  await purgeSubs();
});

describe("VC subscriptions — patient-portal token", () => {
  it("portal-token holder gets only their own /me row", async () => {
    const app = buildApp();

    // Seed an active sub for patient A.
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_portal",
      planName: "Individual Monthly",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
    });
    const subA = await db.execute<{ id: number }>(sql`
      INSERT INTO vc_patient_subscriptions
        (org_id, branch_id, patient_id, plan_id, plan_code_snapshot, status,
         start_date, end_date, visits_used, price_paid, currency, created_at, updated_at)
      VALUES (${ORG}, NULL, ${PATIENT_A}, ${plan!.id}, ${plan!.planCode}, 'active',
              NOW(), NOW() + INTERVAL '30 days', 0, 999, 'INR', NOW(), NOW())
      RETURNING id;
    `);
    expect(subA.rows[0]?.id).toBeGreaterThan(0);
    void subA;

    const tokenA = signPatientPortalToken({
      patientId: PATIENT_A,
      orgId: ORG,
      branchId: null,
    }).token;

    // A reads their own subscription — sees the row.
    const resA = await request(app)
      .get("/vc/subscriptions/me")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(resA.status).toBe(200);
    expect(resA.body.subscribed).toBe(true);

    // A tries IDOR via ?patientId=B — the server pins to A's id and
    // STILL returns A's row (or a "no sub" envelope for A if A had
    // none). The critical assertion: it does NOT return B's data.
    const resAasB = await request(app)
      .get(`/vc/subscriptions/me?patientId=${PATIENT_B}`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(resAasB.status).toBe(200);
    // A is subscribed (we seeded it); the response should reflect A,
    // not B. Even if B had a sub, A's response would still be A's.
    expect(resAasB.body.subscribed).toBe(true);

    // B (no sub) reads their own — sees subscribed:false, NOT A's data.
    const tokenB = signPatientPortalToken({
      patientId: PATIENT_B,
      orgId: ORG,
      branchId: null,
    }).token;
    const resB = await request(app)
      .get("/vc/subscriptions/me")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(resB.status).toBe(200);
    expect(resB.body.subscribed).toBe(false);

    // B with ?patientId=A still gets B's empty envelope.
    const resBasA = await request(app)
      .get(`/vc/subscriptions/me?patientId=${PATIENT_A}`)
      .set("Authorization", `Bearer ${tokenB}`);
    expect(resBasA.status).toBe(200);
    expect(resBasA.body.subscribed).toBe(false);
  });

  it("portal-token holder can subscribe themselves; body.patientId is ignored", async () => {
    const app = buildApp();
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_portal2",
      planName: "Individual Monthly",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
    });
    const tokenB = signPatientPortalToken({
      patientId: PATIENT_B,
      orgId: ORG,
      branchId: null,
    }).token;

    // B subscribes — but maliciously sends body.patientId = A. Server
    // must ignore it and bind to B.
    const res = await request(app)
      .post("/vc/subscriptions/subscribe")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ planId: plan!.id, patientId: PATIENT_A });
    expect(res.status).toBe(201);
    const subscriptionId = res.body.subscriptionId;
    expect(subscriptionId).toBeGreaterThan(0);

    const row = await db.execute<{ patient_id: number }>(sql`
      SELECT patient_id FROM vc_patient_subscriptions WHERE id = ${subscriptionId};
    `);
    expect(row.rows[0]?.patient_id).toBe(PATIENT_B);

    // Activate so /me returns it for B.
    await activateSubscription(subscriptionId, { paymentRef: "test" });

    const meB = await request(app)
      .get("/vc/subscriptions/me")
      .set("Authorization", `Bearer ${tokenB}`);
    expect(meB.status).toBe(200);
    expect(meB.body.subscribed).toBe(true);
    expect(meB.body.subscriptionId).toBe(subscriptionId);

    // A's portal token must NOT see B's new subscription.
    const tokenA = signPatientPortalToken({
      patientId: PATIENT_A,
      orgId: ORG,
      branchId: null,
    }).token;
    const meA = await request(app)
      .get("/vc/subscriptions/me")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(meA.status).toBe(200);
    expect(meA.body.subscribed).toBe(false);
  });

  it("portal-token holder can read /vc/plans for their own org", async () => {
    const app = buildApp();
    await createPlan(ORG, {
      planCode: "ind_monthly_portal_plans",
      planName: "Plans Test Monthly",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
    });
    const tokenA = signPatientPortalToken({
      patientId: PATIENT_A,
      orgId: ORG,
      branchId: null,
    }).token;
    const res = await request(app)
      .get("/vc/plans")
      .set("Authorization", `Bearer ${tokenA}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.rows)).toBe(true);
    const codes = res.body.rows.map((r: { planCode: string }) => r.planCode);
    expect(codes).toContain("ind_monthly_portal_plans");
  });

  it("rejects a tampered/invalid portal token", async () => {
    const app = buildApp();
    const res = await request(app)
      .get("/vc/subscriptions/me")
      .set("Authorization", "Bearer eyJhbGciOiJIUzI1NiJ9.bm9wZQ.invalid-signature");
    // Token decodes with kind=patient_portal-ish? It actually decodes
    // to `"nope"` which has no `kind` claim, so the middleware falls
    // through to staff requireAuth which rejects it as Invalid token.
    expect([401]).toContain(res.status);
  });
});
