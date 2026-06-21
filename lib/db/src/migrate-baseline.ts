/**
 * Mark all CURRENT Drizzle migrations as already-applied without executing
 * their SQL.
 *
 * ── ONE-TIME-ONLY ──────────────────────────────────────────────────────
 * Run this exactly ONCE, and ONLY on a database that already contains the
 * schema but whose `drizzle.__drizzle_migrations` ledger does not match the
 * journal — e.g. a DB originally provisioned via `drizzle-kit push`, or a
 * legacy dev DB whose ledger holds a single stale row from before the
 * journal was rewritten. It exists to repair the ledger so that a normal
 * `pnpm --filter @workspace/db run migrate` becomes a clean no-op instead
 * of trying to re-run `0000` against a populated DB.
 *
 * Do NOT run this routinely. A brand-new EMPTY database must be provisioned
 * with `pnpm --filter @workspace/db run migrate` (which applies the SQL),
 * never with `baseline` (which only stamps the ledger and would leave an
 * empty DB with no tables). After a one-time baseline, all future schema
 * changes flow through `pnpm db:generate` + `pnpm db:migrate`.
 *
 * Idempotent guard: each journal entry is keyed by the sha256 of its SQL
 * file, so re-running skips entries already marked. It is still meant to be
 * a one-shot repair, not part of any regular workflow.
 *
 * Usage: pnpm --filter @workspace/db run baseline
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints?: boolean;
}

interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");

  const migrationsFolder = path.resolve(__dirname, "../drizzle");
  const journalPath = path.join(migrationsFolder, "meta/_journal.json");

  let journal: Journal;
  try {
    journal = JSON.parse(readFileSync(journalPath, "utf8")) as Journal;
  } catch (e: any) {
    console.error(`[baseline] Could not read journal at ${journalPath}: ${e.message}`);
    console.error("[baseline] Run `pnpm db:generate` first to produce the baseline migration.");
    process.exit(1);
    return;
  }

  if (!journal.entries.length) {
    console.log("[baseline] No migrations in journal — nothing to mark.");
    return;
  }

  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const client = await pool.connect();

  try {
    await client.query("CREATE SCHEMA IF NOT EXISTS drizzle");
    await client.query(`
      CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `);

    let inserted = 0;
    let skipped = 0;
    for (const entry of journal.entries) {
      const sqlPath = path.join(migrationsFolder, `${entry.tag}.sql`);
      const sql = readFileSync(sqlPath, "utf8");
      // The drizzle migrator hashes the full SQL file content with sha256.
      const hash = createHash("sha256").update(sql).digest("hex");

      const { rowCount } = await client.query(
        "SELECT 1 FROM drizzle.__drizzle_migrations WHERE hash = $1",
        [hash],
      );
      if ((rowCount ?? 0) > 0) {
        console.log(`[baseline] already-marked: ${entry.tag}`);
        skipped++;
        continue;
      }
      await client.query(
        "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
        [hash, entry.when],
      );
      console.log(`[baseline] marked applied: ${entry.tag}`);
      inserted++;
    }
    console.log(`[baseline] Done. inserted=${inserted} skipped=${skipped}`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error("[baseline] failed:", e);
  process.exit(1);
});
