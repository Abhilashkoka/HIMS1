-- Task #637 — Speed up the daily follow-up digest for large CRMs.
--
-- `loadDigestPayloads` (artifacts/api-server/src/services/crm/
-- followupDigestService.ts) scans `crm_tasks` twice per run:
--
--   1. A `(assigned_to, org_id) IN (SELECT DISTINCT assigned_to, org_id
--      FROM crm_tasks WHERE status='overdue' ...)` membership sub-select
--      to figure out which (user, org) pairs even need a digest.
--   2. The main pull, which for each of those pairs returns every
--      `status='overdue'` row plus every `status IN ('pending',
--      'in_progress')` row whose `due_date <= now + lookahead`.
--
-- Without supporting indexes both passes degrade to a Seq Scan on
-- `crm_tasks`. On hospitals with hundreds of thousands of follow-up
-- tasks the digest cron will progressively overrun its daily window.
--
-- We add two complementary indexes:
--
--   - `idx_crm_tasks_status_assigned_org` on (status, assigned_to,
--     org_id) — backs the membership sub-select. Leading `status`
--     lets Postgres jump straight to the small `'overdue'` slice and
--     read `(assigned_to, org_id)` from the index, turning the
--     DISTINCT into a Bitmap/Index Scan instead of a Seq Scan + sort
--     on the whole table.
--
--   - `idx_crm_tasks_assigned_org_status_due` on (assigned_to, org_id,
--     status, due_date) — backs the main pull's per-(assignee, org)
--     lookup. For each (assigned_to, org_id) pair that survived the
--     sub-select Postgres can use this index to find both the overdue
--     rows and the `status IN ('pending','in_progress') AND
--     due_date <= $1` upcoming rows, evaluating those predicates
--     directly off the index. The trailing `due_date` also matches
--     the per-user `ORDER BY ... due_date ASC NULLS LAST`. Heap
--     fetches are still needed to return the SELECT columns
--     (task_title, priority, branch_id, etc.), so this is *not* an
--     index-only scan — it's a covering index for the WHERE/ORDER BY,
--     not for the projection.
--
-- Both predicates remain sargable so the planner is free to ignore
-- the indexes on tiny datasets where a Seq Scan is still cheaper.

CREATE INDEX IF NOT EXISTS idx_crm_tasks_status_assigned_org
  ON crm_tasks (status, assigned_to, org_id);

CREATE INDEX IF NOT EXISTS idx_crm_tasks_assigned_org_status_due
  ON crm_tasks (assigned_to, org_id, status, due_date);
