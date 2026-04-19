-- Idempotent migration + backfill for opd_queue.branch_id (task #59).
--
-- This SQL mirrors artifacts/api-server/src/services/opd-queue-branch-backfill.ts
-- and can be applied manually to environments that don't run the API
-- bootstrap (e.g. ad-hoc database snapshots, psql shells, ops scripts).
--
-- Strategy (in order):
--   1. Add `branch_id` column + FK to auth_branches if missing.
--   2. Backfill any null branch_id from:
--        a. opd_visits.branch_id via case_id (when opd_visits has the column)
--        b. patients.registration_branch_id via patient_id
--        c. the smallest active auth_branches.id (default branch / HQ)
--   3. Promote branch_id to NOT NULL once every row is populated.

-- 1. Ensure column exists.
ALTER TABLE opd_queue ADD COLUMN IF NOT EXISTS branch_id integer;

-- Ensure FK exists (pg has no IF NOT EXISTS for FKs).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'opd_queue_branch_id_auth_branches_id_fk'
  ) THEN
    ALTER TABLE opd_queue
      ADD CONSTRAINT opd_queue_branch_id_auth_branches_id_fk
      FOREIGN KEY (branch_id) REFERENCES auth_branches(id);
  END IF;
END $$;

-- 2a. Backfill from opd_visits (only if that table has a branch_id column).
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'opd_visits' AND column_name = 'branch_id'
  ) THEN
    UPDATE opd_queue q
    SET branch_id = v.branch_id
    FROM opd_visits v
    WHERE q.branch_id IS NULL
      AND q.case_id IS NOT NULL
      AND v.case_id = q.case_id
      AND v.branch_id IS NOT NULL;
  END IF;
END $$;

-- 2b. Backfill from the patient's registration branch.
UPDATE opd_queue q
SET branch_id = p.registration_branch_id
FROM patients p
WHERE q.branch_id IS NULL
  AND p.id = q.patient_id
  AND p.registration_branch_id IS NOT NULL;

-- 2c. Final fallback: the smallest active branch.
UPDATE opd_queue
SET branch_id = (
  SELECT id FROM auth_branches
  WHERE is_active = true
  ORDER BY id ASC
  LIMIT 1
)
WHERE branch_id IS NULL
  AND EXISTS (SELECT 1 FROM auth_branches WHERE is_active = true);

-- 3. Promote to NOT NULL once all rows are populated. This will fail loudly
--    (as desired) if any branch_id is still NULL after step 2.
ALTER TABLE opd_queue ALTER COLUMN branch_id SET NOT NULL;
