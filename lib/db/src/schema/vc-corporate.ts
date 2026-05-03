/**
 * Virtual Consultation (VC) — corporate plan tables.
 *
 * Corporate accounts (employer-funded telemedicine) buy a bulk plan and
 * assign it to N employees. Employees redeem against the corporate pool
 * and the corporate is invoiced monthly with usage-based line items.
 */
import { pgTable, serial, varchar, text, boolean, timestamp, integer, jsonb, date, numeric, uniqueIndex, index } from "drizzle-orm/pg-core";

/**
 * The contract between the org and a corporate buyer. Caps per-employee
 * visits and dictates billing model (prepaid vs postpaid usage).
 */
export const vcCorporatePlansTable = pgTable("vc_corporate_plans", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  /** Internal contract code: ACME-2025-Q1, etc. */
  contractCode: varchar("contract_code", { length: 50 }).notNull(),
  corporateName: varchar("corporate_name", { length: 200 }).notNull(),
  /** Buyer's internal HR/account contact. */
  contactName: varchar("contact_name", { length: 150 }),
  contactEmail: varchar("contact_email", { length: 200 }),
  contactPhone: varchar("contact_phone", { length: 30 }),
  gstin: varchar("gstin", { length: 20 }),
  billingAddress: text("billing_address"),
  /** prepaid | postpaid */
  billingModel: varchar("billing_model", { length: 15 }).notNull().default("postpaid"),
  /** Per-employee monthly visit cap. Null = unlimited. */
  visitsPerEmployeePerMonth: integer("visits_per_employee_per_month"),
  /** Hard cap on total employees the corporate can enrol. */
  maxEmployees: integer("max_employees"),
  perVisitRate: numeric("per_visit_rate", { precision: 10, scale: 2 }),
  monthlyBaseFee: numeric("monthly_base_fee", { precision: 10, scale: 2 }),
  currency: varchar("currency", { length: 5 }).notNull().default("INR"),
  /** Active contract window. */
  startDate: date("start_date").notNull(),
  endDate: date("end_date"),
  /** active | suspended | terminated | expired */
  status: varchar("status", { length: 15 }).notNull().default("active"),
  /** Doctor whitelist — corporate may pin to a panel. Null = any. */
  doctorWhitelist: jsonb("doctor_whitelist"),
  /** Department / specialty whitelist. Null = any. */
  specialtyWhitelist: jsonb("specialty_whitelist"),
  notes: text("notes"),
  /** Bcrypt hash of the HR-portal admin password (HR portal is a separate auth surface). */
  hrPortalAdminEmail: varchar("hr_portal_admin_email", { length: 200 }),
  hrPortalPasswordHash: varchar("hr_portal_password_hash", { length: 255 }),
  hrPortalLastLoginAt: timestamp("hr_portal_last_login_at", { withTimezone: true }),
  /** Public join code shared with employees (e.g. ACME-HR-7K2P9). */
  companyCode: varchar("company_code", { length: 30 }),
  /** Long-lived rotatable token for the HR portal URL (`/vc/hr/:companyToken`). */
  hrPortalToken: varchar("hr_portal_token", { length: 80 }),
  /** Total seats purchased (cap on enrolled employees). */
  seatsPurchased: integer("seats_purchased").notNull().default(0),
  /** Per-seat monthly price, used to compute the consolidated invoice base fee. */
  perSeatPrice: numeric("per_seat_price", { precision: 10, scale: 2 }),
  /** GST percent applied to the consolidated invoice (default 18% in IN). */
  gstPercent: numeric("gst_percent", { precision: 5, scale: 2 }).notNull().default("18"),
  /** Optional CRM account this corporate plan is bound to. Used by AI Function 13 to file utilisation tasks. */
  crmAccountId: integer("crm_account_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  contractUq: uniqueIndex("vc_corp_contract_uq").on(t.orgId, t.contractCode),
  hrEmailIdx: index("vc_corp_hr_email_idx").on(t.hrPortalAdminEmail),
  orgIdx: index("vc_corp_org_idx").on(t.orgId),
  companyCodeUq: uniqueIndex("vc_corp_company_code_uq").on(t.companyCode),
  hrTokenUq: uniqueIndex("vc_corp_hr_token_uq").on(t.hrPortalToken),
}));

