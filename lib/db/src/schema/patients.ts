import { pgTable, text, serial, timestamp, varchar, integer, boolean, jsonb, date } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const patientsTable = pgTable("patients", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id"),
  // Hospital-issued unique health ID (e.g. HH/2025/GEN/0000007), generated
  // from the `uhid_seq` sequence at registration time. Distinct from `mrn`.
  uhid: varchar("uhid", { length: 64 }),
  mrn: varchar("mrn", { length: 20 }).notNull().unique(),
  firstName: varchar("first_name", { length: 100 }).notNull(),
  lastName: varchar("last_name", { length: 100 }).notNull(),
  dateOfBirth: timestamp("date_of_birth", { withTimezone: true }).notNull(),
  ageYears: integer("age_years"),
  ageMonths: integer("age_months"),
  gender: varchar("gender", { length: 10 }).notNull(),
  phone: varchar("phone", { length: 20 }).notNull(),
  email: varchar("email", { length: 255 }),
  alternatePhone: varchar("alternate_phone", { length: 20 }),
  // Legacy single-line address (baseline schema). Newer registration flow
  // writes the structured fields below; both columns exist on the DB.
  address: text("address"),
  addressLine1: text("address_line1"),
  addressLine2: text("address_line2"),
  city: varchar("city", { length: 100 }),
  district: varchar("district", { length: 100 }),
  state: varchar("state", { length: 100 }),
  pincode: varchar("pincode", { length: 10 }),
  bloodGroup: varchar("blood_group", { length: 5 }),
  emergencyContact: varchar("emergency_contact", { length: 100 }),
  emergencyPhone: varchar("emergency_phone", { length: 20 }),
  emergencyContactRelation: varchar("emergency_contact_relation", { length: 50 }),
  allergies: text("allergies"),
  medicalHistory: text("medical_history"),
  aadhaarNumber: varchar("aadhaar_number", { length: 12 }),
  abhaId: varchar("abha_id", { length: 30 }),
  abhaAddress: varchar("abha_address", { length: 100 }),
  maritalStatus: varchar("marital_status", { length: 20 }),
  occupation: varchar("occupation", { length: 100 }),
  religion: varchar("religion", { length: 50 }),
  nationality: varchar("nationality", { length: 50 }),
  // Legacy flat insurance fields (baseline schema).
  insuranceProvider: varchar("insurance_provider", { length: 100 }),
  insuranceId: varchar("insurance_id", { length: 50 }),
  // Structured insurance/TPA fields used by the OPD registration flow.
  hasInsurance: boolean("has_insurance").default(false),
  tpaId: integer("tpa_id"),
  policyNumber: varchar("policy_number", { length: 100 }),
  policyValidFrom: date("policy_valid_from"),
  policyValidTo: date("policy_valid_to"),
  corporateId: integer("corporate_id"),
  employeeId: varchar("employee_id", { length: 50 }),
  knownAllergies: jsonb("known_allergies"),
  chronicConditions: jsonb("chronic_conditions"),
  currentMedications: jsonb("current_medications"),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  isActive: boolean("is_active").default(true),
  registrationBranchId: integer("registration_branch_id"),
  registeredBy: integer("registered_by"),
  registrationSource: varchar("registration_source", { length: 30 }),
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
