import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import zlib from "zlib";

/**
 * Regression coverage for branch / RBAC scoping on the override-history
 * export endpoint (`GET /api/finance/reports/override-history`).
 *
 * The handler runs `requireRbac("finance")` and applies `appendBranchClause`
 * (branch scope) plus an explicit `?branch_id=` guard via `isBranchAllowed`.
 * That scoping happens once, before the response is rendered, so it must hold
 * for *every* output format (JSON, CSV, XLSX, PDF). Without a test, a future
 * refactor could move the format branch ahead of the scope filter and let a
 * branch-scoped finance user pull another branch's overrides via e.g.
 * `?format=pdf`.
 *
 * We seed one org with two branches (A, B), an override invoice in each, and a
 * finance user scoped to branch A only. We then assert, for all four formats:
 *   - the response contains branch A's invoice and never branch B's
 *   - requesting an out-of-scope `branch_id=<B>` returns 403
 * An org_admin control proves the data for both branches really is present
 * (so branch A's "only one row" result is genuine scoping, not empty data).
 */

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

// Branch `code` is varchar(20); keep the tag short so `${TAG}-a` fits and the
// invoice markers (`${TAG}A` / `${TAG}B`) stay short enough to render fully in
// the width-constrained, ellipsis-truncated PDF table cells.
const TAG = `oh${process.pid}`.slice(0, 8);
const REF_A = `${TAG}A`;
const REF_B = `${TAG}B`;

let app: any;
let request: any;

let orgId = 0;
let branchA = 0;
let branchB = 0;
let financeUserId = 0;
let adminUserId = 0;
let supplierId = 0;
let financeToken = "";
let adminToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

// superagent custom parser: collect the raw (binary) body into a Buffer so we
// can hand XLSX bytes to ExcelJS and PDF bytes to the inflate helper below.
function binaryParser(res: any, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(Buffer.from(c)));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
}

// Decode the PDF text-showing operands inside an (already inflated) content
// stream. pdfkit emits standard-font text as hex glyph strings — both `<hex>Tj`
// and kerned `[<hex> -40 <hex>]TJ` arrays — so a single drawn word can be split
// across several hex tokens. We concatenate decoded `<hex>` and `(literal)`
// tokens in document order (no separators) to reconstruct the visible words.
function decodePdfStrings(content: string): string {
  let out = "";
  const re = /\(((?:\\.|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>/g;
  const esc: Record<string, string> = { n: "\n", r: "\r", t: "\t", "\\": "\\", "(": "(", ")": ")" };
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    if (m[1] !== undefined) {
      out += m[1].replace(/\\([\\()nrt])/g, (_, c) => esc[c] ?? c);
    } else if (m[2] !== undefined) {
      const hex = m[2].replace(/\s+/g, "");
      for (let i = 0; i + 1 < hex.length; i += 2) {
        out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
      }
    }
  }
  return out;
}

// pdfkit FlateDecode-compresses its content streams by default. Pull out every
// `stream … endstream` block, inflate it, decode its text operands, and
// concatenate so we can assert which invoice markers were drawn into the PDF.
function extractPdfText(pdf: Buffer): string {
  const latin1 = pdf.toString("latin1");
  let out = "";
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin1))) {
    const start = m.index + m[0].length;
    const end = latin1.indexOf("endstream", start);
    if (end === -1) continue;
    const raw = latin1.slice(start, end).replace(/\r?\n$/, "");
    const buf = Buffer.from(raw, "latin1");
    let decoded: string;
    try {
      decoded = zlib.inflateSync(buf).toString("latin1");
    } catch {
      decoded = raw;
    }
    out += decodePdfStrings(decoded) + "\n";
  }
  return out;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Importing the app triggers the finance bootstrap which adds
  // `match_overridden` / `override_at` / `override_by` to fin_purchase_invoices.
  for (let i = 0; i < 30; i++) {
    const r = await exec(sql`
      SELECT 1 FROM information_schema.columns
       WHERE table_name='fin_purchase_invoices' AND column_name='match_overridden'
    `);
    if (r.rows.length > 0) break;
    await new Promise((res) => setTimeout(res, 100));
  }

  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as any).id);

  const ba = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-a`}, ${`${TAG} A`}, 'branch', true) RETURNING id
  `);
  branchA = Number((ba.rows[0] as any).id);
  const bb = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-b`}, ${`${TAG} B`}, 'branch', true) RETURNING id
  `);
  branchB = Number((bb.rows[0] as any).id);

  // Branch-scoped finance user: non-admin role + a concrete branch_id. With no
  // user_roles rows, getUserBranchScope falls back to auth_users.branch_id, so
  // requireRbac resolves this user's scope to [branchA].
  const fu = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-fin`}, 'x', 'Finance A', ${`${TAG}-fin@example.com`}, 'finance_manager', ${branchA}, true)
    RETURNING id
  `);
  financeUserId = Number((fu.rows[0] as any).id);

  // Org admin control: sees all branches (scope === null).
  const au = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'Org Admin', ${`${TAG}-adm@example.com`}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminUserId = Number((au.rows[0] as any).id);

  const fs = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${financeUserId}, ${branchA}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  financeToken = jwt.sign(
    {
      userId: financeUserId,
      username: `${TAG}-fin`,
      role: "finance_manager",
      branchId: branchA,
      sessionId: Number((fs.rows[0] as any).id),
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const as = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminToken = jwt.sign(
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: Number((as.rows[0] as any).id),
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const s = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES ($1,$2,$2) RETURNING id`,
    [orgId, `${TAG}-sup`],
  );
  supplierId = Number(s.rows[0].id);

  // One override invoice per branch, both in this org and within the default
  // (no-filter) window.
  const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await pool.query(
    `INSERT INTO fin_purchase_invoices
       (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date,
        gross_amount, total_amount, status, three_way_match,
        match_overridden, override_reason, override_by, override_at)
     VALUES ($1,$2,$3,$3,$4,CURRENT_DATE,
             10000, 10000, 'approved', true,
             true, 'branch A override', $5, $6)`,
    [orgId, branchA, REF_A, supplierId, financeUserId, recent],
  );
  await pool.query(
    `INSERT INTO fin_purchase_invoices
       (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date,
        gross_amount, total_amount, status, three_way_match,
        match_overridden, override_reason, override_by, override_at)
     VALUES ($1,$2,$3,$3,$4,CURRENT_DATE,
             20000, 20000, 'approved', true,
             true, 'branch B override', $5, $6)`,
    [orgId, branchB, REF_B, supplierId, financeUserId, recent],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM fin_purchase_invoices WHERE invoice_number LIKE $1`, [`${TAG}%`]);
  await pool.query(`DELETE FROM fin_suppliers WHERE supplier_code LIKE $1`, [`${TAG}%`]);
  await exec(sql`DELETE FROM auth_sessions WHERE user_id IN (${financeUserId}, ${adminUserId})`);
  await exec(sql`DELETE FROM auth_users WHERE username LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_branches WHERE code LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_organizations WHERE short_code LIKE ${`${TAG}%`}`);
});

