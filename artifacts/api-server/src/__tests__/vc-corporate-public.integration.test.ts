/**
 * End-to-end integration tests for the corporate enrolment + HR portal
 * flow (Task #989).
 *
 * Covers:
 *   - POST /api/public/vc/corporate/enroll happy path, idempotency on
 *     (plan, employeeCode), and 409 SEAT_CAP_REACHED past the cap.
 *   - GET  /api/public/vc/hr/:token/{summary,employees,invoices} return
 *     the expected shape for a known plan, and 404 for a malformed/
 *     unknown HR portal token.
 *   - generateConsolidatedInvoice: totals match
 *       seats * per_seat_price * (1 + gst_percent/100)
 *     when no consultations have happened, and the second call for the
 *     same (plan, billingMonth) is idempotent (same invoiceId).
 *
 * Mounts only the corporate-public router on a fresh Express app so
 * we don't pull in the full server bootstrap.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import corporatePublicRouter from "../routes/vc/corporate-public";
import { ensureVcTables } from "../services/vc/bootstrap";
import {
  createCorporatePlan,
  generateConsolidatedInvoice,
} from "../services/vc/corporate";

// Disable per-IP / per-token rate limiting in supertest runs.
process.env.DISABLE_RATE_LIMIT = "1";

const ORG_ID = 989_001;

function buildApp() {
  const app = express();
  app.use(express.json());
  // The router defines fully-qualified `/public/vc/...` paths, but the
  // production mount adds the `/api` prefix. Mirror that here.
  app.use("/api", corporatePublicRouter);
  return app;
}

interface PlanRow {
  id: number;
  company_code: string;
  hr_portal_token: string;
  org_id: number;
}

async function seedPlan(opts: {
  contractCode: string;
  seatsPurchased: number;
  perSeatPrice: number;
  gstPercent?: number;
  visitsPerEmployeePerMonth?: number;
}): Promise<PlanRow> {
  const row = (await createCorporatePlan(ORG_ID, {
    contractCode: opts.contractCode,
    corporateName: "Acme Corp",
    billingModel: "postpaid",
    seatsPurchased: opts.seatsPurchased,
    perSeatPrice: opts.perSeatPrice,
    gstPercent: opts.gstPercent ?? 18,
    visitsPerEmployeePerMonth: opts.visitsPerEmployeePerMonth ?? 4,
    startDate: "2026-01-01",
    currency: "INR",
  })) as unknown as PlanRow;
  return row;
}

async function purgeAll() {
  await db.execute(sql`
    DELETE FROM vc_corporate_invoices WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM vc_subscription_members WHERE subscription_id IN
      (SELECT id FROM vc_patient_subscriptions WHERE org_id = ${ORG_ID});
  `);
  await db.execute(sql`
    DELETE FROM vc_patient_subscriptions WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM vc_corporate_employees WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM vc_corporate_plans WHERE org_id = ${ORG_ID};
  `);
  await db.execute(sql`
    DELETE FROM vc_subscription_plans WHERE org_id = ${ORG_ID};
  `);
  // Patients created by the enrol path use synthetic email addresses
  // we can target.
  await db.execute(sql`
    DELETE FROM patients WHERE email LIKE '%@vc-corp-989.test';
  `);
}

describe("vc corporate public flow (integration)", () => {
  beforeAll(async () => {
    await ensureVcTables();
    await purgeAll();
  });

  afterAll(async () => {
    await purgeAll();
  });

  beforeEach(async () => {
    await purgeAll();
  });

  it("enrols an employee, is idempotent on (plan, employeeCode), and 409s past the seat cap", async () => {
    const plan = await seedPlan({
      contractCode: "ACME-989-A",
      seatsPurchased: 2,
      perSeatPrice: 100,
    });
    const app = buildApp();

    const enrol1 = await request(app)
      .post("/api/public/vc/corporate/enroll")
      .send({
        companyCode: plan.company_code,
        employeeCode: "EMP-001",
        fullName: "Alice Example",
        email: "alice@vc-corp-989.test",
      });
    expect(enrol1.status).toBe(201);
    expect(enrol1.body.ok).toBe(true);
    expect(enrol1.body.patientId).toBeGreaterThan(0);
    expect(enrol1.body.subscriptionId).toBeGreaterThan(0);
    expect(enrol1.body.corporateName).toBe("Acme Corp");

    // Idempotent: same (plan, employeeCode) returns the same ids.
    const enrol1Again = await request(app)
      .post("/api/public/vc/corporate/enroll")
      .send({
        companyCode: plan.company_code,
        employeeCode: "EMP-001",
        fullName: "Alice Example",
        email: "alice@vc-corp-989.test",
      });
    expect(enrol1Again.status).toBe(201);
    expect(enrol1Again.body.patientId).toBe(enrol1.body.patientId);
    expect(enrol1Again.body.subscriptionId).toBe(enrol1.body.subscriptionId);

    // Confirm only one employee row exists for EMP-001.
    const empRows = await db.execute<{ c: number }>(sql`
      SELECT COUNT(*)::int AS c
        FROM vc_corporate_employees
       WHERE corporate_plan_id = ${plan.id} AND employee_code = 'EMP-001'
    `);
    expect(empRows.rows[0]!.c).toBe(1);

    // Second seat — still under the cap.
    const enrol2 = await request(app)
      .post("/api/public/vc/corporate/enroll")
      .send({
        companyCode: plan.company_code,
        employeeCode: "EMP-002",
        fullName: "Bob Example",
        email: "bob@vc-corp-989.test",
      });
    expect(enrol2.status).toBe(201);

    // Third seat — over the cap → 409 SEAT_CAP_REACHED.
    const enrol3 = await request(app)
      .post("/api/public/vc/corporate/enroll")
      .send({
        companyCode: plan.company_code,
        employeeCode: "EMP-003",
        fullName: "Carol Example",
        email: "carol@vc-corp-989.test",
      });
    expect(enrol3.status).toBe(409);
    expect(enrol3.body.code).toBe("SEAT_CAP_REACHED");

    // Bad company code → 404.
    const badCode = await request(app)
      .post("/api/public/vc/corporate/enroll")
      .send({
        companyCode: "DOES-NOT-EXIST-989",
        employeeCode: "EMP-X",
        fullName: "X",
        email: "x@vc-corp-989.test",
      });
    expect(badCode.status).toBe(404);
    expect(badCode.body.code).toBe("INVALID_COMPANY_CODE");
  });

  it("HR portal endpoints validate the token and return plan-bound data", async () => {
    const plan = await seedPlan({
      contractCode: "ACME-989-B",
      seatsPurchased: 5,
      perSeatPrice: 50,
    });
    const app = buildApp();

    // Enrol one employee so summary/employees has something to report.
    const enrol = await request(app)
      .post("/api/public/vc/corporate/enroll")
      .send({
        companyCode: plan.company_code,
        employeeCode: "EMP-100",
        fullName: "Dana Example",
        email: "dana@vc-corp-989.test",
      });
    expect(enrol.status).toBe(201);

    // summary
    const summary = await request(app).get(
      `/api/public/vc/hr/${plan.hr_portal_token}/summary`,
    );
    expect(summary.status).toBe(200);
    expect(summary.body.plan.id).toBe(plan.id);
    expect(summary.body.plan.seatsPurchased).toBe(5);
    expect(summary.body.plan.seatsEnrolled).toBe(1);
    expect(summary.body.companyCode).toBe(plan.company_code);
    expect(Array.isArray(summary.body.monthlyConsultations)).toBe(true);
    expect(Array.isArray(summary.body.zeroUsageEmployees)).toBe(true);

    // employees
    const employees = await request(app).get(
      `/api/public/vc/hr/${plan.hr_portal_token}/employees`,
    );
    expect(employees.status).toBe(200);
    expect(Array.isArray(employees.body.rows)).toBe(true);
    expect(employees.body.rows.length).toBe(1);
    expect(employees.body.rows[0].employeeCode).toBe("EMP-100");

    // invoices (none yet)
    const invoices = await request(app).get(
      `/api/public/vc/hr/${plan.hr_portal_token}/invoices`,
    );
    expect(invoices.status).toBe(200);
    expect(Array.isArray(invoices.body.rows)).toBe(true);
    expect(invoices.body.rows.length).toBe(0);

    // Bad token (well-formed but unknown) → 404.
    const badToken = await request(app).get(
      "/api/public/vc/hr/unknown_but_well_formed_token_989/summary",
    );
    expect(badToken.status).toBe(404);
    expect(badToken.body.error).toBe("INVALID_HR_TOKEN");

    // Malformed token (too short) → 404.
    const malformed = await request(app).get(
      "/api/public/vc/hr/short/summary",
    );
    expect(malformed.status).toBe(404);
    expect(malformed.body.error).toBe("INVALID_HR_TOKEN");

    // Same guard applies to employees + invoices endpoints.
    const badEmps = await request(app).get(
      "/api/public/vc/hr/unknown_but_well_formed_token_989/employees",
    );
    expect(badEmps.status).toBe(404);
    const badInvs = await request(app).get(
      "/api/public/vc/hr/unknown_but_well_formed_token_989/invoices",
    );
    expect(badInvs.status).toBe(404);
  });

  it("generateConsolidatedInvoice math matches seats × per_seat_price × (1 + gst%) and is idempotent on (plan, month)", async () => {
    const seats = 4;
    const perSeat = 250;
    const gst = 18;
    const plan = await seedPlan({
      contractCode: "ACME-989-C",
      seatsPurchased: seats,
      perSeatPrice: perSeat,
      gstPercent: gst,
    });

    // No consultations → usage_fee = 0, totals are pure base × tax.
    const billingMonth = new Date(Date.UTC(2026, 3, 1)); // 2026-04-01
    const inv1 = await generateConsolidatedInvoice(plan.id, billingMonth);
    expect(inv1).not.toBeNull();

    const expectedSubtotal = seats * perSeat; // 1000
    const expectedTotal = Math.round(expectedSubtotal * (1 + gst / 100) * 100) / 100; // 1180
    expect(inv1!.totalAmount).toBe(expectedTotal);
    expect(inv1!.consultations).toBe(0);

    // DB row contains the math broken out.
    const rows = await db.execute<{
      base_fee: string;
      usage_fee: string;
      tax_amount: string;
      total_amount: string;
      invoice_no: string;
    }>(sql`
      SELECT base_fee, usage_fee, tax_amount, total_amount, invoice_no
        FROM vc_corporate_invoices
       WHERE id = ${inv1!.invoiceId}
    `);
    const r = rows.rows[0]!;
    expect(Number(r.base_fee)).toBe(expectedSubtotal);
    expect(Number(r.usage_fee)).toBe(0);
    expect(Number(r.tax_amount)).toBe(
      Math.round((expectedSubtotal * gst) / 100 * 100) / 100,
    );
    expect(Number(r.total_amount)).toBe(expectedTotal);
    expect(r.invoice_no).toMatch(/^VCC-\d+-\d{6}$/);

    // Idempotent on (plan, billing_month): second call returns the
    // same invoiceId, no second row.
    const inv2 = await generateConsolidatedInvoice(plan.id, billingMonth);
    expect(inv2).not.toBeNull();
    expect(inv2!.invoiceId).toBe(inv1!.invoiceId);
    expect(inv2!.totalAmount).toBe(expectedTotal);

    const countRow = await db.execute<{ c: number }>(sql`
      SELECT COUNT(*)::int AS c FROM vc_corporate_invoices
       WHERE corporate_plan_id = ${plan.id}
    `);
    expect(countRow.rows[0]!.c).toBe(1);

    // Different month for the same plan → distinct invoice row.
    const otherMonth = new Date(Date.UTC(2026, 4, 1)); // 2026-05-01
    const inv3 = await generateConsolidatedInvoice(plan.id, otherMonth);
    expect(inv3).not.toBeNull();
    expect(inv3!.invoiceId).not.toBe(inv1!.invoiceId);

    const countRow2 = await db.execute<{ c: number }>(sql`
      SELECT COUNT(*)::int AS c FROM vc_corporate_invoices
       WHERE corporate_plan_id = ${plan.id}
    `);
    expect(countRow2.rows[0]!.c).toBe(2);
  });
});
