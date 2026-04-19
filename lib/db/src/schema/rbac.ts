import { pgTable, serial, varchar, text, boolean, integer, timestamp, bigserial, jsonb, date, index, uniqueIndex, pgEnum } from "drizzle-orm/pg-core";

export const rbacActionCategoryEnum = pgEnum("rbac_action_category", [
  "read", "write", "delete", "approve", "export", "admin", "financial",
]);

export const rbacAuditResultEnum = pgEnum("rbac_audit_result", ["allowed", "denied"]);

export const rbacModulesTable = pgTable("rbac_modules", {
  id: serial("id").primaryKey(),
  moduleKey: varchar("module_key", { length: 50 }).notNull().unique(),
  moduleName: varchar("module_name", { length: 100 }).notNull(),
  icon: varchar("icon", { length: 10 }),
  description: text("description"),
  displayOrder: integer("display_order").notNull().default(99),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rbacScreensTable = pgTable("rbac_screens", {
  id: serial("id").primaryKey(),
  moduleId: integer("module_id").notNull().references(() => rbacModulesTable.id, { onDelete: "cascade" }),
  screenKey: varchar("screen_key", { length: 80 }).notNull(),
  screenName: varchar("screen_name", { length: 100 }).notNull(),
  routePath: varchar("route_path", { length: 200 }),
  description: text("description"),
  displayOrder: integer("display_order").notNull().default(99),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uq: uniqueIndex("rbac_screens_module_key_uq").on(t.moduleId, t.screenKey),
}));

export const rbacTabsTable = pgTable("rbac_tabs", {
  id: serial("id").primaryKey(),
  screenId: integer("screen_id").notNull().references(() => rbacScreensTable.id, { onDelete: "cascade" }),
  tabKey: varchar("tab_key", { length: 80 }).notNull(),
  tabName: varchar("tab_name", { length: 100 }).notNull(),
  description: text("description"),
  displayOrder: integer("display_order").notNull().default(99),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uq: uniqueIndex("rbac_tabs_screen_key_uq").on(t.screenId, t.tabKey),
}));

export const rbacActionsTable = pgTable("rbac_actions", {
  id: serial("id").primaryKey(),
  actionKey: varchar("action_key", { length: 50 }).notNull().unique(),
  actionName: varchar("action_name", { length: 100 }).notNull(),
  actionCategory: rbacActionCategoryEnum("action_category").notNull().default("read"),
  displayOrder: integer("display_order").notNull().default(99),
});

export const rbacRolesTable = pgTable("roles", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().default(1),
  roleKey: varchar("role_key", { length: 80 }).notNull(),
  roleName: varchar("role_name", { length: 100 }).notNull(),
  description: text("description"),
  parentRoleId: integer("parent_role_id"),
  isSystemRole: boolean("is_system_role").notNull().default(false),
  color: varchar("color", { length: 20 }).notNull().default("#6B7280"),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: integer("created_by"),
  updatedBy: integer("updated_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uq: uniqueIndex("roles_org_key_uq").on(t.orgId, t.roleKey),
}));

export const rbacPermissionsTable = pgTable("permissions", {
  id: serial("id").primaryKey(),
  roleId: integer("role_id").notNull().references(() => rbacRolesTable.id, { onDelete: "cascade" }),
  moduleId: integer("module_id").notNull().references(() => rbacModulesTable.id, { onDelete: "cascade" }),
  screenId: integer("screen_id").references(() => rbacScreensTable.id, { onDelete: "cascade" }),
  tabId: integer("tab_id").references(() => rbacTabsTable.id, { onDelete: "cascade" }),
  actionId: integer("action_id").notNull().references(() => rbacActionsTable.id, { onDelete: "cascade" }),
  isAllowed: boolean("is_allowed").notNull().default(true),
  conditions: jsonb("conditions"),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byRole: index("permissions_role_idx").on(t.roleId),
  byModule: index("permissions_module_idx").on(t.moduleId),
}));

export const rbacUserRolesTable = pgTable("user_roles", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  roleId: integer("role_id").notNull().references(() => rbacRolesTable.id, { onDelete: "cascade" }),
  orgId: integer("org_id").notNull().default(1),
  branchId: integer("branch_id"),
  branchIds: integer("branch_ids").array(),
  isPrimary: boolean("is_primary").notNull().default(false),
  assignedBy: integer("assigned_by"),
  validFrom: date("valid_from").notNull().defaultNow(),
  validUntil: date("valid_until"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uq: uniqueIndex("user_roles_user_role_org_uq").on(t.userId, t.roleId, t.orgId),
  byUser: index("user_roles_user_idx").on(t.userId),
}));

export const rbacAuditLogsTable = pgTable("rbac_audit_logs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  orgId: integer("org_id"),
  userId: integer("user_id"),
  userName: varchar("user_name", { length: 100 }),
  roleIds: integer("role_ids").array(),
  moduleKey: varchar("module_key", { length: 50 }),
  screenKey: varchar("screen_key", { length: 80 }),
  tabKey: varchar("tab_key", { length: 80 }),
  actionKey: varchar("action_key", { length: 50 }),
  result: rbacAuditResultEnum("result").notNull(),
  denyReason: varchar("deny_reason", { length: 200 }),
  ipAddress: varchar("ip_address", { length: 45 }),
  userAgent: varchar("user_agent", { length: 300 }),
  apiEndpoint: varchar("api_endpoint", { length: 200 }),
  httpMethod: varchar("http_method", { length: 10 }),
  branchId: integer("branch_id"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byUser: index("rbac_audit_user_idx").on(t.userId, t.checkedAt),
  byOrg: index("rbac_audit_org_idx").on(t.orgId, t.result),
  byModule: index("rbac_audit_module_idx").on(t.moduleKey, t.actionKey),
}));