/**
 * Per-employee enrolment under a corporate plan. The HR portal CRUDs
 * these rows; vc_appointments.corporateEmployeeId links a redemption
 * back so the monthly invoice can roll up per employee.
 */
export const vcCorporateEmployeesTable = pgTable("vc_corporate_employees", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  corporatePlanId: integer("corporate_plan_id").notNull(),
  /** Patient row created on enrolment if one didn't already exist. */
  patientId: integer("patient_id"),
  /** Corporate-side employee id (HRIS reference). */
  employeeCode: varchar("employee_code", { length: 50 }).notNull(),
  fullName: varchar("full_name", { length: 200 }).notNull(),
  email: varchar("email", { length: 200 }),
  phone: varchar("phone", { length: 30 }),
  department: varchar("department", { length: 100 }),
  designation: varchar("designation", { length: 100 }),
  joiningDate: date("joining_date"),
  /** active | inactive | terminated. */
  status: varchar("status", { length: 15 }).notNull().default("active"),
  /** Optional family addon — children/spouse covered under this employee. */
  dependentsAllowed: integer("dependents_allowed").notNull().default(0),
  enrolledAt: timestamp("enrolled_at", { withTimezone: true }).notNull().defaultNow(),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  /** Hash of self-service login (employee uses email + this hash). */
  selfPortalPasswordHash: varchar("self_portal_password_hash", { length: 255 }),
  selfPortalLastLoginAt: timestamp("self_portal_last_login_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  planEmployeeUq: uniqueIndex("vc_cemp_plan_emp_uq").on(t.corporatePlanId, t.employeeCode),
  emailIdx: index("vc_cemp_email_idx").on(t.email),
  patientIdx: index("vc_cemp_patient_idx").on(t.patientId),
  orgIdx: index("vc_cemp_org_idx").on(t.orgId),
}));

/**
 * Monthly corporate invoices. One row per (plan, billing_month). Items
 * (per-employee usage breakdown) are stored in JSONB to keep this
 * read-mostly and simple — the analytical queries we need run off the
 * appointments/usage tables, not the invoice doc.
 */
export const vcCorporateInvoicesTable = pgTable("vc_corporate_invoices", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  corporatePlanId: integer("corporate_plan_id").notNull(),
  /** YYYY-MM (first day of the billing month). */
  billingMonth: date("billing_month").notNull(),
  invoiceNo: varchar("invoice_no", { length: 50 }).notNull(),
  /** draft | issued | paid | overdue | void */
  status: varchar("status", { length: 15 }).notNull().default("draft"),
  issuedAt: timestamp("issued_at", { withTimezone: true }),
  dueDate: date("due_date"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  /** Per-employee usage line items: [{employeeId, name, visits, amount}]. */
  lineItems: jsonb("line_items").notNull().default([]),
  baseFee: numeric("base_fee", { precision: 12, scale: 2 }).notNull().default("0"),
  usageFee: numeric("usage_fee", { precision: 12, scale: 2 }).notNull().default("0"),
  taxAmount: numeric("tax_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  currency: varchar("currency", { length: 5 }).notNull().default("INR"),
  pdfUrl: text("pdf_url"),
  paymentRef: varchar("payment_ref", { length: 80 }),
  notes: text("notes"),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidReason: text("void_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  planMonthUq: uniqueIndex("vc_cinv_plan_month_uq").on(t.corporatePlanId, t.billingMonth),
  invoiceNoUq: uniqueIndex("vc_cinv_invoice_no_uq").on(t.orgId, t.invoiceNo),
  statusIdx: index("vc_cinv_status_idx").on(t.status),
  orgIdx: index("vc_cinv_org_idx").on(t.orgId),
}));
