/**
 * Mark all CURRENT Drizzle migrations as already-applied without executing
 * their SQL. Use this exactly ONCE on databases that already contain the
 * schema (i.e. were originally provisioned via `drizzle-kit push`).
 *
 * After running this, future `pnpm db:generate` produces incremental
 * migrations and `pnpm db:migrate` only applies new ones.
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
