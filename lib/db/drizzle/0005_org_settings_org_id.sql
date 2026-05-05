-- Task #1127 — Make org_settings consistent so updates work everywhere.
--
-- Background: the original `org_settings` table was a single-row config
-- and only carried an `id` (serial PK). Over time, multi-tenant addons
-- (physio, mch) grew helpers that read/write per-org rows keyed on a
-- separate `org_id` column and use `INSERT … ON CONFLICT (org_id)` to
-- upsert. In environments that never ran the per-test ALTER patch,
-- those helpers crashed with "column org_id does not exist" or "no
-- unique constraint matching ON CONFLICT specification".
--
-- This migration normalises the schema so every settings updater works
-- without test-time DDL:
--   1. Adds the `org_id` column (nullable initially so the backfill
--      can run on existing rows).
--   2. Backfills `org_id = id` for any pre-existing rows. Historically
--      the per-org row's PK has matched its org id (id=1 for the
--      single-tenant default org, id=<orgId> for VC's per-org seeds),
--      so this preserves observable behaviour for callers that still
--      key on `id`.
--   3. Sets `org_id NOT NULL`.
--   4. Adds a non-partial UNIQUE index on `org_id` so
--      `INSERT … ON CONFLICT (org_id)` resolves cleanly. Non-partial
--      matters: a partial / `WHERE org_id IS NOT NULL` index is not a
--      valid arbiter for ON CONFLICT.
--
-- Every statement is idempotent so the migration is safe to re-run on
-- environments that already had a hand-applied patch.

ALTER TABLE org_settings
  ADD COLUMN IF NOT EXISTS org_id INTEGER;

UPDATE org_settings
   SET org_id = id
 WHERE org_id IS NULL;

ALTER TABLE org_settings
  ALTER COLUMN org_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS org_settings_org_id_uq
  ON org_settings(org_id);
