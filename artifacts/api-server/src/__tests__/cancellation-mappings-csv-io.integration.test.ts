import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

/**
 * Task #817 — real-database integration coverage for the CSV
 * import/export round-trip of cancellation-category phrase mappings.
 *
 * The single-row create/update API, the `bulkUpsertMappings` helper and
 * the two CSV routes were each unit-tested against an in-memory SQL mock,
 * but nothing exercised the live HTTP route + real Postgres + the
 * `ON CONFLICT (org_id, lower(phrase))` upsert path together. A
 * regression there (e.g. someone tweaks the unique index, or the
 * case-insensitive match drifts) would slip past CI.
 *
 * This suite drives the actual Express app via supertest against the real
 * DB and asserts:
 *   - GET /public-api/cancellation-mappings.csv emits RFC-4180-quoted CSV
 *     for an org whose phrases contain commas, embedded quotes and
 *     unicode.
 *   - POST /public-api/cancellation-mappings/import (JSON `{csv}` body)
 *     inserts new rows, updates existing rows by *case-insensitive*
 *     phrase match (proving the `lower(phrase)` unique index drives the
 *     upsert), rejects bad rows per-row, and flags in-file duplicate
 *     phrases.
 *   - The raw `text/csv` upload path resolves to the same code path.
 */

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__cm817__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
// An org id no other test in this suite uses.
const ORG_ID = 991_817;

let adminId = 0;
let adminToken = "";

interface ExecResult<T = Record<string, unknown>> {
  rows: T[];
}
async function exec<T = Record<string, unknown>>(q: SQL): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

