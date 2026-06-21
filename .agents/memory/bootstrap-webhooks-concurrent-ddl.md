---
name: bootstrapWebhooks concurrent DDL race
description: Why brand-new tables added to bootstrapWebhooks must tolerate a first-deploy CREATE TABLE race.
---

`bootstrapWebhooks()` (artifacts/api-server/src/services/public-api/webhooks.ts)
runs concurrently from two startup paths: the main bootstrap and the
signed_at_ts backfill (webhook-signed-at-backfill.ts).

Postgres `CREATE TABLE IF NOT EXISTS` is NOT atomic against another
transaction creating the same relation/type. On the very first deploy of a
brand-new table, both racers run simultaneously and the loser aborts with a
`pg_type` unique violation (SQLSTATE 23505) or "relation already exists"
(42P07). Existing tables never hit this because IF NOT EXISTS short-circuits
before any type creation once the table is present.

**Rule:** any NEW table added inside bootstrapWebhooks must isolate its
`CREATE TABLE` in its own `db.execute` wrapped in try/catch that swallows
only codes 23505 and 42P07 (check both `e.cause.code` and `e.code` — drizzle
wraps the pg error), then run its `CREATE INDEX IF NOT EXISTS` statements
separately afterwards.

**Why:** without this, the first production boot logs a scary DrizzleQueryError
even though the table/indexes end up correctly created by the winning racer.
