import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

/**
 * Task #526 — every CSV download in the project should start with a
 * UTF-8 BOM (0xEF 0xBB 0xBF) so Excel for Windows auto-detects UTF-8
 * instead of falling back to CP-1252 and mangling non-Latin cells
 * (Hindi / Tamil / Chinese phrases, patient names, etc.).
 *
 * Task #482 already covered the two webhook-audit CSV routes; this
 * regression test pins the same guarantee for the
 * `/public-api/cancellation-mappings.csv` export, which was the only
 * `/public-api` CSV writer still emitting bare ASCII. Asserting the
 * raw bytes (not just the decoded string) confirms 0xEF 0xBB 0xBF
 * actually went over the wire — supertest happily hides a missing BOM
 * if you only look at `res.text`.
 */

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__cm526__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_526;

let adminId = 0;
let adminToken = "";

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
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

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  const cc = await import("../services/public-api/cancellation-categories");
  await cc.bootstrapCancellationCategoryMappings();

  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-admin`}, 'x', ${"Cancel Cara"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminId = Number(ua.rows[0]!.id);

  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminToken = makeToken(adminId, Number(sa.rows[0]!.id), `${TAG}-admin`);

  await exec(sql`DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}`);
  // Seed one Latin and one Hindi phrase so the export covers both the
  // common ASCII case and a row whose UTF-8 bytes would render as
  // mojibake under CP-1252.
  await exec(sql`
    INSERT INTO cancellation_category_mappings (org_id, phrase, category, created_by)
    VALUES
      (${ORG_ID}, ${"duplicate entry"}, ${"duplicate"}, ${adminId}),
      (${ORG_ID}, ${"रोगी ने मना किया"}, ${"patient_request"}, ${adminId})
  `);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}`);
  } catch { /* best-effort */ }
});

describe("Task #526: /public-api/cancellation-mappings.csv starts with a UTF-8 BOM", () => {
  it("writes 0xEF 0xBB 0xBF as the first three bytes of the response", async () => {
    const res = await request()
      .get("/api/public-api/cancellation-mappings.csv")
      .set("Authorization", `Bearer ${adminToken}`)
      // Force supertest to hand us the raw bytes — without a custom
      // parser it decodes to a string and we can't directly inspect
      // the BOM bytes that actually went over the wire.
      .buffer(true)
      .parse((response, cb) => {
        const chunks: Buffer[] = [];
        response.on("data", (c: Buffer) => chunks.push(c));
        response.on("end", () => cb(null, Buffer.concat(chunks)));
        response.on("error", (err) => cb(err, Buffer.alloc(0)));
      });

    expect(res.status).toBe(200);
    expect(String(res.headers["content-type"] || "")).toMatch(/text\/csv/);
    expect(String(res.headers["content-disposition"] || "")).toMatch(
      /attachment;\s*filename="cancellation-mappings-/,
    );

    const buf = res.body as Buffer;
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(3);
    // The UTF-8 BOM, byte-for-byte.
    expect(buf[0]).toBe(0xef);
    expect(buf[1]).toBe(0xbb);
    expect(buf[2]).toBe(0xbf);

    const text = buf.toString("utf8");
    // Decoded as UTF-8 the first character is U+FEFF, then the
    // documented header row the import side matches against.
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const body = text.slice(1);
    const lines = body.split("\n").filter((l) => l.length > 0);
    expect(lines[0]).toBe("phrase,category");

    // The seeded Hindi phrase round-trips intact (not re-encoded as
    // Latin-1) so a Windows Excel user opening this file sees the
    // characters they entered.
    expect(body).toContain("रोगी ने मना किया,patient_request");
    expect(body).toContain("duplicate entry,duplicate");
  });
});
