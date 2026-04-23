import { pgTable, serial, integer, varchar, text, boolean, timestamp, jsonb, decimal, time, date } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { patientsTable } from "./patients";
import { appointmentsTable } from "./appointments";

export const billingCountersTable = pgTable("billing_counters", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  counterName: varchar("counter_name", { length: 100 }).notNull(),
  counterType: varchar("counter_type", { length: 30 }).notNull(),
  location: varchar("location", { length: 200 }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const cashShiftsTable = pgTable("cash_shifts", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  counterId: integer("counter_id").notNull().references(() => billingCountersTable.id),
  cashierId: integer("cashier_id").notNull(),
  shiftDate: date("shift_date").notNull(),
  status: varchar("status", { length: 30 }).notNull().default("open"),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
  openingCash: decimal("opening_cash", { precision: 12, scale: 2 }).notNull().default("0"),
  openingDenominations: jsonb("opening_denominations").$type<Array<{ denomination: number; count: number; amount: number }>>(),
  totalCash: decimal("total_cash", { precision: 12, scale: 2 }).notNull().default("0"),
  totalUpi: decimal("total_upi", { precision: 12, scale: 2 }).notNull().default("0"),
  totalCard: decimal("total_card", { precision: 12, scale: 2 }).notNull().default("0"),
  totalOther: decimal("total_other", { precision: 12, scale: 2 }).notNull().default("0"),
  totalRefunds: decimal("total_refunds", { precision: 12, scale: 2 }).notNull().default("0"),
  totalCollection: decimal("total_collection", { precision: 12, scale: 2 }).notNull().default("0"),
  receiptCount: integer("receipt_count").notNull().default(0),
  expectedCash: decimal("expected_cash", { precision: 12, scale: 2 }).default("0"),
  actualCash: decimal("actual_cash", { precision: 12, scale: 2 }).default("0"),
  closingDenominations: jsonb("closing_denominations").$type<Array<{ denomination: number; count: number; amount: number }>>(),
  variance: decimal("variance", { precision: 12, scale: 2 }).default("0"),
  varianceThreshold: decimal("variance_threshold", { precision: 12, scale: 2 }).notNull().default("50"),
  requiresSupervisorApproval: boolean("requires_supervisor_approval").notNull().default(false),
  supervisorId: integer("supervisor_id"),
  supervisorNotes: text("supervisor_notes"),
  closingNotes: text("closing_notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const patientBillsTable = pgTable("patient_bills", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  entityId: integer("entity_id"),
  billNumber: varchar("bill_number", { length: 40 }).notNull(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  visitId: integer("visit_id"),
  admissionId: integer("admission_id"),
  billType: varchar("bill_type", { length: 30 }).notNull(),
  billDate: timestamp("bill_date", { withTimezone: true }).notNull().defaultNow(),
  patientCategory: varchar("patient_category", { length: 30 }).notNull().default("general"),
  items: jsonb("items").notNull().$type<Array<{
    serviceId: number | null;
    serviceName: string;
    quantity: number;
    unitRate: number;
    discountPercent: number;
    discountAmount: number;
    taxableAmount: number;
    gstRate: number;
    gstAmount: number;
    netAmount: number;
  }>>(),
  subtotal: decimal("subtotal", { precision: 12, scale: 2 }).notNull().default("0"),
  discountAmount: decimal("discount_amount", { precision: 12, scale: 2 }).default("0"),
  concessionAmount: decimal("concession_amount", { precision: 12, scale: 2 }).default("0"),
  taxableAmount: decimal("taxable_amount", { precision: 12, scale: 2 }).default("0"),
  gstAmount: decimal("gst_amount", { precision: 12, scale: 2 }).default("0"),
  netAmount: decimal("net_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  amountPaid: decimal("amount_paid", { precision: 12, scale: 2 }).default("0"),
  balanceDue: decimal("balance_due", { precision: 12, scale: 2 }).default("0"),
  paymentStatus: varchar("payment_status", { length: 30 }).notNull().default("pending"),
  insuranceProfileId: integer("insurance_profile_id"),
  tpaId: integer("tpa_id"),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUpdatedBy: integer("last_updated_by"),
  lastUpdatedAt: timestamp("last_updated_at", { withTimezone: true }).notNull().defaultNow(),
  isCancelled: boolean("is_cancelled").notNull().default(false),
  cancellationReason: text("cancellation_reason"),
  cancellationCategory: varchar("cancellation_category", { length: 30 }),
  cancelledBy: integer("cancelled_by"),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  isDraft: boolean("is_draft").notNull().default(false),
  concessionReason: varchar("concession_reason", { length: 100 }),
  concessionApprovedBy: integer("concession_approved_by"),
  concessionStatus: varchar("concession_status", { length: 20 }),
  doctorId: integer("doctor_id"),
});

export const paymentReceiptsTable = pgTable("payment_receipts", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  entityId: integer("entity_id"),
  receiptNumber: varchar("receipt_number", { length: 40 }).notNull(),
  billId: integer("bill_id").references(() => patientBillsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  receiptDate: timestamp("receipt_date", { withTimezone: true }).notNull().defaultNow(),
  paymentMode: varchar("payment_mode", { length: 30 }).notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  paymentReference: varchar("payment_reference", { length: 100 }),
  bankName: varchar("bank_name", { length: 100 }),
  upiId: varchar("upi_id", { length: 100 }),
  cardLast4: varchar("card_last_4", { length: 4 }),
  posTerminalId: varchar("pos_terminal_id", { length: 30 }),
  cashierId: integer("cashier_id"),
  counterId: integer("counter_id"),
  shiftId: integer("shift_id"),
  isAdvancePayment: boolean("is_advance_payment").notNull().default(false),
  advanceDepositId: integer("advance_deposit_id"),
  notes: text("notes"),
  isCancelled: boolean("is_cancelled").notNull().default(false),
  cancellationReason: text("cancellation_reason"),
  cancelledBy: integer("cancelled_by"),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const paymentGateLogTable = pgTable("payment_gate_log", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  serviceType: varchar("service_type", { length: 50 }).notNull(),
  serviceId: varchar("service_id", { length: 50 }).notNull(),
  patientId: integer("patient_id"),
  billId: integer("bill_id"),
  checkTimestamp: timestamp("check_timestamp", { withTimezone: true }).notNull().defaultNow(),
  accessGranted: boolean("access_granted").notNull(),
  paymentStatus: varchar("payment_status", { length: 30 }),
  checkedBy: integer("checked_by"),
  overrideGranted: boolean("override_granted").notNull().default(false),
  overrideBy: integer("override_by"),
  overrideReason: text("override_reason"),
});

export const cashDenominationsTable = pgTable("cash_denominations", {
  id: serial("id").primaryKey(),
  receiptId: integer("receipt_id").notNull().references(() => paymentReceiptsTable.id),
  denomination: integer("denomination").notNull(),
  count: integer("count").notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
});

export const appointmentBillsTable = pgTable("appointment_bills", {
  id: serial("id").primaryKey(),
  billId: integer("bill_id").notNull().references(() => patientBillsTable.id),
  appointmentId: integer("appointment_id").notNull().references(() => appointmentsTable.id),
  doctorId: integer("doctor_id").notNull(),
  visitType: varchar("visit_type", { length: 30 }).notNull().default("new"),
  consultationRate: decimal("consultation_rate", { precision: 12, scale: 2 }).notNull().default("0"),
  isReviewWaived: boolean("is_review_waived").notNull().default(false),
  reviewWaiveReason: text("review_waive_reason"),
  paymentDeadline: timestamp("payment_deadline", { withTimezone: true }),
  reviewWindowDays: integer("review_window_days").default(7),
  cancellationRefundPercent: integer("cancellation_refund_percent"),
  refundReceiptId: integer("refund_receipt_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const opdPaymentWaiversTable = pgTable("opd_payment_waivers", {
  id: serial("id").primaryKey(),
  appointmentId: integer("appointment_id").notNull().references(() => appointmentsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  waiverType: varchar("waiver_type", { length: 40 }).notNull(),
  waivedBy: integer("waived_by"),
  waiverReason: text("waiver_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const radiologyOrderBillsTable = pgTable("radiology_order_bills", {
  id: serial("id").primaryKey(),
  billId: integer("bill_id").notNull().references(() => patientBillsTable.id),
  radiologyOrderId: integer("radiology_order_id"),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  prescribedBy: integer("prescribed_by"),
  investigations: jsonb("investigations").notNull().default([]),
  slotBlocked: boolean("slot_blocked").notNull().default(false),
  slotDatetime: timestamp("slot_datetime", { withTimezone: true }),
  paymentDeadline: timestamp("payment_deadline", { withTimezone: true }),
  isEmergency: boolean("is_emergency").notNull().default(false),
  isIpd: boolean("is_ipd").notNull().default(false),
  admissionId: integer("admission_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const healthCheckupBillsTable = pgTable("health_checkup_bills", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  billId: integer("bill_id").notNull().references(() => patientBillsTable.id),
  packageId: integer("package_id").notNull(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  servicesUnlocked: jsonb("services_unlocked").notNull().$type<Array<{
    serviceType: string;
    serviceId: number | null;
    serviceName: string;
    serviceRateId: number | null;
    department: string;
    rate: number;
    status: "unlocked" | "completed";
    completedAt: string | null;
    linkedOrderId: number | null;
  }>>(),
  reportStatus: varchar("report_status", { length: 30 }).notNull().default("pending"),
  reportGeneratedAt: timestamp("report_generated_at", { withTimezone: true }),
  validFrom: timestamp("valid_from", { withTimezone: true }).notNull().defaultNow(),
  validUntil: timestamp("valid_until", { withTimezone: true }).notNull(),
  completionPercentage: integer("completion_percentage").notNull().default(0),
  totalServices: integer("total_services").notNull().default(0),
  completedServices: integer("completed_services").notNull().default(0),
  packageName: varchar("package_name", { length: 300 }).notNull(),
  packageRate: decimal("package_rate", { precision: 12, scale: 2 }).notNull().default("0"),
  individualTotal: decimal("individual_total", { precision: 12, scale: 2 }).notNull().default("0"),
  savings: decimal("savings", { precision: 12, scale: 2 }).notNull().default("0"),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const concessionRequestsTable = pgTable("concession_requests", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  entityId: integer("entity_id"),
  billId: integer("bill_id").notNull().references(() => patientBillsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  concessionType: varchar("concession_type", { length: 30 }).notNull().default("bill_level"),
  lineItemIndex: integer("line_item_index"),
  requestedAmount: decimal("requested_amount", { precision: 12, scale: 2 }).notNull(),
  requestedPercent: decimal("requested_percent", { precision: 5, scale: 2 }),
  justification: text("justification").notNull(),
  status: varchar("status", { length: 30 }).notNull().default("pending"),
  requestedBy: integer("requested_by"),
  requestedByRole: varchar("requested_by_role", { length: 50 }),
  approvedBy: integer("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  rejectedBy: integer("rejected_by"),
  rejectedAt: timestamp("rejected_at", { withTimezone: true }),
  rejectionReason: text("rejection_reason"),
  approvalComment: text("approval_comment"),
  autoApproved: boolean("auto_approved").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const refundRequestsTable = pgTable("refund_requests", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  entityId: integer("entity_id"),
  refundNumber: varchar("refund_number", { length: 40 }).notNull(),
  billId: integer("bill_id").references(() => patientBillsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  refundReason: varchar("refund_reason", { length: 50 }).notNull(),
  refundAmount: decimal("refund_amount", { precision: 12, scale: 2 }).notNull(),
  description: text("description"),
  status: varchar("status", { length: 30 }).notNull().default("pending"),
  requestedBy: integer("requested_by"),
  approvedBy: integer("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  rejectedBy: integer("rejected_by"),
  rejectedAt: timestamp("rejected_at", { withTimezone: true }),
  rejectionReason: text("rejection_reason"),
  refundMode: varchar("refund_mode", { length: 30 }),
  bankAccountName: varchar("bank_account_name", { length: 200 }),
  bankAccountNumber: varchar("bank_account_number", { length: 50 }),
  bankIfsc: varchar("bank_ifsc", { length: 20 }),
  utrNumber: varchar("utr_number", { length: 100 }),
  chequeNumber: varchar("cheque_number", { length: 30 }),
  processedBy: integer("processed_by"),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  collectedAt: timestamp("collected_at", { withTimezone: true }),
  patientAcknowledgement: boolean("patient_acknowledgement").default(false),
  unclaimedSince: timestamp("unclaimed_since", { withTimezone: true }),
  reminderSentAt: timestamp("reminder_sent_at", { withTimezone: true }),
  escalatedAt: timestamp("escalated_at", { withTimezone: true }),
  writtenOffAt: timestamp("written_off_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const paymentExceptionsTable = pgTable("payment_exceptions", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  billId: integer("bill_id").references(() => patientBillsTable.id),
  exceptionType: varchar("exception_type", { length: 50 }).notNull(),
  reason: text("reason").notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }),
  deadline: timestamp("deadline", { withTimezone: true }).notNull(),
  status: varchar("status", { length: 30 }).notNull().default("active"),
  grantedBy: integer("granted_by"),
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  paymentReceivedAt: timestamp("payment_received_at", { withTimezone: true }),
  paymentReceiptId: integer("payment_receipt_id"),
  extendedDeadline: timestamp("extended_deadline", { withTimezone: true }),
  extendedBy: integer("extended_by"),
  extendedReason: text("extended_reason"),
  writtenOffBy: integer("written_off_by"),
  writtenOffAt: timestamp("written_off_at", { withTimezone: true }),
  writtenOffReason: text("written_off_reason"),
  escalatedAt: timestamp("escalated_at", { withTimezone: true }),
  followUpNotes: text("follow_up_notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertHealthCheckupBillSchema = createInsertSchema(healthCheckupBillsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPatientBillSchema = createInsertSchema(patientBillsTable).omit({ id: true, createdAt: true, lastUpdatedAt: true });
export const insertPaymentReceiptSchema = createInsertSchema(paymentReceiptsTable).omit({ id: true, createdAt: true });
export const insertConcessionRequestSchema = createInsertSchema(concessionRequestsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertRefundRequestSchema = createInsertSchema(refundRequestsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPaymentExceptionSchema = createInsertSchema(paymentExceptionsTable).omit({ id: true, createdAt: true, updatedAt: true });
