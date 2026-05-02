import { pgTable, serial, integer, varchar, boolean, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Per-tenant on/off switches for modules.
 *
 * Resolution precedence (most specific wins):
 *   1. branch-level row (org_id, branch_id, module_key)
 *   2. org-level row    (org_id, NULL,      module_key)
 *   3. registry default (lib/shared/src/module-registry.ts)
 *
 * A missing row at every level keeps the legacy "all modules on" behaviour so
 * existing tenants are unaffected by this feature shipping.
 *
 * Two partial unique indexes enforce the (org, branch?, module) uniqueness
 * separately for org-level rows (branch_id IS NULL) and branch-level rows
 * (branch_id IS NOT NULL) because PostgreSQL treats NULL as distinct in a
 * regular unique constraint.
 */
export const moduleTogglesTable = pgTable(
  "module_toggles",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull(),
    /** NULL = org-level default; non-null = override for this branch. */
    branchId: integer("branch_id"),
    moduleKey: varchar("module_key", { length: 50 }).notNull(),
    isEnabled: boolean("is_enabled").notNull().default(true),
    updatedBy: integer("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgUq: uniqueIndex("module_toggles_org_uq")
      .on(t.orgId, t.moduleKey)
      .where(sql`${t.branchId} IS NULL`),
    branchUq: uniqueIndex("module_toggles_branch_uq")
      .on(t.orgId, t.branchId, t.moduleKey)
      .where(sql`${t.branchId} IS NOT NULL`),
    byOrg: index("module_toggles_org_idx").on(t.orgId),
  }),
);

export type ModuleToggle = typeof moduleTogglesTable.$inferSelect;
export type NewModuleToggle = typeof moduleTogglesTable.$inferInsert;
