/**
 * VC corporate-plan service: plan CRUD, employee self-enrolment,
 * monthly consolidated invoicing, and utilisation analytics.
 *
 * Usage attribution joins `vc_appointments` to active corporate
 * subscriptions on `(patient_id, corporate_plan_id)` so existing
 * booking flows don't need to set `corporate_employee_id` for analytics
 * to work.
 */
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  vcCorporatePlansTable,
  vcCorporateEmployeesTable,
  vcCorporateInvoicesTable,
  vcPatientSubscriptionsTable,
  vcSubscriptionMembersTable,
  patientsTable,
} from "@workspace/db";
import { randomBytes, randomUUID } from "node:crypto";
import { computeCycleEndDate } from "./subscriptions";
import {
  sendConsolidatedInvoiceEmail,
  sendHrPortalWelcomeEmail,
} from "./corporate-emails";
import { logger } from "../../lib/logger";

/**
 * Memorable company code (`ACME-HR-7K2P9`). Suffix uses Crockford
 * base32 (no I/L/O/U) so users don't mistype it.
 */
export function generateCompanyCode(corporateName: string): string {
  const slug = corporateName
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 12) || "CORP";
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const bytes = randomBytes(5);
  let suffix = "";
  for (let i = 0; i < 5; i += 1) suffix += alphabet[bytes[i]! % alphabet.length];
  return `${slug}-HR-${suffix}`;
}

/** URL-safe HR portal token. Long-lived, rotatable via admin endpoint. */
export function generateHrPortalToken(): string {
  return randomBytes(24).toString("base64url");
}

export interface CorporatePlanInput {
  contractCode: string;
  corporateName: string;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  gstin?: string | null;
  billingAddress?: string | null;
  billingModel?: "prepaid" | "postpaid";
  visitsPerEmployeePerMonth?: number | null;
  maxEmployees?: number | null;
  perVisitRate?: number | null;
  monthlyBaseFee?: number | null;
  perSeatPrice?: number | null;
  seatsPurchased?: number;
  gstPercent?: number;
  currency?: string;
  startDate: string;
  endDate?: string | null;
  hrPortalAdminEmail?: string | null;
  crmAccountId?: number | null;
  notes?: string | null;
}

/** Throws `INVALID_CRM_ACCOUNT` if the CRM account does not belong to the org. */
async function assertCrmAccountInOrg(orgId: number, crmAccountId: number | null | undefined): Promise<void> {
  if (crmAccountId == null) return;
  const r = await db.execute(sql`
    SELECT 1 FROM crm_accounts WHERE id = ${crmAccountId} AND org_id = ${orgId} LIMIT 1
  `);
  if ((r as unknown as { rows: unknown[] }).rows.length === 0) {
    throw new Error("INVALID_CRM_ACCOUNT");
  }
}

