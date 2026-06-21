// Task #1166: the financial entity_id columns / indexes / FK attachment this
// function used to run at boot now live in a versioned Drizzle migration
// (lib/db/drizzle/0029_financial_entity_id_columns.sql). Kept as a no-op so the
// boot orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function bootstrapFinancialEntityIdColumns(): Promise<void> {
  return NOOP;
}
