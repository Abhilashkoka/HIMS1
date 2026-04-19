import { pgTable, serial, integer, varchar, text, real, timestamp, jsonb, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { ipdAdmissionsTable } from "./ipd";
import { authBranchesTable } from "./auth";

export const insuranceBillsTable = pgTable("insurance_bills", {
  id: serial("id").primaryKey(),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  branchId: integer("branch_id").notNull().references(() => authBranchesTable.id),
  billNumber: varchar("bill_number", { length: 30 }).notNull().unique(),
  billType: varchar("bill_type", { length: 20 }).notNull().default("interim"),
  billingMode: varchar("billing_mode", { length: 20 }).notNull().default("cashless"),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  version: integer("version").notNull().default(1),
  parentBillId: integer("parent_bill_id"),
  preauthId: integer("preauth_id"),
  insuranceProfileId: integer("insurance_profile_id"),
  tpaId: integer("tpa_id"),
  policyNumber: varchar("policy_number", { length: 50 }),
  approvedAmount: real("approved_amount").default(0),
  totalBilledAmount: real("total_billed_amount").notNull().default(0),
  tpaPayableAmount: real("tpa_payable_amount").notNull().default(0),
  patientPayableAmount: real("patient_payable_amount").notNull().default(0),
  copayAmount: real("copay_amount").notNull().default(0),
  excludedAmount: real("excluded_amount").notNull().default(0),
  roomUpgradeAmount: real("room_upgrade_amount").notNull().default(0),
  packageSavingsAmount: real("package_savings_amount").notNull().default(0),
  shortfallAmount: real("shortfall_amount").notNull().default(0),
  settlementAmount: real("settlement_amount").default(0),
  changeLog: jsonb("change_log").$type<Array<{ timestamp: string; field: string; oldValue: any; newValue: any; changedBy?: string }>>(),
  notes: text("notes"),
  generatedAt: timestamp("generated_at", { withTimezone: true }),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  settledAt: timestamp("settled_at", { withTimezone: true }),
  createdBy: varchar("created_by", { length: 100 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insuranceBillItemsTable = pgTable("insurance_bill_items", {
  id: serial("id").primaryKey(),
  billId: integer("bill_id").notNull().references(() => insuranceBillsTable.id),
  admissionId: integer("admission_id").notNull(),
  chargeDate: timestamp("charge_date", { withTimezone: true }).notNull().defaultNow(),
  chargeSource: varchar("charge_source", { length: 30 }).notNull().default("billing"),
  sourceReferenceId: integer("source_reference_id"),
  itemCategory: varchar("item_category", { length: 30 }).notNull().default("general"),
  itemCode: varchar("item_code", { length: 30 }),
  itemName: varchar("item_name", { length: 255 }).notNull(),
  quantity: real("quantity").notNull().default(1),
  unitRate: real("unit_rate").notNull().default(0),
  grossAmount: real("gross_amount").notNull().default(0),
  tpaRate: real("tpa_rate"),
  tpaPayable: real("tpa_payable").notNull().default(0),
  patientPayable: real("patient_payable").notNull().default(0),
  copayAmount: real("copay_amount").notNull().default(0),
  isExcluded: boolean("is_excluded").notNull().default(false),
  exclusionReason: varchar("exclusion_reason", { length: 255 }),
  isPackageItem: boolean("is_package_item").notNull().default(false),
  packageGroupId: integer("package_group_id"),
  isRoomCharge: boolean("is_room_charge").notNull().default(false),
  roomUpgradeExcess: real("room_upgrade_excess").notNull().default(0),
  isImplant: boolean("is_implant").notNull().default(false),
  payableClassification: varchar("payable_classification", { length: 20 }).notNull().default("tpa_payable"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const packageBillingGroupsTable = pgTable("package_billing_groups", {
  id: serial("id").primaryKey(),
  billId: integer("bill_id").notNull().references(() => insuranceBillsTable.id),
  admissionId: integer("admission_id").notNull(),
  packageCode: varchar("package_code", { length: 50 }),
  packageName: varchar("package_name", { length: 255 }).notNull(),
  procedureRateId: integer("procedure_rate_id"),
  packageRate: real("package_rate").notNull().default(0),
  actualChargesTotal: real("actual_charges_total").notNull().default(0),
  packageSavings: real("package_savings").notNull().default(0),
  excessOverPackage: real("excess_over_package").notNull().default(0),
  includesRoom: boolean("includes_room").notNull().default(false),
  includesPharmacy: boolean("includes_pharmacy").notNull().default(false),
  includesConsumables: boolean("includes_consumables").notNull().default(false),
  includesDoctorFee: boolean("includes_doctor_fee").notNull().default(false),
  maxStayDays: integer("max_stay_days"),
  implantsBilledSeparately: boolean("implants_billed_separately").notNull().default(true),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const billNonPayablesTable = pgTable("bill_non_payables", {
  id: serial("id").primaryKey(),
  billId: integer("bill_id").notNull().references(() => insuranceBillsTable.id),
  billItemId: integer("bill_item_id").references(() => insuranceBillItemsTable.id),
  admissionId: integer("admission_id").notNull(),
  branchId: integer("branch_id").notNull().references(() => authBranchesTable.id),
  itemName: varchar("item_name", { length: 255 }).notNull(),
  amount: real("amount").notNull().default(0),
  reason: varchar("reason", { length: 255 }).notNull(),
  reasonCategory: varchar("reason_category", { length: 30 }).notNull().default("exclusion"),
  tpaRuleId: integer("tpa_rule_id"),
  isDisputed: boolean("is_disputed").notNull().default(false),
  disputeNotes: text("dispute_notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertInsuranceBillSchema = createInsertSchema(insuranceBillsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertInsuranceBillItemSchema = createInsertSchema(insuranceBillItemsTable).omit({ id: true, createdAt: true });
export const insertPackageBillingGroupSchema = createInsertSchema(packageBillingGroupsTable).omit({ id: true, createdAt: true });
export const insertBillNonPayableSchema = createInsertSchema(billNonPayablesTable).omit({ id: true, createdAt: true });

export type InsertInsuranceBill = z.infer<typeof insertInsuranceBillSchema>;
export type InsuranceBill = typeof insuranceBillsTable.$inferSelect;
export type InsertInsuranceBillItem = z.infer<typeof insertInsuranceBillItemSchema>;
export type InsuranceBillItem = typeof insuranceBillItemsTable.$inferSelect;
export type InsertPackageBillingGroup = z.infer<typeof insertPackageBillingGroupSchema>;
export type PackageBillingGroup = typeof packageBillingGroupsTable.$inferSelect;
export type InsertBillNonPayable = z.infer<typeof insertBillNonPayableSchema>;
export type BillNonPayable = typeof billNonPayablesTable.$inferSelect;
