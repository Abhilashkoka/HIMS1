import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

export async function bootstrapMfaColumns(): Promise<void> {
  await db.execute(sql`
    ALTER TABLE auth_users
      ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS mfa_secret TEXT,
      ADD COLUMN IF NOT EXISTS mfa_pending_secret TEXT,
      ADD COLUMN IF NOT EXISTS mfa_backup_codes TEXT[],
      ADD COLUMN IF NOT EXISTS mfa_enrolled_at TIMESTAMPTZ
  `);
  console.log("[MFA] auth_users columns ensured");
}
