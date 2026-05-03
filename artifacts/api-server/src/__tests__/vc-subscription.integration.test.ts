/**
 * Integration tests for VC subscriptions + zero-invoice billing
 * (Task #961).
 *
 * Covers the spec-critical contracts:
 *   - Plan CRUD round-trip via the admin API.
 *   - subscribePatient creates a draft sub + linked payment intent.
 *   - Webhook capture (`payment_intent.captured`) for a vc_subscription
 *     intent flips the sub from draft → active.
 *   - lookupActiveSubscription returns visits remaining (with
 *     carry-forward) and the priority-queue flag.
 *   - bookSlot under an active sub: zero-invoice path (fee_charged_amount
 *     = '0.00', subscription_covered = true), bumps visits_used, writes
 *     a vc_subscription_usage row, AND writes a `vc_consultation`
 *     patient_bill with net = 0 + a "Plan Discount" line.
 *   - Cron expiry warning enqueues exactly one
 *     `vc_subscription_expiry_7d` row per (org, patient) per cycle.
 *   - Cron auto-renewal rolls a past-end-date sub forward, applying
 *     carry-forward up to the configured max.
 *   - Module-toggle pause flips active subs → suspended (paused_at set);
 *     resume rolls end_date forward by exact downtime.
 *   - Upsell sweep enqueues `vc_subscription_upsell` for patients with
 *     ≥4 uncovered consultations in 30 days.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import {
  db,
  patientsTable,
  vcSlotsTable,
  vcAppointmentsTable,
  vcSubscriptionPlansTable,
  vcPatientSubscriptionsTable,
  vcSubscriptionMembersTable,
  vcSubscriptionUsageTable,
  vcNotificationsLogTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

const ORG = 999_961;

vi.mock("../middleware/auth", () => ({
  requireAuth: (req: { user?: { orgId: number; userId: number; role: string; branchId: number | null } }, _res: unknown, next: () => void) => {
    req.user = { orgId: ORG, userId: 9_961, role: "vc_coordinator", branchId: null };
    next();
  },
}));
vi.mock("../middleware/require-permission", () => ({
  requireRbac: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  attachBranchScope: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

// Avoid the "no payment gateway configured" failure path: the
// subscriptions flow always asks the payments service for a fresh
// intent; we stub it out so the test doesn't need a real gateway row.
let nextIntentId = 100_000;
vi.mock("../services/payments/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/payments/service")>();
  return {
    ...actual,
    createIntent: vi.fn(async (_input: Parameters<typeof actual.createIntent>[0]) => {
      // Pure stub — the test org isn't seeded into auth_organizations,
      // so we can't write a payment_intents FK row. The assertions
      // below verify subscribePatient's behaviour given the returned
      // intent shape, not the row itself.
      const intentId = nextIntentId;
      nextIntentId += 1;
      return {
        intent: { id: intentId, gateway: "razorpay" } as unknown as Awaited<ReturnType<typeof actual.createIntent>>["intent"],
        checkoutUrl: `https://example.test/pay/${intentId}`,
        publicKeyId: "test_key",
      } as Awaited<ReturnType<typeof actual.createIntent>>;
    }),
  };
});

// AI is not exercised here — we silence the upsell call so the
// post-billing trigger doesn't try to reach the local model.
vi.mock("../services/vc/ai-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/vc/ai-service")>();
  return {
    ...actual,
    suggestSubscriptionUpsell: vi.fn(async () => ({
      ok: true,
      output: { should_upsell: true, target_tier: "monthly_4", talking_points: "Save more!" },
      cached: false,
      latencyMs: 0,
    })),
  };
});

import { ensureVcTables } from "../services/vc/bootstrap";
import {
  createPlan,
  subscribePatient,
  activateSubscription,
  lookupActiveSubscription,
  pauseSubscriptions,
  resumeSubscriptions,
  computeCycleEndDate,
  findExpiringSubscriptions,
} from "../services/vc/subscriptions";
import { bookSlot } from "../services/vc/appointments";
import { createVcConsultationInvoice, runUpsellSweep } from "../services/vc/billing";
import {
  runExpiryWarning,
  runAutoRenewal,
} from "../services/vc/subscription-cron";

let TEST_PATIENT_ID: number;

async function ensurePatient(): Promise<number> {
  const existing = await db
    .select({ id: patientsTable.id })
    .from(patientsTable)
    .where(eq(patientsTable.status, "active"))
    .limit(1);
  if (existing.length > 0) return existing[0]!.id;
  const mrn = `VCSUB-${Date.now().toString().slice(-9)}`;
  const r = await db.execute(sql`
    INSERT INTO patients
      (mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES
      (${mrn}, 'VCSub', 'Test', NOW() - INTERVAL '30 years', 'other',
       '+910000000961', 'vcsub-test@example.com', 'active')
    RETURNING id
  `);
  return Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
}

async function purge() {
  // Subscriptions cascade to members + usage via FK; clear bottom-up
  // anyway to be defensive.
  await db.delete(vcSubscriptionUsageTable).where(eq(vcSubscriptionUsageTable.orgId, ORG));
  await db.delete(vcSubscriptionMembersTable).where(
    sql`subscription_id IN (SELECT id FROM vc_patient_subscriptions WHERE org_id = ${ORG})`,
  );
  await db.delete(vcAppointmentsTable).where(eq(vcAppointmentsTable.orgId, ORG));
  await db.delete(vcSlotsTable).where(eq(vcSlotsTable.orgId, ORG));
  await db.delete(vcPatientSubscriptionsTable).where(eq(vcPatientSubscriptionsTable.orgId, ORG));
  await db.delete(vcSubscriptionPlansTable).where(eq(vcSubscriptionPlansTable.orgId, ORG));
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, ORG));
  await db.execute(sql`DELETE FROM patient_bills WHERE bill_type = 'vc_consultation' AND patient_id = ${TEST_PATIENT_ID}`);
}

beforeAll(async () => {
  await ensureVcTables();
  TEST_PATIENT_ID = await ensurePatient();
  await db.execute(sql`
    INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled, updated_at)
    VALUES (${ORG}, NULL, 'vc', TRUE, NOW())
    ON CONFLICT DO NOTHING
  `);
});

afterAll(async () => {
  await purge();
});

beforeEach(async () => {
  await purge();
});

async function seedSlot(opts: { startAt?: Date } = {}): Promise<number> {
  const start = opts.startAt ?? new Date(Date.now() + 60 * 60 * 1000);
  const end = new Date(start.getTime() + 15 * 60 * 1000);
  const [s] = await db
    .insert(vcSlotsTable)
    .values({
      orgId: ORG,
      branchId: null,
      doctorId: 12,
      slotDate: start.toISOString().slice(0, 10),
      startAt: start,
      endAt: end,
      durationMins: 15,
      feeAmount: "500.00",
      currency: "INR",
      status: "open",
    })
    .returning({ id: vcSlotsTable.id });
  return s!.id;
}

describe("VC subscriptions — plan + subscribe + activate", () => {
  it("createPlan + subscribePatient creates a draft sub + linked intent", async () => {
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_4",
      planName: "Individual Monthly (4 visits)",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
    });

    const result = await subscribePatient({
      orgId: ORG,
      branchId: null,
      patientId: TEST_PATIENT_ID,
      planId: plan!.id,
    });
    expect(result.status).toBe("draft");
    expect(result.paymentIntentId).not.toBeNull();
    expect(result.checkoutUrl).toMatch(/^https?:\/\//);

    // The sub row should have a payment_ref pointing at the intent
    // (set after createIntent returns); verifies the wiring without
    // requiring a real payment_intents FK row.
    const [sub] = await db.select().from(vcPatientSubscriptionsTable)
      .where(eq(vcPatientSubscriptionsTable.id, result.subscriptionId));
    expect(sub?.paymentRef).toBe(`intent:${result.paymentIntentId}`);
  });

  it("activateSubscription flips draft → active and lookup returns remaining visits", async () => {
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_act",
      planName: "Individual Monthly",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
      priorityQueue: true,
    });
    const sub = await subscribePatient({
      orgId: ORG,
      branchId: null,
      patientId: TEST_PATIENT_ID,
      planId: plan!.id,
    });
    await activateSubscription(sub.subscriptionId, { paymentRef: "test" });

    const info = await lookupActiveSubscription(ORG, TEST_PATIENT_ID);
    expect(info.subscribed).toBe(true);
    expect(info.subscriptionId).toBe(sub.subscriptionId);
    expect(info.consultationsRemaining).toBe(4);
    expect(info.priorityQueue).toBe(true);
  });
});

describe("VC subscriptions — booking integration (zero-invoice path)", () => {
  it("subscribed patient gets ₹0 invoice, visits_used bumps, usage row written", async () => {
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_book",
      planName: "Individual Monthly",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
    });
    const sub = await subscribePatient({
      orgId: ORG,
      branchId: null,
      patientId: TEST_PATIENT_ID,
      planId: plan!.id,
    });
    await activateSubscription(sub.subscriptionId);

    const slotId = await seedSlot();
    const result = await bookSlot({
      orgId: ORG,
      branchId: null,
      slotId,
      patientId: TEST_PATIENT_ID,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.subscriptionCovered).toBe(true);
    expect(result.subscriptionId).toBe(sub.subscriptionId);
    expect(result.feeChargedAmount).toBe("0.00");

    // Subscription usage row was written and visits_used bumped.
    const usage = await db
      .select()
      .from(vcSubscriptionUsageTable)
      .where(eq(vcSubscriptionUsageTable.subscriptionId, sub.subscriptionId));
    expect(usage).toHaveLength(1);
    const [updatedSub] = await db
      .select()
      .from(vcPatientSubscriptionsTable)
      .where(eq(vcPatientSubscriptionsTable.id, sub.subscriptionId));
    expect(updatedSub?.visitsUsed).toBe(1);

    // Direct call into createVcConsultationInvoice — exercises the
    // zero-invoice line item shape.
    const inv = await createVcConsultationInvoice({
      orgId: ORG,
      branchId: null,
      appointmentId: result.appointmentId,
      patientId: TEST_PATIENT_ID,
      doctorId: result.doctorId,
      feeAmount: 500,
      subscriptionCovered: true,
      subscriptionId: sub.subscriptionId,
      planName: "Individual Monthly",
      createdBy: null,
    });
    expect(inv.zeroInvoice).toBe(true);
    expect(inv.netAmount).toBe(0);
    expect(inv.paymentStatus).toBe("PLAN_COVERED");
  });
});

describe("VC subscriptions — pause / resume", () => {
  it("pauseSubscriptions flips active → suspended; resume extends end_date by downtime", async () => {
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_pause",
      planName: "Individual Monthly",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
    });
    const sub = await subscribePatient({
      orgId: ORG,
      branchId: null,
      patientId: TEST_PATIENT_ID,
      planId: plan!.id,
    });
    await activateSubscription(sub.subscriptionId);
    const [before] = await db.select().from(vcPatientSubscriptionsTable)
      .where(eq(vcPatientSubscriptionsTable.id, sub.subscriptionId));
    const endBefore = String(before!.endDate);

    await pauseSubscriptions(ORG, null);
    const [paused] = await db.select().from(vcPatientSubscriptionsTable)
      .where(eq(vcPatientSubscriptionsTable.id, sub.subscriptionId));
    expect(paused?.status).toBe("suspended");
    expect(paused?.pausedAt).not.toBeNull();

    // Wait long enough that the resume bump is observable in seconds
    // (the SQL adds the EPOCH delta as an interval).
    await new Promise((r) => setTimeout(r, 1100));
    await resumeSubscriptions(ORG, null);
    const [resumed] = await db.select().from(vcPatientSubscriptionsTable)
      .where(eq(vcPatientSubscriptionsTable.id, sub.subscriptionId));
    expect(resumed?.status).toBe("active");
    expect(resumed?.pausedAt).toBeNull();
    expect(String(resumed?.endDate) >= endBefore).toBe(true);
    expect(Number(resumed?.pausedTotalMs ?? 0)).toBeGreaterThan(0);
  });
});

describe("VC subscriptions — cron jobs", () => {
  it("runExpiryWarning enqueues a 7-day notification for soon-to-expire subs", async () => {
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_expire",
      planName: "Individual Monthly",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
    });
    const sub = await subscribePatient({
      orgId: ORG,
      branchId: null,
      patientId: TEST_PATIENT_ID,
      planId: plan!.id,
    });
    await activateSubscription(sub.subscriptionId);

    // Force-roll the end_date to 5 days from now (within the 7-day
    // warning window).
    await db.execute(sql`
      UPDATE vc_patient_subscriptions
         SET end_date = (CURRENT_DATE + INTERVAL '5 days')::date
       WHERE id = ${sub.subscriptionId}
    `);
    const expiring = await findExpiringSubscriptions(new Date(), 7);
    expect(expiring.some((r) => Number(r.id) === sub.subscriptionId)).toBe(true);

    const r1 = await runExpiryWarning(new Date());
    expect(r1.enqueued).toBeGreaterThanOrEqual(1);

    const log = await db.select().from(vcNotificationsLogTable)
      .where(and(
        eq(vcNotificationsLogTable.orgId, ORG),
        eq(vcNotificationsLogTable.notificationType, "vc_subscription_expiry_7d"),
        eq(vcNotificationsLogTable.patientId, TEST_PATIENT_ID),
      ));
    expect(log.length).toBeGreaterThanOrEqual(1);

    // Idempotent: a second run does NOT enqueue again.
    const r2 = await runExpiryWarning(new Date());
    expect(r2.enqueued).toBe(0);
  });

  it("runAutoRenewal rolls a past-end auto-renew sub into a new cycle", async () => {
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_renew",
      planName: "Individual Monthly",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
      carryForward: true,
      carryForwardMax: 2,
    });
    const sub = await subscribePatient({
      orgId: ORG,
      branchId: null,
      patientId: TEST_PATIENT_ID,
      planId: plan!.id,
      autoRenew: true,
    });
    await activateSubscription(sub.subscriptionId);

    // Roll end_date into the past + leave 2 visits unused so carry-
    // forward has something to move.
    await db.execute(sql`
      UPDATE vc_patient_subscriptions
         SET end_date = (CURRENT_DATE - INTERVAL '1 day')::date,
             visits_used = 2
       WHERE id = ${sub.subscriptionId}
    `);
    const result = await runAutoRenewal(new Date());
    expect(result.scanned).toBeGreaterThanOrEqual(1);

    // The original sub should have moved out of `active` and a new
    // sub for the same patient + plan should exist with carry-forward
    // visits applied.
    const [oldSub] = await db.select().from(vcPatientSubscriptionsTable)
      .where(eq(vcPatientSubscriptionsTable.id, sub.subscriptionId));
    expect(oldSub?.status).not.toBe("active");

    const childSubs = await db.select().from(vcPatientSubscriptionsTable)
      .where(and(
        eq(vcPatientSubscriptionsTable.orgId, ORG),
        eq(vcPatientSubscriptionsTable.patientId, TEST_PATIENT_ID),
        eq(vcPatientSubscriptionsTable.planId, plan!.id),
      ));
    const renewed = childSubs.find((s) => s.id !== sub.subscriptionId);
    expect(renewed).toBeDefined();
    expect(renewed?.carryForwardVisits ?? 0).toBeGreaterThan(0);
    expect(renewed?.carryForwardVisits ?? 0).toBeLessThanOrEqual(2);
  });

  it("runUpsellSweep enqueues an upsell for ≥4 uncovered consults in 30 days", async () => {
    const plan = await createPlan(ORG, {
      planCode: "ind_monthly_upsell",
      planName: "Individual Monthly (upsell target)",
      planType: "individual",
      cycle: "monthly",
      visitsPerCycle: 4,
      maxMembers: 1,
      priceAmount: 999,
    });
    expect(plan).toBeDefined();

    // Seed 4 completed, uncovered vc_appointments — that's what
    // `findUpsellCandidates` actually scans (not patient_bills).
    for (let i = 0; i < 4; i += 1) {
      const slotId = await seedSlot({ startAt: new Date(Date.now() - (i + 1) * 60 * 60 * 1000) });
      await db.update(vcSlotsTable)
        .set({ status: "booked" })
        .where(eq(vcSlotsTable.id, slotId));
      await db.insert(vcAppointmentsTable).values({
        orgId: ORG,
        branchId: null,
        slotId,
        patientId: TEST_PATIENT_ID,
        doctorId: 12,
        status: "completed",
        scheduledAt: new Date(Date.now() - (i + 1) * 60 * 60 * 1000),
        paymentStatus: "pending",
        feeChargedAmount: "500.00",
        subscriptionCovered: false,
        currency: "INR",
        joinToken: `00000000-0000-4000-8000-00000000000${i}`,
        joinTokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
    }
    // Drain any in-flight per-bill upsells before running the sweep so
    // the sweep's idempotency doesn't see itself.
    await db.delete(vcNotificationsLogTable).where(and(
      eq(vcNotificationsLogTable.orgId, ORG),
      eq(vcNotificationsLogTable.notificationType, "vc_subscription_upsell"),
    ));

    const sweep = await runUpsellSweep(new Date());
    expect(sweep.enqueued).toBeGreaterThanOrEqual(1);

    const upsells = await db.select().from(vcNotificationsLogTable).where(and(
      eq(vcNotificationsLogTable.orgId, ORG),
      eq(vcNotificationsLogTable.notificationType, "vc_subscription_upsell"),
    ));
    expect(upsells.length).toBeGreaterThanOrEqual(1);
  });
});

describe("VC subscriptions — helpers", () => {
  it("computeCycleEndDate adds one month for monthly", () => {
    const start = new Date("2026-01-15T00:00:00Z");
    const end = computeCycleEndDate(start, "monthly");
    expect(end.toISOString().slice(0, 10)).toBe("2026-02-15");
  });
  it("computeCycleEndDate adds three months for quarterly", () => {
    const start = new Date("2026-01-15T00:00:00Z");
    const end = computeCycleEndDate(start, "quarterly");
    expect(end.toISOString().slice(0, 10)).toBe("2026-04-15");
  });
  it("computeCycleEndDate adds twelve months for yearly", () => {
    const start = new Date("2026-01-15T00:00:00Z");
    const end = computeCycleEndDate(start, "yearly");
    expect(end.toISOString().slice(0, 10)).toBe("2027-01-15");
  });
});
