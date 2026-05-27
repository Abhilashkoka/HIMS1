-- Task #650 — Per-account outcomes for each row in
-- crm_health_recompute_runs. The "Recent recomputes" list on
-- /crm/reports shows ok/total/failed per run, but admins still had to
-- dig through application logs to figure out *which* accounts failed.
-- Recording one row per (run, account) lets the UI drill into a run
-- and list the failed accounts with the truncated error reason.

CREATE TABLE IF NOT EXISTS crm_health_recompute_run_accounts (
  id SERIAL PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES crm_health_recompute_runs(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES crm_accounts(id),
  status VARCHAR(10) NOT NULL,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Dominant access pattern: "show me the per-account outcomes for this
-- run" (admin clicks a row in /crm/reports). The drill-down panel
-- filters to status='failed', so leading with run_id keeps both the
-- unfiltered and filtered reads on the same index.
CREATE INDEX IF NOT EXISTS idx_crm_health_recompute_run_accounts_run_status
  ON crm_health_recompute_run_accounts (run_id, status);

-- recomputeAll only attempts each account once per run; uphold that
-- invariant in the schema so a buggy second insert fails loudly
-- rather than silently double-counting.
CREATE UNIQUE INDEX IF NOT EXISTS crm_health_recompute_run_accounts_run_account_uniq
  ON crm_health_recompute_run_accounts (run_id, account_id);