export async function createCorporatePlan(orgId: number, input: CorporatePlanInput) {
  await assertCrmAccountInOrg(orgId, input.crmAccountId);
  const companyCode = await generateUniqueCompanyCode(input.corporateName);
  const hrPortalToken = generateHrPortalToken();

  const inserted = await db.execute(sql`
    INSERT INTO vc_corporate_plans
      (org_id, contract_code, corporate_name, contact_name, contact_email,
       contact_phone, gstin, billing_address, billing_model,
       visits_per_employee_per_month, max_employees, per_visit_rate,
       monthly_base_fee, currency, start_date, end_date,
       hr_portal_admin_email, notes,
       company_code, hr_portal_token, seats_purchased, per_seat_price,
       gst_percent, crm_account_id)
    VALUES
      (${orgId}, ${input.contractCode}, ${input.corporateName},
       ${input.contactName ?? null}, ${input.contactEmail ?? null},
       ${input.contactPhone ?? null}, ${input.gstin ?? null},
       ${input.billingAddress ?? null}, ${input.billingModel ?? "postpaid"},
       ${input.visitsPerEmployeePerMonth ?? null}, ${input.maxEmployees ?? null},
       ${input.perVisitRate != null ? String(input.perVisitRate) : null},
       ${input.monthlyBaseFee != null ? String(input.monthlyBaseFee) : null},
       ${input.currency ?? "INR"}, ${input.startDate}, ${input.endDate ?? null},
       ${input.hrPortalAdminEmail ?? null}, ${input.notes ?? null},
       ${companyCode}, ${hrPortalToken}, ${input.seatsPurchased ?? 0},
       ${input.perSeatPrice != null ? String(input.perSeatPrice) : null},
       ${String(input.gstPercent ?? 18)}, ${input.crmAccountId ?? null})
    RETURNING *
  `);
  const row = (inserted as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
  if (!row) throw new Error("Failed to insert corporate plan");

  // Fire-and-await the HR welcome email but isolate failures so plan
  // creation always succeeds even when SMTP is misbehaving.
  try {
    await sendHrPortalWelcomeEmail({
      corporateName: String(row["corporate_name"] ?? input.corporateName),
      contractCode: String(row["contract_code"] ?? input.contractCode),
      hrPortalAdminEmail:
        (row["hr_portal_admin_email"] as string | null | undefined) ??
        input.hrPortalAdminEmail ??
        null,
      hrPortalToken: String(row["hr_portal_token"] ?? hrPortalToken),
      companyCode: String(row["company_code"] ?? companyCode),
      contactName:
        (row["contact_name"] as string | null | undefined) ?? input.contactName ?? null,
    });
  } catch (err) {
    logger.error(
      { err, corporateName: input.corporateName },
      "[VC Corp] HR welcome email dispatch failed (plan creation succeeded)",
    );
  }
  return row;
}

async function generateUniqueCompanyCode(corporateName: string, attempts = 5): Promise<string> {
  for (let i = 0; i < attempts; i += 1) {
    const code = generateCompanyCode(corporateName);
    const r = await db.execute(sql`
      SELECT 1 FROM vc_corporate_plans WHERE company_code = ${code} LIMIT 1
    `);
    if ((r as unknown as { rows: unknown[] }).rows.length === 0) return code;
  }
  // Highly unlikely; fall back to UUID-derived suffix.
  return `CORP-HR-${randomUUID().slice(0, 8).toUpperCase()}`;
}

export async function listCorporatePlans(orgId: number) {
  // Returns plan rows enriched with `seatsEnrolled` (active employees)
  // and `lastInvoiceMonth` (most recent billingMonth) so the admin UI
  // can show seat utilisation + last invoice month at a glance without
  // an N+1 round-trip per plan.
  const rows = await db.execute(sql`
    SELECT p.*,
           COALESCE(e.c, 0)::int AS seats_enrolled,
           i.last_invoice_month AS last_invoice_month
      FROM vc_corporate_plans p
      LEFT JOIN (
        SELECT corporate_plan_id, COUNT(*) AS c
          FROM vc_corporate_employees
         WHERE status = 'active'
         GROUP BY corporate_plan_id
      ) e ON e.corporate_plan_id = p.id
      LEFT JOIN (
        SELECT corporate_plan_id, MAX(billing_month) AS last_invoice_month
          FROM vc_corporate_invoices
         GROUP BY corporate_plan_id
      ) i ON i.corporate_plan_id = p.id
     WHERE p.org_id = ${orgId}
     ORDER BY p.created_at DESC NULLS LAST, p.id DESC
  `);
  type Row = Record<string, unknown> & {
    id: number;
    contract_code: string;
    corporate_name: string;
    seats_purchased: number;
    seats_enrolled: number;
    last_invoice_month: string | null;
  };
  const list = (rows as unknown as { rows: Row[] }).rows;
  return list.map((r) => ({
    id: Number(r.id),
    contractCode: r.contract_code,
    corporateName: r.corporate_name,
    contactName: r["contact_name"] ?? null,
    contactEmail: r["contact_email"] ?? null,
    contactPhone: r["contact_phone"] ?? null,
    gstin: r["gstin"] ?? null,
    billingAddress: r["billing_address"] ?? null,
    billingModel: r["billing_model"],
    visitsPerEmployeePerMonth: r["visits_per_employee_per_month"] ?? null,
    maxEmployees: r["max_employees"] ?? null,
    perVisitRate: r["per_visit_rate"] ?? null,
    monthlyBaseFee: r["monthly_base_fee"] ?? null,
    perSeatPrice: r["per_seat_price"] ?? null,
    seatsPurchased: Number(r.seats_purchased ?? 0),
    seatsEnrolled: Number(r.seats_enrolled ?? 0),
    gstPercent: r["gst_percent"] ?? 0,
    currency: r["currency"],
    startDate: r["start_date"] == null ? null : String(r["start_date"]),
    endDate: r["end_date"] == null ? null : String(r["end_date"]),
    hrPortalToken: r["hr_portal_token"] ?? null,
    hrPortalAdminEmail: r["hr_portal_admin_email"] ?? null,
    crmAccountId: r["crm_account_id"] ?? null,
    status: r["status"],
    notes: r["notes"] ?? null,
    companyCode: r["company_code"] ?? null,
    lastInvoiceMonth: r.last_invoice_month == null ? null : String(r.last_invoice_month),
  }));
}

export async function getCorporatePlan(orgId: number, id: number) {
  const [row] = await db
    .select()
    .from(vcCorporatePlansTable)
    .where(and(eq(vcCorporatePlansTable.orgId, orgId), eq(vcCorporatePlansTable.id, id)))
    .limit(1);
  return row ?? null;
}

export async function getCorporatePlanByToken(token: string) {
  const [row] = await db
    .select()
    .from(vcCorporatePlansTable)
    .where(eq(vcCorporatePlansTable.hrPortalToken, token))
    .limit(1);
  return row ?? null;
}

export async function getCorporatePlanByCompanyCode(code: string) {
  const [row] = await db
    .select()
    .from(vcCorporatePlansTable)
    .where(eq(vcCorporatePlansTable.companyCode, code))
    .limit(1);
  return row ?? null;
}

export async function updateCorporatePlan(
  orgId: number,
  id: number,
  patch: Partial<CorporatePlanInput> & { status?: string },
) {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.contractCode !== undefined) set.contractCode = patch.contractCode;
  if (patch.corporateName !== undefined) set.corporateName = patch.corporateName;
  if (patch.contactName !== undefined) set.contactName = patch.contactName;
  if (patch.contactEmail !== undefined) set.contactEmail = patch.contactEmail;
  if (patch.contactPhone !== undefined) set.contactPhone = patch.contactPhone;
  if (patch.gstin !== undefined) set.gstin = patch.gstin;
  if (patch.billingAddress !== undefined) set.billingAddress = patch.billingAddress;
  if (patch.billingModel !== undefined) set.billingModel = patch.billingModel;
  if (patch.visitsPerEmployeePerMonth !== undefined)
    set.visitsPerEmployeePerMonth = patch.visitsPerEmployeePerMonth;
  if (patch.maxEmployees !== undefined) set.maxEmployees = patch.maxEmployees;
  if (patch.perVisitRate !== undefined)
    set.perVisitRate = patch.perVisitRate != null ? String(patch.perVisitRate) : null;
  if (patch.monthlyBaseFee !== undefined)
    set.monthlyBaseFee = patch.monthlyBaseFee != null ? String(patch.monthlyBaseFee) : null;
  if (patch.perSeatPrice !== undefined)
    set.perSeatPrice = patch.perSeatPrice != null ? String(patch.perSeatPrice) : null;
  if (patch.seatsPurchased !== undefined) set.seatsPurchased = patch.seatsPurchased;
  if (patch.gstPercent !== undefined) set.gstPercent = String(patch.gstPercent);
  if (patch.currency !== undefined) set.currency = patch.currency;
  if (patch.startDate !== undefined) set.startDate = patch.startDate;
  if (patch.endDate !== undefined) set.endDate = patch.endDate;
  if (patch.hrPortalAdminEmail !== undefined) set.hrPortalAdminEmail = patch.hrPortalAdminEmail;
  if (patch.notes !== undefined) set.notes = patch.notes;
  if (patch.status !== undefined) set.status = patch.status;
  if (patch.crmAccountId !== undefined) {
    await assertCrmAccountInOrg(orgId, patch.crmAccountId);
    set.crmAccountId = patch.crmAccountId;
  }
  const [row] = await db
    .update(vcCorporatePlansTable)
    .set(set)
    .where(and(eq(vcCorporatePlansTable.orgId, orgId), eq(vcCorporatePlansTable.id, id)))
    .returning();
  return row ?? null;
}

