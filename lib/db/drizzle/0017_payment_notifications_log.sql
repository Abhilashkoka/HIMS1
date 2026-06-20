-- Task: Log payment notifications so admins can see what was sent to patients.
-- The payment reconciler dispatches SMS/WhatsApp/email to patients when a stuck
-- payment resolves, but there was no persistent record of what was sent, when,
-- or whether it succeeded. This append-only log (modelled on vc_notifications_log)
-- records one row per channel attempt so the admin UI can surface delivery status
-- per intent without reading server logs. Idempotent so it is safe to re-run.
CREATE TABLE IF NOT EXISTS payment_notifications_log (
  id            SERIAL PRIMARY KEY,
  org_id        INTEGER NOT NULL DEFAULT 1,
  branch_id     INTEGER,
  intent_id     INTEGER NOT NULL,
  patient_id    INTEGER,
  channel       VARCHAR(15) NOT NULL,
  outcome       VARCHAR(15) NOT NULL,
  status        VARCHAR(15) NOT NULL,
  recipient     VARCHAR(200),
  error_message TEXT,
  sent_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_notifications_log_by_intent ON payment_notifications_log(intent_id);
CREATE INDEX IF NOT EXISTS payment_notifications_log_by_patient ON payment_notifications_log(patient_id);
CREATE INDEX IF NOT EXISTS payment_notifications_log_by_org_branch ON payment_notifications_log(org_id, branch_id);
