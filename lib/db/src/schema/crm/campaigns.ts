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
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";
import { crmAccountsTable } from "./accounts";
import { crmContactsTable } from "./contacts";
import { crmLeadsTable } from "./leads";

export const crmEmailTemplatesTable = pgTable("crm_email_templates", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  templateName: varchar("template_name", { length: 200 }).notNull(),
  templateCategory: varchar("template_category", { length: 50 }),
  subject: varchar("subject", { length: 300 }),
  bodyHtml: text("body_html"),
  bodyText: text("body_text"),
  variables: jsonb("variables"),
  isShared: boolean("is_shared").default(false),
  createdBy: integer("created_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const crmCampaignsTable = pgTable("crm_campaigns", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  campaignName: varchar("campaign_name", { length: 200 }).notNull(),
  campaignType: varchar("campaign_type", { length: 50 }),
  status: varchar("status", { length: 30 }).default("draft"),
  targetAudience: varchar("target_audience", { length: 100 }),
  targetSegmentId: integer("target_segment_id"),

  startDate: timestamp("start_date", { withTimezone: true }),
  endDate: timestamp("end_date", { withTimezone: true }),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),

  budget: numeric("budget", { precision: 12, scale: 2 }),
  actualSpend: numeric("actual_spend", { precision: 12, scale: 2 }),

  emailTemplateId: integer("email_template_id").references(() => crmEmailTemplatesTable.id),
  whatsappTemplate: text("whatsapp_template"),
  smsTemplate: text("sms_template"),
  subjectLine: varchar("subject_line", { length: 300 }),

  totalSent: integer("total_sent").default(0),
  totalDelivered: integer("total_delivered").default(0),
  totalOpened: integer("total_opened").default(0),
  totalClicked: integer("total_clicked").default(0),
  totalReplied: integer("total_replied").default(0),
  totalUnsubscribed: integer("total_unsubscribed").default(0),
  totalBounced: integer("total_bounced").default(0),
  leadsGenerated: integer("leads_generated").default(0),
  dealsGenerated: integer("deals_generated").default(0),
  revenueAttributed: numeric("revenue_attributed", { precision: 15, scale: 2 }).default("0"),

  createdBy: integer("created_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const crmCampaignRecipientsTable = pgTable("crm_campaign_recipients", {
  id: serial("id").primaryKey(),
  campaignId: integer("campaign_id").notNull().references(() => crmCampaignsTable.id),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  leadId: integer("lead_id").references(() => crmLeadsTable.id),
  contactId: integer("contact_id").references(() => crmContactsTable.id),
  accountId: integer("account_id").references(() => crmAccountsTable.id),

  email: varchar("email", { length: 200 }),
  phone: varchar("phone", { length: 20 }),
  status: varchar("status", { length: 30 }).default("pending"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  clickedAt: timestamp("clicked_at", { withTimezone: true }),
  replyContent: text("reply_content"),
  bounceReason: varchar("bounce_reason", { length: 200 }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});
