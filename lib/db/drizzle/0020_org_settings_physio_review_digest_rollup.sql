-- Task #1155 — opt-in admin roll-up for the daily physio review digest.
-- Adds a single boolean to org_settings; default FALSE so existing orgs
-- do not begin emailing admins until they explicitly opt in. The
-- per-clinician digest itself does not depend on this flag.
ALTER TABLE org_settings
  ADD COLUMN IF NOT EXISTS physio_review_digest_admin_rollup BOOLEAN NOT NULL DEFAULT FALSE;
