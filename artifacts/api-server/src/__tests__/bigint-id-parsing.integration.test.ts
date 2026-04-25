import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { bootstrapWebhooks } from "../services/public-api/webhooks";

/**
 * Task #413: Verify the global pg INT8 (BIGINT) type parser installed in
 * lib/db/src/index.ts returns BIGINT columns as JS numbers, not strings,
 * across raw `db.execute(sql`...`)` calls.
 *
 * This is the convention guard for the "BIGINT IDs come back as numbers
 * everywhere" fix. Without it, `recentlyChangedSubs.get(s.id)`-style Map
 * lookups silently miss because pg defaults BIGINT to string while client
 * code stores number keys (the highlight-feature bug that prompted this
 * task). If anyone ever removes/changes the parser, these tests fail
 * loudly so we don't silently re-introduce the trap.
 */

interface IdRow { id: number }
interface ValueRow { v: number | null }

function extractFirstRow<T>(result: unknown): T | undefined {
  // pg's QueryResult shape, narrowed without a cast-to-any escape.
  if (
    typeof result === "object" &&
    result !== null &&
    "rows" in result &&
    Array.isArray((result as { rows: unknown[] }).rows)
  ) {
    return (result as { rows: T[] }).rows[0];
  }
  return undefined;
}

function collectErrorChainMessages(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  // Walk Error.cause chain without escaping types — Error has optional
  // `.cause` but TS's lib type doesn't always surface it, so use a
  // narrow type guard at each hop.
  while (cur instanceof Error) {
    parts.push(cur.message);
    const next: unknown = (cur as Error & { cause?: unknown }).cause;
    if (next === cur) break;
    cur = next;
  }
  return parts.join(" | ");
}

describe("BIGINT id parsing convention", () => {
  beforeAll(async () => {
    // Self-contained: ensure the webhook_subscriptions table the
    // primary-key test uses exists, regardless of which other tests have
    // (or haven't) run before us in this suite. Without this the test is
    // order-dependent on a fresh DB.
    await bootstrapWebhooks();
  });

  it("returns BIGSERIAL primary keys as JS numbers from raw db.execute", async () => {
    // webhook_subscriptions.id is BIGSERIAL — exactly the column whose
    // string-id-via-REST-vs-number-id-via-SSE mismatch was the original bug.
    const tag = `https://example.invalid/__bigint_parse__${process.pid}_${Date.now()}`;
    const ins = await db.execute(sql`
      INSERT INTO webhook_subscriptions
        (org_id, branch_id, url, secret, event_types, active)
      VALUES
        (999413, NULL, ${tag}, 'whsec_test', '{}'::text[], false)
      RETURNING id
    `);
    const insertedRow = extractFirstRow<IdRow>(ins);
    expect(insertedRow).toBeDefined();
    const insertedId = insertedRow!.id;
    try {
      expect(typeof insertedId).toBe("number");
      expect(Number.isInteger(insertedId)).toBe(true);

      const sel = await db.execute(sql`
        SELECT id FROM webhook_subscriptions WHERE url = ${tag} LIMIT 1
      `);
      const fetchedRow = extractFirstRow<IdRow>(sel);
      expect(fetchedRow).toBeDefined();
      const fetchedId = fetchedRow!.id;
      expect(typeof fetchedId).toBe("number");
      expect(fetchedId).toBe(insertedId);

      // The whole point of the convention: a Map keyed by `number` finds
      // the row even when it came back from a separate query path.
      const m = new Map<number, string>();
      m.set(insertedId, "found");
      expect(m.get(fetchedId)).toBe("found");
    } finally {
      await db.execute(sql`DELETE FROM webhook_subscriptions WHERE url = ${tag}`);
    }
  });

  it("parses arbitrary safe-integer BIGINT values as numbers", async () => {
    const r = await db.execute(sql`SELECT 9007199254740991::bigint AS v`);
    const row = extractFirstRow<ValueRow>(r);
    expect(row).toBeDefined();
    expect(typeof row!.v).toBe("number");
    expect(row!.v).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("preserves NULL BIGINT values as null (not the string 'null')", async () => {
    const r = await db.execute(sql`SELECT NULL::bigint AS v`);
    const row = extractFirstRow<ValueRow>(r);
    expect(row).toBeDefined();
    expect(row!.v).toBeNull();
  });

  it("throws loudly when a BIGINT exceeds Number.MAX_SAFE_INTEGER", async () => {
    // Guard property: we never silently round huge BIGINT values. If a
    // future column legitimately holds values > 2^53 the convention forces
    // a code change rather than silent corruption. Drizzle wraps the
    // underlying parser throw in a "Failed query" Error whose `.cause`
    // chain carries the original message — chase the chain via a typed
    // helper instead of escaping to `any`.
    let caught: unknown;
    try {
      await db.execute(sql`SELECT 9007199254740993::bigint AS v`);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(collectErrorChainMessages(caught)).toMatch(/exceeds Number\.MAX_SAFE_INTEGER/);
  });
});
