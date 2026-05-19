import "./setup";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { listWebhookAlertDeliveries } from "../services/webhook-purger-alert";

/**
 * Task #1368 — pin down the CSV export companion to the per-delivery
 * audit log (`/admin/webhook-purger-alert-deliveries.csv`, added in
 * Task #1350). The export must honor the same purger / outcome / url
 * / from / to filters as the JSON list and must include the FULL
 * untruncated signature and response snippet so on-call leads can
 * attach the export as proof-of-delivery on incident tickets. Without
 * this test a future refactor could silently drop a filter or start
 * truncating the signature / response snippet.
 */

const TAG = `__pad1368__${process.pid}`;
const opsEmail = `${TAG.toLowerCase()}-ops@example.com`;
const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;
let supertest: any;

let orgId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

const URL_A = `https://example.com/__pad1368__/a-${process.pid}`;
const URL_B = `https://example.com/__pad1368__/b-${process.pid}`;

// Build a deliberately long signature + response snippet so we can
// assert the CSV writer never truncates them (the UI displays a
// truncated preview, but the export must carry the full value).
const LONG_SIGNATURE = "sha256=" + "a".repeat(256);
const LONG_RESPONSE_SNIPPET =
  "RESPONSE_BODY_" + "z".repeat(1024) + "_END_OF_BODY";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function clearDeliveries() {
  await pool.query(
    `DELETE FROM webhook_purger_alert_delivery WHERE url IN ($1, $2)`,
    [URL_A, URL_B],
  );
}

