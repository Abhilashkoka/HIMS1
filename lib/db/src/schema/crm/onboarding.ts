import {
  pgTable,
  serial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  date,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";
import { crmAccountsTable } from "./accounts";
import { crmContactsTable } from "./contacts";
import { crmDealsTable } from "./pipelines";

export const crmOnboardingsTable = pgTable("crm_onboardings", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  onboardingNumber: varchar("onboarding_number", { length: 50 }).unique(),

  dealId: integer("deal_id").references(() => crmDealsTable.id),
  accountId: integer("account_id").notNull().references(() => crmAccountsTable.id),
  primaryContactId: integer("primary_contact_id").references(() => crmContactsTable.id),

  hmisOrgId: integer("hmis_org_id").references(() => authOrganizationsTable.id),
  hmisOrgCreated: boolean("hmis_org_created").default(false),
  hmisOrgCreatedAt: timestamp("hmis_org_created_at", { withTimezone: true }),

  onboardingStatus: varchar("onboarding_status", { length: 30 }).default("not_started"),
  currentPhase: varchar("current_phase", { length: 50 }),
  overallProgressPct: integer("overall_progress_pct").default(0),

  kickoffDate: date("kickoff_date"),
  targetGoliveDate: date("target_golive_date"),
  actualGoliveDate: date("actual_golive_date"),
  handoverDate: date("handover_date"),

  assignedTo: integer("assigned_to").references(() => authUsersTable.id),
  clientPocId: integer("client_poc_id").references(() => crmContactsTable.id),

  slaDays: integer("sla_days").default(30),
  isDelayed: boolean("is_delayed").default(false),
  delayReason: text("delay_reason"),

  notes: text("notes"),
  createdBy: integer("created_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const crmOnboardingTasksTable = pgTable("crm_onboarding_tasks", {
  id: serial("id").primaryKey(),
  onboardingId: integer("onboarding_id").notNull().references(() => crmOnboardingsTable.id),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  phase: varchar("phase", { length: 50 }),
  taskTitle: varchar("task_title", { length: 300 }).notNull(),
  taskDescription: text("task_description"),
  isMandatory: boolean("is_mandatory").default(true),
  displayOrder: integer("display_order"),
  status: varchar("status", { length: 30 }).default("pending"),
  assignedTo: integer("assigned_to").references(() => authUsersTable.id),
  dueDate: date("due_date"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  completedBy: integer("completed_by").references(() => authUsersTable.id),
  clientActionRequired: boolean("client_action_required").default(false),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});
