-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `bootstrapFinancialEntityIdColumns` from
-- `artifacts/api-server/src/services/entity-id-bootstrap.ts`, which ran on
-- every API boot and logged "[Financial Entity-Id Bootstrap] …". Additive
-- only: nullable entity_id column + index on each financial table, plus a
-- best-effort FK to auth_entities when that table exists. No backfill (the
-- canonical entity for a historical row cannot be reconstructed safely).

ALTER TABLE patient_bills        ADD COLUMN IF NOT EXISTS entity_id INTEGER;
ALTER TABLE payment_receipts     ADD COLUMN IF NOT EXISTS entity_id INTEGER;
ALTER TABLE concession_requests  ADD COLUMN IF NOT EXISTS entity_id INTEGER;
ALTER TABLE refund_requests      ADD COLUMN IF NOT EXISTS entity_id INTEGER;

CREATE INDEX IF NOT EXISTS patient_bills_entity_id_idx       ON patient_bills(entity_id);
CREATE INDEX IF NOT EXISTS payment_receipts_entity_id_idx    ON payment_receipts(entity_id);
CREATE INDEX IF NOT EXISTS concession_requests_entity_id_idx ON concession_requests(entity_id);
CREATE INDEX IF NOT EXISTS refund_requests_entity_id_idx     ON refund_requests(entity_id);

-- Attach FK to auth_entities when it exists and the constraint is absent.
-- Non-fatal: a stale/NULL row violating the FK leaves the column usable for
-- new writes.
DO $$
DECLARE t TEXT;
BEGIN
  IF to_regclass('auth_entities') IS NULL THEN RETURN; END IF;
  FOREACH t IN ARRAY ARRAY['patient_bills','payment_receipts','concession_requests','refund_requests'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = t || '_entity_id_fkey' AND contype = 'f'
    ) THEN
      BEGIN
        EXECUTE format(
          'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (entity_id) REFERENCES auth_entities(id)',
          t, t || '_entity_id_fkey');
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;
  END LOOP;
END $$;
