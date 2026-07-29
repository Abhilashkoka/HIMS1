-- Task #1441 — Warn account owners (CSMs) when a renewal slips into the
-- due_soon / overdue zone.
--
-- Adds a per-account tracking + mute table backing the owner-targeted
-- renewal-slip notification. One row per account:
--
--   * last_notified_stage / last_notified_at — dedup so the daily scan
--     notifies the owner once on entering "due_soon" and again on escalating
--     to "overdue", never repeatedly. Reset to NULL when the contract is
--     renewed (stage falls back to none) so a future slip re-alerts.
--
--   * muted_stage / muted_by_user_id / muted_at — per-account mute the owner
--     sets once they've acted. Severity-gated: muting at "overdue" (the UI
--     default) suppresses all renewal alerts; muting at "due_soon" still lets
--     the more urgent "overdue" escalation through.

CREATE TABLE IF NOT EXISTS crm_account_renewal_alerts (
  account_id          INTEGER PRIMARY KEY REFERENCES crm_accounts(id),
  org_id              INTEGER NOT NULL REFERENCES auth_organizations(id),
  last_notified_stage VARCHAR(20),
  last_notified_at    TIMESTAMPTZ,
  muted_stage         VARCHAR(20),
  muted_by_user_id    INTEGER REFERENCES auth_users(id),
  muted_at            TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crm_account_renewal_alerts_org
  ON crm_account_renewal_alerts (org_id);
