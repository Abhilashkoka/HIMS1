/**
 * Physiotherapy module bootstrap — now a no-op.
 *
 * Historically this module ran ~30 raw `CREATE TABLE IF NOT EXISTS` /
 * `ALTER TABLE … ADD COLUMN IF NOT EXISTS` statements on the first
 * request to any physio route. That pattern hid drift between dev,
 * test, and prod schemas (see Task #1127's `org_id` skew) and slowed
 * cold starts on every API process.
 *
 * Task #1149 moved the entire DDL into versioned Drizzle migrations
 * (`lib/db/drizzle/0006_physio_bootstrap.sql` plus the follow-up
 * `0009_physio_review_snoozes_mutes.sql` that carries the
 * snooze/mute tables added concurrently by Task #1157). All future
 * physio schema changes must land as new migrations rather than
 * runtime DDL. The standard pipeline applies them:
 *
 *     pnpm --filter @workspace/db run migrate
 *
 * The exported `ensurePhysioTables` / `bootstrapPhysioTables` symbols
 * are kept as no-op stubs so the dozens of route, scheduler, and test
 * call-sites do not need to change. Both resolve immediately and never
 * touch the database. Removing the call-sites can happen as a follow-up
 * cleanup; for this task they are intentionally cheap to keep.
 *
 * Task #1138 note: the `org_settings.org_id` column + unique index that
 * `getPhysioSettings` / `updatePhysioSettings` rely on are already
 * established by migration `0005_org_settings_org_id.sql`, which runs
 * before `0006_physio_bootstrap.sql`. There is nothing for this stub
 * to do at runtime to silence the historical "column org_id does not
 * exist" log noise.
 */

const NOOP = Promise.resolve();

export function ensurePhysioTables(): Promise<void> {
  return NOOP;
}

export function bootstrapPhysioTables(): Promise<void> {
  return NOOP;
}
