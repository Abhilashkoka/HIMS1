import { pgTable, serial, integer, varchar, text, real, boolean, timestamp, jsonb, date, decimal } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const serviceCategoriesTable = pgTable("service_categories", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  name: varchar("name", { length: 200 }).notNull(),
  department: varchar("department", { length: 50 }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const serviceRateMasterTable = pgTable("service_rate_master", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  serviceCode: varchar("service_code", { length: 30 }).notNull(),
  serviceName: varchar("service_name", { length: 300 }).notNull(),
  serviceCategoryId: integer("service_category_id").references(() => serviceCategoriesTable.id),
  department: varchar("department", { length: 50 }).notNull(),
  serviceType: varchar("service_type", { length: 50 }).notNull(),
  baseRate: decimal("base_rate", { precision: 12, scale: 2 }).notNull().default("0"),
  isGstApplicable: boolean("is_gst_applicable").notNull().default(false),
  gstRate: decimal("gst_rate", { precision: 5, scale: 2 }).default("0"),
  gstHsnCode: varchar("gst_hsn_code", { length: 20 }),
  isActive: boolean("is_active").notNull().default(true),
  effectiveFrom: date("effective_from").notNull().defaultNow(),
  effectiveTo: date("effective_to"),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const patientCategoryRatesTable = pgTable("patient_category_rates", {
  id: serial("id").primaryKey(),
  serviceRateId: integer("service_rate_id").notNull().references(() => serviceRateMasterTable.id),
  patientCategory: varchar("patient_category", { length: 30 }).notNull(),
  rate: decimal("rate", { precision: 12, scale: 2 }).notNull().default("0"),
  discountPercent: decimal("discount_percent", { precision: 5, scale: 2 }).default("0"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const doctorConsultationRatesTable = pgTable("doctor_consultation_rates", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  doctorId: integer("doctor_id").notNull(),
  visitType: varchar("visit_type", { length: 30 }).notNull(),
  patientCategory: varchar("patient_category", { length: 30 }).notNull().default("general"),
  rate: decimal("rate", { precision: 12, scale: 2 }).notNull().default("0"),
  validFrom: date("valid_from").notNull().defaultNow(),
  validTo: date("valid_to"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const advanceDepositRulesTable = pgTable("advance_deposit_rules", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  admissionType: varchar("admission_type", { length: 30 }).notNull(),
  depositType: varchar("deposit_type", { length: 30 }).notNull(),
  fixedAmount: decimal("fixed_amount", { precision: 12, scale: 2 }),
  percentage: decimal("percentage", { precision: 5, scale: 2 }),
  minimumDeposit: decimal("minimum_deposit", { precision: 12, scale: 2 }).notNull().default("0"),
  topUpTriggerPercent: decimal("top_up_trigger_percent", { precision: 5, scale: 2 }).default("80"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const surgeryAdvanceRulesTable = pgTable("surgery_advance_rules", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  procedureName: varchar("procedure_name", { length: 300 }).notNull(),
  icd10Code: varchar("icd10_code", { length: 20 }),
  cptCode: varchar("cpt_code", { length: 20 }),
  advancePercent: decimal("advance_percent", { precision: 5, scale: 2 }).notNull().default("50"),
  minimumAdvance: decimal("minimum_advance", { precision: 12, scale: 2 }).notNull().default("0"),
  cancellationPolicy: jsonb("cancellation_policy").$type<Array<{ hours_before: number; refund_percent: number }>>(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const healthCheckupPackagesTable = pgTable("health_checkup_packages", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  packageName: varchar("package_name", { length: 300 }).notNull(),
  packageCode: varchar("package_code", { length: 30 }).notNull(),
  description: text("description"),
  includedServices: jsonb("included_services").$type<number[]>(),
  packageRate: decimal("package_rate", { precision: 12, scale: 2 }).notNull().default("0"),
  validForDays: integer("valid_for_days").default(365),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const taxConfigurationTable = pgTable("tax_configuration", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  serviceCategory: varchar("service_category", { length: 100 }).notNull(),
  isExempt: boolean("is_exempt").notNull().default(true),
  gstRate: decimal("gst_rate", { precision: 5, scale: 2 }).default("0"),
  hsnSacCode: varchar("hsn_sac_code", { length: 20 }),
  effectiveFrom: date("effective_from").notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const paymentGateOverridesTable = pgTable("payment_gate_overrides", {
  id: serial("id").primaryKey(),
  serviceType: varchar("service_type", { length: 50 }).notNull(),
  serviceId: integer("service_id").notNull(),
  overriddenBy: integer("overridden_by").notNull(),
  overrideReason: text("override_reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const serviceRateHistoryTable = pgTable("service_rate_history", {
  id: serial("id").primaryKey(),
  serviceRateId: integer("service_rate_id").notNull().references(() => serviceRateMasterTable.id),
  oldRate: decimal("old_rate", { precision: 12, scale: 2 }).notNull(),
  newRate: decimal("new_rate", { precision: 12, scale: 2 }).notNull(),
  changedBy: integer("changed_by"),
  changeReason: text("change_reason"),
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertServiceCategorySchema = createInsertSchema(serviceCategoriesTable).omit({ id: true, createdAt: true });
export const insertServiceRateSchema = createInsertSchema(serviceRateMasterTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPatientCategoryRateSchema = createInsertSchema(patientCategoryRatesTable).omit({ id: true, createdAt: true });
export const insertDoctorConsultationRateSchema = createInsertSchema(doctorConsultationRatesTable).omit({ id: true, createdAt: true });
export const insertAdvanceDepositRuleSchema = createInsertSchema(advanceDepositRulesTable).omit({ id: true, createdAt: true });
export const insertSurgeryAdvanceRuleSchema = createInsertSchema(surgeryAdvanceRulesTable).omit({ id: true, createdAt: true });
export const insertHealthCheckupPackageSchema = createInsertSchema(healthCheckupPackagesTable).omit({ id: true, createdAt: true });
export const insertTaxConfigurationSchema = createInsertSchema(taxConfigurationTable).omit({ id: true, createdAt: true });
