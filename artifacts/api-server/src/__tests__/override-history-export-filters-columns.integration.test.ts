import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import zlib from "zlib";

/**
 * Regression coverage for the override-history export's `columns` picker plus
 * the `from_date` / `to_date` / `supplier_id` / `override_by` filters
 * (`GET /api/finance/reports/override-history`).
 *
 * Task #786 only covered branch / RBAC scoping. This file proves the *other*
 * shared knobs stay in sync across formats:
 *
 *  1. The supplier / date / approver filters are applied once (before the
 *     format branch), so CSV, XLSX and PDF must all return the *same* filtered
 *     row set. A refactor that moved a filter into only one format branch
 *     (e.g. CSV honours `supplier_id` but XLSX ignores it) would desync them.
 *
 *  2. The `columns=` picker selects and orders the same columns in CSV and
 *     XLSX (they share COLUMN_DEFS / selectedColumns), and unknown keys are
 *     dropped safely (falling back to the default set when nothing valid
 *     remains). The PDF uses a fixed column layout and is intentionally not
 *     part of the picker.
 *
 * We seed one org / one branch (an org_admin views everything, so branch
 * scope never interferes) with five override invoices spread across two
 * suppliers, two approvers and several override dates, then assert the exact
 * set of invoice references each filter combination yields is identical for
 * all three export formats.
 */

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

// Keep the tag short: invoice refs are rendered into width-constrained,
// ellipsis-truncated PDF cells, so `${TAG}1` must fit fully to be asserted on.
const TAG = `ovf${process.pid}`.slice(0, 7);

let app: any;
let request: any;

let orgId = 0;
let branchId = 0;
let adminUserId = 0;
let userX = 0;
let userY = 0;
let supA = 0;
let supB = 0;
let adminToken = "";

// Invoice reference markers — one per seeded invoice.
const REF = {
  inv1: `${TAG}1`, // supA, userX, March (in window)
  inv2: `${TAG}2`, // supA, userY, March (in window)
  inv3: `${TAG}3`, // supB, userX, March (in window)
  inv4: `${TAG}4`, // supA, userX, January (out of window)
  inv5: `${TAG}5`, // supB, userY, June (out of window)
};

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

const ALL_REFS = Object.values(REF);

// Which of our known invoice refs appear in a raw CSV body.
function refsInCsv(body: string): Set<string> {
  return new Set(ALL_REFS.filter((ref) => body.includes(ref)));
}

// Which of our known invoice refs appear in an XLSX worksheet body.
async function refsInXlsx(buf: any): Promise<Set<string>> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.getWorksheet("Override History")!;
  const cells: string[] = [];
  ws.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.value ?? ""))));
  const text = cells.join("|");
  return new Set(ALL_REFS.filter((ref) => text.includes(ref)));
}

