import {
  pgTable,
  serial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  date,
  index,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";
import { crmAccountsTable } from "./accounts";

export const crmContactsTable = pgTable(
  "crm_contacts",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    visibility: varchar("visibility", { length: 20 }).default("branch"),
    accountId: integer("account_id").references(() => crmAccountsTable.id),

    salutation: varchar("salutation", { length: 10 }),
    firstName: varchar("first_name", { length: 100 }).notNull(),
    lastName: varchar("last_name", { length: 100 }),
    fullName: varchar("full_name", { length: 200 }),
    profilePhotoUrl: varchar("profile_photo_url", { length: 500 }),

    designation: varchar("designation", { length: 200 }),
    department: varchar("department", { length: 100 }),
    roleInDeal: varchar("role_in_deal", { length: 50 }),
    seniorityLevel: varchar("seniority_level", { length: 50 }),

    primaryPhone: varchar("primary_phone", { length: 20 }),
    secondaryPhone: varchar("secondary_phone", { length: 20 }),
    primaryEmail: varchar("primary_email", { length: 200 }),
    workEmail: varchar("work_email", { length: 200 }),
    whatsappNumber: varchar("whatsapp_number", { length: 20 }),
    linkedinUrl: varchar("linkedin_url", { length: 300 }),

    preferredContact: varchar("preferred_contact", { length: 20 }),
    bestTimeToCall: varchar("best_time_to_call", { length: 50 }),
    doNotContact: boolean("do_not_contact").default(false),
    doNotEmail: boolean("do_not_email").default(false),
    emailOptIn: boolean("email_opt_in").default(true),
    smsOptIn: boolean("sms_opt_in").default(true),
    whatsappOptIn: boolean("whatsapp_opt_in").default(true),

    contactStatus: varchar("contact_status", { length: 30 }).default("active"),
    assignedTo: integer("assigned_to").references(() => authUsersTable.id),
    isPrimaryContact: boolean("is_primary_contact").default(false),

    birthday: date("birthday"),
    anniversary: date("anniversary"),
    personalInterests: text("personal_interests"),

    leadSource: varchar("lead_source", { length: 50 }),
    sourceDetail: varchar("source_detail", { length: 200 }),

    createdBy: integer("created_by").references(() => authUsersTable.id),
    updatedBy: integer("updated_by").references(() => authUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => ({
    orgBranchIdx: index("idx_crm_contacts_org_branch").on(t.orgId, t.branchId),
    accountIdx: index("idx_crm_contacts_account").on(t.accountId),
    assignedIdx: index("idx_crm_contacts_assigned").on(t.assignedTo),
  }),
);
