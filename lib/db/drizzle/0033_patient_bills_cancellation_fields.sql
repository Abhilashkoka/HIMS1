-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `backfillBillCancellationCategories`
-- (`cancellation-category-backfill.ts`) and `backfillBillCancelledAt`
-- (`bill-cancelled-at-backfill.ts`), which ran on every API boot and logged
-- "[Bill Cancellation Category Backfill] …" / "[Bill cancelled_at Backfill] …".
--
-- The cancellation_category backfill replicates the JS helper
-- `categoriseCancellationReason` (services/public-api/domain-events.ts) as a
-- SQL CASE so historical rows get the same controlled vocabulary. Going
-- forward the live emit path still derives categories in application code.

ALTER TABLE patient_bills ADD COLUMN IF NOT EXISTS cancellation_category varchar(30);
ALTER TABLE patient_bills ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

-- Backfill cancellation_category for historical cancelled rows.
UPDATE patient_bills
SET cancellation_category = CASE
  WHEN NULLIF(TRIM(LOWER(cancellation_reason)), '') IS NULL THEN 'other'
  WHEN LOWER(cancellation_reason) ~ '\ydup(licate|e)?\y' THEN 'duplicate'
  WHEN POSITION('appointment cancel' IN LOWER(cancellation_reason)) > 0 THEN 'appointment_cancelled'
  WHEN POSITION('patient request' IN LOWER(cancellation_reason)) > 0
    OR POSITION('patient asked' IN LOWER(cancellation_reason)) > 0
    OR POSITION('at patient' IN LOWER(cancellation_reason)) > 0 THEN 'patient_request'
  ELSE 'other'
END
WHERE is_cancelled = true AND cancellation_category IS NULL;

-- Backfill cancelled_at for historical cancelled rows.
UPDATE patient_bills
SET cancelled_at = COALESCE(last_updated_at, bill_date, NOW())
WHERE is_cancelled = true AND cancelled_at IS NULL;
