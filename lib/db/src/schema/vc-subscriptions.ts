/**
 * Virtual Consultation (VC) — patient subscription tables.
 *
 * Patients buy a "VC subscription" granting N consultations per cycle
 * (single or family). Each redeemed appointment writes a usage row so
 * we can show "you have X visits left" and bill overages cleanly.
 */
import { pgTable, serial, varchar, text, boolean, timestamp, integer, jsonb, date, numeric, uniqueIndex, index } from "drizzle-orm/pg-core";

/**
 * Org-defined subscription products. The Org Admin curates these in
 * Settings → VC → Plans. Pricing is stored in the org's default currency.
 */
export const vcSubscriptionPlansTable = pgTable("vc_subscription_plans", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  /** Stable internal slug: basic_monthly, family_quarterly, etc. */
  planCode: varchar("plan_code", { length: 50 }).notNull(),
  planName: varchar("plan_name", { length: 150 }).notNull(),
  description: text("description"),
  /** individual | family */
  planType: varchar("plan_type", { length: 20 }).notNull().default("individual"),
  /** monthly | quarterly | yearly. */
  cycle: varchar("cycle", { length: 15 }).notNull().default("monthly"),
  /** Visits granted per cycle; null = unlimited. */
  visitsPerCycle: integer("visits_per_cycle"),
  /** Number of family members (incl. primary) the plan covers. */
  maxMembers: integer("max_members").notNull().default(1),
  priceAmount: numeric("price_amount", { precision: 10, scale: 2 }).notNull(),
  currency: varchar("currency", { length: 5 }).notNull().default("INR"),
  /** Per-extra-visit overage charge (null = no overage allowed). */
  overageFee: numeric("overage_fee", { precision: 10, scale: 2 }),
  /** [doctorId, ...] restricting plan to specific doctors. Null = any. */
  doctorWhitelist: jsonb("doctor_whitelist"),
  /** [specialtyName, ...] restricting plan to specific specialties. Null = any. */
  specialtiesAllowed: jsonb("specialties_allowed"),
  /** When true, redemption against this plan jumps the waiting-room queue. */
  priorityQueue: boolean("priority_queue").notNull().default(false),
  /** When true, unused visits roll over to the next cycle on renewal. */
  carryForward: boolean("carry_forward").notNull().default(false),
  /** Cap on carried-forward visits (null = uncapped while carryForward). */
  carryForwardMax: integer("carry_forward_max"),
  isActive: boolean("is_active").notNull().default(true),
  /** Display order in the patient-facing plan picker. */
  displayOrder: integer("display_order").notNull().default(0),
  /** Marketing JSON (highlight, badge, color). */
  meta: jsonb("meta"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  codeUq: uniqueIndex("vc_plan_code_uq").on(t.orgId, t.planCode),
  orgIdx: index("vc_plan_org_idx").on(t.orgId),
}));

/**
 * Active patient subscription. One row per (patient, plan, cycle) — when
 * a patient renews we close the old row and open a new one so usage is
 * always scoped to its own cycle.
 */
export const vcPatientSubscriptionsTable = pgTable("vc_patient_subscriptions", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  patientId: integer("patient_id").notNull(),
  planId: integer("plan_id").notNull(),
  /** Snapshot of plan code at purchase time. */
  planCodeSnapshot: varchar("plan_code_snapshot", { length: 50 }).notNull(),
  /** Cycle window. Renewal closes this row at end_date. */
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  /** Snapshot of visitsPerCycle at purchase. */
  visitsAllowed: integer("visits_allowed"),
  /** Running counter incremented when usage rows are written. */
  visitsUsed: integer("visits_used").notNull().default(0),
  /** active | expired | cancelled | suspended */
  status: varchar("status", { length: 15 }).notNull().default("active"),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelReason: text("cancel_reason"),
  /** Auto-renew flag set at purchase. */
  autoRenew: boolean("auto_renew").notNull().default(false),
  pricePaid: numeric("price_paid", { precision: 10, scale: 2 }).notNull(),
  currency: varchar("currency", { length: 5 }).notNull().default("INR"),
  paymentRef: varchar("payment_ref", { length: 80 }),
  /** Source: self_purchase | corporate_assigned | gift. */
  source: varchar("source", { length: 30 }).notNull().default("self_purchase"),
  corporatePlanId: integer("corporate_plan_id"),
  /** Visits carried over from the previous cycle (Task #961 §6). */
  carryForwardVisits: integer("carry_forward_visits").notNull().default(0),
  /** When the subscription was paused via module-toggle disable (NULL = active). */
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  /** Cumulative paused milliseconds across pause/resume cycles. */
  pausedTotalMs: numeric("paused_total_ms", { precision: 20, scale: 0 }).notNull().default("0"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  patientStatusIdx: index("vc_psub_patient_status_idx").on(t.patientId, t.status),
  planIdx: index("vc_psub_plan_idx").on(t.planId),
  endDateIdx: index("vc_psub_end_date_idx").on(t.endDate),
  orgBranchIdx: index("vc_psub_org_branch_idx").on(t.orgId, t.branchId),
}));

/**
 * Family members linked to a single subscription. Each member can
 * redeem from the same allowance pool; we track per-member usage in
 * the usage table for fair-use reporting.
 */
export const vcSubscriptionMembersTable = pgTable("vc_subscription_members", {
  id: serial("id").primaryKey(),
  subscriptionId: integer("subscription_id").notNull(),
  patientId: integer("patient_id").notNull(),
  /** primary | spouse | child | parent | other */
  relation: varchar("relation", { length: 20 }).notNull().default("primary"),
  isPrimary: boolean("is_primary").notNull().default(false),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  subPatientUq: uniqueIndex("vc_smem_sub_patient_uq").on(t.subscriptionId, t.patientId),
  subIdx: index("vc_smem_sub_idx").on(t.subscriptionId),
  patientIdx: index("vc_smem_patient_idx").on(t.patientId),
}));

/**
 * Per-redemption usage row. Written when a vc_appointment is created
 * with subscriptionUsageId set. The visits_used counter on the parent
 * subscription row is incremented in the same transaction.
 */
export const vcSubscriptionUsageTable = pgTable("vc_subscription_usage", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  /** Branch the redemption was consumed at (= the appointment's branch). */
  branchId: integer("branch_id"),
  subscriptionId: integer("subscription_id").notNull(),
  appointmentId: integer("appointment_id").notNull(),
  patientId: integer("patient_id").notNull(),
  redeemedAt: timestamp("redeemed_at", { withTimezone: true }).notNull().defaultNow(),
  /** True when this redemption was billed as an overage (extra fee). */
  isOverage: boolean("is_overage").notNull().default(false),
  /** Overage amount actually charged (null when not overage). */
  overageAmount: numeric("overage_amount", { precision: 10, scale: 2 }),
  currency: varchar("currency", { length: 5 }).notNull().default("INR"),
  /** Refunded if appt cancelled within free-cancel window. */
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
  refundReason: text("refund_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Append-only ledger row, but kept for baseline-column-contract
  // consistency with the rest of the vc_* schema.
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  subIdx: index("vc_susg_sub_idx").on(t.subscriptionId),
  appointmentUq: uniqueIndex("vc_susg_appt_uq").on(t.appointmentId),
  patientIdx: index("vc_susg_patient_idx").on(t.patientId),
  orgBranchIdx: index("vc_susg_org_branch_idx").on(t.orgId, t.branchId),
}));
