import {
  pgTable,
  serial,
  bigserial,
  varchar,
  text,
  boolean,
  timestamp,
  integer,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  authOrganizationsTable,
  authBranchesTable,
  authUsersTable,
} from "../auth";

export const crmLeadSourcesTable = pgTable(
  "crm_lead_sources",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    sourceKey: varchar("source_key", { length: 50 }).notNull(),
    sourceName: varchar("source_name", { length: 100 }).notNull(),
    sourceCategory: varchar("source_category", { length: 30 }),
    isActive: boolean("is_active").default(true),
    displayOrder: integer("display_order").default(99),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgKeyUq: uniqueIndex("uq_crm_lead_sources_org_key").on(t.orgId, t.sourceKey),
  }),
);

export const crmNotificationsTable = pgTable(
  "crm_notifications",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    userId: integer("user_id").notNull().references(() => authUsersTable.id),
    notificationType: varchar("notification_type", { length: 50 }),
    title: varchar("title", { length: 300 }),
    message: text("message"),
    entityType: varchar("entity_type", { length: 30 }),
    entityId: integer("entity_id"),
    priority: varchar("priority", { length: 20 }).default("normal"),
    isRead: boolean("is_read").default(false),
    readAt: timestamp("read_at", { withTimezone: true }),
    actionUrl: varchar("action_url", { length: 300 }),
    aiGenerated: boolean("ai_generated").default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    userIdx: index("idx_crm_notifications_user").on(t.userId, t.isRead),
    orgIdx: index("idx_crm_notifications_org").on(t.orgId, t.createdAt),
  }),
);

export const crmAiLogsTable = pgTable(
  "crm_ai_logs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
    userId: integer("user_id").references(() => authUsersTable.id),
    functionName: varchar("function_name", { length: 100 }),
    entityType: varchar("entity_type", { length: 30 }),
    entityId: integer("entity_id"),
    promptTokens: integer("prompt_tokens"),
    responseTokens: integer("response_tokens"),
    latencyMs: integer("latency_ms"),
    modelUsed: varchar("model_used", { length: 100 }),
    success: boolean("success"),
    errorMessage: text("error_message"),
    responsePreview: text("response_preview"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgIdx: index("idx_crm_ai_logs_org").on(t.orgId, t.createdAt),
    fnIdx: index("idx_crm_ai_logs_function").on(t.functionName, t.success),
  }),
);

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
