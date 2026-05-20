import {
  pgTable,
  serial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  numeric,
  jsonb,
  date,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";
import { crmAccountsTable } from "./accounts";
import { crmContactsTable } from "./contacts";
import { crmLeadsTable } from "./leads";

export const crmPipelinesTable = pgTable("crm_pipelines", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  pipelineName: varchar("pipeline_name", { length: 100 }).notNull(),
  pipelineType: varchar("pipeline_type", { length: 50 }),
  description: text("description"),
  currency: varchar("currency", { length: 10 }).default("INR"),
  isDefault: boolean("is_default").default(false),
  displayOrder: integer("display_order").default(1),
  isActive: boolean("is_active").default(true),
  createdBy: integer("created_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const crmPipelineStagesTable = pgTable("crm_pipeline_stages", {
  id: serial("id").primaryKey(),
  pipelineId: integer("pipeline_id").notNull().references(() => crmPipelinesTable.id),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  stageName: varchar("stage_name", { length: 100 }).notNull(),
  stageKey: varchar("stage_key", { length: 50 }).notNull(),
  stageType: varchar("stage_type", { length: 30 }),
  probabilityPct: integer("probability_pct").default(0),
  displayOrder: integer("display_order").notNull(),
  color: varchar("color", { length: 20 }).default("#6B7280"),
  expectedDurationDays: integer("expected_duration_days"),
  isActive: boolean("is_active").default(true),

  autoCreateTask: boolean("auto_create_task").default(false),
  autoTaskTitle: varchar("auto_task_title", { length: 200 }),
  autoTaskDueDays: integer("auto_task_due_days"),
  autoSendEmail: boolean("auto_send_email").default(false),
  autoEmailTemplateId: integer("auto_email_template_id"),

  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const crmDealsTable = pgTable(
  "crm_deals",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    visibility: varchar("visibility", { length: 20 }).default("branch"),
    dealNumber: varchar("deal_number", { length: 50 }),

    accountId: integer("account_id").notNull().references(() => crmAccountsTable.id),
    pipelineId: integer("pipeline_id").notNull().references(() => crmPipelinesTable.id),
    stageId: integer("stage_id").notNull().references(() => crmPipelineStagesTable.id),
    primaryContactId: integer("primary_contact_id").references(() => crmContactsTable.id),
    convertedFromLead: integer("converted_from_lead").references(() => crmLeadsTable.id),

    dealName: varchar("deal_name", { length: 300 }).notNull(),
    dealType: varchar("deal_type", { length: 50 }),
    productInterest: varchar("product_interest", { length: 100 }),
    modulesInterested: jsonb("modules_interested"),

    dealValue: numeric("deal_value", { precision: 15, scale: 2 }),
    recurringValue: numeric("recurring_value", { precision: 15, scale: 2 }),
    oneTimeValue: numeric("one_time_value", { precision: 15, scale: 2 }),
    currency: varchar("currency", { length: 10 }).default("INR"),
    billingFrequency: varchar("billing_frequency", { length: 20 }),
    contractDurationMonths: integer("contract_duration_months"),

    probabilityPct: integer("probability_pct"),
    forecastCategory: varchar("forecast_category", { length: 30 }),
    weightedValue: numeric("weighted_value", { precision: 15, scale: 2 }),

    expectedCloseDate: date("expected_close_date"),
    actualCloseDate: date("actual_close_date"),
    nextStepDate: date("next_step_date"),
    lastActivityDate: timestamp("last_activity_date", { withTimezone: true }),

    dealStatus: varchar("deal_status", { length: 30 }).default("open"),
    wonReason: text("won_reason"),
    lostReason: varchar("lost_reason", { length: 100 }),
    lostToCompetitor: varchar("lost_to_competitor", { length: 100 }),

    assignedTo: integer("assigned_to").notNull().references(() => authUsersTable.id),
    teamId: integer("team_id"),

    onboardingTriggered: boolean("onboarding_triggered").default(false),
    onboardingId: integer("onboarding_id"),

    aiWinProbability: integer("ai_win_probability"),
    aiRiskFlags: jsonb("ai_risk_flags").default([]),
    aiNextAction: varchar("ai_next_action", { length: 300 }),
    aiNextStepDate: date("ai_next_step_date"),
    aiCompetitiveIntel: text("ai_competitive_intel"),
    aiInsights: text("ai_insights"),
    aiPredictedCloseDate: date("ai_predicted_close_date"),
    aiAnalysedAt: timestamp("ai_analysed_at", { withTimezone: true }),

    createdBy: integer("created_by").references(() => authUsersTable.id),
    updatedBy: integer("updated_by").references(() => authUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => ({
    orgDealNumberIdx: uniqueIndex("crm_deals_org_deal_number_uniq").on(
      t.orgId,
      t.dealNumber,
    ),
    orgBranchIdx: index("idx_crm_deals_org_branch").on(t.orgId, t.branchId),
    stageIdx: index("idx_crm_deals_stage").on(t.stageId, t.dealStatus),
    accountIdx: index("idx_crm_deals_account").on(t.accountId),
    assignedIdx: index("idx_crm_deals_assigned").on(t.assignedTo),
    closeDateIdx: index("idx_crm_deals_close_date").on(t.expectedCloseDate),
  }),
);

export const crmDealStageHistoryTable = pgTable("crm_deal_stage_history", {
  id: serial("id").primaryKey(),
  dealId: integer("deal_id").notNull().references(() => crmDealsTable.id),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  fromStageId: integer("from_stage_id").references(() => crmPipelineStagesTable.id),
  toStageId: integer("to_stage_id").notNull().references(() => crmPipelineStagesTable.id),
  changedBy: integer("changed_by").references(() => authUsersTable.id),
  changedAt: timestamp("changed_at", { withTimezone: true }).defaultNow(),
  daysInPrevStage: integer("days_in_prev_stage"),
  reason: text("reason"),
});
