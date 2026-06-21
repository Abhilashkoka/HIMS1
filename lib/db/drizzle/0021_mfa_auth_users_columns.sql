-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `bootstrapMfaColumns` from
-- `artifacts/api-server/src/services/mfa-bootstrap.ts`, which ran these
-- `ALTER TABLE … ADD COLUMN IF NOT EXISTS` statements on every API boot
-- and logged "[MFA] auth_users columns ensured". Every statement is
-- idempotent, so this is safe on fresh installs and on databases where
-- the bootstrap had already added these columns. Once applied, the
-- bootstrap function is a no-op.

ALTER TABLE auth_users
  ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS mfa_secret TEXT,
  ADD COLUMN IF NOT EXISTS mfa_pending_secret TEXT,
  ADD COLUMN IF NOT EXISTS mfa_backup_codes TEXT[],
  ADD COLUMN IF NOT EXISTS mfa_enrolled_at TIMESTAMPTZ;