export async function archiveCorporatePlan(orgId: number, id: number) {
  return updateCorporatePlan(orgId, id, { status: "terminated" });
}

export async function rotateHrPortalToken(orgId: number, id: number) {
  const newToken = generateHrPortalToken();
  const [row] = await db
    .update(vcCorporatePlansTable)
    .set({ hrPortalToken: newToken, updatedAt: new Date() })
    .where(and(eq(vcCorporatePlansTable.orgId, orgId), eq(vcCorporatePlansTable.id, id)))
    .returning();
  return row ?? null;
}



export interface EnrollEmployeeInput {
  companyCode: string;
  employeeCode: string;
  fullName: string;
  email: string;
  phone?: string | null;
  department?: string | null;
  designation?: string | null;
}

export interface EnrollEmployeeResult {
  employeeId: number;
  patientId: number;
  subscriptionId: number;
  corporatePlanId: number;
  corporateName: string;
}

/**
 * Enrolls a new employee under a corporate plan. Creates (or matches by
 * email) a `patients` row, inserts a `vc_corporate_employees` row, and
 * opens an `active`-status `vc_patient_subscriptions` row carrying
 * `corporate_plan_id` so existing booking logic surfaces it via
 * `lookupActiveSubscription` with `coveragePct = 100`.
 *
 * Idempotency: re-enrolling the same (corporate, employeeCode) pair
 * is a no-op that returns the existing rows.
 */
