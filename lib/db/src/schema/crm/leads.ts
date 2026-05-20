import {
  pgTable,
  serial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  numeric,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";

export const crmLeadsTable = pgTable(
  "crm_leads",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    visibility: varchar("visibility", { length: 20 }).default("branch"),
    leadNumber: varchar("lead_number", { length: 50 }),

    leadName: varchar("lead_name", { length: 200 }).notNull(),
    companyName: varchar("company_name", { length: 200 }),
    designation: varchar("designation", { length: 200 }),
    leadType: varchar("lead_type", { length: 30 }),

    phone: varchar("phone", { length: 20 }),
    email: varchar("email", { length: 200 }),
    whatsapp: varchar("whatsapp", { length: 20 }),
    city: varchar("city", { length: 100 }),
    state: varchar("state", { length: 100 }),

    leadSource: varchar("lead_source", { length: 50 }),
    sourceDetail: varchar("source_detail", { length: 200 }),
    leadStatus: varchar("lead_status", { length: 30 }).default("new"),
    leadRating: varchar("lead_rating", { length: 20 }),
    productInterest: varchar("product_interest", { length: 100 }),
    estimatedValue: numeric("estimated_value", { precision: 15, scale: 2 }),

    assignedTo: integer("assigned_to").references(() => authUsersTable.id),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),

    isQualified: boolean("is_qualified").default(false),
    qualifiedBy: integer("qualified_by").references(() => authUsersTable.id),
    qualifiedAt: timestamp("qualified_at", { withTimezone: true }),
    disqualifyReason: varchar("disqualify_reason", { length: 200 }),

    convertedAt: timestamp("converted_at", { withTimezone: true }),
    convertedAccountId: integer("converted_account_id"),
    convertedDealId: integer("converted_deal_id"),
    convertedBy: integer("converted_by").references(() => authUsersTable.id),

    aiScore: integer("ai_score"),
    aiScoreGrade: varchar("ai_score_grade", { length: 5 }),
    aiScoreReason: text("ai_score_reason"),
    aiNextAction: varchar("ai_next_action", { length: 300 }),
    aiPredictedValue: numeric("ai_predicted_value", { precision: 15, scale: 2 }),
    aiQualificationReason: text("ai_qualification_reason"),
    aiScoredAt: timestamp("ai_scored_at", { withTimezone: true }),

    campaignId: integer("campaign_id"),

    description: text("description"),
    internalNotes: text("internal_notes"),

    nextFollowupAt: timestamp("next_followup_at", { withTimezone: true }),
    lastContactedAt: timestamp("last_contacted_at", { withTimezone: true }),

    createdBy: integer("created_by").references(() => authUsersTable.id),
    updatedBy: integer("updated_by").references(() => authUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => ({
    orgLeadNumberIdx: uniqueIndex("crm_leads_org_lead_number_uniq").on(
      t.orgId,
      t.leadNumber,
    ),
    orgBranchIdx: index("idx_crm_leads_org_branch").on(t.orgId, t.branchId),
    statusIdx: index("idx_crm_leads_status").on(t.orgId, t.leadStatus),
    assignedIdx: index("idx_crm_leads_assigned").on(t.assignedTo),
  }),
);
