/**
 * Virtual Consultation (VC) module bootstrap — now a no-op.
 *
 * Historically this module ran ~30 raw `CREATE TABLE IF NOT EXISTS` /
 * `ALTER TABLE … ADD COLUMN IF NOT EXISTS` statements (plus a large
 * batch of FK constraints in a `DO $$ … $$` block) on the first
 * request to any VC route. That pattern hid drift between dev, test,
 * and prod schemas (see Task #1127's `org_id` skew) and slowed cold
 * starts on every API process.
 *
 * Task #1149 moved the entire DDL into a versioned Drizzle migration
 * (`lib/db/drizzle/0008_vc_bootstrap.sql`) that is applied via the
 * standard pipeline:
 *
 *     pnpm --filter @workspace/db run migrate
 *
 * The exported `ensureVcTables` / `bootstrapVcTables` symbols are kept
 * as no-op stubs so the dozens of route, middleware, service, and test
 * call-sites do not need to change. Both resolve immediately and never
 * touch the database.
 */

const NOOP = Promise.resolve();

export function ensureVcTables(): Promise<void> {
  return NOOP;
}

export function bootstrapVcTables(): Promise<void> {
  return NOOP;
}
