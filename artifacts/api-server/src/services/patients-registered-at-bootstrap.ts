// Task #1166: the patients.registered_at column / backfill / NOT NULL + DEFAULT
// hardening this function used to run at boot now lives in a versioned Drizzle
// migration (lib/db/drizzle/0034_patients_registered_at.sql). Kept as a no-op
// so the boot orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function bootstrapPatientsRegisteredAt(): Promise<void> {
  return NOOP;
}
