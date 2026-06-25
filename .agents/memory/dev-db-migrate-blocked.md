---
name: Dev DB migrate pipeline blocked by legacy push-shaped tables
description: Why drizzle migrate full-replay fails against legacy-drifted tables and how to reconcile the dev DB
---

The drizzle migrate runner (`pnpm --filter @workspace/db run migrate`) can fail
mid-pipeline when the dev DB was originally built by an old `drizzle-kit push`.

**Root cause:** the `drizzle.__drizzle_migrations` ledger can hold a single stale
row whose `created_at` is BELOW every journal `when`, so migrate replays ALL
journal entries (0000 first) in one transaction. Migration 0000 does
`CREATE TABLE IF NOT EXISTS` (skips the pre-existing legacy table) then
`ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY` referencing canonical columns the
legacy table lacks → PostgreSQL raises `undefined_column` (42703), which the
migration idempotency wrapper does NOT catch (it only catches
duplicate_object/duplicate_table) → the whole transaction rolls back. So no later
catch-up migration (e.g. 0012) ever runs in the full-replay case.

**Known legacy-drifted tables (old push generation):** `inv_qr_scan_logs`
(`qr_batch_id` vs canonical `vendor_qr_batch_id`, + missing canonical cols),
`bill_non_payables`, `insurance_bill_items`, `package_billing_groups` (all have
extra legacy cols + missing canonical cols like `bill_item_id`/`admission_id`).

**How to reconcile the dev DB (this is the fix that lands migrate cleanly):**
1. Converge the legacy tables to canonical FIRST (before migrate touches 0000).
   Use `pnpm --filter @workspace/scripts run reconcile-dev-db-drift` — an
   idempotent, NON-destructive script (rename + `ADD COLUMN IF NOT EXISTS`,
   backfill NOT-NULL-no-default cols with a placeholder then SET NOT NULL). It is
   a no-op on fresh/healthy DBs. Data-driven canonical column sets mirror
   `lib/db/drizzle/0000_jazzy_prism.sql`.
2. Then run `pnpm --filter @workspace/db run migrate`. 0000 replays cleanly (all
   FK-referenced cols now exist), all missing tables are created, and the ledger
   is fully stamped → subsequent migrate is a clean no-op.

**Verification, not `push`:** literal "push reports no diff" is unattainable here —
the dev DB has ~660 tables but schema TS defines ~213; the ~449 extra are
runtime-bootstrapped tables out of migration scope (see hims-runtime-ddl-ratchet).
Verify instead by: migrate runs clean + idempotent, and a parser diff of the
migration CREATE/ALTER set vs live columns reports 0 missing tables/columns.

**Note:** "vc_consultations" sometimes appears in task writeups as a missing table —
it does not exist; VC uses `vc_appointments`/`vc_sessions` (all 28 `vc_*` present).
