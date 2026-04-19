import { pgTable, serial, integer, varchar, text, real, timestamp, jsonb, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";
import { ipdAdmissionsTable } from "./ipd";
import { authBranchesTable } from "./auth";

export const preauthRequestsTable = pgTable("preauth_requests", {
  id: serial("id").primaryKey(),
  preauthNumber: varchar("preauth_number", { length: 30 }).notNull().unique(),
  admissionId: integer("admission_id").references(() => ipdAdmissionsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  doctorId: integer("doctor_id").references(() => doctorsTable.id),
  branchId: integer("branch_id").notNull().references(() => authBranchesTable.id),
  tpaId: integer("tpa_id"),
  policyNumber: varchar("policy_number", { length: 50 }),
  insuranceCardNumber: varchar("insurance_card_number", { length: 50 }),
  requestType: varchar("request_type", { length: 20 }).notNull().default("initial"),
  admissionType: varchar("admission_type", { length: 20 }).notNull().default("planned"),
  status: varchar("status", { length: 30 }).notNull().default("draft"),
  diagnosisCodes: jsonb("diagnosis_codes").$type<Array<{ code: string; description: string }>>(),
  procedures: jsonb("procedures").$type<Array<{
    name: string;
    cptCode: string | null;
    icd10Code: string | null;
    estimatedCost: number;
    tpaRate: number | null;
    category: string;
  }>>(),
  estimatedCost: real("estimated_cost").default(0),
  roomType: varchar("room_type", { length: 30 }),
  roomChargesPerDay: real("room_charges_per_day").default(0),
  expectedLos: integer("expected_los").default(1),
  documentsChecklist: jsonb("documents_checklist").$type<Array<{
    name: string;
    required: boolean;
    uploaded: boolean;
  }>>(),
  submissionMode: varchar("submission_mode", { length: 20 }),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  submittedBy: varchar("submitted_by", { length: 100 }),
  tatDeadline: timestamp("tat_deadline", { withTimezone: true }),
  parentPreauthId: integer("parent_preauth_id"),
  denialReason: text("denial_reason"),
  denialCategory: varchar("denial_category", { length: 50 }),
  appealNotes: text("appeal_notes"),
  notes: text("notes"),
  statusLog: jsonb("status_log").$type<Array<{
    status: string;
    timestamp: string;
    user: string;
    notes?: string;
  }>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const preauthApprovalsTable = pgTable("preauth_approvals", {
  id: serial("id").primaryKey(),
  preauthId: integer("preauth_id").notNull().references(() => preauthRequestsTable.id),
  approvalType: varchar("approval_type", { length: 20 }).notNull().default("full"),
  approvedAmount: real("approved_amount").notNull().default(0),
  approvedItems: jsonb("approved_items").$type<Array<{
    name: string;
    requestedAmount: number;
    approvedAmount: number;
    remarks?: string;
  }>>(),
  approvalNumber: varchar("approval_number", { length: 50 }),
  approvalLetterUrl: varchar("approval_letter_url", { length: 500 }),
  validFrom: timestamp("valid_from", { withTimezone: true }),
  validTo: timestamp("valid_to", { withTimezone: true }),
  remarks: text("remarks"),
  recordedBy: varchar("recorded_by", { length: 100 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const preauthQueriesTable = pgTable("preauth_queries", {
  id: serial("id").primaryKey(),
  preauthId: integer("preauth_id").notNull().references(() => preauthRequestsTable.id),
  queryText: text("query_text").notNull(),
  queryFrom: varchar("query_from", { length: 20 }).notNull().default("tpa"),
  queryDate: timestamp("query_date", { withTimezone: true }).notNull().defaultNow(),
  responseDeadline: timestamp("response_deadline", { withTimezone: true }),
  responseText: text("response_text"),
  responseDate: timestamp("response_date", { withTimezone: true }),
  respondedBy: varchar("responded_by", { length: 100 }),
  attachments: jsonb("attachments").$type<Array<{
    name: string;
    url: string;
    uploadedAt: string;
  }>>(),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const preauthDocumentsTable = pgTable("preauth_documents", {
  id: serial("id").primaryKey(),
  preauthId: integer("preauth_id").notNull().references(() => preauthRequestsTable.id),
  documentName: varchar("document_name", { length: 200 }).notNull(),
  documentType: varchar("document_type", { length: 50 }).notNull().default("other"),
  fileUrl: varchar("file_url", { length: 500 }),
  version: integer("version").notNull().default(1),
  isSubmittedToTpa: boolean("is_submitted_to_tpa").notNull().default(false),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  replacedByDocId: integer("replaced_by_doc_id"),
  uploadedBy: varchar("uploaded_by", { length: 100 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertPreauthRequestSchema = createInsertSchema(preauthRequestsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPreauthApprovalSchema = createInsertSchema(preauthApprovalsTable).omit({ id: true, createdAt: true });
export const insertPreauthQuerySchema = createInsertSchema(preauthQueriesTable).omit({ id: true, createdAt: true });
export const insertPreauthDocumentSchema = createInsertSchema(preauthDocumentsTable).omit({ id: true, createdAt: true });

export type InsertPreauthRequest = z.infer<typeof insertPreauthRequestSchema>;
export type PreauthRequest = typeof preauthRequestsTable.$inferSelect;
export type InsertPreauthApproval = z.infer<typeof insertPreauthApprovalSchema>;
export type PreauthApproval = typeof preauthApprovalsTable.$inferSelect;
export type InsertPreauthQuery = z.infer<typeof insertPreauthQuerySchema>;
export type PreauthQuery = typeof preauthQueriesTable.$inferSelect;
export type InsertPreauthDocument = z.infer<typeof insertPreauthDocumentSchema>;
export type PreauthDocument = typeof preauthDocumentsTable.$inferSelect;
