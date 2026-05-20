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
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";
import { crmAccountsTable } from "./accounts";
import { crmContactsTable } from "./contacts";
import { crmDealsTable } from "./pipelines";

export const crmProposalsTable = pgTable(
  "crm_proposals",
  {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  proposalNumber: varchar("proposal_number", { length: 50 }),

  dealId: integer("deal_id").references(() => crmDealsTable.id),
  accountId: integer("account_id").notNull().references(() => crmAccountsTable.id),
  contactId: integer("contact_id").references(() => crmContactsTable.id),

  proposalTitle: varchar("proposal_title", { length: 300 }),
  proposalStatus: varchar("proposal_status", { length: 30 }).default("draft"),
  versionNumber: integer("version_number").default(1),
  parentProposalId: integer("parent_proposal_id").references((): AnyPgColumn => crmProposalsTable.id),

  executiveSummary: text("executive_summary"),
  scopeOfWork: text("scope_of_work"),
  modulesIncluded: jsonb("modules_included"),
  implementationPlan: text("implementation_plan"),
  termsConditions: text("terms_conditions"),
  validityDays: integer("validity_days").default(30),

  subtotal: numeric("subtotal", { precision: 15, scale: 2 }),
  discountPct: numeric("discount_pct", { precision: 5, scale: 2 }),
  discountAmount: numeric("discount_amount", { precision: 15, scale: 2 }),
  taxAmount: numeric("tax_amount", { precision: 15, scale: 2 }),
  totalAmount: numeric("total_amount", { precision: 15, scale: 2 }),
  monthlyRecurring: numeric("monthly_recurring", { precision: 15, scale: 2 }),
  annualRecurring: numeric("annual_recurring", { precision: 15, scale: 2 }),
  setupFee: numeric("setup_fee", { precision: 15, scale: 2 }),

  validUntil: date("valid_until"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  viewedAt: timestamp("viewed_at", { withTimezone: true }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  rejectedAt: timestamp("rejected_at", { withTimezone: true }),

  viewCount: integer("view_count").default(0),
  pdfUrl: varchar("pdf_url", { length: 500 }),
  publicLink: varchar("public_link", { length: 500 }),
  publicLinkToken: varchar("public_link_token", { length: 100 }),

  signatureRequired: boolean("signature_required").default(false),
  signedByName: varchar("signed_by_name", { length: 200 }),
  signedAt: timestamp("signed_at", { withTimezone: true }),
  signatureIp: varchar("signature_ip", { length: 45 }),

  createdBy: integer("created_by").references(() => authUsersTable.id),
  updatedBy: integer("updated_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgProposalNumberIdx: uniqueIndex(
      "crm_proposals_org_proposal_number_uniq",
    ).on(t.orgId, t.proposalNumber),
  }),
);

export const crmProposalLineItemsTable = pgTable("crm_proposal_line_items", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => crmProposalsTable.id),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  lineType: varchar("line_type", { length: 30 }),
  itemName: varchar("item_name", { length: 200 }).notNull(),
  description: text("description"),
  quantity: numeric("quantity", { precision: 10, scale: 2 }).default("1"),
  unit: varchar("unit", { length: 50 }),
  unitPrice: numeric("unit_price", { precision: 15, scale: 2 }),
  discountPct: numeric("discount_pct", { precision: 5, scale: 2 }).default("0"),
  totalPrice: numeric("total_price", { precision: 15, scale: 2 }),
  isRecurring: boolean("is_recurring").default(false),
  billingFrequency: varchar("billing_frequency", { length: 20 }),
  displayOrder: integer("display_order"),
});
