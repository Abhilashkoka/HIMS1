-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `bootstrapPatientsRegisteredAt` from
-- `artifacts/api-server/src/services/patients-registered-at-bootstrap.ts`,
-- which ran on every API boot and logged "[Patients registered_at Backfill] …".
-- registered_at is the patient's registration moment (distinct from the row's
-- created_at insert time). Backfill copies created_at, then the column is
-- promoted to NOT NULL DEFAULT NOW() once every row is populated.
--
-- NOTE (Task #1166 drift): one-shot hardening (see 0026 note).

ALTER TABLE patients ADD COLUMN IF NOT EXISTS registered_at timestamptz;

UPDATE patients SET registered_at = created_at WHERE registered_at IS NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM patients WHERE registered_at IS NULL) THEN
    ALTER TABLE patients ALTER COLUMN registered_at SET DEFAULT NOW();
    ALTER TABLE patients ALTER COLUMN registered_at SET NOT NULL;
  END IF;
END $$;
