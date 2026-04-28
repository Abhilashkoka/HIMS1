-- Task #586 — Show admins when the bulk health-score recompute last ran.
--
-- Persists a per-org row for every bulk recompute (manual button on
-- /crm/reports OR the nightly scheduler) so the customer-success admin
-- card can render "Last bulk recompute: <timestamp>, <ok>/<total>
-- succeeded" and derive the rate-limit lockout window.

CREATE TABLE IF NOT EXISTS crm_health_recompute_runs (
  id SERIAL PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES auth_organizations(id),
  trigger_source VARCHAR(20) NOT NULL,
  triggered_by INTEGER REFERENCES auth_users(id),
  ok_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  total_count INTEGER NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "Latest run for this org" is the dominant access pattern.
CREATE INDEX IF NOT EXISTS idx_crm_health_recompute_runs_org_completed
  ON crm_health_recompute_runs (org_id, completed_at);

-- "Latest manual run for this org" — used to compute the rate-limit
-- lockout window so admins see when the button will be available again.
CREATE INDEX IF NOT EXISTS idx_crm_health_recompute_runs_org_trigger_completed
  ON crm_health_recompute_runs (org_id, trigger_source, completed_at);
