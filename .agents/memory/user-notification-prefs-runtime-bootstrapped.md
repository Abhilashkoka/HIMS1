---
name: user_notification_prefs is runtime-bootstrapped, not migration-only
description: Adding a column to user_notification_prefs needs BOTH a migration and the runtime ensure ALTER, or dev/bootstrap DBs 500.
---

# Adding a column to `user_notification_prefs`

The `user_notification_prefs` table is created/altered lazily at runtime by
`ensureNotificationPrefsTable` (api-server `services/crm/followupDigestService.ts`)
and `ensureHealthDropPrefsColumns` (`healthDropDigestService.ts`), and ALSO by
migration `0014_user_notification_prefs_more_optouts.sql` (which `CREATE TABLE IF
NOT EXISTS` + idempotent ALTERs for migrate-pipeline DBs).

**Rule:** a new column must be added in BOTH places:
1. A versioned migration (`lib/db/drizzle/00NN_*.sql` + `meta/_journal.json`) for
   DBs provisioned by `migrate`.
2. An `ADD COLUMN IF NOT EXISTS` in the runtime ensure (`ensureNotificationPrefsTable`),
   for DBs whose table was bootstrapped at runtime.

**Why:** dev DBs have the migrate pipeline blocked at 0012 (see
`dev-db-migrate-blocked.md`), so the table only ever exists via the runtime
ensure — a migration-only column is absent there and the GET/PATCH
`/auth/me/notification-prefs` queries 500. Both `followupDigestService.ts` and
`healthDropDigestService.ts` are already on the `check-runtime-ddl` allowlist, so
extending their existing ALTERs does NOT grow the allowlist and passes `ddl-guard`.

**How to apply:** when adding any per-user notification/UI pref column, write the
migration, mirror it as a runtime `ADD COLUMN IF NOT EXISTS` in the ensure fn,
update the Drizzle schema in `lib/db/src/schema/auth.ts`, and run `ddl-guard`.
