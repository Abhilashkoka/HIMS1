-- Task #1315 — Remember the comparison-window choice across devices.
--
-- Adds a per-user column to user_notification_prefs that stores each admin's
-- "vs yesterday / vs 7-day avg" comparison-window choice for the Last-24h
-- purger activity card on the Webhooks admin page. Previously this lived only
-- in localStorage, so an admin moving between machines (laptop + on-call
-- workstation) saw it reset. Storing it server-side under the signed-in user
-- makes the choice follow them everywhere.
--
-- NULL means "never chosen" — the read endpoint falls back to the default
-- ("prev24h"). Only "prev24h" / "avg7d" are written by the API.

ALTER TABLE user_notification_prefs
  ADD COLUMN IF NOT EXISTS purger_activity_baseline varchar(16);
