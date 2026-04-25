import {
  pgTable,
  serial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  jsonb,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";

export const crmTeamsTable = pgTable("crm_teams", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  teamName: varchar("team_name", { length: 100 }).notNull(),
  teamType: varchar("team_type", { length: 50 }),
  teamLeadId: integer("team_lead_id").references(() => authUsersTable.id),
  description: text("description"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const crmTeamMembersTable = pgTable("crm_team_members", {
  id: serial("id").primaryKey(),
  teamId: integer("team_id").notNull().references(() => crmTeamsTable.id),
  userId: integer("user_id").notNull().references(() => authUsersTable.id),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  role: varchar("role", { length: 50 }),
  joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow(),
});

export const crmSegmentsTable = pgTable("crm_segments", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  segmentName: varchar("segment_name", { length: 200 }).notNull(),
  segmentType: varchar("segment_type", { length: 30 }),
  entityType: varchar("entity_type", { length: 30 }),
  filterRules: jsonb("filter_rules").notNull(),
  memberCount: integer("member_count").default(0),
  lastComputed: timestamp("last_computed", { withTimezone: true }),
  isActive: boolean("is_active").default(true),
  createdBy: integer("created_by").references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const crmDocumentsTable = pgTable("crm_documents", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  entityType: varchar("entity_type", { length: 30 }),
  entityId: integer("entity_id"),
  documentName: varchar("document_name", { length: 300 }),
  documentType: varchar("document_type", { length: 50 }),
  fileUrl: varchar("file_url", { length: 500 }),
  fileSizeKb: integer("file_size_kb"),
  mimeType: varchar("mime_type", { length: 100 }),
  uploadedBy: integer("uploaded_by").references(() => authUsersTable.id),
  uploadedAt: timestamp("uploaded_at", { withTimezone: true }).defaultNow(),
});

export const crmNotesTable = pgTable("crm_notes", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  entityType: varchar("entity_type", { length: 30 }),
  entityId: integer("entity_id").notNull(),
  noteText: text("note_text").notNull(),
  noteType: varchar("note_type", { length: 30 }).default("general"),
  isPinned: boolean("is_pinned").default(false),
  createdBy: integer("created_by").notNull().references(() => authUsersTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});
