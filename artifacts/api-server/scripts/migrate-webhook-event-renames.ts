/**
 * One-shot migration: rewrite `webhook_subscriptions.event_types`
 * entries that reference the now-deprecated `billing.*` names to the
 * canonical `bill.*` names. The deprecated names are kept as aliases
 * in `webhook-events.ts` for one release; this script ensures every
 * existing subscription is moved to the canonical name so the alias
 * can be removed cleanly in the next release.
 *
 * Mapping is sourced from `DEPRECATED_EVENT_ALIASES` in
 * `src/services/public-api/webhook-events.ts` so the script stays in
 * lock-step with the registry.
 *
 * Idempotent. Safe to re-run. De-duplicates the resulting array so a
 * subscription that already had both the old and the new name does
 * not end up with a duplicate.
 *
 * Usage:
 *   pnpm --filter @workspace/api-server exec tsx scripts/migrate-webhook-event-renames.ts        # dry run
 *   pnpm --filter @workspace/api-server exec tsx scripts/migrate-webhook-event-renames.ts --apply
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { DEPRECATED_EVENT_ALIASES } from "../src/services/public-api/webhook-events";

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const aliases = Object.entries(DEPRECATED_EVENT_ALIASES);
  if (aliases.length === 0) {
    console.log("[migrate-webhook-event-renames] no deprecated aliases registered — nothing to do");
    return;
  }

  console.log(`[migrate-webhook-event-renames] mode=${apply ? "APPLY" : "DRY RUN"}`);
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

main().then(
  () => process.exit(0),
  (err) => {
    console.error("[migrate-webhook-event-renames] failed:", err);
    process.exit(1);
  },
);