export async function enrollCorporateEmployee(
  input: EnrollEmployeeInput,
): Promise<EnrollEmployeeResult> {
  const plan = await getCorporatePlanByCompanyCode(input.companyCode);
  if (!plan) throw new Error("INVALID_COMPANY_CODE");
  if (plan.status !== "active") throw new Error("PLAN_INACTIVE");

  // Seat cap check.
  if (plan.seatsPurchased > 0) {
    const enrolledCount = await db.execute(sql`
      SELECT COUNT(*)::int AS c FROM vc_corporate_employees
       WHERE corporate_plan_id = ${plan.id} AND status = 'active'
    `);
    const current = Number(
      (enrolledCount as unknown as { rows: Array<{ c: number }> }).rows[0]?.c ?? 0,
    );
    if (current >= plan.seatsPurchased) {
      throw new Error("SEAT_CAP_REACHED");
    }
  }

  // Idempotent: existing employee row → return as-is.
  const existing = await db
    .select()
    .from(vcCorporateEmployeesTable)
    .where(
      and(
        eq(vcCorporateEmployeesTable.corporatePlanId, plan.id),
        eq(vcCorporateEmployeesTable.employeeCode, input.employeeCode),
      ),
    )
    .limit(1);
  if (existing[0]) {
    const e = existing[0];
    if (e.patientId == null) throw new Error("EMPLOYEE_MISSING_PATIENT");
    const subRow = await db
      .select()
      .from(vcPatientSubscriptionsTable)
      .where(
        and(
          eq(vcPatientSubscriptionsTable.patientId, e.patientId),
          eq(vcPatientSubscriptionsTable.corporatePlanId, plan.id),
          eq(vcPatientSubscriptionsTable.status, "active"),
        ),
      )
      .limit(1);
    if (subRow[0]) {
      return {
        employeeId: e.id,
        patientId: e.patientId,
        subscriptionId: subRow[0].id,
        corporatePlanId: plan.id,
        corporateName: plan.corporateName,
      };
    }
  }

  // Find or create the patient. Match on email when available so HMS
  // doesn't fork duplicate patient rows for an existing visitor.
  let patientId: number | null = null;
  if (input.email) {
    const [pat] = await db
      .select({ id: patientsTable.id })
      .from(patientsTable)
      .where(eq(patientsTable.email, input.email))
      .limit(1);
    patientId = pat?.id ?? null;
  }
  if (patientId == null) {
    const nameParts = input.fullName.trim().split(/\s+/);
    const firstName = (nameParts[0] ?? input.fullName).slice(0, 100) || "Employee";
    const lastName = (nameParts.slice(1).join(" ") || "—").slice(0, 100);
    // MRN column is varchar(20). Keep this prefix + base36 suffix ≤20 chars.
    const mrn = `MRN${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`.slice(0, 20);
    const [created] = await db
      .insert(patientsTable)
      .values({
        mrn,
        firstName,
        lastName,
        email: input.email,
        phone: input.phone ?? "",
        gender: "other",
        dateOfBirth: new Date("1970-01-01T00:00:00Z"),
      })
      .returning({ id: patientsTable.id });
    if (!created) throw new Error("PATIENT_CREATE_FAILED");
    patientId = created.id;
  }

  // Insert employee row (idempotent on (corporatePlanId, employeeCode)).
  const empIns = await db.execute(sql`
    INSERT INTO vc_corporate_employees
      (org_id, corporate_plan_id, patient_id, employee_code, full_name,
       email, phone, department, designation, status)
    VALUES
      (${plan.orgId}, ${plan.id}, ${patientId}, ${input.employeeCode}, ${input.fullName},
       ${input.email ?? null}, ${input.phone ?? null}, ${input.department ?? null},
       ${input.designation ?? null}, 'active')
    ON CONFLICT (corporate_plan_id, employee_code) DO UPDATE
      SET patient_id = EXCLUDED.patient_id,
          email = EXCLUDED.email,
          phone = EXCLUDED.phone,
          department = EXCLUDED.department,
          designation = EXCLUDED.designation,
          status = 'active',
          updated_at = NOW()
    RETURNING id
  `);
  const employeeId = Number(
    (empIns as unknown as { rows: Array<{ id: number }> }).rows[0]?.id,
  );

  // Open the per-employee subscription row. We synthesise plan_id =
  // -plan.id (negative sentinel is rejected by the FK) — instead, we
  // need a real placeholder vc_subscription_plan row OR we relax the
  // requirement. The simplest path: we keep plan_id pointed at a
  // shared "corporate placeholder" plan per org. Look it up / create
  // it here so the FK is satisfied without polluting the catalog.
  const placeholderPlanId = await ensureCorporatePlaceholderPlan(plan.orgId);

  const today = new Date();
  const startDate = today.toISOString().slice(0, 10);
  const cycleEnd = plan.endDate
    ? new Date(plan.endDate)
    : computeCycleEndDate(today, "monthly");
  const endDate = cycleEnd.toISOString().slice(0, 10);

  const [sub] = await db
    .insert(vcPatientSubscriptionsTable)
    .values({
      orgId: plan.orgId,
      branchId: null,
      patientId,
      planId: placeholderPlanId,
      planCodeSnapshot: `corporate:${plan.contractCode}`,
      startDate,
      endDate,
      visitsAllowed: plan.visitsPerEmployeePerMonth ?? null,
      visitsUsed: 0,
      status: "active",
      autoRenew: false,
      pricePaid: "0",
      currency: plan.currency,
      source: "corporate_assigned",
      corporatePlanId: plan.id,
    })
    .returning();
  if (!sub) throw new Error("SUBSCRIPTION_CREATE_FAILED");

  await db
    .insert(vcSubscriptionMembersTable)
    .values({
      subscriptionId: sub.id,
      patientId,
      relation: "primary",
      isPrimary: true,
    })
    .onConflictDoNothing();

  return {
    employeeId,
    patientId,
    subscriptionId: sub.id,
    corporatePlanId: plan.id,
    corporateName: plan.corporateName,
  };
}

