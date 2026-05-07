/**
 * Post-processes drizzle-kit generated SQL files in `lib/db/drizzle/`
 * to make every statement safe to re-run.
 *
 * Rewrites applied per statement (split on `--> statement-breakpoint`):
 *   - `CREATE TABLE "x"`         -> `CREATE TABLE IF NOT EXISTS "x"`
 *   - `CREATE INDEX "x"`         -> `CREATE INDEX IF NOT EXISTS "x"`
 *   - `CREATE UNIQUE INDEX "x"`  -> `CREATE UNIQUE INDEX IF NOT EXISTS "x"`
 *   - `CREATE TYPE ... AS ENUM`  -> wrapped in
 *       DO $$ BEGIN ... EXCEPTION WHEN duplicate_object THEN NULL; END $$;
 *   - `ALTER TABLE x ADD CONSTRAINT y ...` -> same DO $$ ... $$ wrapper.
 *
 * The transform is idempotent: statements that already contain
 * `IF NOT EXISTS` or are already wrapped in a `DO $$ ... $$;` block are
 * left untouched, so running the rewriter twice is a no-op. Hand-written
 * statements that don't match the drizzle-kit shape are also preserved.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STATEMENT_BREAKPOINT = "--> statement-breakpoint";

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DRIZZLE_DIR = path.resolve(here, "..", "drizzle");

function wrapInDoBlock(statement: string): string {
  const trimmed = statement.replace(/;\s*$/, "");
  return [
    "DO $$ BEGIN",
    `  ${trimmed};`,
    "EXCEPTION",
    "  WHEN duplicate_object THEN NULL;",
    "  WHEN duplicate_table THEN NULL;",
    "END $$;",
  ].join("\n");
}

/** Returns the trimmed body without leading comments / whitespace. */
function stripLeading(statement: string): string {
  const lines = statement.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!.trim();
    if (line === "" || line.startsWith("--")) {
      i++;
      continue;
    }
    break;
  }
  return lines.slice(i).join("\n").trim();
}

export function rewriteStatement(statement: string): string {
  const body = stripLeading(statement);
  if (body === "") return statement;

  // Already wrapped in a DO block - assume hand-written / already idempotent.
  if (/^DO\s*\$\$/i.test(body)) return statement;

  // CREATE TABLE [IF NOT EXISTS] "name"
  const createTable = /^CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/i;
  if (createTable.test(body)) {
    return statement.replace(
      /(CREATE\s+TABLE\s+)(?!IF\s+NOT\s+EXISTS\b)/i,
      "$1IF NOT EXISTS ",
    );
  }

  // CREATE [UNIQUE] INDEX [IF NOT EXISTS] "name"
  const createIndex = /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/i;
  if (createIndex.test(body)) {
    return statement.replace(
      /(CREATE\s+(?:UNIQUE\s+)?INDEX\s+)(?!IF\s+NOT\s+EXISTS\b)/i,
      "$1IF NOT EXISTS ",
    );
  }

  // CREATE TYPE ... AS ENUM (...)  - wrap, since IF NOT EXISTS is unsupported
  // for CREATE TYPE in PostgreSQL.
  if (/^CREATE\s+TYPE\b/i.test(body)) {
    return wrapInDoBlock(body);
  }

  // ALTER TABLE ... ADD CONSTRAINT ...  - wrap so re-running is safe.
  // Only wrap pure ADD CONSTRAINT statements (drizzle-kit emits one per
  // statement); skip multi-clause ALTERs that mix ADD COLUMN / ADD CONSTRAINT.
  if (
    /^ALTER\s+TABLE\b/i.test(body) &&
    /\bADD\s+CONSTRAINT\b/i.test(body) &&
    !/\bADD\s+COLUMN\b/i.test(body) &&
    !/\bDROP\s+(COLUMN|CONSTRAINT)\b/i.test(body) &&
    !/\bALTER\s+COLUMN\b/i.test(body)
  ) {
    // Drizzle-kit may emit several `ADD CONSTRAINT` clauses separated by
    // commas in a single ALTER TABLE; wrapping the whole statement is still
    // safe because the entire ALTER becomes a no-op on duplicate_object.
    return wrapInDoBlock(body);
  }

  return statement;
}

export function rewriteSql(sql: string): string {
  const parts = sql.split(STATEMENT_BREAKPOINT);
  const rewritten = parts.map((part, idx) => {
    // Preserve leading / trailing whitespace around each statement so the
    // overall file shape (and trailing newline) survives the round-trip.
    const leadingMatch = part.match(/^\s*/);
    const trailingMatch = part.match(/\s*$/);
    const leading = leadingMatch ? leadingMatch[0] : "";
    const trailing = trailingMatch ? trailingMatch[0] : "";
    const inner = part.slice(leading.length, part.length - trailing.length);
    if (inner === "") return part;
    const next = rewriteStatement(inner);
    return `${leading}${next}${trailing}`;
  });
  return rewritten.join(STATEMENT_BREAKPOINT);
}

export async function rewriteDirectory(dir: string): Promise<{
  changed: string[];
  scanned: number;
}> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { changed: [], scanned: 0 };
    }
    throw err;
  }
  const sqlFiles = entries.filter((name) => name.endsWith(".sql")).sort();
  const changed: string[] = [];
  for (const file of sqlFiles) {
    const full = path.join(dir, file);
    const original = await fs.readFile(full, "utf8");
    const next = rewriteSql(original);
    if (next !== original) {
      await fs.writeFile(full, next, "utf8");
      changed.push(file);
    }
  }
  return { changed, scanned: sqlFiles.length };
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const target = process.argv[2]
    ? path.resolve(process.cwd(), process.argv[2])
    : DEFAULT_DRIZZLE_DIR;
  rewriteDirectory(target)
    .then(({ changed, scanned }) => {
      if (changed.length === 0) {
        console.log(
          `[rewrite-migrations] ${scanned} SQL file(s) scanned in ${target}; no changes needed.`,
        );
      } else {
        console.log(
          `[rewrite-migrations] Rewrote ${changed.length}/${scanned} file(s) in ${target}:`,
        );
        for (const file of changed) console.log(`  - ${file}`);
      }
    })
    .catch((err) => {
      console.error("[rewrite-migrations] failed:", err);
      process.exit(1);
    });
}
