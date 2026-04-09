import { pgTable, serial, integer, varchar, text, timestamp, boolean, jsonb, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { patientsTable } from "./patients";
import { ipdAdmissionsTable } from "./ipd";
import { authUsersTable } from "./auth";

export const medicationReconciliationsTable = pgTable("medication_reconciliations", {
  id: serial("id").primaryKey(),
  admissionId: integer("admission_id").notNull().references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  orgId: integer("org_id"),
  branchId: integer("branch_id"),
  reconciliationType: varchar("reconciliation_type", { length: 20 }).notNull().default("admission"),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  pharmacistId: integer("pharmacist_id").references(() => authUsersTable.id),
  pharmacistName: varchar("pharmacist_name", { length: 200 }),
  pharmacistReviewedAt: timestamp("pharmacist_reviewed_at", { withTimezone: true }),
  doctorId: integer("doctor_id").references(() => authUsersTable.id),
  doctorName: varchar("doctor_name", { length: 200 }),
  doctorApprovedAt: timestamp("doctor_approved_at", { withTimezone: true }),
  doctorSignOffAt: timestamp("doctor_sign_off_at", { withTimezone: true }),
  fromWardId: integer("from_ward_id"),
  toWardId: integer("to_ward_id"),
  dischargeMedList: jsonb("discharge_med_list"),
  dischargeCounsellingDone: boolean("discharge_counselling_done").notNull().default(false),
  dischargeCounsellingNotes: text("discharge_counselling_notes"),
  language: varchar("language", { length: 10 }).notNull().default("en"),
  notes: text("notes"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("idx_med_recon_admission").on(table.admissionId),
  index("idx_med_recon_patient").on(table.patientId),
  index("idx_med_recon_status").on(table.status),
  index("idx_med_recon_type").on(table.reconciliationType),
  index("idx_med_recon_org_branch").on(table.orgId, table.branchId),
]);

export const homeMedicationsTable = pgTable("home_medications", {
  id: serial("id").primaryKey(),
  reconciliationId: integer("reconciliation_id").notNull().references(() => medicationReconciliationsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  drugName: varchar("drug_name", { length: 255 }).notNull(),
  genericName: varchar("generic_name", { length: 255 }),
  strength: varchar("strength", { length: 100 }),
  dosageForm: varchar("dosage_form", { length: 50 }),
  dose: varchar("dose", { length: 100 }).notNull(),
  route: varchar("route", { length: 50 }).notNull().default("oral"),
  frequency: varchar("frequency", { length: 50 }).notNull(),
  indication: text("indication"),
  prescribedBy: varchar("prescribed_by", { length: 200 }),
  durationOfUse: varchar("duration_of_use", { length: 100 }),
  lastTaken: varchar("last_taken", { length: 100 }),
  adherence: varchar("adherence", { length: 20 }),
  source: varchar("source", { length: 50 }).notNull().default("patient_interview"),
  sourceReliability: varchar("source_reliability", { length: 20 }).notNull().default("moderate"),
  isOtc: boolean("is_otc").notNull().default(false),
  isHerbalSupplement: boolean("is_herbal_supplement").notNull().default(false),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("idx_home_meds_recon").on(table.reconciliationId),
  index("idx_home_meds_patient").on(table.patientId),
]);

export const reconciliationDiscrepanciesTable = pgTable("reconciliation_discrepancies", {
  id: serial("id").primaryKey(),
  reconciliationId: integer("reconciliation_id").notNull().references(() => medicationReconciliationsTable.id),
  homeMedicationId: integer("home_medication_id").references(() => homeMedicationsTable.id),
  hospitalOrderId: integer("hospital_order_id"),
  discrepancyType: varchar("discrepancy_type", { length: 30 }).notNull(),
  severity: varchar("severity", { length: 10 }).notNull().default("yellow"),
  description: text("description").notNull(),
  drugName: varchar("drug_name", { length: 255 }),
  homeDose: varchar("home_dose", { length: 100 }),
  hospitalDose: varchar("hospital_dose", { length: 100 }),
  homeFrequency: varchar("home_frequency", { length: 50 }),
  hospitalFrequency: varchar("hospital_frequency", { length: 50 }),
  status: varchar("status", { length: 20 }).notNull().default("flagged"),
  reviewedByPharmacist: varchar("reviewed_by_pharmacist", { length: 200 }),
  pharmacistReviewAt: timestamp("pharmacist_review_at", { withTimezone: true }),
  pharmacistNotes: text("pharmacist_notes"),
  resolvedByDoctor: varchar("resolved_by_doctor", { length: 200 }),
  doctorResolutionAt: timestamp("doctor_resolution_at", { withTimezone: true }),
  resolutionAction: varchar("resolution_action", { length: 30 }),
  resolutionNotes: text("resolution_notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => [
  index("idx_recon_disc_recon").on(table.reconciliationId),
  index("idx_recon_disc_status").on(table.status),
  index("idx_recon_disc_type").on(table.discrepancyType),
]);

export const insertMedicationReconciliationSchema = createInsertSchema(medicationReconciliationsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertHomeMedicationSchema = createInsertSchema(homeMedicationsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertReconciliationDiscrepancySchema = createInsertSchema(reconciliationDiscrepanciesTable).omit({ id: true, createdAt: true, updatedAt: true });

export type MedicationReconciliation = typeof medicationReconciliationsTable.$inferSelect;
export type HomeMedication = typeof homeMedicationsTable.$inferSelect;
export type ReconciliationDiscrepancy = typeof reconciliationDiscrepanciesTable.$inferSelect;
