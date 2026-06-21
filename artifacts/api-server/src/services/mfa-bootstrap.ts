// Task #1166: the MFA auth_users columns this function used to add at boot now
// live in a versioned Drizzle migration (lib/db/drizzle/0021_mfa_auth_users_columns.sql).
// Kept as a no-op so the boot orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function bootstrapMfaColumns(): Promise<void> {
  return NOOP;
}
