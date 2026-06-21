-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `backfillWardBranches` from
-- `artifacts/api-server/src/services/ipd-branch-backfill.ts`, which ran on
-- every API boot and logged "[IPD Branch Backfill] …".
--
-- NOTE (Task #1166 drift): one-shot hardening (see 0026 note).

ALTER TABLE wards ADD COLUMN IF NOT EXISTS branch_id integer;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wards_branch_id_auth_branches_id_fk') THEN
    ALTER TABLE wards ADD CONSTRAINT wards_branch_id_auth_branches_id_fk
      FOREIGN KEY (branch_id) REFERENCES auth_branches(id);
  END IF;
END $$;

UPDATE wards SET branch_id = (
  SELECT id FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 1
)
WHERE branch_id IS NULL
  AND EXISTS (SELECT 1 FROM auth_branches WHERE is_active = true);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM wards WHERE branch_id IS NULL) THEN
    ALTER TABLE wards ALTER COLUMN branch_id SET NOT NULL;
  END IF;
END $$;
