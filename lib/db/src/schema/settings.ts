import { pgTable, serial, varchar, text, integer, boolean, timestamp, numeric } from "drizzle-orm/pg-core";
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

  opdMaxTokensPerDay: integer("opd_max_tokens_per_day").notNull().default(100),
  opdDefaultConsultationFee: numeric("opd_default_consultation_fee", { precision: 10, scale: 2 }).notNull().default("500.00"),
  opdAutoAssignDoctor: boolean("opd_auto_assign_doctor").notNull().default(false),
  opdFollowUpDays: integer("opd_follow_up_days").notNull().default(7),

  ipdBedNumberPrefix: varchar("ipd_bed_number_prefix", { length: 10 }).notNull().default("BED"),
  ipdDischargeSummaryRequired: boolean("ipd_discharge_summary_required").notNull().default(true),
  ipdMaxStayAlertDays: integer("ipd_max_stay_alert_days").notNull().default(30),
  ipdDefaultDailyRate: numeric("ipd_default_daily_rate", { precision: 10, scale: 2 }).notNull().default("2000.00"),

  otDefaultSurgeryDuration: integer("ot_default_surgery_duration").notNull().default(60),
  otPreOpChecklistRequired: boolean("ot_pre_op_checklist_required").notNull().default(true),
  otPostOpReviewHours: integer("ot_post_op_review_hours").notNull().default(24),
  otConsentFormRequired: boolean("ot_consent_form_required").notNull().default(true),

  pathReportPrefix: varchar("path_report_prefix", { length: 10 }).notNull().default("PATH"),
  pathDefaultTatHours: integer("path_default_tat_hours").notNull().default(24),
  pathSampleInstructions: text("path_sample_instructions"),
  pathAutoNotifyResults: boolean("path_auto_notify_results").notNull().default(true),

  radReportPrefix: varchar("rad_report_prefix", { length: 10 }).notNull().default("RAD"),
  radDefaultTatHours: integer("rad_default_tat_hours").notNull().default(48),
  radAutoNotifyResults: boolean("rad_auto_notify_results").notNull().default(true),

  apptMaxPerDoctorPerDay: integer("appt_max_per_doctor_per_day").notNull().default(20),
  apptAllowWalkIns: boolean("appt_allow_walk_ins").notNull().default(true),
  apptReminderHours: integer("appt_reminder_hours").notNull().default(24),
  apptSlotDuration: integer("appt_slot_duration").notNull().default(15),

  billingInvoicePrefix: varchar("billing_invoice_prefix", { length: 10 }).notNull().default("BILL"),
  billingTaxRate: numeric("billing_tax_rate", { precision: 5, scale: 2 }).notNull().default("18.00"),
  billingEnableCash: boolean("billing_enable_cash").notNull().default(true),
  billingEnableCard: boolean("billing_enable_card").notNull().default(true),
  billingEnableUpi: boolean("billing_enable_upi").notNull().default(true),
  billingEnableInsurance: boolean("billing_enable_insurance").notNull().default(true),

  patientMrnPrefix: varchar("patient_mrn_prefix", { length: 10 }).notNull().default("MRN"),
  patientAutoGenerateMrn: boolean("patient_auto_generate_mrn").notNull().default(true),
  patientRequireGovId: boolean("patient_require_gov_id").notNull().default(false),
  patientDefaultBloodGroup: varchar("patient_default_blood_group", { length: 10 }),

  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertSettingsSchema = createInsertSchema(settingsTable).omit({ id: true, updatedAt: true });
export type InsertSettings = z.infer<typeof insertSettingsSchema>;
export type Settings = typeof settingsTable.$inferSelect;