function makeToken(userId: number, sessionId: number, username: string) {
  return jwt.sign(
    { userId, username, role: "org_admin", branchId: null, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

/** Decode the export body, strip the UTF-8 BOM, drop trailing blank lines. */
function csvLines(body: string): string[] {
  const text = body.charCodeAt(0) === 0xfeff ? body.slice(1) : body;
  return text.split("\n").filter((l) => l.length > 0);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  const cc = await import("../services/public-api/cancellation-categories");
  await cc.bootstrapCancellationCategoryMappings();

  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-admin`}, 'x', ${"Cancel Carl"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminId = Number(ua.rows[0]!.id);

  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminToken = makeToken(adminId, Number(sa.rows[0]!.id), `${TAG}-admin`);

  // Start from a clean slate for this org so re-runs are deterministic.
  await exec(sql`DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  // Clean up our own org_id rows + the seeded admin/session.
  try {
    await exec(sql`DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}`);
    if (adminId) {
      await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminId}`);
      await exec(sql`DELETE FROM auth_users WHERE id = ${adminId}`);
    }
  } catch {
    /* best-effort */
  }
});

describe("Task #817: cancellation-mappings CSV import/export against real Postgres", () => {
  it("exports RFC-4180-quoted CSV for phrases with commas, quotes and unicode", async () => {
    await exec(sql`DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}`);
    // listMappings (the export source) orders by category ASC, phrase ASC,
    // so categories are chosen to keep the expected row order stable.
    await exec(sql`
      INSERT INTO cancellation_category_mappings (org_id, phrase, category, created_by)
      VALUES
        (${ORG_ID}, ${"walked out, billed twice"}, ${"a_commas"}, ${adminId}),
        (${ORG_ID}, ${'said "refund please"'}, ${"b_quotes"}, ${adminId}),
        (${ORG_ID}, ${"रोगी ने मना किया"}, ${"c_unicode"}, ${adminId}),
        (${ORG_ID}, ${"plain phrase"}, ${"d_plain"}, ${adminId})
    `);

    const res = await request()
      .get("/api/public-api/cancellation-mappings.csv")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["content-type"] || "")).toMatch(/text\/csv/);

    const lines = csvLines(res.text);
    expect(lines[0]).toBe("phrase,category");
    // Comma-containing phrase is wrapped in double quotes.
    expect(lines).toContain('"walked out, billed twice",a_commas');
    // Embedded double quotes are doubled per RFC-4180.
    expect(lines).toContain('"said ""refund please""",b_quotes');
    // Unicode needs no quoting and round-trips intact.
    expect(lines).toContain("रोगी ने मना किया,c_unicode");
    // A plain phrase stays unquoted.
    expect(lines).toContain("plain phrase,d_plain");
  });

  it("imports JSON {csv}: inserts new, updates existing case-insensitively, rejects bad rows, flags in-file dups", async () => {
    await exec(sql`DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}`);
    // Seed one row whose phrase the import will hit with different casing,
    // proving the upsert keys off `lower(phrase)`.
    await exec(sql`
      INSERT INTO cancellation_category_mappings (org_id, phrase, category, created_by)
      VALUES (${ORG_ID}, ${"existing phrase"}, ${"old_cat"}, ${adminId})
    `);

    const csv = [
      "phrase,category",
      "brand new phrase,new_cat",
      "EXISTING PHRASE,updated_cat", // case-insensitive update of the seed
      ",empty_phrase_cat", // error: phrase required
      "valid phrase,Bad Category!", // error: bad category slug
      "dup phrase,cat_one", // inserted
      "DUP PHRASE,cat_two", // error: in-file duplicate
    ].join("\n");

    const res = await request()
      .post("/api/public-api/cancellation-mappings/import")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ csv });

    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(2);
    expect(res.body.updated).toBe(1);
    expect(res.body.errors).toBe(3);

    const byRow: Record<number, any> = {};
    for (const r of res.body.results as any[]) byRow[r.row] = r;
    expect(byRow[1].status).toBe("inserted");
    expect(byRow[2].status).toBe("updated");
    expect(byRow[3].status).toBe("error");
    expect(byRow[3].error).toMatch(/phrase required/i);
    expect(byRow[4].status).toBe("error");
    expect(byRow[4].error).toMatch(/category/i);
    expect(byRow[5].status).toBe("inserted");
    expect(byRow[6].status).toBe("error");
    expect(byRow[6].error).toMatch(/duplicate phrase in upload/i);

    // Verify the live DB state: the existing row was updated in place
    // (one row for that phrase, category now `updated_cat`, casing taken
    // from EXCLUDED.phrase). The ON CONFLICT path proved the unique index.
    const existing = await exec<{ phrase: string; category: string }>(sql`
      SELECT phrase, category FROM cancellation_category_mappings
      WHERE org_id = ${ORG_ID} AND lower(phrase) = ${"existing phrase"}
    `);
    expect(existing.rows.length).toBe(1);
    expect(existing.rows[0]!.category).toBe("updated_cat");
    expect(existing.rows[0]!.phrase).toBe("EXISTING PHRASE");

    // The brand-new + first dup row landed; the in-file dup did not.
    const all = await exec<{ phrase: string; category: string }>(sql`
      SELECT phrase, category FROM cancellation_category_mappings
      WHERE org_id = ${ORG_ID} ORDER BY phrase
    `);
    const phrases = all.rows.map((r) => r.phrase.toLowerCase()).sort();
    expect(phrases).toEqual(["brand new phrase", "dup phrase", "existing phrase"]);
    // Exactly one row for the duplicated phrase (cat_two never won).
    const dup = all.rows.filter((r) => r.phrase.toLowerCase() === "dup phrase");
    expect(dup.length).toBe(1);
    expect(dup[0]!.category).toBe("cat_one");
  });

  it("accepts a raw text/csv body upload through the same code path", async () => {
    await exec(sql`DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}`);

    const csv = ["phrase,category", "curl phrase,curl_cat"].join("\n");

    const res = await request()
      .post("/api/public-api/cancellation-mappings/import")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("Content-Type", "text/csv")
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body.inserted).toBe(1);
    expect(res.body.updated).toBe(0);
    expect(res.body.errors).toBe(0);

    const row = await exec<{ category: string }>(sql`
      SELECT category FROM cancellation_category_mappings
      WHERE org_id = ${ORG_ID} AND lower(phrase) = ${"curl phrase"}
    `);
    expect(row.rows.length).toBe(1);
    expect(row.rows[0]!.category).toBe("curl_cat");
  });
});
