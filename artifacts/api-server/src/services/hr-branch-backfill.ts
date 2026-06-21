// Task #1166: the HR-table branch_id columns / FKs / indexes / backfill this
// function used to run at boot now live in a versioned Drizzle migration
// (lib/db/drizzle/0030_hr_branch_scoping.sql). Kept as a no-op so the boot
// orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function backfillHrBranches(): Promise<void> {
  return NOOP;
}
