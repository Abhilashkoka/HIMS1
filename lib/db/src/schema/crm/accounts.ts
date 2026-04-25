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
  jsonb,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";

export const crmAccountsTable = pgTable(
  "crm_accounts",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    visibility: varchar("visibility", { length: 20 }).default("branch"),

    accountName: varchar("account_name", { length: 200 }).notNull(),
    accountCode: varchar("account_code", { length: 50 }).unique(),
    accountType: varchar("account_type", { length: 50 }),
    accountCategory: varchar("account_category", { length: 50 }),
    industry: varchar("industry", { length: 100 }),
    subIndustry: varchar("sub_industry", { length: 100 }),

    noOfBeds: integer("no_of_beds"),
    noOfEmployees: integer("no_of_employees"),
    annualRevenue: numeric("annual_revenue", { precision: 15, scale: 2 }),
    organisationSize: varchar("organisation_size", { length: 20 }),

    addressLine1: varchar("address_line1", { length: 300 }),
    addressLine2: varchar("address_line2", { length: 300 }),
    city: varchar("city", { length: 100 }),
    state: varchar("state", { length: 100 }),
    pincode: varchar("pincode", { length: 10 }),
    country: varchar("country", { length: 100 }).default("India"),
    latitude: numeric("latitude", { precision: 10, scale: 8 }),
    longitude: numeric("longitude", { precision: 11, scale: 8 }),

    primaryPhone: varchar("primary_phone", { length: 20 }),
    secondaryPhone: varchar("secondary_phone", { length: 20 }),
    primaryEmail: varchar("primary_email", { length: 200 }),
    website: varchar("website", { length: 300 }),
    whatsappNumber: varchar("whatsapp_number", { length: 20 }),

    gstin: varchar("gstin", { length: 20 }),
    panNumber: varchar("pan_number", { length: 20 }),
    cinNumber: varchar("cin_number", { length: 30 }),
    registrationNumber: varchar("registration_number", { length: 50 }),

    accountStatus: varchar("account_status", { length: 30 }).default("active"),
    accountRating: varchar("account_rating", { length: 20 }),
    assignedTo: integer("assigned_to").references(() => authUsersTable.id),
    assignedTeam: integer("assigned_team"),

    hmisOrgId: integer("hmis_org_id").references(() => authOrganizationsTable.id),

    leadSource: varchar("lead_source", { length: 50 }),
    sourceDetail: varchar("source_detail", { length: 200 }),

    linkedinUrl: varchar("linkedin_url", { length: 300 }),
    facebookUrl: varchar("facebook_url", { length: 300 }),

    isKeyAccount: boolean("is_key_account").default(false),
    doNotContact: boolean("do_not_contact").default(false),
    doNotEmail: boolean("do_not_email").default(false),
    duplicateOf: integer("duplicate_of").references((): AnyPgColumn => crmAccountsTable.id),

    aiHealthScore: integer("ai_health_score"),
    aiHealthGrade: varchar("ai_health_grade", { length: 5 }),
    aiChurnRisk: varchar("ai_churn_risk", { length: 20 }),
    aiUpsellFlag: boolean("ai_upsell_flag").default(false),
    aiSuggestedModules: jsonb("ai_suggested_modules").default([]),
    aiDuplicateChecked: boolean("ai_duplicate_checked").default(false),
    aiEnrichedAt: timestamp("ai_enriched_at", { withTimezone: true }),
    aiLastComputed: timestamp("ai_last_computed", { withTimezone: true }),
    aiInsights: text("ai_insights"),

    createdBy: integer("created_by").references(() => authUsersTable.id),
    updatedBy: integer("updated_by").references(() => authUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => ({
    orgBranchIdx: index("idx_crm_accounts_org_branch").on(t.orgId, t.branchId),
    statusIdx: index("idx_crm_accounts_status").on(t.orgId, t.accountStatus),
    assignedIdx: index("idx_crm_accounts_assigned").on(t.assignedTo),
    hmisIdx: index("idx_crm_accounts_hmis").on(t.hmisOrgId),
  }),
);
