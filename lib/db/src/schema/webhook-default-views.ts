import { pgTable, integer, text, timestamp, primaryKey } from "drizzle-orm/pg-core";

/**
 * Per-user "Default view" baseline for the Active subscriptions toolbar
 * (Task #306). Promoted from device-local localStorage to per-user
 * server storage so admins see the same default on laptop and tablet,
 * mirroring what the named saved views got in Task #297.
 *
 * Composite primary key (org_id, user_id) matches the runtime SQL
 * bootstrap in artifacts/api-server/src/services/public-api/default-view.ts
 * so codegen/diff tooling sees the same shape as the live database.
 */
export const webhookDefaultViewsTable = pgTable(
  "webhook_default_views",
  {
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
    subSort: text("sub_sort"),
    minMb: text("min_mb").notNull().default(""),
    minRows: text("min_rows").notNull().default(""),
    subUrlQuery: text("sub_url_query").notNull().default(""),
    pageSize: integer("page_size").notNull().default(25),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.orgId, t.userId] }),
  }),
);

export type WebhookDefaultViewsRow = typeof webhookDefaultViewsTable.$inferSelect;
