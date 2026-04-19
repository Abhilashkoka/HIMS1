import { pgTable, serial, varchar, integer, boolean, timestamp, jsonb } from "drizzle-orm/pg-core";

// Uniqueness on (scope, COALESCE(scope_id, -1)) is enforced by a raw SQL
// expression index (`branding_scope_scope_id_unique`) created at runtime
// migration time, because Postgres treats NULLs as distinct in a normal
// unique index — which would otherwise allow multiple "organization" rows.
export const brandingSettingsTable = pgTable("branding_settings", {
  id: serial("id").primaryKey(),
  scope: varchar("scope", { length: 20 }).notNull(),
  scopeId: integer("scope_id"),
  spec: jsonb("spec").$type<Record<string, unknown>>().notNull(),
  locked: boolean("locked").notNull().default(false),
  updatedBy: integer("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type BrandingScope = "organization" | "branch" | "user";
export type BrandingSettingsRow = typeof brandingSettingsTable.$inferSelect;
