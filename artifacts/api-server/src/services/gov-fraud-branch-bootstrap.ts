// Task #1166: the fraud_alerts / bill_amendments tables plus the government
// scheme / fraud / audit branch_id scoping + backfill + NOT NULL hardening this
// function used to run at boot now live in a versioned Drizzle migration
// (lib/db/drizzle/0027_gov_fraud_branch_scoping.sql). Kept as a no-op so the
// boot orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function bootstrapGovFraudBranchColumns(): Promise<void> {
  return NOOP;
}
