import {
  pgTable,
  bigserial,
  integer,
  varchar,
  text,
  timestamp,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

/**
 * Per-user named filter views for the CRM Customer Health page
 * (Task #718). Lets CSMs save "QBR — High risk B/C" once and re-apply
 * the same search + risk + grade + sort + minDrop combo from the
 * "Saved views" dropdown next to Download CSV, instead of re-keying the
 * filters every Friday.
 *
 * Storage shape:
 *   - One row per (orgId, userId, name) — saved views are private to
 *     the user; the org column scopes them so a future admin tool can
 *     audit/copy views without crossing tenants.
 *   - `filterQuery` is the raw `?…` query string (no leading `?`)
 *     captured from `buildHealthCsvQuery` so applying a view is a
 *     verbatim push to the URL — the page already derives every filter
 *     from URL state, so we don't need to mirror each filter as its own
 *     column. Free-text/comma-separated extensions stay forward-compatible.
 */
export const crmCustomerHealthSavedViewsTable = pgTable(
  "crm_customer_health_saved_views",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
    name: varchar("name", { length: 80 }).notNull(),
    filterQuery: text("filter_query").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => ({
    ownerNameUnique: uniqueIndex(
      "crm_customer_health_saved_views_owner_name_idx",
    ).on(t.orgId, t.userId, t.name),
    ownerIdx: index("crm_customer_health_saved_views_owner_idx").on(
      t.orgId,
      t.userId,
    ),
  }),
);

export type CrmCustomerHealthSavedViewRow =
  typeof crmCustomerHealthSavedViewsTable.$inferSelect;
