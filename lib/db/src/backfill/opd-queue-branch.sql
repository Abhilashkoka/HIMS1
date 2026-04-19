-- Backfill opd_queue.branch_id for historical rows (task #49).
--
-- Strategy (in order):
--   1. Use branch_id from the linked opd_visits row (matched via case_id),
--      when one exists.
--   2. Fallback to the smallest auth_branches.id (default branch / HQ).
--
-- Run this once before enforcing NOT NULL on opd_queue.branch_id.

UPDATE opd_queue q
SET branch_id = v.branch_id
FROM opd_visits v
WHERE q.branch_id IS NULL
  AND q.case_id IS NOT NULL
  AND v.case_id = q.case_id
  AND v.branch_id IS NOT NULL;

UPDATE opd_queue
SET branch_id = (SELECT MIN(id) FROM auth_branches)
WHERE branch_id IS NULL;
