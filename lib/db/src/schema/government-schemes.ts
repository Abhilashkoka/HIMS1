import { pgTable, serial, integer, varchar, text, real, timestamp, jsonb, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { ipdAdmissionsTable } from "./ipd";
import { authBranchesTable } from "./auth";

export const governmentSchemesTable = pgTable("government_schemes", {
  id: serial("id").primaryKey(),
  schemeCode: varchar("scheme_code", { length: 30 }),
  schemeName: varchar("scheme_name", { length: 200 }).notNull(),
  schemeType: varchar("scheme_type", { length: 30 }).notNull().default("PMJAY"),
  state: varchar("state", { length: 50 }),
  description: text("description"),
  isActive: boolean("is_active").notNull().default(true),
  empanelmentId: varchar("empanelment_id", { length: 50 }),
  empanelmentValidUpto: timestamp("empanelment_valid_upto", { withTimezone: true }),
  apiEndpoint: varchar("api_endpoint", { length: 500 }),
  apiStatus: varchar("api_status", { length: 20 }).default("disconnected"),
  portalUrl: varchar("portal_url", { length: 500 }),
  helpdeskPhone: varchar("helpdesk_phone", { length: 20 }),
  helpdeskEmail: varchar("helpdesk_email", { length: 255 }),
  nodalofficer: varchar("nodal_officer", { length: 200 }),
  packageListUrl: varchar("package_list_url", { length: 500 }),
  claimPortalUrl: varchar("claim_portal_url", { length: 500 }),
  config: jsonb("config").$type<Record<string, any>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const pmjayTransactionsTable = pgTable("pmjay_transactions", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  admissionId: integer("admission_id").references(() => ipdAdmissionsTable.id),
  schemeId: integer("scheme_id").references(() => governmentSchemesTable.id),
  pmjayId: varchar("pmjay_id", { length: 30 }).notNull(),
  beneficiaryName: varchar("beneficiary_name", { length: 200 }),
  familyId: varchar("family_id", { length: 30 }),
  verificationStatus: varchar("verification_status", { length: 20 }).notNull().default("pending"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  biometricVerified: boolean("biometric_verified").notNull().default(false),
  hbpPackageCode: varchar("hbp_package_code", { length: 30 }),
  hbpPackageName: varchar("hbp_package_name", { length: 300 }),
  hbpSpecialty: varchar("hbp_specialty", { length: 100 }),
  packageAmount: real("package_amount").default(0),
  preAuthId: varchar("pre_auth_id", { length: 50 }),
  preAuthStatus: varchar("pre_auth_status", { length: 30 }).notNull().default("not_submitted"),
  preAuthSubmittedAt: timestamp("pre_auth_submitted_at", { withTimezone: true }),
  preAuthApprovedAt: timestamp("pre_auth_approved_at", { withTimezone: true }),
  preAuthAmount: real("pre_auth_amount").default(0),
  claimId: varchar("claim_id", { length: 50 }),
  claimStatus: varchar("claim_status", { length: 30 }).notNull().default("not_submitted"),
  claimAmount: real("claim_amount").default(0),
  claimSubmittedAt: timestamp("claim_submitted_at", { withTimezone: true }),
  claimApprovedAt: timestamp("claim_approved_at", { withTimezone: true }),
  claimPaidAt: timestamp("claim_paid_at", { withTimezone: true }),
  claimPaidAmount: real("claim_paid_amount").default(0),
  diagnosisCodes: jsonb("diagnosis_codes").$type<Array<{ code: string; description: string }>>(),
  procedureCodes: jsonb("procedure_codes").$type<Array<{ code: string; description: string }>>(),
  documents: jsonb("documents").$type<Array<{ name: string; type: string; url?: string; uploaded: boolean }>>(),
  statusLog: jsonb("status_log").$type<Array<{ status: string; timestamp: string; notes?: string }>>(),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const cghsTransactionsTable = pgTable("cghs_transactions", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  admissionId: integer("admission_id").references(() => ipdAdmissionsTable.id),
  schemeId: integer("scheme_id").references(() => governmentSchemesTable.id),
  cghsCardNumber: varchar("cghs_card_number", { length: 30 }).notNull(),
  beneficiaryName: varchar("beneficiary_name", { length: 200 }),
  beneficiaryType: varchar("beneficiary_type", { length: 30 }),
  payLevel: integer("pay_level"),
  wardEntitlement: varchar("ward_entitlement", { length: 30 }),
  verificationStatus: varchar("verification_status", { length: 20 }).notNull().default("pending"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  treatmentType: varchar("treatment_type", { length: 50 }),
  cghsRateApplied: real("cghs_rate_applied").default(0),
  totalBilledAmount: real("total_billed_amount").default(0),
  cghsPayableAmount: real("cghs_payable_amount").default(0),
  patientPayableAmount: real("patient_payable_amount").default(0),
  claimFormNumber: varchar("claim_form_number", { length: 50 }),
  claimStatus: varchar("claim_status", { length: 30 }).notNull().default("not_submitted"),
  claimSubmittedAt: timestamp("claim_submitted_at", { withTimezone: true }),
  claimApprovedAt: timestamp("claim_approved_at", { withTimezone: true }),
  claimPaidAt: timestamp("claim_paid_at", { withTimezone: true }),
  claimPaidAmount: real("claim_paid_amount").default(0),
  referralRequired: boolean("referral_required").notNull().default(false),
  referralNumber: varchar("referral_number", { length: 50 }),
  documents: jsonb("documents").$type<Array<{ name: string; type: string; url?: string; uploaded: boolean }>>(),
  statusLog: jsonb("status_log").$type<Array<{ status: string; timestamp: string; notes?: string }>>(),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const echsTransactionsTable = pgTable("echs_transactions", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  admissionId: integer("admission_id").references(() => ipdAdmissionsTable.id),
  schemeId: integer("scheme_id").references(() => governmentSchemesTable.id),
  echsCardNumber: varchar("echs_card_number", { length: 30 }).notNull(),
  beneficiaryName: varchar("beneficiary_name", { length: 200 }),
  dependentRelation: varchar("dependent_relation", { length: 30 }),
  verificationStatus: varchar("verification_status", { length: 20 }).notNull().default("pending"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  procedureName: varchar("procedure_name", { length: 300 }),
  estimatedCost: real("estimated_cost").default(0),
  requiresZoApproval: boolean("requires_zo_approval").notNull().default(false),
  zoApprovalStatus: varchar("zo_approval_status", { length: 30 }),
  zoApprovalDate: timestamp("zo_approval_date", { withTimezone: true }),
  zoApprovalNumber: varchar("zo_approval_number", { length: 50 }),
  zoRemarks: text("zo_remarks"),
  claimId: varchar("claim_id", { length: 50 }),
  claimStatus: varchar("claim_status", { length: 30 }).notNull().default("not_submitted"),
  claimAmount: real("claim_amount").default(0),
  claimSubmittedAt: timestamp("claim_submitted_at", { withTimezone: true }),
  claimApprovedAt: timestamp("claim_approved_at", { withTimezone: true }),
  claimPaidAt: timestamp("claim_paid_at", { withTimezone: true }),
  claimPaidAmount: real("claim_paid_amount").default(0),
  documents: jsonb("documents").$type<Array<{ name: string; type: string; url?: string; uploaded: boolean }>>(),
  statusLog: jsonb("status_log").$type<Array<{ status: string; timestamp: string; notes?: string }>>(),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const stateSchemeTransactionsTable = pgTable("state_scheme_transactions", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  admissionId: integer("admission_id").references(() => ipdAdmissionsTable.id),
  schemeId: integer("scheme_id").notNull().references(() => governmentSchemesTable.id),
  schemeName: varchar("scheme_name", { length: 200 }).notNull(),
  beneficiaryId: varchar("beneficiary_id", { length: 50 }).notNull(),
  beneficiaryName: varchar("beneficiary_name", { length: 200 }),
  verificationStatus: varchar("verification_status", { length: 20 }).notNull().default("pending"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  packageCode: varchar("package_code", { length: 30 }),
  packageName: varchar("package_name", { length: 300 }),
  packageAmount: real("package_amount").default(0),
  preAuthId: varchar("pre_auth_id", { length: 50 }),
  preAuthStatus: varchar("pre_auth_status", { length: 30 }).notNull().default("not_submitted"),
  preAuthSubmittedAt: timestamp("pre_auth_submitted_at", { withTimezone: true }),
  preAuthApprovedAt: timestamp("pre_auth_approved_at", { withTimezone: true }),
  preAuthAmount: real("pre_auth_amount").default(0),
  claimId: varchar("claim_id", { length: 50 }),
  claimStatus: varchar("claim_status", { length: 30 }).notNull().default("not_submitted"),
  claimAmount: real("claim_amount").default(0),
  claimSubmittedAt: timestamp("claim_submitted_at", { withTimezone: true }),
  claimApprovedAt: timestamp("claim_approved_at", { withTimezone: true }),
  claimPaidAt: timestamp("claim_paid_at", { withTimezone: true }),
  claimPaidAmount: real("claim_paid_amount").default(0),
  documents: jsonb("documents").$type<Array<{ name: string; type: string; url?: string; uploaded: boolean }>>(),
  statusLog: jsonb("status_log").$type<Array<{ status: string; timestamp: string; notes?: string }>>(),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertGovernmentSchemeSchema = createInsertSchema(governmentSchemesTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPmjayTransactionSchema = createInsertSchema(pmjayTransactionsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertCghsTransactionSchema = createInsertSchema(cghsTransactionsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertEchsTransactionSchema = createInsertSchema(echsTransactionsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertStateSchemeTransactionSchema = createInsertSchema(stateSchemeTransactionsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type InsertGovernmentScheme = z.infer<typeof insertGovernmentSchemeSchema>;
export type GovernmentScheme = typeof governmentSchemesTable.$inferSelect;
export type InsertPmjayTransaction = z.infer<typeof insertPmjayTransactionSchema>;
export type PmjayTransaction = typeof pmjayTransactionsTable.$inferSelect;
export type InsertCghsTransaction = z.infer<typeof insertCghsTransactionSchema>;
export type CghsTransaction = typeof cghsTransactionsTable.$inferSelect;
export type InsertEchsTransaction = z.infer<typeof insertEchsTransactionSchema>;
export type EchsTransaction = typeof echsTransactionsTable.$inferSelect;
export type InsertStateSchemeTransaction = z.infer<typeof insertStateSchemeTransactionSchema>;
export type StateSchemeTransaction = typeof stateSchemeTransactionsTable.$inferSelect;
