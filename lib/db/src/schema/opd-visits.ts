import { pgTable, serial, integer, varchar, text, timestamp, numeric } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";
import { casesTable } from "./cases";

export const opdVisitsTable = pgTable("opd_visits", {
  id: serial("id").primaryKey(),
  // Human-facing visit number (e.g. OPD/2025/GEN/0000001), generated from
  // the `visit_number_seq` sequence at registration time.
  visitNumber: varchar("visit_number", { length: 64 }),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  doctorId: integer("doctor_id").notNull().references(() => doctorsTable.id),
  caseId: integer("case_id").references(() => casesTable.id),
  branchId: integer("branch_id"),
  // No FK declared on appointment_id/department_id to match the live DB,
  // which carries these as plain integers (joined to opd_appointments /
  // departments in raw SQL).
  appointmentId: integer("appointment_id"),
  departmentId: integer("department_id"),
  visitDate: timestamp("visit_date", { withTimezone: true }).notNull().defaultNow(),
  visitType: varchar("visit_type", { length: 20 }),
  // Workflow status: registered_unpaid, registered_paid, nurse_assessed,
  // in_consultation, consultation_complete, visit_complete, cancelled.
  visitStatus: varchar("visit_status", { length: 30 }),
  // Payment rollup status: unpaid, partial, paid.
  billingStatus: varchar("billing_status", { length: 20 }),
  consultationFees: numeric("consultation_fees", { precision: 10, scale: 2 }),
  totalBilled: numeric("total_billed", { precision: 10, scale: 2 }),
  totalPaid: numeric("total_paid", { precision: 10, scale: 2 }),
  chiefComplaint: text("chief_complaint"),
  diagnosis: text("diagnosis"),
  notes: text("notes"),
  registeredBy: integer("registered_by"),
  consultationStartedAt: timestamp("consultation_started_at", { withTimezone: true }),
  consultationEndedAt: timestamp("consultation_ended_at", { withTimezone: true }),
  followUpDate: timestamp("follow_up_date", { withTimezone: true }),
  status: varchar("status", { length: 20 }).notNull().default("in_progress"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertOpdVisitSchema = createInsertSchema(opdVisitsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertOpdVisit = z.infer<typeof insertOpdVisitSchema>;
export type OpdVisit = typeof opdVisitsTable.$inferSelect;
