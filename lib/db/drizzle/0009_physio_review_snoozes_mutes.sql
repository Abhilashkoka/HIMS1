-- Task #1149 follow-up — capture the physio_review_snoozes /
-- physio_notification_mutes DDL that Task #1157 added to
-- `runPhysioDdl` after migration 0006_physio_bootstrap.sql had been
-- written. When this branch was rebased onto main, the bootstrap
-- function was being deleted (no more runtime DDL allowed) so the
-- two new tables had to migrate over here to preserve schema parity.
--
-- Both tables are idempotent (CREATE TABLE / INDEX IF NOT EXISTS) so
-- this migration is safe on databases where Task #1157 had already
-- created them at boot time.

CREATE TABLE IF NOT EXISTS physio_review_snoozes (
  id SERIAL PRIMARY KEY,
  org_id INTEGER NOT NULL,
  physio_id INTEGER NOT NULL,
  episode_id INTEGER NOT NULL,
  snoozed_until TIMESTAMPTZ NOT NULL,
  reason VARCHAR(40),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS physio_review_snoozes_unique
  ON physio_review_snoozes (org_id, physio_id, episode_id);
CREATE INDEX IF NOT EXISTS physio_review_snoozes_lookup_idx
  ON physio_review_snoozes (org_id, episode_id, snoozed_until);

CREATE TABLE IF NOT EXISTS physio_notification_mutes (
  id SERIAL PRIMARY KEY,
  org_id INTEGER NOT NULL,
  physio_id INTEGER NOT NULL,
  notification_type VARCHAR(40) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS physio_notification_mutes_unique
  ON physio_notification_mutes (org_id, physio_id, notification_type);
CREATE INDEX IF NOT EXISTS physio_notification_mutes_physio_idx
  ON physio_notification_mutes (org_id, physio_id);
