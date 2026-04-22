import { pgTable, serial, integer, text, varchar, timestamp, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";
import { opdVisitsTable } from "./opd-visits";
import { casesTable } from "./cases";

export const prescriptionsTable = pgTable("prescriptions", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  doctorId: integer("doctor_id").notNull().references(() => doctorsTable.id),
  visitId: integer("visit_id").references(() => opdVisitsTable.id),
  caseId: integer("case_id").references(() => casesTable.id),
  prescriptionType: varchar("prescription_type", { length: 20 }).notNull().default("digital"),
  medications: jsonb("medications").notNull().$type<Array<{
    category: string;
    name: string;
    dosage: string;
    frequency: string;
    duration: string;
    route: string;
    instructions?: string | null;
  }>>(),
  headerNote: text("header_note"),
  footerNote: text("footer_note"),
  instructions: text("instructions"),
  diagnosis: text("diagnosis"),
  surgeryRecommendation: text("surgery_recommendation"),
  pathologyTests: jsonb("pathology_tests").$type<string[]>(),
  radiologyTests: jsonb("radiology_tests").$type<string[]>(),
  notifyTo: jsonb("notify_to").$type<string[]>(),
  orgId: integer("org_id"),
  entityId: integer("entity_id"),
  branchId: integer("branch_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertPrescriptionSchema = createInsertSchema(prescriptionsTable).omit({ id: true, createdAt: true });
export type InsertPrescription = z.infer<typeof insertPrescriptionSchema>;
export type Prescription = typeof prescriptionsTable.$inferSelect;
