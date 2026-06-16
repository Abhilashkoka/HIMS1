---
name: Dev DB migrate pipeline blocked at 0012
description: Why drizzle migrate fails mid-pipeline in dev and how to land a new column anyway
---

The drizzle migrate runner (`pnpm --filter @workspace/db run migrate`) errors on a
pre-existing migration around index 0012 (inv_qr_scan_logs ADD CONSTRAINT FK to
inv_vendor_qr_batches) and stops, so any later migration (e.g. a new org_settings
column) never runs against the dev DB.

**Why:** the dev DB is out of sync with the recorded drizzle journal — earlier
migrations were applied via db:push, so the runner re-attempts a constraint whose
referenced state doesn't line up. This is environmental, not caused by your new SQL.

**How to apply:** still author the proper versioned migration file + journal entry
for production. To make the dev environment work, apply your specific DDL directly
to the dev DB (idempotent `ADD COLUMN IF NOT EXISTS …`) via the executeSql sandbox,
then verify the column. Don't try to "fix" 0012 as part of an unrelated task.
