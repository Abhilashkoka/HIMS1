import { pgTable, serial, integer, varchar, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";

export const casesTable = pgTable("cases", {
  id: serial("id").primaryKey(),
  caseNumber: varchar("case_number", { length: 20 }).notNull().unique(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  status: varchar("status", { length: 20 }).notNull().default("open"),
  type: varchar("type", { length: 20 }).notNull().default("opd"),
  diagnosis: text("diagnosis"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertCaseSchema = createInsertSchema(casesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertCase = z.infer<typeof insertCaseSchema>;
export type Case = typeof casesTable.$inferSelect;
