-- Task #569 — Tell reps when their last manual health-score refresh was.
--
-- Adds provenance columns to crm_account_health_scores so each persisted
-- recompute row carries:
--   * trigger_source — "scheduled" (nightly bulk job) or "manual"
--                      (rep clicked Refresh on the Account 360 card).
--   * triggered_by   — auth_users.id of the rep who clicked, or NULL for
--                      the scheduler.
--
-- The supporting index lets the Account 360 card cheaply find the most
-- recent manual refresh ("Refreshed 2 min ago by Priya") even after the
-- nightly scheduler has overwritten the latest snapshot with a scheduled
-- one.

ALTER TABLE crm_account_health_scores
  ADD COLUMN IF NOT EXISTS trigger_source VARCHAR(20) NOT NULL DEFAULT 'scheduled',
  ADD COLUMN IF NOT EXISTS triggered_by   INTEGER REFERENCES auth_users(id);

CREATE INDEX IF NOT EXISTS idx_crm_account_health_scores_account_trigger
  ON crm_account_health_scores (account_id, trigger_source, computed_at);
