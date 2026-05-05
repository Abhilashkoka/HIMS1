-- Task #1147 — In-app notification read state for therapists.
--
-- Task #1126 already writes a `physio_late_arrival` row to
-- `physio_notifications_log` with `channel='in_app'` whenever a
-- patient is auto-promoted to "late". The data is there, but until
-- now there was no way to record that the assigned therapist has
-- actually seen the alert — every page load would re-surface the
-- same row forever.
--
-- This migration adds a single nullable `read_at` timestamp to
-- `physio_notifications_log` plus a partial index on the unread
-- subset so the per-therapist inbox query stays cheap as the audit
-- log grows. The same column will eventually be reused for any
-- in-app physio notification (HEP alerts, AI SOAP ready, review
-- due, …) since they all flow through the same audit table.

ALTER TABLE physio_notifications_log
      ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;

-- Partial index targeted at the inbox query
--   WHERE channel='in_app' AND recipient_type='physio'
--     AND recipient_id=$user AND read_at IS NULL
-- so the bell badge stays a fast lookup even when the table holds
-- months of dispatch history.
CREATE INDEX IF NOT EXISTS physio_notif_inbox_unread_idx
      ON physio_notifications_log (org_id, recipient_type, recipient_id, channel)
      WHERE read_at IS NULL;
