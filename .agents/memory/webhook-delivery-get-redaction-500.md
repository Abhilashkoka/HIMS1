---
name: Webhook delivery GET 500s in dev (missing redaction column)
description: GET /public-api/webhooks/deliveries/:id 500s in the dev DB because org_settings is missing the per-org redaction-keys column; test via service functions, not the HTTP route.
---

# Webhook delivery detail route 500s in dev

`GET /api/public-api/webhooks/deliveries/:id` applies per-org payload
redaction, which reads a per-org redaction-keys column on `org_settings`
(added by migration `0015`, declared on `orgSettingsTable` in
`lib/db/src/schema/auth.ts`). The dev DB is missing that column (the
migrate pipeline is blocked at an earlier migration — see the dev-DB
migrate memory), so the route throws `Failed query: select ... from
"org_settings"` and returns 500.

**Why:** this breaks any webhook integration test that asserts through
the HTTP delivery-detail route (e.g. the existing #237 too-large test
fails on `expected 500 to be 200`), even though the underlying
`flushPending` / `getDelivery` logic is correct.

**How to apply:** when writing webhook delivery tests in this dev
environment, drive `flushPending` / `getDelivery` /
`getDeliveryBodyRetentionStats` as service-function calls plus direct
`db.execute` row queries, NOT through supertest against
`/public-api/webhooks/deliveries/:id`. `bootstrapWebhooks()` self-heals
the `webhook_deliveries` columns it needs, but it does NOT touch
`org_settings`, so the redaction path stays broken until the column is
applied directly. CI (fresh Postgres with all migrations) is unaffected.
