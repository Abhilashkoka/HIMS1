-- Task #794: make the webhook delivery-preview redaction list
-- configurable per organization. Adds a jsonb array column to
-- org_settings seeded with the historical hard-coded default set so
-- existing deployments keep the exact same redaction behaviour until an
-- admin tunes it. Idempotent ADD COLUMN IF NOT EXISTS so this is safe
-- to re-run against fresh, db:push'd, or partially-migrated databases.
ALTER TABLE org_settings
  ADD COLUMN IF NOT EXISTS webhook_redaction_keys JSONB NOT NULL DEFAULT '[
    "password", "passwd", "pwd",
    "secret", "token", "apikey", "api_key", "apitoken", "api_token",
    "accesstoken", "access_token", "refreshtoken", "refresh_token",
    "bearer", "authorization", "auth", "cookie", "set-cookie",
    "otp", "pin", "cvv", "ssn"
  ]'::jsonb;
