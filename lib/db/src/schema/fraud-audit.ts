import { pgTable, serial, integer, varchar, text, real, timestamp, jsonb, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { ipdAdmissionsTable } from "./ipd";
import { insuranceBillsTable } from "./cashless-billing";
import { preauthRequestsTable } from "./preauth";
import { authUsersTable, authBranchesTable } from "./auth";

export const fraudAlertsTable = pgTable("fraud_alerts", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  alertNumber: varchar("alert_number", { length: 30 }).notNull().unique(),
  alertType: varchar("alert_type", { length: 40 }).notNull(),
  severity: varchar("severity", { length: 20 }).notNull().default("medium"),
  status: varchar("status", { length: 20 }).notNull().default("open"),
  source: varchar("source", { length: 20 }).notNull().default("automated"),
  billId: integer("bill_id").references(() => insuranceBillsTable.id),
  preauthId: integer("preauth_id").references(() => preauthRequestsTable.id),
  admissionId: integer("admission_id").references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").references(() => patientsTable.id),
  description: text("description").notNull(),
  detectedValues: jsonb("detected_values").$type<Record<string, any>>(),
  ruleDetails: text("rule_details"),
  assignedTo: integer("assigned_to").references(() => authUsersTable.id),
  assignedAt: timestamp("assigned_at", { withTimezone: true }),
  investigationNotes: text("investigation_notes"),
  resolution: varchar("resolution", { length: 30 }),
  resolutionNotes: text("resolution_notes"),
  resolvedBy: integer("resolved_by").references(() => authUsersTable.id),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  isAnonymous: boolean("is_anonymous").notNull().default(false),
  reportedBy: integer("reported_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const auditTrailTpaTable = pgTable("audit_trail_tpa", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  entityType: varchar("entity_type", { length: 30 }).notNull(),
  entityId: integer("entity_id").notNull(),
  action: varchar("action", { length: 20 }).notNull(),
  fieldName: varchar("field_name", { length: 100 }),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  changeReason: text("change_reason"),
  billId: integer("bill_id").references(() => insuranceBillsTable.id),
  preauthId: integer("preauth_id").references(() => preauthRequestsTable.id),
  admissionId: integer("admission_id").references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").references(() => patientsTable.id),
  userId: integer("user_id").references(() => authUsersTable.id),
  userName: varchar("user_name", { length: 200 }),
  ipAddress: varchar("ip_address", { length: 50 }),
  sessionId: integer("session_id"),
  metadata: jsonb("metadata").$type<Record<string, any>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const billAmendmentsTable = pgTable("bill_amendments", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  billId: integer("bill_id").notNull().references(() => insuranceBillsTable.id),
  amendmentNumber: varchar("amendment_number", { length: 30 }).notNull().unique(),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  reason: text("reason").notNull(),
  fieldChanges: jsonb("field_changes").$type<Array<{ field: string; oldValue: any; newValue: any }>>(),
  requestedBy: integer("requested_by").references(() => authUsersTable.id),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  approvedBy: integer("approved_by").references(() => authUsersTable.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  rejectedBy: integer("rejected_by").references(() => authUsersTable.id),
  rejectedAt: timestamp("rejected_at", { withTimezone: true }),
  rejectionReason: text("rejection_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertFraudAlertSchema = createInsertSchema(fraudAlertsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertAuditTrailTpaSchema = createInsertSchema(auditTrailTpaTable).omit({ id: true, createdAt: true });
export const insertBillAmendmentSchema = createInsertSchema(billAmendmentsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type InsertFraudAlert = z.infer<typeof insertFraudAlertSchema>;
export type FraudAlert = typeof fraudAlertsTable.$inferSelect;
export type InsertAuditTrailTpa = z.infer<typeof insertAuditTrailTpaSchema>;
export type AuditTrailTpa = typeof auditTrailTpaTable.$inferSelect;
export type InsertBillAmendment = z.infer<typeof insertBillAmendmentSchema>;
export type BillAmendment = typeof billAmendmentsTable.$inferSelect;
