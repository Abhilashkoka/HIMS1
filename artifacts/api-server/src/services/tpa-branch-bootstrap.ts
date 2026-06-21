// Task #1166: the TPA branch_id columns / indexes / backfill / NOT NULL
// hardening this function used to run at boot now live in a versioned Drizzle
// migration (lib/db/drizzle/0026_tpa_branch_scoping.sql). Kept as a no-op so
// the boot orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function bootstrapTpaBranchColumns(): Promise<void> {
  return NOOP;
}
