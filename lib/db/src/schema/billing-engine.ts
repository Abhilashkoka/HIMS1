import { pgTable, serial, integer, varchar, text, boolean, timestamp, jsonb, decimal, time } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { patientsTable } from "./patients";

export const patientBillsTable = pgTable("patient_bills", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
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
  cancelledBy: integer("cancelled_by"),
  isDraft: boolean("is_draft").notNull().default(false),
  concessionReason: varchar("concession_reason", { length: 100 }),
  concessionApprovedBy: integer("concession_approved_by"),
  concessionStatus: varchar("concession_status", { length: 20 }),
});

export const paymentReceiptsTable = pgTable("payment_receipts", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  receiptNumber: varchar("receipt_number", { length: 40 }).notNull(),
  billId: integer("bill_id").notNull().references(() => patientBillsTable.id),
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

export const insertPatientBillSchema = createInsertSchema(patientBillsTable).omit({ id: true, createdAt: true, lastUpdatedAt: true });
export const insertPaymentReceiptSchema = createInsertSchema(paymentReceiptsTable).omit({ id: true, createdAt: true });
