---
name: Seeding a patients row in api-server integration tests
description: durable gotcha when raw-SQL seeding a patient for payment/notification tests
---

A raw-SQL `INSERT INTO patients` in an api-server integration test fails closed
with cascading 23502 NOT-NULL errors unless every required column is supplied —
the schema enforces several mandatory fields with no DB default.

**Why:** discovered writing the payment-notification-log integration test; the
DB rejected the insert one missing column at a time, costing several reruns.

**How to apply:** before seeding a patient, query
`information_schema.columns WHERE table_name='patients' AND is_nullable='NO' AND column_default IS NULL`
and provide all of them up front rather than discovering them iteratively. The
notification path also reads consent flags
(`sms_consent`/`whatsapp_consent`/`email_consent`), so set those to match the
channels under test.
