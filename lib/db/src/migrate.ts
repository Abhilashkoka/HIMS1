/**
 * Run pending Drizzle migrations against DATABASE_URL.
 *
 * Usage: pnpm --filter @workspace/db run migrate
 *
 * This is the single entry point for applying schema changes — it works
 * from a clean checkout against any database (fresh, populated by
 * `db:push`, or partially migrated). It applies only the SQL whose hash
 * is not already in `drizzle.__drizzle_migrations`.
 *
 * For this to be safe to re-run, every committed migration SQL file must
 * be idempotent (CREATE TABLE IF NOT EXISTS, DO $$ … EXCEPTION WHEN
 * duplicate_object … END $$ for CREATE TYPE / ADD CONSTRAINT, etc.). See
 * `.local/skills/pnpm-workspace/references/db.md`.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");

  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool);

  const migrationsFolder = path.resolve(__dirname, "../drizzle");
  console.log(`[migrate] Applying migrations from ${migrationsFolder}`);
  await migrate(db, { migrationsFolder });
  console.log("[migrate] Done.");

  await pool.end();
}

main().catch((e) => {
  console.error("[migrate] failed:", e);
  process.exit(1);
});
