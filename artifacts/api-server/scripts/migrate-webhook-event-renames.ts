/**
 * Webhook event-rename helper.
 *
 * Two modes, switched by the contents of two registries in
 * `src/services/public-api/webhook-events.ts`:
 *
 * 1. Migration mode — when `DEPRECATED_EVENT_ALIASES` is non-empty.
 *    Rewrites `webhook_subscriptions.event_types` entries that
 *    reference deprecated names onto their canonical replacements.
 *    Used during the one-release alias window before a rename is
 *    retired so every existing subscription is moved to the canonical
 *    name and the alias can then be removed cleanly in the next
 *    release. Idempotent. De-duplicates the resulting array so a
 *    subscription that already had both the old and the new name does
 *    not end up with a duplicate.
 *
 * 2. Verification mode — runs unconditionally after migration mode
 *    (or as the only step when `DEPRECATED_EVENT_ALIASES` is empty,
 *    which is the case in this release after the `billing.*` ->
 *    `bill.*` retirement). Independently scans for any subscription
 *    that still references a name in `RETIRED_EVENT_NAMES` — these
 *    are names the public-API surface no longer accepts at all, so
 *    any row holding one is silently dead (no event will ever match
 *    the unknown name in the dispatcher). Exits non-zero if any
 *    offenders are found so the release checklist's "zero remaining
 *    rows" gate can be enforced from CI.
 *
 * Usage:
 *   pnpm --filter @workspace/api-server exec tsx scripts/migrate-webhook-event-renames.ts        # dry run + verify
 *   pnpm --filter @workspace/api-server exec tsx scripts/migrate-webhook-event-renames.ts --apply
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  DEPRECATED_EVENT_ALIASES,
  RETIRED_EVENT_NAMES,
} from "../src/services/public-api/webhook-events";

async function migrate(apply: boolean): Promise<void> {
  const aliases = Object.entries(DEPRECATED_EVENT_ALIASES);
  if (aliases.length === 0) {
    console.log("[migrate-webhook-event-renames] no deprecated aliases registered — skipping migration step");
    return;
  }

  console.log(`[migrate-webhook-event-renames] migrate mode=${apply ? "APPLY" : "DRY RUN"}`);
  console.log("[migrate-webhook-event-renames] aliases:", aliases.map(([o, n]) => `${o} -> ${n}`).join(", "));

  const oldNames = aliases.map(([o]) => o);
  const oldArrLit = `{${oldNames.join(",")}}`;

  const affected = await db.execute(sql`
    SELECT id, org_id, branch_id, url, event_types
    FROM webhook_subscriptions
    WHERE event_types && ${oldArrLit}::text[]
    ORDER BY id
  `);
  const rows = (affected as unknown as { rows: Array<{
    id: number; org_id: number; branch_id: number | null; url: string; event_types: string[];
  }> }).rows;

  if (rows.length === 0) {
    console.log("[migrate-webhook-event-renames] no subscriptions reference deprecated names");
    return;
  }

  console.log(`[migrate-webhook-event-renames] ${rows.length} subscription(s) reference a deprecated name:`);
  let migrated = 0;
  for (const row of rows) {
    const before = row.event_types;
    const rewritten = before.map((e) => DEPRECATED_EVENT_ALIASES[e] ?? e);
    const deduped = Array.from(new Set(rewritten));
    if (JSON.stringify(deduped) === JSON.stringify(before)) {
      console.log(`  - sub#${row.id} (org=${row.org_id}, branch=${row.branch_id ?? "NULL"}): already canonical, skipping`);
      continue;
    }
    console.log(`  - sub#${row.id} (org=${row.org_id}, branch=${row.branch_id ?? "NULL"}): ${JSON.stringify(before)} -> ${JSON.stringify(deduped)}`);
    if (apply) {
      const lit = `{${deduped.join(",")}}`;
      await db.execute(sql`
        UPDATE webhook_subscriptions
        SET event_types = ${lit}::text[]
        WHERE id = ${row.id}
      `);
      migrated++;
    }
  }

  if (apply) {
    console.log(`[migrate-webhook-event-renames] migrated ${migrated} subscription(s)`);
  } else {
    console.log("[migrate-webhook-event-renames] dry run — re-run with --apply to write changes");
  }
}

/**
 * Independent scan for any subscription still referencing a name in
 * `RETIRED_EVENT_NAMES`. Returns the count of offenders so callers
 * can use it for an exit-code gate.
 */
async function verifyNoRetiredNames(): Promise<number> {
  const retired = Object.entries(RETIRED_EVENT_NAMES);
  if (retired.length === 0) {
    console.log("[migrate-webhook-event-renames] no retired names registered — skipping verification step");
    return 0;
  }

  const retiredNames = retired.map(([o]) => o);
  const retiredArrLit = `{${retiredNames.join(",")}}`;
  console.log(`[migrate-webhook-event-renames] verifying no subscriptions reference retired names: ${retiredNames.join(", ")}`);

  const offenders = await db.execute(sql`
    SELECT id, org_id, branch_id, url, event_types
    FROM webhook_subscriptions
    WHERE event_types && ${retiredArrLit}::text[]
    ORDER BY id
  `);
  const rows = (offenders as unknown as { rows: Array<{
    id: number; org_id: number; branch_id: number | null; url: string; event_types: string[];
  }> }).rows;

  if (rows.length === 0) {
    console.log("[migrate-webhook-event-renames] OK — zero subscriptions reference any retired name");
    return 0;
  }

  console.error(`[migrate-webhook-event-renames] FAIL — ${rows.length} subscription(s) still reference a retired name:`);
  for (const row of rows) {
    const offending = row.event_types.filter((e) => RETIRED_EVENT_NAMES[e] !== undefined);
    const canonicalSuggestion = offending
      .map((e) => `${e} -> ${RETIRED_EVENT_NAMES[e]}`)
      .join(", ");
    console.error(`  - sub#${row.id} (org=${row.org_id}, branch=${row.branch_id ?? "NULL"}, url=${row.url}): retired=${JSON.stringify(offending)} (canonical: ${canonicalSuggestion})`);
  }
  console.error("[migrate-webhook-event-renames] update or delete the listed subscription rows; their event_types no longer match any name the dispatcher will emit.");
  return rows.length;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  await migrate(apply);
  const offenderCount = await verifyNoRetiredNames();
  if (offenderCount > 0) process.exit(2);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("[migrate-webhook-event-renames] failed:", err);
    process.exit(1);
  },
);
