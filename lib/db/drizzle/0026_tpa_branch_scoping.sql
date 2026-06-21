-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `bootstrapTpaBranchColumns` from
-- `artifacts/api-server/src/services/tpa-branch-bootstrap.ts`, which ran on
-- every API boot and logged "[TPA Branch Bootstrap] …". DDL + best-effort
-- backfill + conditional NOT NULL promotion.
--
-- NOTE (Task #1166 drift): the original bootstrap re-ran every boot, so an
-- operator could backfill leftover NULLs and restart to finish the NOT NULL
-- promotion. As a one-shot migration this hardening runs once; rows that are
-- still NULL keep the column nullable and must be hardened manually later.

ALTER TABLE preauth_requests   ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id);
ALTER TABLE insurance_bills    ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id);
ALTER TABLE bill_non_payables  ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id);
ALTER TABLE bill_non_payables  ADD COLUMN IF NOT EXISTS reason_category VARCHAR(30) NOT NULL DEFAULT 'exclusion';
ALTER TABLE tpa_master         ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id);
ALTER TABLE credit_accounts    ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id);
ALTER TABLE corporate_accounts ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id);

CREATE INDEX IF NOT EXISTS preauth_requests_branch_id_idx   ON preauth_requests(branch_id);
CREATE INDEX IF NOT EXISTS insurance_bills_branch_id_idx    ON insurance_bills(branch_id);
CREATE INDEX IF NOT EXISTS bill_non_payables_branch_id_idx  ON bill_non_payables(branch_id);
CREATE INDEX IF NOT EXISTS tpa_master_branch_id_idx         ON tpa_master(branch_id);
CREATE INDEX IF NOT EXISTS credit_accounts_branch_id_idx    ON credit_accounts(branch_id);
CREATE INDEX IF NOT EXISTS corporate_accounts_branch_id_idx ON corporate_accounts(branch_id);

-- Backfill from IPD admissions (guard: ipd_admissions.branch_id may not exist).
DO $$ BEGIN
  UPDATE preauth_requests t SET branch_id = ia.branch_id
    FROM ipd_admissions ia
   WHERE t.branch_id IS NULL AND t.admission_id = ia.id AND ia.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

DO $$ BEGIN
  UPDATE insurance_bills t SET branch_id = ia.branch_id
    FROM ipd_admissions ia
   WHERE t.branch_id IS NULL AND t.admission_id = ia.id AND ia.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- Backfill bill_non_payables from its parent insurance_bills.
UPDATE bill_non_payables bnp SET branch_id = ib.branch_id
  FROM insurance_bills ib
 WHERE bnp.branch_id IS NULL AND bnp.bill_id = ib.id AND ib.branch_id IS NOT NULL;

-- Best-effort backfill from claim_submissions (guard: column/table may not exist).
DO $$ BEGIN
  UPDATE insurance_bills ib SET branch_id = cs.branch_id
    FROM claim_submissions cs
   WHERE ib.branch_id IS NULL AND cs.admission_id = ib.admission_id AND cs.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

DO $$ BEGIN
  UPDATE preauth_requests pr SET branch_id = cs.branch_id
    FROM claim_submissions cs
   WHERE pr.branch_id IS NULL AND cs.admission_id = pr.admission_id AND cs.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- Fallback backfill from patients.registration_branch_id (guard).
DO $$ BEGIN
  UPDATE preauth_requests pr SET branch_id = p.registration_branch_id
    FROM patients p
   WHERE pr.branch_id IS NULL AND pr.patient_id = p.id AND p.registration_branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

DO $$ BEGIN
  UPDATE insurance_bills ib SET branch_id = p.registration_branch_id
    FROM patients p
   WHERE ib.branch_id IS NULL AND ib.patient_id = p.id AND p.registration_branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- Re-propagate to bill_non_payables now that insurance_bills is more complete.
UPDATE bill_non_payables bnp SET branch_id = ib.branch_id
  FROM insurance_bills ib
 WHERE bnp.branch_id IS NULL AND bnp.bill_id = ib.id AND ib.branch_id IS NOT NULL;

-- Single-branch fallback: if exactly one active branch exists, any remaining
-- NULLs unambiguously belong to it.
DO $$
DECLARE only_branch INTEGER;
BEGIN
  IF (SELECT COUNT(*) FROM auth_branches WHERE is_active = true) = 1 THEN
    SELECT id INTO only_branch FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 1;
    UPDATE preauth_requests  SET branch_id = only_branch WHERE branch_id IS NULL;
    UPDATE insurance_bills   SET branch_id = only_branch WHERE branch_id IS NULL;
    UPDATE bill_non_payables SET branch_id = only_branch WHERE branch_id IS NULL;
  END IF;
END $$;

-- Promote to NOT NULL where every row is tagged.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM preauth_requests WHERE branch_id IS NULL) THEN
    ALTER TABLE preauth_requests ALTER COLUMN branch_id SET NOT NULL;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM insurance_bills WHERE branch_id IS NULL) THEN
    ALTER TABLE insurance_bills ALTER COLUMN branch_id SET NOT NULL;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM bill_non_payables WHERE branch_id IS NULL) THEN
    ALTER TABLE bill_non_payables ALTER COLUMN branch_id SET NOT NULL;
  END IF;
END $$;
