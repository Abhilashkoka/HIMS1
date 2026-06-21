-- Physio module clinical timezone for "today"-relative date math.
-- The next progress-review placeholder's scheduled_date was computed
-- with CURRENT_DATE (DB session timezone), which drifts by a day for
-- orgs far from UTC. Store the org's IANA zone so the date is computed
-- against the org's local "today". Defaults to 'UTC' so existing orgs
-- keep their prior behaviour. Existing pending rows are intentionally
-- left untouched — only newly scheduled placeholders use the corrected
-- math.
ALTER TABLE "org_settings"
  ADD COLUMN IF NOT EXISTS "physio_review_timezone" varchar(64) NOT NULL DEFAULT 'UTC';
