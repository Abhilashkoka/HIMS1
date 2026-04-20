/**
 * Run pending Drizzle migrations against DATABASE_URL.
 *
 * Usage:   pnpm --filter @workspace/db run migrate
 * Pre-req: a baseline migration has been generated (`pnpm db:generate`) and,
 *          for an already-populated database, marked applied via
 *          `pnpm --filter @workspace/db run baseline`.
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
