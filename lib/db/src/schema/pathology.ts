import {
  pgTable,
  serial,
  integer,
  varchar,
  text,
  boolean,
  timestamp,
  numeric,
  jsonb,
} from "drizzle-orm/pg-core";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";
import { casesTable } from "./cases";

export const pathTestMasterTable = pgTable("path_test_master", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),
  department: varchar("department", { length: 100 }).notNull().default("General"),
  tubeColour: varchar("tube_colour", { length: 50 }),
  tatMinutes: integer("tat_minutes").notNull().default(1440),
  price: numeric("price", { precision: 10, scale: 2 }).notNull().default("0.00"),
  parameters: jsonb("parameters").$type<
    Array<{
      name: string;
      unit: string;
      normalRange: string;
      method?: string;
    }>
  >(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pathOrdersTable = pgTable("path_orders", {
  id: serial("id").primaryKey(),
  orderNumber: varchar("order_number", { length: 20 }).notNull().unique(),
  patientId: integer("patient_id")
    .notNull()
    .references(() => patientsTable.id),
  doctorId: integer("doctor_id")
    .notNull()
    .references(() => doctorsTable.id),
  visitType: varchar("visit_type", { length: 20 }).notNull().default("opd"),
  caseId: integer("case_id").references(() => casesTable.id),
  priority: varchar("priority", { length: 20 }).notNull().default("routine"),
  status: varchar("status", { length: 30 }).notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pathOrderTestsTable = pgTable("path_order_tests", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id")
    .notNull()
    .references(() => pathOrdersTable.id),
  testId: integer("test_id")
    .notNull()
    .references(() => pathTestMasterTable.id),
  status: varchar("status", { length: 30 }).notNull().default("ordered"),
});

export const pathSamplesTable = pgTable("path_samples", {
  id: serial("id").primaryKey(),
  sampleNumber: varchar("sample_number", { length: 30 }).notNull().unique(),
  orderId: integer("order_id")
    .notNull()
    .references(() => pathOrdersTable.id),
  barcode: varchar("barcode", { length: 50 }),
  sampleType: varchar("sample_type", { length: 50 }),
  tubeColour: varchar("tube_colour", { length: 50 }),
  collectedBy: varchar("collected_by", { length: 100 }),
  collectorId: varchar("collector_id", { length: 50 }),
  collectedAt: timestamp("collected_at", { withTimezone: true }),
  accepted: boolean("accepted"),
  rejectionReason: text("rejection_reason"),
  rejectionChecklist: jsonb("rejection_checklist").$type<{
    hemolysis: boolean;
    insufficientVolume: boolean;
    wrongTube: boolean;
    clotted: boolean;
  }>(),
  isHomeCollection: boolean("is_home_collection").notNull().default(false),
  phlebotomistName: varchar("phlebotomist_name", { length: 100 }),
  homeAddress: text("home_address"),
  scheduledTime: timestamp("scheduled_time", { withTimezone: true }),
  homeCollectionStatus: varchar("home_collection_status", { length: 30 }),
  assignedTechnician: varchar("assigned_technician", { length: 100 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pathReferenceRangesTable = pgTable("path_reference_ranges", {
  id: serial("id").primaryKey(),
  testId: integer("test_id")
    .notNull()
    .references(() => pathTestMasterTable.id),
  parameter: varchar("parameter", { length: 200 }).notNull(),
  gender: varchar("gender", { length: 10 }).notNull().default("all"),
  ageMin: integer("age_min").notNull().default(0),
  ageMax: integer("age_max").notNull().default(150),
  lowCritical: numeric("low_critical", { precision: 12, scale: 4 }),
  low: numeric("low", { precision: 12, scale: 4 }),
  high: numeric("high", { precision: 12, scale: 4 }),
  highCritical: numeric("high_critical", { precision: 12, scale: 4 }),
  unit: varchar("unit", { length: 50 }),
  deltaThresholdPct: numeric("delta_threshold_pct", { precision: 5, scale: 2 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pathResultsTable = pgTable("path_results", {
  id: serial("id").primaryKey(),
  sampleId: integer("sample_id")
    .notNull()
    .references(() => pathSamplesTable.id),
  testId: integer("test_id")
    .notNull()
    .references(() => pathTestMasterTable.id),
  parameter: varchar("parameter", { length: 200 }).notNull(),
  value: varchar("value", { length: 100 }),
  unit: varchar("unit", { length: 50 }),
  normalRange: varchar("normal_range", { length: 100 }),
  flag: varchar("flag", { length: 20 }),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  enteredBy: varchar("entered_by", { length: 100 }),
  submittedBy: varchar("submitted_by", { length: 100 }),
  approvedBy: varchar("approved_by", { length: 100 }),
  rejectedReason: text("rejected_reason"),
  rerunOf: integer("rerun_of"),
  enteredAt: timestamp("entered_at", { withTimezone: true }),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
});

export const pathBillingTable = pgTable("path_billing", {
  id: serial("id").primaryKey(),
  billNumber: varchar("bill_number", { length: 20 }).notNull().unique(),
  orderId: integer("order_id")
    .notNull()
    .references(() => pathOrdersTable.id),
  total: numeric("total", { precision: 10, scale: 2 }).notNull().default("0.00"),
  discount: numeric("discount", { precision: 10, scale: 2 }).notNull().default("0.00"),
  paid: numeric("paid", { precision: 10, scale: 2 }).notNull().default("0.00"),
  paymentMode: varchar("payment_mode", { length: 30 }),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pathReportsTable = pgTable("path_reports", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id")
    .notNull()
    .references(() => pathOrdersTable.id),
  pdfUrl: text("pdf_url"),
  dispatchedVia: varchar("dispatched_via", { length: 50 }),
  dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pathQcLogTable = pgTable("path_qc_log", {
  id: serial("id").primaryKey(),
  testId: integer("test_id")
    .notNull()
    .references(() => pathTestMasterTable.id),
  batchId: varchar("batch_id", { length: 50 }),
  controlLevel: varchar("control_level", { length: 20 }),
  controlLot: varchar("control_lot", { length: 100 }),
  parameter: varchar("parameter", { length: 200 }),
  expectedMean: numeric("expected_mean", { precision: 12, scale: 4 }),
  expectedSd: numeric("expected_sd", { precision: 12, scale: 4 }),
  expectedRange: varchar("expected_range", { length: 100 }),
  actualValue: varchar("actual_value", { length: 100 }),
  passFail: varchar("pass_fail", { length: 10 }),
  loggedBy: varchar("logged_by", { length: 100 }),
  loggedAt: timestamp("logged_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pathCriticalAlertsTable = pgTable("path_critical_alerts", {
  id: serial("id").primaryKey(),
  resultId: integer("result_id")
    .notNull()
    .references(() => pathResultsTable.id),
  orderId: integer("order_id").references(() => pathOrdersTable.id),
  patientId: integer("patient_id").references(() => patientsTable.id),
  patientName: varchar("patient_name", { length: 200 }),
  testName: varchar("test_name", { length: 200 }),
  parameter: varchar("parameter", { length: 200 }),
  criticalValue: varchar("critical_value", { length: 100 }),
  unit: varchar("unit", { length: 50 }),
  flag: varchar("flag", { length: 20 }),
  normalRange: varchar("normal_range", { length: 100 }),
  doctorName: varchar("doctor_name", { length: 200 }),
  sentTo: varchar("sent_to", { length: 200 }),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  smsStatus: varchar("sms_status", { length: 30 }).default("not_configured"),
  smsPatientPhone: varchar("sms_patient_phone", { length: 20 }),
  smsDoctorPhone: varchar("sms_doctor_phone", { length: 20 }),
  acknowledgedBy: varchar("acknowledged_by", { length: 100 }),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
});

export const pathSampleEventsTable = pgTable("path_sample_events", {
  id: serial("id").primaryKey(),
  sampleId: integer("sample_id")
    .notNull()
    .references(() => pathSamplesTable.id),
  eventName: varchar("event_name", { length: 100 }).notNull(),
  actorId: varchar("actor_id", { length: 100 }),
  timestamp: timestamp("timestamp", { withTimezone: true }).notNull().defaultNow(),
});

export const pathTatConfigTable = pgTable("path_tat_config", {
  id: serial("id").primaryKey(),
  testId: integer("test_id")
    .notNull()
    .references(() => pathTestMasterTable.id)
    .unique(),
  routineTat: integer("routine_tat").notNull().default(1440),
  urgentTat: integer("urgent_tat").notNull().default(240),
  statTat: integer("stat_tat").notNull().default(60),
});
