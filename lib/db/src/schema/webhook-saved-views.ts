import { pgTable, integer, jsonb, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const webhookSavedViewsTable = pgTable("webhook_saved_views", {
  userId: integer("user_id").primaryKey(),
  orgId: integer("org_id").notNull().default(0),
  views: jsonb("views").notNull().default(sql`'[]'::jsonb`),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type WebhookSavedViewsRow = typeof webhookSavedViewsTable.$inferSelect;
