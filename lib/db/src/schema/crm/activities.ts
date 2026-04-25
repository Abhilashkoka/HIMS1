import {
  pgTable,
  serial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";
import { crmAccountsTable } from "./accounts";
import { crmContactsTable } from "./contacts";
import { crmLeadsTable } from "./leads";
import { crmDealsTable } from "./pipelines";

export const crmActivitiesTable = pgTable(
  "crm_activities",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),

    leadId: integer("lead_id").references(() => crmLeadsTable.id),
    accountId: integer("account_id").references(() => crmAccountsTable.id),
    contactId: integer("contact_id").references(() => crmContactsTable.id),
    dealId: integer("deal_id").references(() => crmDealsTable.id),

    activityType: varchar("activity_type", { length: 50 }).notNull(),
    activityStatus: varchar("activity_status", { length: 30 }).default("completed"),
    subject: varchar("subject", { length: 300 }),
    description: text("description"),
    outcome: varchar("outcome", { length: 100 }),
    nextStep: text("next_step"),

    dueDate: timestamp("due_date", { withTimezone: true }),
    reminderAt: timestamp("reminder_at", { withTimezone: true }),
    isTask: boolean("is_task").default(false),
    taskPriority: varchar("task_priority", { length: 20 }),
    completedAt: timestamp("completed_at", { withTimezone: true }),

    callDurationMins: integer("call_duration_mins"),
    callDirection: varchar("call_direction", { length: 20 }),
    callRecordingUrl: varchar("call_recording_url", { length: 500 }),

    meetingLocation: varchar("meeting_location", { length: 300 }),
    meetingLink: varchar("meeting_link", { length: 500 }),
    attendees: jsonb("attendees"),
    meetingNotes: text("meeting_notes"),
    aiMeetingSummary: text("ai_meeting_summary"),

    emailSubject: varchar("email_subject", { length: 300 }),
    emailTemplateId: integer("email_template_id"),
    emailOpened: boolean("email_opened").default(false),
    emailOpenedAt: timestamp("email_opened_at", { withTimezone: true }),
    emailClicked: boolean("email_clicked").default(false),

    assignedTo: integer("assigned_to").notNull().references(() => authUsersTable.id),
    createdBy: integer("created_by").references(() => authUsersTable.id),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    dealIdx: index("idx_crm_activities_deal").on(t.dealId),
    accountIdx: index("idx_crm_activities_account").on(t.accountId),
    assignedIdx: index("idx_crm_activities_assigned").on(t.assignedTo),
    dueIdx: index("idx_crm_activities_due").on(t.dueDate),
  }),
);

export const crmTasksTable = pgTable("crm_tasks", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  activityId: integer("activity_id").references(() => crmActivitiesTable.id),

  leadId: integer("lead_id").references(() => crmLeadsTable.id),
  accountId: integer("account_id").references(() => crmAccountsTable.id),
  dealId: integer("deal_id").references(() => crmDealsTable.id),
  contactId: integer("contact_id").references(() => crmContactsTable.id),

  taskTitle: varchar("task_title", { length: 300 }).notNull(),
  taskDescription: text("task_description"),
  taskType: varchar("task_type", { length: 50 }),
  priority: varchar("priority", { length: 20 }).default("medium"),
  status: varchar("status", { length: 30 }).default("pending"),
  dueDate: timestamp("due_date", { withTimezone: true }),
  reminderMinutes: integer("reminder_minutes").default(30),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  completedNotes: text("completed_notes"),

  assignedTo: integer("assigned_to").notNull().references(() => authUsersTable.id),
  createdBy: integer("created_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});