/**
 * The corporate path needs a real `vc_subscription_plans` row to
 * satisfy the FK on `vc_patient_subscriptions.plan_id`, but we don't
 * want to surface a "Corporate Placeholder" plan in the patient
 * catalog. Solution: a single hidden, inactive plan per org, looked
 * up by the well-known plan_code `__corporate_placeholder__`. The
 * `is_active = false` flag keeps it out of `listPlans`.
 */
async function ensureCorporatePlaceholderPlan(orgId: number): Promise<number> {
  const lookup = await db.execute(sql`
    SELECT id FROM vc_subscription_plans
     WHERE org_id = ${orgId} AND plan_code = '__corporate_placeholder__'
     LIMIT 1
  `);
  const found = (lookup as unknown as { rows: Array<{ id: number }> }).rows[0];
  if (found) return found.id;
  const ins = await db.execute(sql`
    INSERT INTO vc_subscription_plans
      (org_id, plan_code, plan_name, plan_type, cycle, visits_per_cycle,
       max_members, price_amount, currency, is_active, display_order)
    VALUES
      (${orgId}, '__corporate_placeholder__', 'Corporate Placeholder',
       'corporate', 'monthly', NULL, 1, 0, 'INR', FALSE, 9999)
    ON CONFLICT (org_id, plan_code) DO UPDATE SET updated_at = NOW()
    RETURNING id
  `);
  return Number((ins as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
}



export interface HrPortalSummary {
  plan: {
    id: number;
    corporateName: string;
    contractCode: string;
    seatsPurchased: number;
    seatsEnrolled: number;
    visitsPerEmployeePerMonth: number | null;
    startDate: string;
    endDate: string | null;
    status: string;
    currency: string;
  };
  monthlyConsultations: Array<{ month: string; consults: number }>;
  topSpecialties: Array<{ specialty: string; consults: number }>;
  zeroUsageEmployees: Array<{
    id: number;
    employeeCode: string;
    fullName: string;
    email: string | null;
    department: string | null;
  }>;
}

export async function getHrPortalSummary(planId: number): Promise<HrPortalSummary | null> {
  const [plan] = await db
    .select()
    .from(vcCorporatePlansTable)
    .where(eq(vcCorporatePlansTable.id, planId))
    .limit(1);
  if (!plan) return null;

  const seatsEnrolledRow = await db.execute(sql`
    SELECT COUNT(*)::int AS c FROM vc_corporate_employees
     WHERE corporate_plan_id = ${planId} AND status = 'active'
  `);
  const seatsEnrolled = Number(
    (seatsEnrolledRow as unknown as { rows: Array<{ c: number }> }).rows[0]?.c ?? 0,
  );

  // Usage attribution: appointment.patient_id ↔ active corporate
  // subscription on this plan. Avoids relying on
  // vc_appointments.corporate_employee_id which booking flows do not
  // populate today.
  const monthlyRows = await db.execute(sql`
    SELECT TO_CHAR(date_trunc('month', a.scheduled_at), 'YYYY-MM') AS month,
           COUNT(*)::int AS consults
      FROM vc_appointments a
      JOIN vc_patient_subscriptions s
        ON s.patient_id = a.patient_id
       AND s.corporate_plan_id = ${planId}
       AND s.status = 'active'
     WHERE a.status IN ('completed', 'in_consultation')
       AND a.scheduled_at >= NOW() - INTERVAL '12 months'
     GROUP BY 1
     ORDER BY 1 ASC
  `);

  const specialtiesRows = await db.execute(sql`
    SELECT COALESCE(d.specialization, 'General') AS specialty,
           COUNT(*)::int AS consults
      FROM vc_appointments a
      JOIN vc_patient_subscriptions s
        ON s.patient_id = a.patient_id
       AND s.corporate_plan_id = ${planId}
       AND s.status = 'active'
      LEFT JOIN doctors d ON d.id = a.doctor_id
     WHERE a.status IN ('completed', 'in_consultation')
       AND a.scheduled_at >= NOW() - INTERVAL '90 days'
     GROUP BY specialty
     ORDER BY consults DESC
     LIMIT 8
  `);

  const zeroUsage = await db.execute(sql`
    SELECT e.id, e.employee_code, e.full_name, e.email, e.department
      FROM vc_corporate_employees e
     WHERE e.corporate_plan_id = ${planId}
       AND e.status = 'active'
       AND NOT EXISTS (
         SELECT 1
           FROM vc_appointments a
           JOIN vc_patient_subscriptions s
             ON s.patient_id = a.patient_id
            AND s.corporate_plan_id = ${planId}
            AND s.status = 'active'
          WHERE a.patient_id = e.patient_id
            AND a.status IN ('completed', 'in_consultation')
       )
     ORDER BY e.full_name ASC
     LIMIT 200
  `);

  return {
    plan: {
      id: plan.id,
      corporateName: plan.corporateName,
      contractCode: plan.contractCode,
      seatsPurchased: plan.seatsPurchased,
      seatsEnrolled,
      visitsPerEmployeePerMonth: plan.visitsPerEmployeePerMonth ?? null,
      startDate: String(plan.startDate),
      endDate: plan.endDate == null ? null : String(plan.endDate),
      status: plan.status,
      currency: plan.currency,
    },
    monthlyConsultations: (monthlyRows as unknown as { rows: Array<{ month: string; consults: number }> }).rows.map((r) => ({
      month: String(r.month),
      consults: Number(r.consults),
    })),
    topSpecialties: (specialtiesRows as unknown as { rows: Array<{ specialty: string; consults: number }> }).rows.map((r) => ({
      specialty: String(r.specialty),
      consults: Number(r.consults),
    })),
    zeroUsageEmployees: (zeroUsage as unknown as {
      rows: Array<{ id: number; employee_code: string; full_name: string; email: string | null; department: string | null }>;
    }).rows.map((r) => ({
      id: Number(r.id),
      employeeCode: String(r.employee_code),
      fullName: String(r.full_name),
      email: r.email,
      department: r.department,
    })),
  };
}



export interface ConsolidatedInvoiceResult {
  invoiceId: number;
  invoiceNo: string;
  totalAmount: number;
  consultations: number;
}

/**
 * Aggregates all corporate-employee consultations for the given billing
 * month into a single `vc_corporate_invoices` row. Idempotent on
 * `(corporate_plan_id, billing_month)` thanks to the existing unique
 * index.
 *
 * The math:
 *   base_fee  = (seats_purchased * per_seat_price) + (monthly_base_fee ?? 0)
 *   usage_fee = consultations * (per_visit_rate ?? 0)
 *   subtotal  = base_fee + usage_fee
 *   tax       = subtotal * gst_percent / 100
 *   total     = subtotal + tax
 */
export async function generateConsolidatedInvoice(
  planId: number,
  billingMonth: Date,
): Promise<ConsolidatedInvoiceResult | null> {
  const [plan] = await db
    .select()
    .from(vcCorporatePlansTable)
    .where(eq(vcCorporatePlansTable.id, planId))
    .limit(1);
  if (!plan) return null;

  // Normalise to first day of the month.
  const monthStart = new Date(Date.UTC(billingMonth.getUTCFullYear(), billingMonth.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(billingMonth.getUTCFullYear(), billingMonth.getUTCMonth() + 1, 1));
  const billingMonthStr = monthStart.toISOString().slice(0, 10);

  // Idempotency check.
  const existing = await db
    .select()
    .from(vcCorporateInvoicesTable)
    .where(
      and(
        eq(vcCorporateInvoicesTable.corporatePlanId, planId),
        eq(vcCorporateInvoicesTable.billingMonth, billingMonthStr),
      ),
    )
    .limit(1);
  if (existing[0]) {
    return {
      invoiceId: existing[0].id,
      invoiceNo: existing[0].invoiceNo,
      totalAmount: Number(existing[0].totalAmount),
      consultations: Array.isArray(existing[0].lineItems)
        ? (existing[0].lineItems as Array<{ visits: number }>).reduce(
            (s, l) => s + Number(l.visits ?? 0),
            0,
          )
        : 0,
    };
  }

  // Per-employee visit counts via the patient → active corporate
  // subscription join (same attribution as the HR analytics queries).
  const usageRows = await db.execute(sql`
    SELECT e.id AS employee_id, e.full_name, e.employee_code,
           COUNT(a.id)::int AS visits
      FROM vc_corporate_employees e
      LEFT JOIN vc_patient_subscriptions s
        ON s.patient_id = e.patient_id
       AND s.corporate_plan_id = ${planId}
       AND s.status = 'active'
      LEFT JOIN vc_appointments a
        ON a.patient_id = e.patient_id
       AND a.status IN ('completed', 'in_consultation')
       AND a.scheduled_at >= ${monthStart.toISOString()}::timestamptz
       AND a.scheduled_at <  ${monthEnd.toISOString()}::timestamptz
     WHERE e.corporate_plan_id = ${planId}
     GROUP BY e.id, e.full_name, e.employee_code
     ORDER BY visits DESC
  `);
  const usage = (usageRows as unknown as {
    rows: Array<{ employee_id: number; full_name: string; employee_code: string; visits: number }>;
  }).rows;
  const totalConsultations = usage.reduce((s, r) => s + Number(r.visits ?? 0), 0);
  const perVisitRate = Number(plan.perVisitRate ?? 0);
  const perSeatPrice = Number(plan.perSeatPrice ?? 0);
  const monthlyBase = Number(plan.monthlyBaseFee ?? 0);
  const gstPercent = Number(plan.gstPercent ?? 0);

  const baseFee = plan.seatsPurchased * perSeatPrice + monthlyBase;
  const usageFee = totalConsultations * perVisitRate;
  const subtotal = round2(baseFee + usageFee);
  const taxAmount = round2((subtotal * gstPercent) / 100);
  const totalAmount = round2(subtotal + taxAmount);

  const invoiceNo = `VCC-${plan.id}-${billingMonthStr.slice(0, 7).replace("-", "")}`;
  const lineItems = usage
    .filter((r) => Number(r.visits) > 0)
    .map((r) => ({
      employeeId: Number(r.employee_id),
      name: String(r.full_name),
      employeeCode: String(r.employee_code),
      visits: Number(r.visits),
      amount: round2(Number(r.visits) * perVisitRate),
    }));

  const ins = await db.execute(sql`
    INSERT INTO vc_corporate_invoices
      (org_id, corporate_plan_id, billing_month, invoice_no, status,
       issued_at, line_items, base_fee, usage_fee, tax_amount,
       total_amount, currency)
    VALUES
      (${plan.orgId}, ${plan.id}, ${billingMonthStr}, ${invoiceNo}, 'issued',
       NOW(), ${JSON.stringify(lineItems)}::jsonb,
       ${String(baseFee)}, ${String(usageFee)}, ${String(taxAmount)},
       ${String(totalAmount)}, ${plan.currency})
    ON CONFLICT (corporate_plan_id, billing_month) DO NOTHING
    RETURNING id, invoice_no
  `);
  const insRow = (ins as unknown as { rows: Array<{ id: number; invoice_no: string }> }).rows[0];
  if (!insRow) {
    // Lost the race; re-read.
    return generateConsolidatedInvoice(planId, billingMonth);
  }

  // Best-effort notify the HR contact; never block the cron sweep.
  try {
    const planRec = plan as unknown as { hrPortalToken: string };
    await sendConsolidatedInvoiceEmail({
      corporateName: plan.corporateName,
      contractCode: plan.contractCode,
      hrPortalAdminEmail: plan.hrPortalAdminEmail ?? null,
      hrPortalToken: planRec.hrPortalToken,
      invoiceId: insRow.id,
      invoiceNo: insRow.invoice_no,
      billingMonth: billingMonthStr,
      totalAmount,
      currency: plan.currency,
      consultations: totalConsultations,
    });
  } catch (err) {
    logger.error(
      { err, planId: plan.id, invoiceNo: insRow.invoice_no },
      "[VC Corp] consolidated invoice email dispatch failed",
    );
  }

  return {
    invoiceId: insRow.id,
    invoiceNo: insRow.invoice_no,
    totalAmount,
    consultations: totalConsultations,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}



export interface UtilisationStat {
  planId: number;
  orgId: number;
  corporateName: string;
  contractCode: string;
  seatsPurchased: number;
  visitsPerEmployeePerMonth: number | null;
  consultsThisMonth: number;
  activeUsers30d: number;
  utilisationRate: number;
  contractMonthsRemaining: number;
}

/**
 * Compute utilisation per active corporate plan for the calendar month
 * containing `now`. utilisation_rate = consults_this_month /
 * (seats_purchased * (visits_per_employee_per_month || 1)). Returns 0
 * when seats_purchased == 0 (avoid div-by-zero — those plans aren't
 * candidates for the AI flag).
 */
export async function computeCorporateUtilisationStats(now: Date = new Date()): Promise<UtilisationStat[]> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const r = await db.execute(sql`
    SELECT p.id AS plan_id, p.org_id, p.corporate_name, p.contract_code,
           p.seats_purchased, p.visits_per_employee_per_month,
           p.start_date, p.end_date,
           COALESCE(c.consults, 0)::int AS consults_this_month,
           COALESCE(c.active_users, 0)::int AS active_users_30d
      FROM vc_corporate_plans p
      LEFT JOIN (
        SELECT s.corporate_plan_id,
               COUNT(*)::int AS consults,
               COUNT(DISTINCT a.patient_id)::int AS active_users
          FROM vc_appointments a
          JOIN vc_patient_subscriptions s
            ON s.patient_id = a.patient_id
           AND s.status = 'active'
           AND s.corporate_plan_id IS NOT NULL
         WHERE a.status IN ('completed', 'in_consultation')
           AND a.scheduled_at >= ${monthStart.toISOString()}::timestamptz
           AND a.scheduled_at <  ${monthEnd.toISOString()}::timestamptz
         GROUP BY s.corporate_plan_id
      ) c ON c.corporate_plan_id = p.id
     WHERE p.status = 'active'
  `);
  const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
  return rows.map((row) => {
    const seatsPurchased = Number(row.seats_purchased ?? 0);
    const visitsCap = row.visits_per_employee_per_month == null
      ? null
      : Number(row.visits_per_employee_per_month);
    const consults = Number(row.consults_this_month ?? 0);
    const denom = seatsPurchased * (visitsCap ?? 1);
    const utilisationRate = denom > 0 ? consults / denom : 0;
    const endDate = row.end_date == null ? null : new Date(String(row.end_date));
    const contractMonthsRemaining = endDate
      ? Math.max(
          0,
          (endDate.getUTCFullYear() - now.getUTCFullYear()) * 12 +
            (endDate.getUTCMonth() - now.getUTCMonth()),
        )
      : 12;
    return {
      planId: Number(row.plan_id),
      orgId: Number(row.org_id),
      corporateName: String(row.corporate_name),
      contractCode: String(row.contract_code),
      seatsPurchased,
      visitsPerEmployeePerMonth: visitsCap,
      consultsThisMonth: consults,
      activeUsers30d: Number(row.active_users_30d ?? 0),
      utilisationRate,
      contractMonthsRemaining,
    };
  });
}
