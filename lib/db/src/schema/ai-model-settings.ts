import {
  pgTable,
  serial,
  integer,
  varchar,
  boolean,
  timestamp,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Per-tenant routing of AI tasks to a concrete provider + model.
 *
 * Resolution precedence (most specific wins), mirroring `module_toggles`:
 *   1. branch-level row (org_id, branch_id, task_key)
 *   2. org-level row    (org_id, NULL,      task_key)
 *   3. registry default (lib/shared/src/ai-model-registry.ts → AI_TASKS)
 *
 * A missing row at every level falls back to the registry default, so the
 * feature ships working with zero configuration.
 *
 * Two partial unique indexes enforce (org, branch?, task) uniqueness
 * separately for org-level rows (branch_id IS NULL) and branch-level rows,
 * because PostgreSQL treats NULL as distinct in a regular unique constraint.
 */
export const aiTaskRoutesTable = pgTable(
  "ai_task_routes",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull(),
    /** NULL = org-level default; non-null = override for this branch. */
    branchId: integer("branch_id"),
    taskKey: varchar("task_key", { length: 64 }).notNull(),
    providerId: varchar("provider_id", { length: 32 }).notNull(),
    modelId: varchar("model_id", { length: 128 }).notNull(),
    updatedBy: integer("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgUq: uniqueIndex("ai_task_routes_org_uq")
      .on(t.orgId, t.taskKey)
      .where(sql`${t.branchId} IS NULL`),
    branchUq: uniqueIndex("ai_task_routes_branch_uq")
      .on(t.orgId, t.branchId, t.taskKey)
      .where(sql`${t.branchId} IS NOT NULL`),
    byOrg: index("ai_task_routes_org_idx").on(t.orgId),
  }),
);

export type AiTaskRoute = typeof aiTaskRoutesTable.$inferSelect;
export type NewAiTaskRoute = typeof aiTaskRoutesTable.$inferInsert;

/**
 * Per-tenant provider configuration: whether a provider is enabled, and (for
 * the operator-supplied `local` provider only) its OpenAI-compatible endpoint,
 * default model, and optional API key.
 *
 * Cloud providers (openai/gemini/anthropic/openrouter) draw their credentials
 * from environment variables provisioned via Replit AI Integrations — those
 * secrets are NEVER stored in this table. Only the `local` provider persists a
 * `base_url` / `model` / `api_key` here, matching how the payments module
 * stores per-tenant gateway settings.
 *
 * Same branch-over-org precedence and partial-unique-index strategy as
 * `ai_task_routes`.
 */
export const aiProviderSettingsTable = pgTable(
  "ai_provider_settings",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull(),
    /** NULL = org-level default; non-null = override for this branch. */
    branchId: integer("branch_id"),
    providerId: varchar("provider_id", { length: 32 }).notNull(),
    isEnabled: boolean("is_enabled").notNull().default(true),
    /** local provider only — OpenAI-compatible base URL. */
    baseUrl: varchar("base_url", { length: 512 }),
    /** local provider only — default model name to send. */
    model: varchar("model", { length: 128 }),
    /** local provider only — optional API key for the custom endpoint. */
    apiKey: varchar("api_key", { length: 512 }),
    /** local provider only — operator assertion that the model accepts images. */
    supportsVision: boolean("supports_vision").notNull().default(false),
    updatedBy: integer("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    orgUq: uniqueIndex("ai_provider_settings_org_uq")
      .on(t.orgId, t.providerId)
      .where(sql`${t.branchId} IS NULL`),
    branchUq: uniqueIndex("ai_provider_settings_branch_uq")
      .on(t.orgId, t.branchId, t.providerId)
      .where(sql`${t.branchId} IS NOT NULL`),
    byOrg: index("ai_provider_settings_org_idx").on(t.orgId),
  }),
);

export type AiProviderSetting = typeof aiProviderSettingsTable.$inferSelect;
export type NewAiProviderSetting = typeof aiProviderSettingsTable.$inferInsert;