describe("override-history export honours branch / RBAC scope", () => {
  it("org_admin control sees BOTH branches' overrides (proves data exists)", async () => {
    const res = await request()
      .get("/api/finance/reports/override-history")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const refs = res.body.rows.map((r: any) => r.system_reference);
    expect(refs).toContain(REF_A);
    expect(refs).toContain(REF_B);
  });

  it("JSON: branch-scoped user only sees their own branch", async () => {
    const res = await request()
      .get("/api/finance/reports/override-history")
      .set("Authorization", `Bearer ${financeToken}`);
    expect(res.status).toBe(200);
    const refs = res.body.rows.map((r: any) => r.system_reference);
    expect(refs).toContain(REF_A);
    expect(refs).not.toContain(REF_B);
    // Every returned row belongs to branch A.
    for (const row of res.body.rows) {
      expect(row.branch_id).toBe(branchA);
    }
  });

  it("CSV: branch-scoped user only sees their own branch", async () => {
    const res = await request()
      .get("/api/finance/reports/override-history?format=csv")
      .set("Authorization", `Bearer ${financeToken}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    const body: string = res.text;
    expect(body).toContain(REF_A);
    expect(body).not.toContain(REF_B);
  });

  it("XLSX: branch-scoped user only sees their own branch", async () => {
    const res = await request()
      .get("/api/finance/reports/override-history?format=xlsx")
      .set("Authorization", `Bearer ${financeToken}`)
      .buffer(true)
      .parse(binaryParser);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/spreadsheetml/);

    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const ws = wb.getWorksheet("Override History")!;
    const cells: string[] = [];
    ws.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.value ?? ""))));
    const text = cells.join("|");
    expect(text).toContain(REF_A);
    expect(text).not.toContain(REF_B);
  });

  it("PDF: branch-scoped user only sees their own branch", async () => {
    const res = await request()
      .get("/api/finance/reports/override-history?format=pdf")
      .set("Authorization", `Bearer ${financeToken}`)
      .buffer(true)
      .parse(binaryParser);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/pdf/);
    expect(res.body.slice(0, 5).toString("latin1")).toBe("%PDF-");

    const text = extractPdfText(res.body);
    expect(text).toContain(REF_A);
    expect(text).not.toContain(REF_B);
  });

  it.each(["json", "csv", "xlsx", "pdf"])(
    "rejects an out-of-scope branch_id with 403 (format=%s)",
    async (format) => {
      const url =
        format === "json"
          ? `/api/finance/reports/override-history?branch_id=${branchB}`
          : `/api/finance/reports/override-history?branch_id=${branchB}&format=${format}`;
      const res = await request().get(url).set("Authorization", `Bearer ${financeToken}`);
      expect(res.status).toBe(403);
    },
  );

  it("allows an in-scope branch_id filter for the branch user", async () => {
    const res = await request()
      .get(`/api/finance/reports/override-history?branch_id=${branchA}`)
      .set("Authorization", `Bearer ${financeToken}`);
    expect(res.status).toBe(200);
    const refs = res.body.rows.map((r: any) => r.system_reference);
    expect(refs).toContain(REF_A);
    expect(refs).not.toContain(REF_B);
  });
});
