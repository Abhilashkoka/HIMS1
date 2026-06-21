-- Task: Show patients which discharge letters have been emailed and when.
-- Physios can print and email a physiotherapy discharge letter, but there was
-- no audit trail of who received it, so a clinician couldn't tell whether the
-- patient or referring doctor had already been emailed and might double-send.
-- This append-only log records one row per email-letter send (not per recipient)
-- with a structured `recipients` breakdown (role/name/email), the sender, the
-- attachment filename, and success/failure so the discharge screen can render a
-- history strip visible to anyone with view access. Idempotent; safe to re-run.
CREATE TABLE IF NOT EXISTS physio_discharge_letter_sends (
  id                  SERIAL PRIMARY KEY,
  org_id              INTEGER NOT NULL DEFAULT 1,
  branch_id           INTEGER,
  discharge_id        INTEGER NOT NULL,
  episode_id          INTEGER NOT NULL,
  sent_by             INTEGER,
  sent_by_name        VARCHAR(200),
  recipients          JSONB NOT NULL,
  recipient_emails    TEXT[],
  success             BOOLEAN NOT NULL DEFAULT true,
  error_message       TEXT,
  attachment_filename VARCHAR(255),
  sent_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS physio_discharge_sends_discharge_idx ON physio_discharge_letter_sends(discharge_id);
CREATE INDEX IF NOT EXISTS physio_discharge_sends_org_branch_idx ON physio_discharge_letter_sends(org_id, branch_id);
