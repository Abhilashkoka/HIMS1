-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `bootstrapAiTables` (AI Hub) and the
-- `bootstrapAiSettings` (InvAI) DDL from
-- `artifacts/api-server/src/services/ai-bootstrap.ts` and
-- `artifacts/api-server/src/services/inventory-ai.ts`, which ran on every
-- API boot and logged "[AI Hub] ai_interaction_log table bootstrapped" /
-- "[InvAI] Settings table bootstrapped". Idempotent — safe on fresh
-- installs and on databases where the bootstraps had already run.

CREATE TABLE IF NOT EXISTS ai_interaction_log (
  id SERIAL PRIMARY KEY,
  org_id INT NOT NULL DEFAULT 1,
  branch_id INT NOT NULL DEFAULT 1,
  module VARCHAR(50) NOT NULL,
  task VARCHAR(100) NOT NULL,
  entity_type VARCHAR(50),
  entity_id INT,
  patient_id INT,
  user_id INT,
  context_summary TEXT,
  latency_ms INT DEFAULT 0,
  model_version VARCHAR(100),
  suggestion_shown BOOLEAN DEFAULT TRUE,
  accepted_by_user BOOLEAN,
  edit_made BOOLEAN DEFAULT FALSE,
  safety_filter_triggered BOOLEAN DEFAULT FALSE,
  service VARCHAR(50) NOT NULL DEFAULT 'medgemma',
  status VARCHAR(20) NOT NULL DEFAULT 'success',
  error_message TEXT,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Older deployments may have a slimmer ai_interaction_log table; ensure
-- newer columns exist before creating dependent indexes.
ALTER TABLE ai_interaction_log ADD COLUMN IF NOT EXISTS service VARCHAR(50) NOT NULL DEFAULT 'medgemma';
ALTER TABLE ai_interaction_log ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'success';
ALTER TABLE ai_interaction_log ADD COLUMN IF NOT EXISTS error_message TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_log_module ON ai_interaction_log(module, task);
CREATE INDEX IF NOT EXISTS idx_ai_log_patient ON ai_interaction_log(patient_id);
CREATE INDEX IF NOT EXISTS idx_ai_log_org ON ai_interaction_log(org_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_ai_log_created ON ai_interaction_log(created_at);
CREATE INDEX IF NOT EXISTS idx_ai_log_status ON ai_interaction_log(status);

-- Phase 2c: drop legacy DEFAULT 1 on tenant columns so new inserts must
-- supply an explicit org/branch.
ALTER TABLE ai_interaction_log ALTER COLUMN org_id    DROP DEFAULT;
ALTER TABLE ai_interaction_log ALTER COLUMN branch_id DROP DEFAULT;

-- InvAI: the 8-zone AI settings table (org/branch scoped toggles).
CREATE TABLE IF NOT EXISTS inv_ai_settings (
  id SERIAL PRIMARY KEY,
  scope VARCHAR(10) NOT NULL DEFAULT 'org',
  scope_id INT NOT NULL DEFAULT 1,
  master_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  demand_forecast BOOLEAN NOT NULL DEFAULT TRUE,
  anomaly_detection BOOLEAN NOT NULL DEFAULT TRUE,
  indent_validation BOOLEAN NOT NULL DEFAULT TRUE,
  vendor_scoring BOOLEAN NOT NULL DEFAULT TRUE,
  nl_query BOOLEAN NOT NULL DEFAULT TRUE,
  daily_narrative BOOLEAN NOT NULL DEFAULT TRUE,
  drug_interaction BOOLEAN NOT NULL DEFAULT TRUE,
  expiry_risk BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by INT,
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(scope, scope_id)
);

CREATE INDEX IF NOT EXISTS idx_inv_ai_settings_scope ON inv_ai_settings(scope, scope_id);

INSERT INTO inv_ai_settings (scope, scope_id, master_enabled)
VALUES ('org', 1, FALSE)
ON CONFLICT (scope, scope_id) DO NOTHING;
