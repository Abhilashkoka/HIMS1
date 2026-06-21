// Task #1166: the patient_bills.cancellation_category column + historical
// backfill this function used to run at boot now lives in a versioned Drizzle
// migration (lib/db/drizzle/0033_patient_bills_cancellation_fields.sql), which
// replicates `categoriseCancellationReason` as SQL. The live emit path still
// derives the category in application code. Kept as a no-op so the boot
// orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function backfillBillCancellationCategories(): Promise<void> {
  return NOOP;
}
