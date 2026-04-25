import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool, types } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

// ----------------------------------------------------------------------------
// Convention: BIGINT (INT8, OID 20) values come back from the database as
// JavaScript `number`s, not strings.
//
// Why: node-postgres ships with a default INT8 parser that returns *strings*
// to avoid silently truncating values larger than `Number.MAX_SAFE_INTEGER`
// (2^53 - 1). That default is technically safer for arbitrary BIGINT values,
// but in this codebase BIGINT is only used for surrogate `BIGSERIAL` primary
// keys (e.g. `webhook_subscriptions.id`, `webhook_deliveries.id`,
// `webhook_delivery_audit.id`). None of those will ever exceed
// `MAX_SAFE_INTEGER` in this app's lifetime — that would require ~9 *
// 10^15 inserts on a single table.
//
// In exchange we get a single, predictable id type across the entire app.
// Almost every TypeScript boundary already declares ids as `number`
// (`SubscriptionRow.id: number`, the SSE payloads, the Drizzle-typed
// `bigint(..., { mode: "number" })` columns), so without this parser raw
// `db.execute(sql`...`)` calls would return strings while typed Drizzle
// queries return numbers — and the strings sneak past `: number` casts
// because they're cast through `unknown`. Task #413 was filed after a real
// production bug: `recentlyChangedSubs.get(s.id)` silently returned undefined
// because the Map key was a number (from the SSE payload) and `s.id` was a
// string (from the REST list), so the highlight feature on
// WebhookSubscriptions never painted. The same trap exists everywhere a
// BIGINT id is keyed into a Map/Set or compared with `===` in client code.
//
// The guard below preserves the safety property of the default parser: if
// a BIGINT value ever does exceed `MAX_SAFE_INTEGER`, we throw loudly
// instead of silently rounding. That converts a future "huge id rolled
// over to an even number" bug into an immediate, obvious crash at the API
// boundary so we can revisit this convention before any data corruption.
//
// If a future column legitimately needs to hold values beyond 2^53 (e.g. a
// snowflake id, an external partner's BIGINT, an event sequence number
// that ticks faster than expected), prefer one of:
//   - cast it to text in SQL: `SELECT external_id::text AS external_id`
//   - use Drizzle's `bigint(..., { mode: "bigint" })` for BigInt support
//   - or move the column to TEXT entirely.
// Don't disable this parser — that would silently re-introduce the
// number-vs-string-id bug everywhere.
// ----------------------------------------------------------------------------
const PG_INT8_OID = 20;
types.setTypeParser(PG_INT8_OID, (val: string | null): number | null => {
  if (val === null) return null;
  // pg passes the raw text from the wire ("123", "-45"). Anything that
  // is not a valid integer literal — including an empty string from a
  // malformed protocol response — must throw, never silently return a
  // string masquerading as `number`. That silent masquerade is exactly
  // the bug class this convention is meant to eliminate (Map/Set key
  // misses and `===` failures because `"123" !== 123`).
  const n = Number(val);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(
      `BIGINT value ${JSON.stringify(val)} is not a valid integer ` +
        `literal and cannot be parsed as a JS number.`,
    );
  }
  if (!Number.isSafeInteger(n)) {
    // Fail loudly. Silently rounding a 17-digit BIGINT to the nearest
    // 1024 would be catastrophic for anything that uses the value as
    // a key. See the block comment above for guidance on holding
    // values beyond 2^53.
    throw new Error(
      `BIGINT value ${val} exceeds Number.MAX_SAFE_INTEGER and cannot be ` +
        `safely represented as a JS number. See lib/db/src/index.ts for ` +
        `guidance on handling large BIGINT columns.`,
    );
  }
  return n;
});

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle(pool, { schema });

export * from "./schema";
