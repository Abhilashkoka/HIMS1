import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Per-user persistence for the Webhook Subscriptions page's saved filter
 * views (Task #297). Until now these lived only in browser localStorage,
 * so a saved "Heavy webhooks > 50MB" view did not follow an admin from
 * laptop to tablet. The table stores one row per user with the full view
 * list as JSON; renames and reorders push the entire list back so the
 * server stays the canonical source while the client treats LS as a
 * cache / offline fallback.
 */
export async function bootstrapWebhookSavedViewsTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_saved_views (
      user_id INTEGER PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 0,
      views JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}
