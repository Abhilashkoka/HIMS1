import {
  pgTable,
  serial,
  varchar,
  text,
  timestamp,
  integer,
  numeric,
  date,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";
import { crmAccountsTable } from "./accounts";
import { crmDealsTable } from "./pipelines";
import { crmLeadsTable } from "./leads";

export const crmPartnersTable = pgTable("crm_partners", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  visibility: varchar("visibility", { length: 20 }).default("shared"),
  partnerNumber: varchar("partner_number", { length: 50 }).unique(),

  partnerName: varchar("partner_name", { length: 200 }).notNull(),
  partnerType: varchar("partner_type", { length: 50 }),
  partnerStatus: varchar("partner_status", { length: 30 }).default("active"),

  contactName: varchar("contact_name", { length: 200 }),
  phone: varchar("phone", { length: 20 }),
  email: varchar("email", { length: 200 }),
  whatsapp: varchar("whatsapp", { length: 20 }),
  city: varchar("city", { length: 100 }),
  state: varchar("state", { length: 100 }),

  commissionType: varchar("commission_type", { length: 30 }),
  commissionPct: numeric("commission_pct", { precision: 5, scale: 2 }),
  commissionFixed: numeric("commission_fixed", { precision: 12, scale: 2 }),
  commissionOn: varchar("commission_on", { length: 30 }),

  bankName: varchar("bank_name", { length: 100 }),
  accountNumber: varchar("account_number", { length: 50 }),
  ifscCode: varchar("ifsc_code", { length: 20 }),
  panNumber: varchar("pan_number", { length: 20 }),

  totalReferrals: integer("total_referrals").default(0),
  totalConversions: integer("total_conversions").default(0),
  totalCommissionEarned: numeric("total_commission_earned", { precision: 15, scale: 2 }).default("0"),
  totalCommissionPaid: numeric("total_commission_paid", { precision: 15, scale: 2 }).default("0"),

  createdBy: integer("created_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const crmPartnerReferralsTable = pgTable("crm_partner_referrals", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  partnerId: integer("partner_id").notNull().references(() => crmPartnersTable.id),
  leadId: integer("lead_id").references(() => crmLeadsTable.id),
  dealId: integer("deal_id").references(() => crmDealsTable.id),
  accountId: integer("account_id").references(() => crmAccountsTable.id),

  referralDate: date("referral_date"),
  referralStatus: varchar("referral_status", { length: 30 }).default("pending"),

  dealValue: numeric("deal_value", { precision: 15, scale: 2 }),
  commissionAmount: numeric("commission_amount", { precision: 15, scale: 2 }),
  commissionStatus: varchar("commission_status", { length: 30 }).default("pending"),
  commissionPaidAt: timestamp("commission_paid_at", { withTimezone: true }),
  paymentReference: varchar("payment_reference", { length: 100 }),

  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});
