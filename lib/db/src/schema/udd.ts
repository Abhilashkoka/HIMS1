import { pgTable, serial, integer, varchar, text, timestamp, boolean, date, time, jsonb, numeric } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { ipdAdmissionsTable, wardsTable } from "./ipd";
import { authUsersTable } from "./auth";

export const drugMasterTable = pgTable("drug_master", {
  id: serial("id").primaryKey(),
  brandName: varchar("brand_name", { length: 255 }),
});

export const uddMedicationOrdersTable = pgTable("udd_medication_orders", {
  id: serial("id").primaryKey(),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  drugName: varchar("drug_name", { length: 255 }).notNull(),
  drugId: integer("drug_id").references(() => drugMasterTable.id),
  genericName: varchar("generic_name", { length: 255 }),
  strength: varchar("strength", { length: 100 }),
  dosageForm: varchar("dosage_form", { length: 50 }),
  dose: varchar("dose", { length: 100 }).notNull(),
  route: varchar("route", { length: 50 }).notNull().default("oral"),
  frequency: varchar("frequency", { length: 30 }).notNull(),
  orderType: varchar("order_type", { length: 20 }).notNull().default("regular"),
  startDate: timestamp("start_date", { withTimezone: true }).notNull().defaultNow(),
  endDate: timestamp("end_date", { withTimezone: true }),
  durationDays: integer("duration_days"),
  instructions: text("instructions"),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  holdReason: text("hold_reason"),
  discontinueReason: text("discontinue_reason"),
  prnMinIntervalMinutes: integer("prn_min_interval_minutes"),
  prnIndication: text("prn_indication"),
  orderedById: integer("ordered_by_id").references(() => authUsersTable.id),
  orderedByName: varchar("ordered_by_name", { length: 200 }),
  activatedById: integer("activated_by_id").references(() => authUsersTable.id),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const uddAdministrationScheduleTable = pgTable("udd_administration_schedule", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id").notNull().references(() => uddMedicationOrdersTable.id),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  scheduledDate: date("scheduled_date").notNull(),
  scheduledTime: time("scheduled_time").notNull(),
  dose: varchar("dose", { length: 100 }).notNull(),
  status: varchar("status", { length: 20 }).notNull().default("scheduled"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const uddCartFillsTable = pgTable("udd_cart_fills", {
  id: serial("id").primaryKey(),
  wardId: integer("ward_id").notNull().references(() => wardsTable.id),
  fillDate: date("fill_date").notNull(),
  shiftPeriod: varchar("shift_period", { length: 20 }).notNull().default("24h"),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  generatedById: integer("generated_by_id").references(() => authUsersTable.id),
  generatedByName: varchar("generated_by_name", { length: 200 }),
  verifiedById: integer("verified_by_id").references(() => authUsersTable.id),
  verifiedByName: varchar("verified_by_name", { length: 200 }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  secondVerifiedById: integer("second_verified_by_id").references(() => authUsersTable.id),
  secondVerifiedByName: varchar("second_verified_by_name", { length: 200 }),
  secondVerifiedAt: timestamp("second_verified_at", { withTimezone: true }),
  dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const uddCartFillItemsTable = pgTable("udd_cart_fill_items", {
  id: serial("id").primaryKey(),
  cartFillId: integer("cart_fill_id").notNull().references(() => uddCartFillsTable.id),
  scheduleId: integer("schedule_id").notNull().references(() => uddAdministrationScheduleTable.id),
  orderId: integer("order_id").notNull().references(() => uddMedicationOrdersTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  drugName: varchar("drug_name", { length: 255 }).notNull(),
  dose: varchar("dose", { length: 100 }).notNull(),
  scheduledTime: time("scheduled_time").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  packedById: integer("packed_by_id").references(() => authUsersTable.id),
  packedByName: varchar("packed_by_name", { length: 200 }),
  packedAt: timestamp("packed_at", { withTimezone: true }),
  batchNumber: varchar("batch_number", { length: 100 }),
  expiryDate: date("expiry_date"),
  labelPrinted: boolean("label_printed").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const medicationAdministrationRecordsTable = pgTable("medication_administration_records", {
  id: serial("id").primaryKey(),
  scheduleId: integer("schedule_id").references(() => uddAdministrationScheduleTable.id),
  orderId: integer("order_id").notNull().references(() => uddMedicationOrdersTable.id),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  drugName: varchar("drug_name", { length: 255 }).notNull(),
  dose: varchar("dose", { length: 100 }).notNull(),
  route: varchar("route", { length: 50 }).notNull(),
  scheduledDate: date("scheduled_date").notNull(),
  scheduledTime: time("scheduled_time").notNull(),
  administeredAt: timestamp("administered_at", { withTimezone: true }),
  status: varchar("status", { length: 20 }).notNull().default("scheduled"),
  site: varchar("site", { length: 100 }),
  missedReason: text("missed_reason"),
  heldReason: text("held_reason"),
  refusedReason: text("refused_reason"),
  notes: text("notes"),
  administeredById: integer("administered_by_id").references(() => authUsersTable.id),
  administeredByName: varchar("administered_by_name", { length: 200 }),
  witnessedById: integer("witnessed_by_id").references(() => authUsersTable.id),
  witnessedByName: varchar("witnessed_by_name", { length: 200 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const uddPrnRequestsTable = pgTable("udd_prn_requests", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id").notNull().references(() => uddMedicationOrdersTable.id),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  drugName: varchar("drug_name", { length: 255 }).notNull(),
  dose: varchar("dose", { length: 100 }).notNull(),
  reason: text("reason").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("requested"),
  requestedById: integer("requested_by_id").references(() => authUsersTable.id),
  requestedByName: varchar("requested_by_name", { length: 200 }),
  reviewedById: integer("reviewed_by_id").references(() => authUsersTable.id),
  reviewedByName: varchar("reviewed_by_name", { length: 200 }),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewNotes: text("review_notes"),
  dispensedAt: timestamp("dispensed_at", { withTimezone: true }),
  dispensedById: integer("dispensed_by_id").references(() => authUsersTable.id),
  dispensedByName: varchar("dispensed_by_name", { length: 200 }),
  lastAdministeredAt: timestamp("last_administered_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertUddMedicationOrderSchema = createInsertSchema(uddMedicationOrdersTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertUddAdministrationScheduleSchema = createInsertSchema(uddAdministrationScheduleTable).omit({ id: true, createdAt: true });
export const insertUddCartFillSchema = createInsertSchema(uddCartFillsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertUddCartFillItemSchema = createInsertSchema(uddCartFillItemsTable).omit({ id: true, createdAt: true });
export const insertMedicationAdministrationRecordSchema = createInsertSchema(medicationAdministrationRecordsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertUddPrnRequestSchema = createInsertSchema(uddPrnRequestsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type UddMedicationOrder = typeof uddMedicationOrdersTable.$inferSelect;
export type UddAdministrationSchedule = typeof uddAdministrationScheduleTable.$inferSelect;
export type UddCartFill = typeof uddCartFillsTable.$inferSelect;
export type UddCartFillItem = typeof uddCartFillItemsTable.$inferSelect;
export type MedicationAdministrationRecord = typeof medicationAdministrationRecordsTable.$inferSelect;
export type UddPrnRequest = typeof uddPrnRequestsTable.$inferSelect;

export const uddFrequencyConfigTable = pgTable("udd_frequency_config", {
  frequencyCode: varchar("frequency_code", { length: 20 }).primaryKey(),
  scheduledTimes: text("scheduled_times").array().notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type UddFrequencyConfig = typeof uddFrequencyConfigTable.$inferSelect;

export const openedMultidoseVialsTable = pgTable("opened_multidose_vials", {
  id: serial("id").primaryKey(),
  vialNumber: varchar("vial_number", { length: 30 }).notNull(),
  drugId: integer("drug_id").notNull().references(() => drugMasterTable.id),
  drugName: varchar("drug_name", { length: 255 }).notNull(),
  genericName: varchar("generic_name", { length: 255 }),
  strength: varchar("strength", { length: 100 }),
  dosageForm: varchar("dosage_form", { length: 50 }),
  batchNumber: varchar("batch_number", { length: 100 }),
  manufacturerExpiry: date("manufacturer_expiry"),
  vialSizeMl: numeric("vial_size_ml", { precision: 10, scale: 2 }),
  remainingVolumeMl: numeric("remaining_volume_ml", { precision: 10, scale: 2 }),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  openedById: integer("opened_by_id").references(() => authUsersTable.id),
  openedByName: varchar("opened_by_name", { length: 200 }),
  beyondUseDate: timestamp("beyond_use_date", { withTimezone: true }).notNull(),
  budRuleDays: integer("bud_rule_days").notNull(),
  budRuleSource: varchar("bud_rule_source", { length: 50 }).notNull().default("default"),
  storageLocation: varchar("storage_location", { length: 100 }),
  storageCondition: varchar("storage_condition", { length: 50 }).default("room_temp"),
  linkedPatientId: integer("linked_patient_id").references(() => patientsTable.id),
  linkedPatientName: varchar("linked_patient_name", { length: 255 }),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  discardedAt: timestamp("discarded_at", { withTimezone: true }),
  discardedById: integer("discarded_by_id").references(() => authUsersTable.id),
  discardedByName: varchar("discarded_by_name", { length: 200 }),
  discardReason: varchar("discard_reason", { length: 50 }),
  discardNotes: text("discard_notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const vialUsageLogTable = pgTable("vial_usage_log", {
  id: serial("id").primaryKey(),
  vialId: integer("vial_id").notNull().references(() => openedMultidoseVialsTable.id),
  withdrawnQtyMl: numeric("withdrawn_qty_ml", { precision: 10, scale: 2 }).notNull(),
  purpose: varchar("purpose", { length: 255 }),
  patientId: integer("patient_id").references(() => patientsTable.id),
  patientName: varchar("patient_name", { length: 255 }),
  withdrawnById: integer("withdrawn_by_id").references(() => authUsersTable.id),
  withdrawnByName: varchar("withdrawn_by_name", { length: 200 }),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }).notNull().defaultNow(),
  remainingAfterMl: numeric("remaining_after_ml", { precision: 10, scale: 2 }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const openedPackageLogTable = pgTable("opened_package_log", {
  id: serial("id").primaryKey(),
  packageNumber: varchar("package_number", { length: 30 }).notNull(),
  itemName: varchar("item_name", { length: 255 }).notNull(),
  itemType: varchar("item_type", { length: 50 }).notNull().default("iv_tubing"),
  batchNumber: varchar("batch_number", { length: 100 }),
  manufacturerExpiry: date("manufacturer_expiry"),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  openedByName: varchar("opened_by_name", { length: 200 }),
  beyondUseDate: timestamp("beyond_use_date", { withTimezone: true }),
  budHours: integer("bud_hours"),
  storageLocation: varchar("storage_location", { length: 100 }),
  linkedPatientName: varchar("linked_patient_name", { length: 255 }),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  discardedAt: timestamp("discarded_at", { withTimezone: true }),
  discardedByName: varchar("discarded_by_name", { length: 200 }),
  discardReason: varchar("discard_reason", { length: 50 }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});
