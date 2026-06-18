---
name: payment_receipts.bill_id dev-DB drift
description: Long-lived dev DB may have payment_receipts.bill_id NOT NULL, which 500s any bill-less (advance/deposit) receipt path.
---

# payment_receipts.bill_id NOT NULL drift

The canonical Drizzle schema (`lib/db/src/schema/billing-engine.ts`) and the
generated migration (`lib/db/drizzle/0000_*.sql`) declare `payment_receipts.bill_id`
as **nullable**. Routes that create bill-less receipts — notably IPD advance
deposits / top-ups / bed-blocking pay (`createAdvanceReceipt` inserts `billId: null`)
— depend on that nullability.

A long-lived/local dev DB created by an older bootstrap can drift to `bill_id NOT NULL`.
Symptom: `POST /ipd/deposits`, `/ipd/deposits/topup`, `/ipd/bed-blocking/:id/pay`
return 500 with `Failed query: insert into "payment_receipts" ...` and the PG cause
`null value in column "bill_id" ... violates not-null constraint`.

**Why:** CI/fresh DBs build from the migration (nullable) so they pass; only the
drifted dev DB rejects bill-less receipts. The error surfaced only via the raw PG
`DETAIL` (drizzle's wrapped message just says "Failed query").

**How to apply:** If an advance-deposit / bill-less-receipt route 500s in dev,
check `information_schema.columns` for `payment_receipts.bill_id` nullability and
realign the dev DB to canonical with
`ALTER TABLE payment_receipts ALTER COLUMN bill_id DROP NOT NULL;`.
This is a dev-env correction, not a code change — the source schema is already correct.
