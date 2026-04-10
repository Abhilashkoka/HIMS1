import { pgTable, serial, integer, varchar, text, boolean, timestamp, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const reportSchedulesTable = pgTable("report_schedules", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  reportType: varchar("report_type", { length: 60 }).notNull(),
  reportName: varchar("report_name", { length: 120 }).notNull(),
  frequency: varchar("frequency", { length: 20 }).notNull().default("daily"),
  recipientEmails: jsonb("recipient_emails").notNull().$type<string[]>(),
  filters: jsonb("filters").$type<Record<string, string>>(),
  isActive: boolean("is_active").notNull().default(true),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
  nextDueAt: timestamp("next_due_at", { withTimezone: true }),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertReportScheduleSchema = createInsertSchema(reportSchedulesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type ReportSchedule = typeof reportSchedulesTable.$inferSelect;
export type InsertReportSchedule = z.infer<typeof insertReportScheduleSchema>;
