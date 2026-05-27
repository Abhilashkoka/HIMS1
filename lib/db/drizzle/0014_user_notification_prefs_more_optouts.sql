-- Task #648: extend per-user notification opt-outs to more digests.
-- Idempotent ALTERs so existing deployments and the bootstrap CREATE
-- (which uses the older two-column shape) converge to the new layout.
ALTER TABLE user_notification_prefs
  ADD COLUMN IF NOT EXISTS override_digest_email BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS alert_digest_email    BOOLEAN NOT NULL DEFAULT TRUE;
