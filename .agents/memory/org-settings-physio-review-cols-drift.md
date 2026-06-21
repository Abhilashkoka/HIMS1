---
name: org_settings physio_review_* dev-DB drift
description: Long-lived dev DB may lack org_settings.physio_review_timezone / physio_review_digest_admin_rollup, 500ing getPhysioSettings.
---

`getPhysioSettings` (services/physio/settings.ts) selects `physio_review_timezone` and `physio_review_digest_admin_rollup` from `org_settings`. These columns exist in the schema TS but are NOT on older dev DBs (migration journal lags schema — see migration-journal-drift). Any physio test/route that calls `getPhysioSettings` 500s with `column "physio_review_timezone" does not exist` (42703) until applied.

**Why:** migrator only runs journal-listed SQL; these columns were added to schema TS without a journal entry the dev DB has applied.

**How to apply (dev DB only):**
```
ALTER TABLE org_settings ADD COLUMN IF NOT EXISTS physio_review_timezone text;
ALTER TABLE org_settings ADD COLUMN IF NOT EXISTS physio_review_digest_admin_rollup boolean DEFAULT false;
```
Same class as payment-receipts-billid-drift — fix the dev DB directly, the schema TS is canonical.