async function seedDelivery(opts: {
  url: string;
  purger: "delivery_body" | "shared_view_events" | "filter_rescue";
  kind: "stall" | "consecutive_failures" | "recovery" | "test";
  success: boolean;
  statusCode: number | null;
  error: string | null;
  signature: string | null;
  responseSnippet: string | null;
  minAgo: number;
}) {
  await pool.query(
    `INSERT INTO webhook_purger_alert_delivery
       (url, purger, kind, success, status_code, error,
        signature, response_snippet, sent_at)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8,
        NOW() - ($9 || ' minutes')::interval)`,
    [
      opts.url,
      opts.purger,
      opts.kind,
      opts.success,
      opts.statusCode,
      opts.error,
      opts.signature,
      opts.responseSnippet,
      opts.minAgo,
    ],
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Force the delivery audit table (with its signature / response_snippet
  // columns) to exist before the first INSERT — the service module
  // creates and migrates it lazily on first read/write.
  await listWebhookAlertDeliveries({ limit: 1, offset: 0 });

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'CSV Admin', ${opsEmail}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminUserId = Number((ua.rows[0] as any).id);

  const sa = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((sa.rows[0] as any).id);

  adminToken = jwt.sign(
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminSessionId,
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterAll(async () => {
  await clearDeliveries();
  try {
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
  } catch {}
});

beforeEach(async () => {
  await clearDeliveries();
});

/** Parse a single-line CSV record handling quoted fields with embedded
 *  commas, quotes ("" -> ") and newlines. Sufficient for our fixtures. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  let inQuotes = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
      continue;
    }
    if (ch === "\r") {
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Drop trailing empty record from final newline.
  if (rows.length && rows[rows.length - 1]!.length === 1 && rows[rows.length - 1]![0] === "") {
    rows.pop();
  }
  return rows;
}

describe("Task #1368 — GET /admin/webhook-purger-alert-deliveries.csv honors filters", () => {
  it("returns text/csv with the expected filename + BOM + header row, even when no rows match", async () => {
    // No seeded rows for either URL; the export must still emit a
    // well-formed file with the canonical header line.
    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries.csv?url=${encodeURIComponent(URL_A)}`,
      )
      .set("Authorization", `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res: any, cb: any) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(r.status).toBe(200);
    const ct = String(r.headers["content-type"] ?? "");
    expect(ct).toMatch(/^text\/csv/);
    expect(ct).toMatch(/charset=utf-8/i);
    const cd = String(r.headers["content-disposition"] ?? "");
    expect(cd).toMatch(
      /attachment;\s*filename="webhook-purger-alert-deliveries-\d{4}-\d{2}-\d{2}\.csv"/,
    );

    const body = (r.body as Buffer).toString("utf8");
    // UTF-8 BOM so Excel-on-Windows opens it cleanly.
    expect(body.charCodeAt(0)).toBe(0xfeff);
    const withoutBom = body.slice(1);
    const lines = withoutBom.split("\n").filter((l) => l.length > 0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(
      "sent_at,purger,kind,url,success,status_code,signature,response_snippet,error",
    );
  });

  it("honors purger + success filters and emits the FULL untruncated signature + response snippet", async () => {
    // Three matching rows for ?purger=delivery_body&success=false:
    //   - one delivery_body failure on URL_A with long signature + snippet
    //   - one delivery_body failure on URL_B (different URL but still
    //     matches the purger+success filter)
    //   - one delivery_body failure on URL_A with a comma/quote/newline
    //     in its error to prove CSV escaping is intact
    // And four non-matching rows the filter must exclude:
    //   - delivery_body SUCCESS on URL_A (filtered out by success=false)
    //   - shared_view_events failure on URL_A (filtered out by purger)
    //   - filter_rescue failure on URL_A (filtered out by purger)
    //   - delivery_body recovery success on URL_B
    await seedDelivery({
      url: URL_A,
      purger: "delivery_body",
      kind: "stall",
      success: false,
      statusCode: 500,
      error: "HTTP 500: a-stall",
      signature: LONG_SIGNATURE,
      responseSnippet: LONG_RESPONSE_SNIPPET,
      minAgo: 60,
    });
    await seedDelivery({
      url: URL_B,
      purger: "delivery_body",
      kind: "consecutive_failures",
      success: false,
      statusCode: 502,
      error: "HTTP 502: b-fail",
      signature: "sha256=short-b-sig",
      responseSnippet: "short-b-snippet",
      minAgo: 30,
    });
    await seedDelivery({
      url: URL_A,
      purger: "delivery_body",
      kind: "stall",
      success: false,
      statusCode: 503,
      // Force CSV-escaping paths: comma, quote, and newline.
      error: 'HTTP 503: includes, "quote" and\nnewline',
      signature: "sha256=escape-sig",
      responseSnippet: 'snippet, with "quote"\nand newline',
      minAgo: 15,
    });

    await seedDelivery({
      url: URL_A,
      purger: "delivery_body",
      kind: "recovery",
      success: true,
      statusCode: 200,
      error: null,
      signature: "sha256=success-sig",
      responseSnippet: "ok",
      minAgo: 90,
    });
    await seedDelivery({
      url: URL_A,
      purger: "shared_view_events",
      kind: "stall",
      success: false,
      statusCode: 500,
      error: "wrong purger",
      signature: "sha256=sve-sig",
      responseSnippet: "sve-snippet",
      minAgo: 45,
    });
    await seedDelivery({
      url: URL_A,
      purger: "filter_rescue",
      kind: "stall",
      success: false,
      statusCode: 500,
      error: "wrong purger fr",
      signature: "sha256=fr-sig",
      responseSnippet: "fr-snippet",
      minAgo: 50,
    });
    await seedDelivery({
      url: URL_B,
      purger: "delivery_body",
      kind: "recovery",
      success: true,
      statusCode: 200,
      error: null,
      signature: "sha256=b-success",
      responseSnippet: "b-ok",
      minAgo: 5,
    });

    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries.csv?purger=delivery_body&success=false`,
      )
      .set("Authorization", `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res: any, cb: any) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(r.status).toBe(200);
    expect(String(r.headers["content-type"] ?? "")).toMatch(/^text\/csv/);

    const body = (r.body as Buffer).toString("utf8");
    expect(body.charCodeAt(0)).toBe(0xfeff);
    const records = parseCsv(body.slice(1));
    // Header + exactly the three matching seeded rows from this test.
    // Scope to our tagged URLs in case unrelated rows survive in the
    // shared table across tests.
    const header = records[0]!;
    expect(header).toEqual([
      "sent_at",
      "purger",
      "kind",
      "url",
      "success",
      "status_code",
      "signature",
      "response_snippet",
      "error",
    ]);
    const dataRows = records
      .slice(1)
      .filter((row) => row[3] === URL_A || row[3] === URL_B);
    expect(dataRows).toHaveLength(3);

    // Every returned row must satisfy the filter combination.
    for (const row of dataRows) {
      expect(row[1]).toBe("delivery_body");
      expect(row[4]).toBe("false");
      expect([URL_A, URL_B]).toContain(row[3]);
    }

    // Locate the row that carries the long signature + snippet and
    // assert the export did NOT truncate either column.
    const longRow = dataRows.find((row) => row[6] === LONG_SIGNATURE);
    expect(longRow).toBeDefined();
    expect(longRow![6]).toBe(LONG_SIGNATURE);
    expect(longRow![6]!.length).toBe(LONG_SIGNATURE.length);
    expect(longRow![7]).toBe(LONG_RESPONSE_SNIPPET);
    expect(longRow![7]!.length).toBe(LONG_RESPONSE_SNIPPET.length);
    expect(longRow![3]).toBe(URL_A);
    expect(longRow![5]).toBe("500");
    expect(longRow![8]).toBe("HTTP 500: a-stall");

    // CSV escaping path: the row whose error/snippet contained commas,
    // quotes, and newlines must round-trip back to the original values.
    const escapedRow = dataRows.find((row) =>
      row[8].startsWith("HTTP 503: includes"),
    );
    expect(escapedRow).toBeDefined();
    expect(escapedRow![8]).toBe(
      'HTTP 503: includes, "quote" and\nnewline',
    );
    expect(escapedRow![7]).toBe('snippet, with "quote"\nand newline');

    // None of the excluded rows leaked into the export.
    const allSignatures = dataRows.map((row) => row[6]);
    expect(allSignatures).not.toContain("sha256=success-sig");
    expect(allSignatures).not.toContain("sha256=sve-sig");
    expect(allSignatures).not.toContain("sha256=fr-sig");
    expect(allSignatures).not.toContain("sha256=b-success");
  });

  it("honors the url + from/to date-range filters", async () => {
    // One row inside the from/to window and three rows outside it
    // (too old, too new, or wrong URL).
    await seedDelivery({
      url: URL_A,
      purger: "delivery_body",
      kind: "stall",
      success: false,
      statusCode: 500,
      error: "in-window-A",
      signature: "sha256=in-window-sig",
      responseSnippet: "in-window-snippet",
      minAgo: 60, // ~1h ago — inside the window below
    });
    await seedDelivery({
      url: URL_A,
      purger: "delivery_body",
      kind: "stall",
      success: false,
      statusCode: 500,
      error: "too-old-A",
      signature: "sha256=too-old-sig",
      responseSnippet: "too-old-snippet",
      minAgo: 60 * 24 * 7, // 7d ago — before the from bound
    });
    await seedDelivery({
      url: URL_A,
      purger: "delivery_body",
      kind: "recovery",
      success: true,
      statusCode: 200,
      error: null,
      signature: "sha256=too-new-sig",
      responseSnippet: "too-new-snippet",
      minAgo: 0, // ~now — at/after the to bound below
    });
    await seedDelivery({
      url: URL_B,
      purger: "delivery_body",
      kind: "stall",
      success: false,
      statusCode: 500,
      error: "wrong-url-B",
      signature: "sha256=wrong-url-sig",
      responseSnippet: "wrong-url-snippet",
      minAgo: 60,
    });

    const nowMs = Date.now();
    const from = new Date(nowMs - 1000 * 60 * 60 * 24).toISOString(); // 24h ago
    const to = new Date(nowMs - 1000 * 60 * 5).toISOString(); // 5m ago

    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-deliveries.csv?url=${encodeURIComponent(
          URL_A,
        )}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      )
      .set("Authorization", `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res: any, cb: any) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(r.status).toBe(200);

    const body = (r.body as Buffer).toString("utf8");
    const records = parseCsv(body.slice(1));
    const dataRows = records
      .slice(1)
      .filter((row) => row[3] === URL_A || row[3] === URL_B);
    expect(dataRows).toHaveLength(1);
    expect(dataRows[0]![3]).toBe(URL_A);
    expect(dataRows[0]![6]).toBe("sha256=in-window-sig");
    expect(dataRows[0]![7]).toBe("in-window-snippet");
    expect(dataRows[0]![8]).toBe("in-window-A");
  });
});
