import { pgTable, serial, integer, varchar, text, boolean, timestamp, decimal, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { ipdAdmissionsTable, bedsTable } from "./ipd";
import { paymentReceiptsTable } from "./billing-engine";

export const bedBlockingRequestsTable = pgTable("bed_blocking_requests", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  bedId: integer("bed_id").notNull().references(() => bedsTable.id),
  admissionType: varchar("admission_type", { length: 30 }).notNull().default("general"),
  expectedAdmissionDate: timestamp("expected_admission_date", { withTimezone: true }),
  costEstimate: decimal("cost_estimate", { precision: 12, scale: 2 }).notNull().default("0"),
  advanceRequired: decimal("advance_required", { precision: 12, scale: 2 }).notNull().default("0"),
  advanceCollected: decimal("advance_collected", { precision: 12, scale: 2 }).notNull().default("0"),
  status: varchar("status", { length: 30 }).notNull().default("PENDING_PAYMENT"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  notes: text("notes"),
  createdBy: integer("created_by"),
  cancelledReason: text("cancelled_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const ipdAdvanceDepositsTable = pgTable("ipd_advance_deposits", {
  id: serial("id").primaryKey(),
  depositNumber: varchar("deposit_number", { length: 40 }).notNull(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  admissionId: integer("admission_id").references(() => ipdAdmissionsTable.id),
  bedBlockingId: integer("bed_blocking_id").references(() => bedBlockingRequestsTable.id),
  depositType: varchar("deposit_type", { length: 30 }).notNull().default("admission"),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  paymentMode: varchar("payment_mode", { length: 30 }).notNull().default("cash"),
  paymentReference: varchar("payment_reference", { length: 100 }),
  receiptId: integer("receipt_id").references(() => paymentReceiptsTable.id),
  notes: text("notes"),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ipdDepositLedgerTable = pgTable("ipd_deposit_ledger", {
  id: serial("id").primaryKey(),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  depositId: integer("deposit_id").references(() => ipdAdvanceDepositsTable.id),
  entryType: varchar("entry_type", { length: 30 }).notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  runningBalance: decimal("running_balance", { precision: 12, scale: 2 }).notNull(),
  description: text("description"),
  referenceType: varchar("reference_type", { length: 30 }),
  referenceId: integer("reference_id"),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ipdRunningBillsTable = pgTable("ipd_running_bills", {
  id: serial("id").primaryKey(),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  chargeCategory: varchar("charge_category", { length: 50 }).notNull(),
  description: text("description").notNull(),
  quantity: integer("quantity").notNull().default(1),
  unitRate: decimal("unit_rate", { precision: 12, scale: 2 }).notNull(),
  amount: decimal("amount", { precision: 12, scale: 2 }).notNull(),
  chargeDate: timestamp("charge_date", { withTimezone: true }).notNull().defaultNow(),
  departmentName: varchar("department_name", { length: 100 }),
  orderedBy: integer("ordered_by"),
  isFinalBilled: boolean("is_final_billed").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ipdRefundsTable = pgTable("ipd_refunds", {
  id: serial("id").primaryKey(),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  refundAmount: decimal("refund_amount", { precision: 12, scale: 2 }).notNull(),
  refundMode: varchar("refund_mode", { length: 30 }),
  refundReference: varchar("refund_reference", { length: 100 }),
  status: varchar("status", { length: 30 }).notNull().default("requested"),
  reason: text("reason"),
  requestedBy: integer("requested_by"),
  approvedBy: integer("approved_by"),
  processedBy: integer("processed_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  collectedAt: timestamp("collected_at", { withTimezone: true }),
  unclaimedAfter: timestamp("unclaimed_after", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const ipdUtilizationAlertsTable = pgTable("ipd_utilization_alerts", {
  id: serial("id").primaryKey(),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  alertType: varchar("alert_type", { length: 30 }).notNull(),
  utilizationPercent: integer("utilization_percent").notNull(),
  depositBalance: decimal("deposit_balance", { precision: 12, scale: 2 }).notNull(),
  runningBillTotal: decimal("running_bill_total", { precision: 12, scale: 2 }).notNull(),
  message: text("message"),
  acknowledged: boolean("acknowledged").notNull().default(false),
  acknowledgedBy: integer("acknowledged_by"),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertBedBlockingRequestSchema = createInsertSchema(bedBlockingRequestsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertIpdAdvanceDepositSchema = createInsertSchema(ipdAdvanceDepositsTable).omit({ id: true, createdAt: true });
export const insertIpdDepositLedgerSchema = createInsertSchema(ipdDepositLedgerTable).omit({ id: true, createdAt: true });
export const insertIpdRunningBillSchema = createInsertSchema(ipdRunningBillsTable).omit({ id: true, createdAt: true });
export const insertIpdRefundSchema = createInsertSchema(ipdRefundsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertIpdUtilizationAlertSchema = createInsertSchema(ipdUtilizationAlertsTable).omit({ id: true, createdAt: true });

export type BedBlockingRequest = typeof bedBlockingRequestsTable.$inferSelect;
export type InsertBedBlockingRequest = z.infer<typeof insertBedBlockingRequestSchema>;
export type IpdAdvanceDeposit = typeof ipdAdvanceDepositsTable.$inferSelect;
export type InsertIpdAdvanceDeposit = z.infer<typeof insertIpdAdvanceDepositSchema>;
export type IpdDepositLedger = typeof ipdDepositLedgerTable.$inferSelect;
export type InsertIpdDepositLedger = z.infer<typeof insertIpdDepositLedgerSchema>;
export type IpdRunningBill = typeof ipdRunningBillsTable.$inferSelect;
export type InsertIpdRunningBill = z.infer<typeof insertIpdRunningBillSchema>;
export type IpdRefund = typeof ipdRefundsTable.$inferSelect;
export type InsertIpdRefund = z.infer<typeof insertIpdRefundSchema>;
export type IpdUtilizationAlert = typeof ipdUtilizationAlertsTable.$inferSelect;
export type InsertIpdUtilizationAlert = z.infer<typeof insertIpdUtilizationAlertSchema>;
