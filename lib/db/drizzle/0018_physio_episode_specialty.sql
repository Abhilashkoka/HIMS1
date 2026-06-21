-- Task: Auto-pick the right outcome instruments per patient based on their condition.
-- Adds a clinical `specialty` column to physio_care_episodes so an episode can
-- carry the specialty that drives the outcome-instrument dropdown pre-filter on
-- the Initial Assessment and Outcome Tracker. When null, the frontend derives a
-- specialty from body_region / ICD-10 / diagnosis instead. Idempotent so it is
-- safe to re-run against fresh, db:push'd, or partially-migrated databases.
ALTER TABLE "physio_care_episodes"
  ADD COLUMN IF NOT EXISTS "specialty" varchar(60);
