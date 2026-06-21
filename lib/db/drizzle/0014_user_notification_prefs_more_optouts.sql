-- Task #648: extend per-user notification opt-outs to more digests.
-- `user_notification_prefs` is created lazily at runtime by the CRM
-- follow-up digest service (followupDigestService.ts), so on a brand-new
-- DB that has only ever had `migrate` run against it the table does not
-- exist yet. Create it here with the same base shape the bootstrap uses
-- so a fresh install can be provisioned by `migrate` alone, then apply
-- the idempotent ALTERs so existing deployments and the bootstrap CREATE
-- (which uses the older two-column shape) converge to the new layout.
CREATE TABLE IF NOT EXISTS user_notification_prefs (
  user_id                INTEGER PRIMARY KEY
                            REFERENCES auth_users(id) ON DELETE CASCADE,
  followup_digest_email  BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
ALTER TABLE user_notification_prefs
  ADD COLUMN IF NOT EXISTS override_digest_email BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS alert_digest_email    BOOLEAN NOT NULL DEFAULT TRUE;
