import { pgTable, serial, integer, varchar, real, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";

export const vitalsTable = pgTable("vitals", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  bloodPressureSystolic: integer("blood_pressure_systolic"),
  bloodPressureDiastolic: integer("blood_pressure_diastolic"),
  heartRate: integer("heart_rate"),
  temperature: real("temperature"),
  respiratoryRate: integer("respiratory_rate"),
  oxygenSaturation: real("oxygen_saturation"),
  weight: real("weight"),
  height: real("height"),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  recordedBy: varchar("recorded_by", { length: 100 }),
  orgId: integer("org_id"),
  entityId: integer("entity_id"),
  branchId: integer("branch_id"),
});

export const insertVitalsSchema = createInsertSchema(vitalsTable).omit({ id: true });
export type InsertVitals = z.infer<typeof insertVitalsSchema>;
export type Vitals = typeof vitalsTable.$inferSelect;
