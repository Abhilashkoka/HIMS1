import { pgTable, serial, varchar, text, integer, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const settingsTable = pgTable("settings", {
  id: serial("id").primaryKey(),
  hospitalName: varchar("hospital_name", { length: 200 }).notNull().default("City Hospital"),
  hospitalLogo: text("hospital_logo"),
  address: text("address"),
  phone: varchar("phone", { length: 20 }),
  email: varchar("email", { length: 255 }),
  website: varchar("website", { length: 255 }),
  currency: varchar("currency", { length: 10 }).notNull().default("USD"),
  timezone: varchar("timezone", { length: 50 }).notNull().default("UTC"),
  dateFormat: varchar("date_format", { length: 20 }).notNull().default("MM/DD/YYYY"),
  timeFormat: varchar("time_format", { length: 10 }).notNull().default("12h"),
  appointmentDuration: integer("appointment_duration").notNull().default(30),
  workingHoursStart: varchar("working_hours_start", { length: 10 }).notNull().default("08:00"),
  workingHoursEnd: varchar("working_hours_end", { length: 10 }).notNull().default("18:00"),
  workingDays: text("working_days").array().notNull().default(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]),
  opdTokenPrefix: varchar("opd_token_prefix", { length: 10 }).notNull().default("OPD"),
  enableSmsNotifications: boolean("enable_sms_notifications").notNull().default(false),
  enableEmailNotifications: boolean("enable_email_notifications").notNull().default(true),
  primaryColor: varchar("primary_color", { length: 20 }).notNull().default("#7CB9E8"),
  accentColor: varchar("accent_color", { length: 20 }).notNull().default("#F9A8D4"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertSettingsSchema = createInsertSchema(settingsTable).omit({ id: true, updatedAt: true });
export type InsertSettings = z.infer<typeof insertSettingsSchema>;
export type Settings = typeof settingsTable.$inferSelect;
