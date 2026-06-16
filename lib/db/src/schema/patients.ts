import { pgTable, text, serial, timestamp, varchar, integer, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const patientsTable = pgTable("patients", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id"),
  mrn: varchar("mrn", { length: 20 }).notNull().unique(),
  firstName: varchar("first_name", { length: 100 }).notNull(),
  lastName: varchar("last_name", { length: 100 }).notNull(),
  dateOfBirth: timestamp("date_of_birth", { withTimezone: true }).notNull(),
  gender: varchar("gender", { length: 10 }).notNull(),
  phone: varchar("phone", { length: 20 }).notNull(),
  email: varchar("email", { length: 255 }),
  address: text("address"),
  bloodGroup: varchar("blood_group", { length: 5 }),
  emergencyContact: varchar("emergency_contact", { length: 100 }),
  emergencyPhone: varchar("emergency_phone", { length: 20 }),
  allergies: text("allergies"),
  medicalHistory: text("medical_history"),
  aadhaarNumber: varchar("aadhaar_number", { length: 12 }),
  abhaId: varchar("abha_id", { length: 30 }),
  insuranceProvider: varchar("insurance_provider", { length: 100 }),
  insuranceId: varchar("insurance_id", { length: 50 }),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  registrationBranchId: integer("registration_branch_id"),
  preferredLanguage: varchar("preferred_language", { length: 10 }).notNull().default("en"),
  smsConsent: boolean("sms_consent").notNull().default(true),
  whatsappConsent: boolean("whatsapp_consent").notNull().default(true),
  emailConsent: boolean("email_consent").notNull().default(false),
  // Task #868: distinct from `created_at` (the system insert time) so a
  // patient migrated from a legacy system can carry their original
  // registration moment forward. New rows default to NOW(); historical
  // rows are backfilled to `created_at` by
  // `services/patients-registered-at-bootstrap.ts` so the partner
  // /v1/patients?dateField=registered_at toggle is meaningful without
  // breaking integrations that haven't opted in yet.
  registeredAt: timestamp("registered_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertPatientSchema = createInsertSchema(patientsTable).omit({ id: true, registeredAt: true, createdAt: true, updatedAt: true });
export type InsertPatient = z.infer<typeof insertPatientSchema>;
export type Patient = typeof patientsTable.$inferSelect;