// Which of our known invoice refs appear in a PDF body.
function refsInPdf(buf: Buffer): Set<string> {
  const text = extractPdfText(buf);
  return new Set(ALL_REFS.filter((ref) => text.includes(ref)));
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

// Fetch the override-history export in all three file formats for the given
// query string and return the set of invoice refs each format actually
// rendered, so a caller can assert they agree.
async function refSetsForAllFormats(query: string): Promise<{ csv: Set<string>; xlsx: Set<string>; pdf: Set<string> }> {
  const sep = query ? "&" : "";

  const csvRes = await request()
    .get(`/api/finance/reports/override-history?${query}${sep}format=csv`)
    .set("Authorization", `Bearer ${adminToken}`);
  expect(csvRes.status).toBe(200);

  const xlsxRes = await request()
    .get(`/api/finance/reports/override-history?${query}${sep}format=xlsx`)
    .set("Authorization", `Bearer ${adminToken}`)
    .buffer(true)
    .parse(binaryParser);
  expect(xlsxRes.status).toBe(200);

  const pdfRes = await request()
    .get(`/api/finance/reports/override-history?${query}${sep}format=pdf`)
    .set("Authorization", `Bearer ${adminToken}`)
    .buffer(true)
    .parse(binaryParser);
  expect(pdfRes.status).toBe(200);

  return {
    csv: refsInCsv(csvRes.text),
    xlsx: await refsInXlsx(xlsxRes.body),
    pdf: refsInPdf(pdfRes.body),
  };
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

  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-b`}, ${`${TAG} B`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  // Org admin: sees all branches (scope === null), so branch scoping never
  // filters the seeded rows and the filter assertions are isolated.
  const au = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'Org Admin', ${`${TAG}-adm@example.com`}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminUserId = Number((au.rows[0] as any).id);

  // Two approvers, used as override_by values for the `override_by` filter.
  const ux = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-ux`}, 'x', 'Approver X', ${`${TAG}-ux@example.com`}, 'finance_manager', ${branchId}, true)
    RETURNING id
  `);
  userX = Number((ux.rows[0] as any).id);
  const uy = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-uy`}, 'x', 'Approver Y', ${`${TAG}-uy@example.com`}, 'finance_manager', ${branchId}, true)
    RETURNING id
  `);
  userY = Number((uy.rows[0] as any).id);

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

  // Two suppliers, used for the `supplier_id` filter.
  const sa = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES ($1,$2,$3) RETURNING id`,
    [orgId, `${TAG}-supA`, `${TAG}-CA`],
  );
  supA = Number(sa.rows[0].id);
  const sb = await pool.query(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code) VALUES ($1,$2,$3) RETURNING id`,
    [orgId, `${TAG}-supB`, `${TAG}-CB`],
  );
  supB = Number(sb.rows[0].id);

  // Five override invoices spread across suppliers / approvers / dates.
  const seed: Array<[string, number, number, string, number]> = [
    // [ref, supplier, override_by, override_at, amount]
    [REF.inv1, supA, userX, "2026-03-15T10:00:00Z", 10000],
    [REF.inv2, supA, userY, "2026-03-20T10:00:00Z", 11000],
    [REF.inv3, supB, userX, "2026-03-15T10:00:00Z", 12000],
    [REF.inv4, supA, userX, "2026-01-01T10:00:00Z", 13000],
    [REF.inv5, supB, userY, "2026-06-01T10:00:00Z", 14000],
  ];
  for (const [ref, sup, by, at, amt] of seed) {
    await pool.query(
      `INSERT INTO fin_purchase_invoices
         (org_id, branch_id, invoice_number, system_reference, supplier_id, invoice_date,
          gross_amount, total_amount, status, three_way_match,
          match_overridden, override_reason, override_by, override_at)
       VALUES ($1,$2,$3,$3,$4,($6::timestamptz)::date,
               $7,$7,'approved',true,
               true,'seed override',$5,$6)`,
      [orgId, branchId, ref, sup, by, at, amt],
    );
  }
});

afterAll(async () => {
  await pool.query(`DELETE FROM fin_purchase_invoices WHERE invoice_number LIKE $1`, [`${TAG}%`]);
  await pool.query(`DELETE FROM fin_suppliers WHERE supplier_code LIKE $1`, [`${TAG}%`]);
  await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
  await exec(sql`DELETE FROM auth_users WHERE username LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_branches WHERE code LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_organizations WHERE short_code LIKE ${`${TAG}%`}`);
});

describe("override-history export filters apply identically across CSV / XLSX / PDF", () => {
  it("control: no filter returns all five seeded overrides in every format", async () => {
    const sets = await refSetsForAllFormats("");
    const expected = new Set(ALL_REFS);
    expect(setsEqual(sets.csv, expected)).toBe(true);
    expect(setsEqual(sets.xlsx, expected)).toBe(true);
    expect(setsEqual(sets.pdf, expected)).toBe(true);
  });

  it("supplier_id filter narrows to one supplier identically in all formats", async () => {
    const sets = await refSetsForAllFormats(`supplier_id=${supA}`);
    // supA: inv1, inv2, inv4
    const expected = new Set([REF.inv1, REF.inv2, REF.inv4]);
    expect(setsEqual(sets.csv, expected)).toBe(true);
    expect(setsEqual(sets.xlsx, expected)).toBe(true);
    expect(setsEqual(sets.pdf, expected)).toBe(true);
  });

  it("from_date/to_date window narrows identically in all formats", async () => {
    const sets = await refSetsForAllFormats("from_date=2026-03-01&to_date=2026-03-31");
    // March overrides: inv1, inv2, inv3 (inv4=Jan, inv5=Jun excluded)
    const expected = new Set([REF.inv1, REF.inv2, REF.inv3]);
    expect(setsEqual(sets.csv, expected)).toBe(true);
    expect(setsEqual(sets.xlsx, expected)).toBe(true);
    expect(setsEqual(sets.pdf, expected)).toBe(true);
  });

  it("override_by (approver) filter narrows identically in all formats", async () => {
    const sets = await refSetsForAllFormats(`override_by=${userX}`);
    // userX: inv1, inv3, inv4
    const expected = new Set([REF.inv1, REF.inv3, REF.inv4]);
    expect(setsEqual(sets.csv, expected)).toBe(true);
    expect(setsEqual(sets.xlsx, expected)).toBe(true);
    expect(setsEqual(sets.pdf, expected)).toBe(true);
  });

  it("combined supplier_id + date + override_by filter resolves to the same single row in all formats", async () => {
    const sets = await refSetsForAllFormats(
      `supplier_id=${supA}&from_date=2026-03-01&to_date=2026-03-31&override_by=${userX}`,
    );
    // supA AND March AND userX => only inv1.
    const expected = new Set([REF.inv1]);
    expect(setsEqual(sets.csv, expected)).toBe(true);
    expect(setsEqual(sets.xlsx, expected)).toBe(true);
    expect(setsEqual(sets.pdf, expected)).toBe(true);
  });
});

describe("override-history export column picker (CSV / XLSX share COLUMN_DEFS)", () => {
  // Pull the ordered header labels from a CSV export's first line.
  async function csvHeaders(columns: string): Promise<string[]> {
    const res = await request()
      .get(`/api/finance/reports/override-history?format=csv&columns=${encodeURIComponent(columns)}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    // Strip the UTF-8 BOM, take the header line, split on commas (labels here
    // contain no commas so a plain split is safe).
    const firstLine = res.text.replace(/^\uFEFF/, "").split("\r\n")[0];
    return firstLine.split(",");
  }

  // Pull the ordered header labels from an XLSX export's first row.
  async function xlsxHeaders(columns: string): Promise<string[]> {
    const res = await request()
      .get(`/api/finance/reports/override-history?format=xlsx&columns=${encodeURIComponent(columns)}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .buffer(true)
      .parse(binaryParser);
    expect(res.status).toBe(200);
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    const ws = wb.getWorksheet("Override History")!;
    const headerRow = ws.getRow(1);
    const labels: string[] = [];
    headerRow.eachCell((cell) => labels.push(String(cell.value ?? "")));
    return labels;
  }

  it("selects and orders the requested columns identically in CSV and XLSX", async () => {
    const columns = "supplier_name,system_reference,total_amount";
    const csv = await csvHeaders(columns);
    const xlsx = await xlsxHeaders(columns);
    // Order honours the requested order, not the canonical default order.
    expect(csv).toEqual(["Supplier", "Invoice Reference", "Invoice Total"]);
    expect(xlsx).toEqual(["Supplier", "Invoice Reference", "Invoice Total"]);
    expect(csv).toEqual(xlsx);
  });

  it("drops unknown column keys but keeps the valid ones (CSV and XLSX agree)", async () => {
    const columns = "supplier_name,bogus_col,system_reference,not_a_column";
    const csv = await csvHeaders(columns);
    const xlsx = await xlsxHeaders(columns);
    expect(csv).toEqual(["Supplier", "Invoice Reference"]);
    expect(xlsx).toEqual(["Supplier", "Invoice Reference"]);
  });

  it("de-duplicates repeated column keys (CSV and XLSX agree)", async () => {
    const columns = "system_reference,supplier_name,system_reference";
    const csv = await csvHeaders(columns);
    const xlsx = await xlsxHeaders(columns);
    expect(csv).toEqual(["Invoice Reference", "Supplier"]);
    expect(xlsx).toEqual(["Invoice Reference", "Supplier"]);
  });

  it("falls back to the default column set when no valid keys remain", async () => {
    const columns = "bogus_col,not_a_column";
    const csv = await csvHeaders(columns);
    const xlsx = await xlsxHeaders(columns);
    const DEFAULT_LABELS = [
      "Invoice Reference",
      "Invoice Number",
      "Supplier Code",
      "Supplier",
      "Branch",
      "Invoice Date",
      "Invoice Total",
      "Breach Value",
      "Match Status",
      "Approver",
      "Overridden At",
      "Override Reason",
    ];
    expect(csv).toEqual(DEFAULT_LABELS);
    expect(xlsx).toEqual(DEFAULT_LABELS);
  });
});
