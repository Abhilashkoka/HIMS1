-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `bootstrapNarcoticTables` from
-- `artifacts/api-server/src/services/narcotic-bootstrap.ts`, which ran on
-- every API boot and logged "[Narcotic Bootstrap] … ensured.". Mirrors the
-- Drizzle definitions in `lib/db/src/schema/inventory.ts`. Idempotent.

CREATE TABLE IF NOT EXISTS narcotic_register (
  id                  SERIAL PRIMARY KEY,
  item_id             INTEGER NOT NULL REFERENCES inv_items(id),
  branch_id           INTEGER REFERENCES auth_branches(id),
  batch_no            VARCHAR(50),
  transaction_type    VARCHAR(20) NOT NULL,
  transaction_date    DATE NOT NULL,
  quantity            NUMERIC(12,2) NOT NULL,
  balance_after       NUMERIC(12,2) NOT NULL,
  patient_name        VARCHAR(200),
  patient_age         INTEGER,
  patient_id          VARCHAR(50),
  patient_ref_id      INTEGER REFERENCES patients(id),
  prescription_number VARCHAR(100),
  doctor_name         VARCHAR(200),
  doctor_reg_number   VARCHAR(100),
  witness_name        VARCHAR(200),
  witness_designation VARCHAR(100),
  entered_by          VARCHAR(150),
  is_locked           BOOLEAN NOT NULL DEFAULT true,
  is_correction       BOOLEAN NOT NULL DEFAULT false,
  correction_ref_id   INTEGER,
  correction_reason   TEXT,
  countersigned_by    VARCHAR(150),
  destruction_witness1 VARCHAR(200),
  destruction_witness2 VARCHAR(200),
  destruction_method  VARCHAR(100),
  remarks             TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS narcotic_stock_reconciliation (
  id                   SERIAL PRIMARY KEY,
  item_id              INTEGER NOT NULL REFERENCES inv_items(id),
  branch_id            INTEGER REFERENCES auth_branches(id),
  batch_no             VARCHAR(50),
  reconciliation_date  DATE NOT NULL,
  reconciliation_type  VARCHAR(20) NOT NULL DEFAULT 'daily',
  system_balance       NUMERIC(12,2) NOT NULL,
  physical_count       NUMERIC(12,2) NOT NULL,
  variance             NUMERIC(12,2) NOT NULL,
  witness_name         VARCHAR(200) NOT NULL,
  witness_designation  VARCHAR(100),
  performed_by         VARCHAR(150) NOT NULL,
  remarks              TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS narcotic_variance_alerts (
  id                SERIAL PRIMARY KEY,
  reconciliation_id INTEGER NOT NULL REFERENCES narcotic_stock_reconciliation(id),
  item_id           INTEGER NOT NULL REFERENCES inv_items(id),
  branch_id         INTEGER REFERENCES auth_branches(id),
  variance          NUMERIC(12,2) NOT NULL,
  system_balance    NUMERIC(12,2) NOT NULL,
  physical_count    NUMERIC(12,2) NOT NULL,
  severity          VARCHAR(20) NOT NULL DEFAULT 'warning',
  status            VARCHAR(20) NOT NULL DEFAULT 'open',
  acknowledged_by   VARCHAR(150),
  acknowledged_at   TIMESTAMPTZ,
  resolution        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_narcotic_register_item_id ON narcotic_register(item_id);
CREATE INDEX IF NOT EXISTS idx_narcotic_register_branch_id ON narcotic_register(branch_id);
CREATE INDEX IF NOT EXISTS idx_narcotic_register_batch_no ON narcotic_register(batch_no);
CREATE INDEX IF NOT EXISTS idx_narcotic_register_transaction_date ON narcotic_register(transaction_date);
CREATE INDEX IF NOT EXISTS idx_narcotic_register_transaction_type ON narcotic_register(transaction_type);
CREATE INDEX IF NOT EXISTS idx_narcotic_register_item_branch_batch ON narcotic_register(item_id, branch_id, batch_no, transaction_date, id);
CREATE INDEX IF NOT EXISTS idx_narcotic_register_date ON narcotic_register(transaction_date, id);
CREATE INDEX IF NOT EXISTS idx_narcotic_recon_item_id ON narcotic_stock_reconciliation(item_id);
CREATE INDEX IF NOT EXISTS idx_narcotic_recon_branch_id ON narcotic_stock_reconciliation(branch_id);
CREATE INDEX IF NOT EXISTS idx_narcotic_recon_date ON narcotic_stock_reconciliation(reconciliation_date);
CREATE INDEX IF NOT EXISTS idx_narcotic_alerts_status ON narcotic_variance_alerts(status);
CREATE INDEX IF NOT EXISTS idx_narcotic_alerts_severity ON narcotic_variance_alerts(severity);
CREATE INDEX IF NOT EXISTS idx_narcotic_alerts_recon_id ON narcotic_variance_alerts(reconciliation_id);
