// Task #1166: the narcotic-register / reconciliation / variance-alert tables
// this function used to create at boot now live in a versioned Drizzle
// migration (lib/db/drizzle/0023_narcotic_register_tables.sql). Kept as a
// no-op so the boot orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function bootstrapNarcoticTables(): Promise<void> {
  return NOOP;
}
