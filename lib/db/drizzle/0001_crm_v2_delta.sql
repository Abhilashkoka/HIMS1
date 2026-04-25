-- CRM v2.0 schema delta (idempotent)
-- Adds 3 missing tables (lead_sources, notifications, ai_logs)
-- and AI columns required by the v2.0 spec on accounts / leads / deals.
-- Safe to re-run: every statement is guarded.

-- ── Group M / U: new tables ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS crm_lead_sources (
  id              SERIAL PRIMARY KEY,
  org_id          INTEGER NOT NULL REFERENCES auth_organizations(id),
  source_key      VARCHAR(50) NOT NULL,
  source_name     VARCHAR(100) NOT NULL,
  source_category VARCHAR(30),
  is_active       BOOLEAN DEFAULT true,
  display_order   INTEGER DEFAULT 99,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_lead_sources_org_key
  ON crm_lead_sources(org_id, source_key);

CREATE TABLE IF NOT EXISTS crm_notifications (
  id                SERIAL PRIMARY KEY,
  org_id            INTEGER NOT NULL REFERENCES auth_organizations(id),
  branch_id         INTEGER REFERENCES auth_branches(id),
  user_id           INTEGER NOT NULL REFERENCES auth_users(id),
  notification_type VARCHAR(50),
  title             VARCHAR(300),
  message           TEXT,
  entity_type       VARCHAR(30),
  entity_id         INTEGER,
  priority          VARCHAR(20) DEFAULT 'normal',
  is_read           BOOLEAN DEFAULT false,
  read_at           TIMESTAMPTZ,
  action_url        VARCHAR(300),
  ai_generated      BOOLEAN DEFAULT false,
  created_at        TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_crm_notifications_user
  ON crm_notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_crm_notifications_org
  ON crm_notifications(org_id, created_at);

CREATE TABLE IF NOT EXISTS crm_ai_logs (
  id               BIGSERIAL PRIMARY KEY,
  org_id           INTEGER NOT NULL REFERENCES auth_organizations(id),
  user_id          INTEGER REFERENCES auth_users(id),
  function_name    VARCHAR(100),
  entity_type      VARCHAR(30),
  entity_id        INTEGER,
  prompt_tokens    INTEGER,
  response_tokens  INTEGER,
  latency_ms       INTEGER,
  model_used       VARCHAR(100),
  success          BOOLEAN,
  error_message    TEXT,
  response_preview TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_crm_ai_logs_org
  ON crm_ai_logs(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_crm_ai_logs_function
  ON crm_ai_logs(function_name, success);

-- ── crm_accounts AI top-up ─────────────────────────────────────
ALTER TABLE crm_accounts
  ADD COLUMN IF NOT EXISTS ai_health_grade      VARCHAR(5),
  ADD COLUMN IF NOT EXISTS ai_suggested_modules JSONB DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS ai_duplicate_checked BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS ai_enriched_at       TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ai_insights          TEXT;

-- ── crm_leads AI top-up + ai_next_action width bump ────────────
ALTER TABLE crm_leads
  ADD COLUMN IF NOT EXISTS ai_score_grade          VARCHAR(5),
  ADD COLUMN IF NOT EXISTS ai_predicted_value      NUMERIC(15,2),
  ADD COLUMN IF NOT EXISTS ai_qualification_reason TEXT,
  ADD COLUMN IF NOT EXISTS ai_scored_at            TIMESTAMPTZ;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'crm_leads'
      AND column_name = 'ai_next_action'
      AND character_maximum_length = 200
  ) THEN
    ALTER TABLE crm_leads ALTER COLUMN ai_next_action TYPE VARCHAR(300);
  END IF;
END$$;

-- ── crm_deals AI top-up ────────────────────────────────────────
ALTER TABLE crm_deals
  ADD COLUMN IF NOT EXISTS ai_next_step_date       DATE,
  ADD COLUMN IF NOT EXISTS ai_competitive_intel    TEXT,
  ADD COLUMN IF NOT EXISTS ai_predicted_close_date DATE,
  ADD COLUMN IF NOT EXISTS ai_analysed_at          TIMESTAMPTZ;
