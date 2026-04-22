import { pgTable, serial, integer, varchar, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";

export const appointmentsTable = pgTable("appointments", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  doctorId: integer("doctor_id").notNull().references(() => doctorsTable.id),
  appointmentDate: timestamp("appointment_date", { withTimezone: true }).notNull(),
  duration: integer("duration").notNull().default(30),
  type: varchar("type", { length: 30 }).notNull().default("consultation"),
  status: varchar("status", { length: 20 }).notNull().default("scheduled"),
  priority: varchar("priority", { length: 20 }).notNull().default("normal"),
  notes: text("notes"),
  paymentStatus: varchar("payment_status", { length: 30 }).default("not_applicable"),
  billId: integer("bill_id"),
  paymentDeadline: timestamp("payment_deadline", { withTimezone: true }),
  orgId: integer("org_id"),
  entityId: integer("entity_id"),
  branchId: integer("branch_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertAppointmentSchema = createInsertSchema(appointmentsTable).omit({ id: true, createdAt: true });
export type InsertAppointment = z.infer<typeof insertAppointmentSchema>;
export type Appointment = typeof appointmentsTable.$inferSelect;
