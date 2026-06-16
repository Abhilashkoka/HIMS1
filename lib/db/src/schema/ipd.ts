import { pgTable, serial, integer, varchar, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";
import { departmentsTable } from "./departments";
import { casesTable } from "./cases";
import { authBranchesTable } from "./auth";

export const wardsTable = pgTable("wards", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
  block: varchar("block", { length: 50 }),
  floor: integer("floor"),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  branchId: integer("branch_id").notNull().references(() => authBranchesTable.id),
  totalBeds: integer("total_beds").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const bedsTable = pgTable("beds", {
  id: serial("id").primaryKey(),
  bedNumber: varchar("bed_number", { length: 20 }).notNull(),
  wardId: integer("ward_id").notNull().references(() => wardsTable.id),
  status: varchar("status", { length: 20 }).notNull().default("available"),
  patientId: integer("patient_id").references(() => patientsTable.id),
});

export const ipdAdmissionsTable = pgTable("ipd_admissions", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  doctorId: integer("doctor_id").notNull().references(() => doctorsTable.id),
  caseId: integer("case_id").references(() => casesTable.id),
  bedId: integer("bed_id").references(() => bedsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  admissionDate: timestamp("admission_date", { withTimezone: true }).notNull().defaultNow(),
  dischargeDate: timestamp("discharge_date", { withTimezone: true }),
  diagnosis: text("diagnosis"),
  status: varchar("status", { length: 20 }).notNull().default("admitted"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertWardSchema = createInsertSchema(wardsTable).omit({ id: true, createdAt: true });
export const insertBedSchema = createInsertSchema(bedsTable).omit({ id: true });
export const insertIpdAdmissionSchema = createInsertSchema(ipdAdmissionsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type InsertWard = z.infer<typeof insertWardSchema>;
export type Ward = typeof wardsTable.$inferSelect;
export type InsertBed = z.infer<typeof insertBedSchema>;
export type Bed = typeof bedsTable.$inferSelect;
export type InsertIpdAdmission = z.infer<typeof insertIpdAdmissionSchema>;
export type IpdAdmission = typeof ipdAdmissionsTable.$inferSelect;
