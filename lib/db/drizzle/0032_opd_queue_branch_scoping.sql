-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `backfillOpdQueueBranches` from
-- `artifacts/api-server/src/services/opd-queue-branch-backfill.ts`, which ran
-- on every API boot and logged "[OPD Queue Branch Backfill] …".
--
-- NOTE (Task #1166 drift): one-shot hardening (see 0026 note).

ALTER TABLE opd_queue ADD COLUMN IF NOT EXISTS branch_id integer;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opd_queue_branch_id_auth_branches_id_fk') THEN
    ALTER TABLE opd_queue ADD CONSTRAINT opd_queue_branch_id_auth_branches_id_fk
      FOREIGN KEY (branch_id) REFERENCES auth_branches(id);
  END IF;
END $$;

-- 2a. From the linked opd_visits row (guard: opd_visits.branch_id may not exist).
DO $$ BEGIN
  UPDATE opd_queue q SET branch_id = v.branch_id
    FROM opd_visits v
   WHERE q.branch_id IS NULL AND q.case_id IS NOT NULL
     AND v.case_id = q.case_id AND v.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- 2b. From the patient's registration branch (guard).
DO $$ BEGIN
  UPDATE opd_queue q SET branch_id = p.registration_branch_id
    FROM patients p
   WHERE q.branch_id IS NULL AND p.id = q.patient_id
     AND p.registration_branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- 2c. Final fallback: the smallest active branch.
UPDATE opd_queue SET branch_id = (
  SELECT id FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 1
)
WHERE branch_id IS NULL
  AND EXISTS (SELECT 1 FROM auth_branches WHERE is_active = true);

-- 3. Promote to NOT NULL once every row is populated.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM opd_queue WHERE branch_id IS NULL) THEN
    ALTER TABLE opd_queue ALTER COLUMN branch_id SET NOT NULL;
  END IF;
END $$;
