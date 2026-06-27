-- Task #1408 — Let admins tune the digest-overdue alert grace and reminder
-- cadence from the Webhooks page.
--
-- Adds two nullable columns to the singleton webhook_purger_digest_settings
-- row so the digest-overdue email alerter's grace window and reminder cadence
-- (previously only adjustable via the WEBHOOK_PURGER_DIGEST_OVERDUE_GRACE_HOURS
-- / WEBHOOK_PURGER_DIGEST_OVERDUE_REPEAT_HOURS env vars or hardcoded defaults)
-- can be tuned from the Purger Digest admin panel.
--
-- NULL means "not set in the UI" — the alerter falls back to the env override,
-- then the hardcoded default (2h grace, 24h repeat). A persisted value always
-- takes precedence over the env var ("settings first, env override second").

ALTER TABLE webhook_purger_digest_settings
  ADD COLUMN IF NOT EXISTS overdue_grace_hours INTEGER,
  ADD COLUMN IF NOT EXISTS overdue_repeat_hours INTEGER;
