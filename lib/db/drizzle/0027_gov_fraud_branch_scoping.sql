-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `bootstrapGovFraudBranchColumns` from
-- `artifacts/api-server/src/services/gov-fraud-branch-bootstrap.ts`, which ran
-- on every API boot and logged "[GovFraud Branch Bootstrap] …". Creates the
-- fraud_alerts / bill_amendments tables, tags the government-scheme + fraud /
-- audit / amendment tables with branch_id, best-effort backfills, and
-- conditionally promotes NOT NULL.
--
-- NOTE (Task #1166 drift): one-shot hardening (see 0026 note). audit_trail_tpa
-- is append-only (immutability trigger) and is intentionally never hardened.

CREATE TABLE IF NOT EXISTS fraud_alerts (
  id SERIAL PRIMARY KEY,
  alert_number VARCHAR(30) NOT NULL UNIQUE,
  alert_type VARCHAR(40) NOT NULL,
  severity VARCHAR(20) NOT NULL DEFAULT 'medium',
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  source VARCHAR(20) NOT NULL DEFAULT 'automated',
  bill_id INTEGER, preauth_id INTEGER, admission_id INTEGER, patient_id INTEGER,
  description TEXT NOT NULL,
  detected_values JSONB, rule_details TEXT,
  assigned_to INTEGER, assigned_at TIMESTAMPTZ,
  investigation_notes TEXT,
  resolution VARCHAR(30), resolution_notes TEXT,
  resolved_by INTEGER, resolved_at TIMESTAMPTZ,
  is_anonymous BOOLEAN NOT NULL DEFAULT FALSE,
  reported_by INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bill_amendments (
  id SERIAL PRIMARY KEY,
  bill_id INTEGER NOT NULL,
  amendment_number VARCHAR(30) NOT NULL UNIQUE,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  reason TEXT NOT NULL,
  field_changes JSONB,
  requested_by INTEGER,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by INTEGER, approved_at TIMESTAMPTZ,
  rejected_by INTEGER, rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Tag each scheme/fraud/audit/amendment table with branch_id (only if the
-- table exists in this deployment).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'pmjay_transactions','cghs_transactions','echs_transactions',
    'state_scheme_transactions','fraud_alerts','audit_trail_tpa','bill_amendments'
  ] LOOP
    IF to_regclass(t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)', t);
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I(branch_id)', t || '_branch_id_idx', t);
    END IF;
  END LOOP;
END $$;

-- Scheme transactions: from admission, then patient registration branch.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['pmjay_transactions','cghs_transactions','echs_transactions','state_scheme_transactions'] LOOP
    IF to_regclass(t) IS NULL THEN CONTINUE; END IF;
    BEGIN
      EXECUTE format(
        'UPDATE %I x SET branch_id = ia.branch_id FROM ipd_admissions ia
           WHERE x.branch_id IS NULL AND x.admission_id = ia.id AND ia.branch_id IS NOT NULL', t);
    EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
    END;
    BEGIN
      EXECUTE format(
        'UPDATE %I x SET branch_id = p.registration_branch_id FROM patients p
           WHERE x.branch_id IS NULL AND x.patient_id = p.id AND p.registration_branch_id IS NOT NULL', t);
    EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
    END;
  END LOOP;
END $$;

-- fraud_alerts: bill -> admission -> patient.
DO $$ BEGIN
  UPDATE fraud_alerts fa SET branch_id = ib.branch_id FROM insurance_bills ib
   WHERE fa.branch_id IS NULL AND fa.bill_id = ib.id AND ib.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;
DO $$ BEGIN
  UPDATE fraud_alerts fa SET branch_id = ia.branch_id FROM ipd_admissions ia
   WHERE fa.branch_id IS NULL AND fa.admission_id = ia.id AND ia.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;
DO $$ BEGIN
  UPDATE fraud_alerts fa SET branch_id = p.registration_branch_id FROM patients p
   WHERE fa.branch_id IS NULL AND fa.patient_id = p.id AND p.registration_branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- audit_trail_tpa: drop the append-only trigger for the backfill, then restore.
DROP TRIGGER IF EXISTS audit_trail_immutable ON audit_trail_tpa;
DO $$ BEGIN
  UPDATE audit_trail_tpa at SET branch_id = ib.branch_id FROM insurance_bills ib
   WHERE at.branch_id IS NULL AND at.bill_id = ib.id AND ib.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;
DO $$ BEGIN
  UPDATE audit_trail_tpa at SET branch_id = pr.branch_id FROM preauth_requests pr
   WHERE at.branch_id IS NULL AND at.preauth_id = pr.id AND pr.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;
DO $$ BEGIN
  UPDATE audit_trail_tpa at SET branch_id = ia.branch_id FROM ipd_admissions ia
   WHERE at.branch_id IS NULL AND at.admission_id = ia.id AND ia.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;
DO $$ BEGIN
  UPDATE audit_trail_tpa at SET branch_id = p.registration_branch_id FROM patients p
   WHERE at.branch_id IS NULL AND at.patient_id = p.id AND p.registration_branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- bill_amendments: from bill.
DO $$ BEGIN
  UPDATE bill_amendments ba SET branch_id = ib.branch_id FROM insurance_bills ib
   WHERE ba.branch_id IS NULL AND ba.bill_id = ib.id AND ib.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- Single-branch fallback for all tagged tables.
DO $$
DECLARE only_branch INTEGER; t TEXT;
BEGIN
  IF (SELECT COUNT(*) FROM auth_branches WHERE is_active = true) = 1 THEN
    SELECT id INTO only_branch FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 1;
    FOREACH t IN ARRAY ARRAY[
      'pmjay_transactions','cghs_transactions','echs_transactions',
      'state_scheme_transactions','fraud_alerts','audit_trail_tpa','bill_amendments'
    ] LOOP
      IF to_regclass(t) IS NULL THEN CONTINUE; END IF;
      BEGIN
        EXECUTE format('UPDATE %I SET branch_id = %L WHERE branch_id IS NULL', t, only_branch);
      EXCEPTION WHEN undefined_column THEN NULL;
      END;
    END LOOP;
  END IF;
END $$;

-- Restore the audit_trail_tpa immutability trigger.
CREATE OR REPLACE FUNCTION prevent_audit_trail_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_trail_tpa is append-only. UPDATE and DELETE operations are prohibited.';
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DO $$ BEGIN
  IF to_regclass('audit_trail_tpa') IS NOT NULL THEN
    CREATE TRIGGER audit_trail_immutable
      BEFORE UPDATE OR DELETE ON audit_trail_tpa
      FOR EACH ROW EXECUTE FUNCTION prevent_audit_trail_mutation();
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Promote to NOT NULL where every row is tagged (audit_trail_tpa excluded).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'pmjay_transactions','cghs_transactions','echs_transactions',
    'state_scheme_transactions','fraud_alerts','bill_amendments'
  ] LOOP
    IF to_regclass(t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('SELECT 1 FROM %I WHERE branch_id IS NULL LIMIT 1', t);
    IF NOT FOUND THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN branch_id SET NOT NULL', t);
    END IF;
  END LOOP;
END $$;
