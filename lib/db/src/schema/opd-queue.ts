import { pgTable, serial, integer, varchar, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";
import { casesTable } from "./cases";

export const opdQueueTable = pgTable("opd_queue", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").notNull(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  doctorId: integer("doctor_id").notNull().references(() => doctorsTable.id),
  caseId: integer("case_id").references(() => casesTable.id),
  tokenNumber: integer("token_number").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("waiting"),
  priority: varchar("priority", { length: 20 }).notNull().default("normal"),
  chiefComplaint: text("chief_complaint"),
  symptomsType: varchar("symptoms_type", { length: 30 }),
  symptomsTitle: varchar("symptoms_title", { length: 200 }),
  symptomsDescription: text("symptoms_description"),
  consultationNotes: text("consultation_notes"),
  knownAllergies: text("known_allergies"),
  checkInTime: timestamp("check_in_time", { withTimezone: true }).notNull().defaultNow(),
  consultationStartTime: timestamp("consultation_start_time", { withTimezone: true }),
  consultationEndTime: timestamp("consultation_end_time", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertOpdQueueSchema = createInsertSchema(opdQueueTable).omit({ id: true, createdAt: true });
export type InsertOpdQueue = z.infer<typeof insertOpdQueueSchema>;
export type OpdQueue = typeof opdQueueTable.$inferSelect;
