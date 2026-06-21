---
name: Physio discharge letter email audit trail
description: How discharge-letter email sends are recorded and shown on the discharge screen
---
The `physio_discharge_letter_sends` table records one row per `POST /physio/discharge/:id/email-letter` send attempt (NOT per recipient). `recipients` is a jsonb array of `{ role: 'patient'|'referring_doctor'|'additional', name, email }`; `recipient_emails` is the deduped text[] actually sent to. Failures are recorded too (`success=false`, `error_message`) by wrapping sendMail in try/catch before re-throwing — the audit insert itself is wrapped in its own try/catch so a logging failure never masks the real send outcome.

Read back via `GET /physio/discharge/:id/letter-sends` (view RBAC + branch scope via parent episode). Frontend renders `<LetterSendHistory>` strip on PhysioDischarge.

**Why:** clinicians need to see who was already emailed to avoid double-sending.
**How to apply:** when adding recipient roles, keep the structured `recipients` jsonb in sync with the UI `recipientLabel()` switch.
