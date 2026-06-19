---
name: Drizzle migration journal drift (lib/db)
description: How migrations are applied here, and known drift between SQL files, the journal, and live DBs
---

# Drizzle migration journal & schema drift

This repo's migrator (`lib/db/src/migrate.ts`) uses drizzle's `migrate()`, which
applies ONLY migrations listed in `lib/db/drizzle/meta/_journal.json` — a SQL
file on disk that is not in the journal is silently skipped. Migrations are
hand-written (Task-tagged comments, all idempotent `IF NOT EXISTS` /
`DO $$ ... EXCEPTION`), and the journal is appended to by hand. Only
`0000_snapshot.json` exists; per-migration snapshots are NOT maintained, so do
not run `drizzle-kit generate` expecting it to manage this.

**To add a migration:** write `NNNN_name.sql` (idempotent) AND append a journal
entry (`idx` = previous + 1, `when` = previous + 1000, `tag` = filename without
.sql). Forgetting the journal entry = the migration never runs.

**Known drift to be careful of:**
- Two files numbered `0014` (`0014_crm_health_recompute_run_accounts.sql`,
  `0014_user_notification_prefs_more_optouts.sql`) are NOT in the journal — they
  never run on fresh installs even though their effects exist on long-running DBs.
- The baseline `0000_jazzy_prism.sql` is older than the Drizzle schema TS files:
  e.g. `patients.org_id` and `opd_visits.branch_id` are declared in schema but
  were never in 0000. Many `patients`/`opd_visits` columns existed ONLY on
  long-running DBs (added out-of-band) and were reached via raw
  `db.execute(sql\`...\`)` in `artifacts/api-server/src/routes/opd-patients.ts`
  and `opd-visits.ts` — not via the typed builder.

**Why this matters:** "the schema TS or the migrations say column X exists" is
NOT the same as "fresh installs have X". When syncing schema to a live DB here,
the source of truth for actual columns is the raw-SQL INSERT/SELECT/UPDATE in the
route handlers, not the baseline migration.
