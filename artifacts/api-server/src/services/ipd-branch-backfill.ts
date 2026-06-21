// Task #1166: the wards.branch_id column / FK / backfill / NOT NULL hardening
// this function used to run at boot now lives in a versioned Drizzle migration
// (lib/db/drizzle/0031_ipd_ward_branch_scoping.sql). Kept as a no-op so the
// boot orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function backfillWardBranches(): Promise<void> {
  return NOOP;
}
