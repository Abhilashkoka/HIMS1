---
name: Physio discharge letter email audit trail
description: How discharge-letter email sends are recorded and shown on the discharge screen
---
The `physio_discharge_letter_sends` table records one row per `POST /physio/discharge/:id/email-letter` send attempt (NOT per recipient). `recipients` is a jsonb array of `{ role: 'patient'|'referring_doctor'|'additional', name, email }`; `recipient_emails` is the deduped text[] actually sent to. Failures are recorded too (`success=false`, `error_message`) by wrapping sendMail in try/catch before re-throwing — the audit insert itself is wrapped in its own try/catch so a logging failure never masks the real send outcome.

Read back via `GET /physio/discharge/:id/letter-sends` (view RBAC + branch scope via parent episode). Frontend renders `<LetterSendHistory>` strip on PhysioDischarge.

**Why:** clinicians need to see who was already emailed to avoid double-sending.
**How to apply:** when adding recipient roles, keep the structured `recipients` jsonb in sync with the UI `recipientLabel()` switch.

**Gotcha — opaque 500 hides the real cause:** the email-letter route's outer catch returns a bare `{ code: PHYSIO_DISCHARGE_EMAIL_FAILED }` 500 and only logs via `req.log.error` (suppressed in vitest). `loadLetterContext` does a Drizzle `select *` on `physio_care_episodes`, so ANY missing column there (e.g. `specialty` from migration 0018) 500s the whole route before recordSend. When this route 500s in tests with no visible error, temporarily `console.error(err.message)` in the catch — it's almost always local dev-DB column drift, not test logic. Fix by ALTERing the dev DB to match schema (apply the migration), never by changing app code.
