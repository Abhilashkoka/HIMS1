import { pgTable, serial, integer, varchar, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";
import { casesTable } from "./cases";

export const opdVisitsTable = pgTable("opd_visits", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  doctorId: integer("doctor_id").notNull().references(() => doctorsTable.id),
  caseId: integer("case_id").references(() => casesTable.id),
  branchId: integer("branch_id"),
  visitDate: timestamp("visit_date", { withTimezone: true }).notNull().defaultNow(),
  chiefComplaint: text("chief_complaint"),
  diagnosis: text("diagnosis"),
  notes: text("notes"),
  followUpDate: timestamp("follow_up_date", { withTimezone: true }),
  status: varchar("status", { length: 20 }).notNull().default("in_progress"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertOpdVisitSchema = createInsertSchema(opdVisitsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertOpdVisit = z.infer<typeof insertOpdVisitSchema>;
export type OpdVisit = typeof opdVisitsTable.$inferSelect;
