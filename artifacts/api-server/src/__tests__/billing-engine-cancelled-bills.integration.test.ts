import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #224: Cancelled-bills view for the staff billing UI.
 *
 * Exercises the staff `/api/billing/engine/bills` route in its
 * cancelled-history mode and the new cancellation-categories vocabulary
 * endpoint that powers the filter dropdown:
 *
 *   GET /api/billing/engine/bills?status=cancelled            -> only cancelled rows
 *   GET /api/billing/engine/bills?status=cancelled&category=X -> further filtered
 *   GET /api/billing/engine/bills?category=X                  -> implies cancelled
 *   GET /api/billing/engine/bills?category=garbage            -> 400 with allow-list
 *   GET /api/billing/engine/cancellation-categories           -> built-in + custom
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__bec__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_224;

let branchId = 0;
let patientId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";
let mappingId = 0;
const seededBillIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function insertBill(opts: {
  cancelled?: boolean;
  reason?: string | null;
  category?: string | null;
}): Promise<number> {
  const billNumber = `${TAG}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status,
      is_cancelled, cancellation_reason, cancellation_category,
      cancelled_by, cancelled_at
    )
    VALUES (
      ${ORG_ID}, ${branchId}, ${billNumber}, ${patientId}, 'opd',
      '[]'::jsonb, 500, 500, 0, 500,
      ${opts.cancelled ? "refunded" : "pending"},
      ${opts.cancelled ?? false},
      ${opts.reason ?? null},
      ${opts.category ?? null},
      ${opts.cancelled ? adminUserId : null},
      ${opts.cancelled ? sql`NOW()` : sql`NULL`}
    ) RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededBillIds.push(id);
  return id;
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

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const u = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-adm`}, 'x', ${`${TAG}-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number((u.rows[0] as any).id);
  const s = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((s.rows[0] as any).id);
  adminToken = jwt.sign(
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminSessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`}, 'Test', 'Cancelled', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);

  // Seed a per-org custom category so we can prove the endpoint surfaces
  // both the built-in vocabulary AND admin-defined categories.
  const {
    bootstrapCancellationCategoryMappings,
    createMapping,
    _resetCacheForTests,
  } = await import("../services/public-api/cancellation-categories");
  await bootstrapCancellationCategoryMappings();
  await exec(sql`
    DELETE FROM cancellation_category_mappings WHERE org_id = ${ORG_ID}
  `);
  _resetCacheForTests();
  const mapping = await createMapping({
    orgId: ORG_ID,
    phrase: "rebilled-task-224",
    category: "re_billed_t224",
    createdBy: adminUserId,
  });
  mappingId = mapping.id;

  // Seed one open + two cancelled bills with distinct categories.
  await insertBill({ cancelled: false });
  await insertBill({
    cancelled: true,
    reason: "duplicate of yesterday's bill",
    category: "duplicate",
  });
  await insertBill({
    cancelled: true,
    reason: "patient was rebilled-task-224 under correct MRN",
    category: "re_billed_t224",
  });
});

afterAll(async () => {
  try {
    if (seededBillIds.length) {
      await exec(sql`
        DELETE FROM patient_bills WHERE id = ANY(${seededBillIds})
      `);
    }
    if (mappingId) {
      await exec(sql`
        DELETE FROM cancellation_category_mappings WHERE id = ${mappingId}
      `);
    }
  } catch {}
});

describe("Task #224: cancelled-bills view + categories endpoint", () => {
  it("GET /billing/engine/cancellation-categories returns built-in + custom vocabulary", async () => {
    const r = await request()
      .get("/api/billing/engine/cancellation-categories")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.builtin)).toBe(true);
    expect(r.body.builtin).toEqual(
      expect.arrayContaining([
        "duplicate",
        "appointment_cancelled",
        "patient_request",
        "other",
      ]),
    );
    expect(Array.isArray(r.body.custom)).toBe(true);
    expect(r.body.custom).toContain("re_billed_t224");
    // The custom slot should not duplicate built-ins.
    for (const c of r.body.custom) {
      expect(r.body.builtin).not.toContain(c);
    }
  });

  it("GET /billing/engine/bills?status=cancelled returns only cancelled rows with category + canceller", async () => {
    const r = await request()
      .get("/api/billing/engine/bills?status=cancelled&limit=200")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const rows = (r.body.bills as any[]).filter((b) =>
      String(b.bill_number || "").startsWith(TAG),
    );
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(row.is_cancelled).toBe(true);
      expect(row.cancellation_category).toBeTruthy();
      expect(row.cancellation_reason).toBeTruthy();
      expect(row.cancelled_by_name).toBe(`${TAG}-adm`);
    }
  });

  it("GET /billing/engine/bills?status=cancelled&category=duplicate filters to that category only", async () => {
    const r = await request()
      .get("/api/billing/engine/bills?status=cancelled&category=duplicate&limit=200")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const rows = (r.body.bills as any[]).filter((b) =>
      String(b.bill_number || "").startsWith(TAG),
    );
    expect(rows.length).toBe(1);
    expect(rows[0].cancellation_category).toBe("duplicate");
  });

  it("GET /billing/engine/bills?category=re_billed_t224 (no status) implies cancelled-only filter", async () => {
    const r = await request()
      .get("/api/billing/engine/bills?category=re_billed_t224&limit=200")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const rows = (r.body.bills as any[]).filter((b) =>
      String(b.bill_number || "").startsWith(TAG),
    );
    expect(rows.length).toBe(1);
    expect(rows[0].is_cancelled).toBe(true);
    expect(rows[0].cancellation_category).toBe("re_billed_t224");
  });

  it("GET /billing/engine/bills?category=garbage 400s with the allow-list", async () => {
    const r = await request()
      .get("/api/billing/engine/bills?category=not-a-real-category")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid category");
    expect(Array.isArray(r.body.allowed)).toBe(true);
    expect(r.body.allowed).toEqual(
      expect.arrayContaining(["duplicate", "re_billed_t224"]),
    );
  });

  it("GET /billing/engine/bills (no status) excludes cancelled rows by default", async () => {
    const r = await request()
      .get("/api/billing/engine/bills?limit=200")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const cancelledFromTag = (r.body.bills as any[]).filter(
      (b) => String(b.bill_number || "").startsWith(TAG) && b.is_cancelled,
    );
    expect(cancelledFromTag.length).toBe(0);
  });
});

describe("Task #829: cancelled-bills CSV export", () => {
  function parseCsv(body: string): { header: string[]; rows: string[][] } {
    const noBom = body.replace(/^\ufeff/, "").trim();
    const lines = noBom.split("\n");
    // Minimal RFC-4180 field splitter (handles quoted commas / doubled quotes).
    const split = (line: string): string[] => {
      const out: string[] = [];
      let cur = "";
      let inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQ) {
          if (ch === '"') {
            if (line[i + 1] === '"') { cur += '"'; i++; }
            else inQ = false;
          } else cur += ch;
        } else if (ch === '"') inQ = true;
        else if (ch === ",") { out.push(cur); cur = ""; }
        else cur += ch;
      }
      out.push(cur);
      return out;
    };
    return { header: split(lines[0]), rows: lines.slice(1).map(split) };
  }

  it("streams text/csv with BOM, stamped filename, and the on-screen columns", async () => {
    const r = await request()
      .get("/api/billing/engine/bills?status=cancelled&format=csv")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/csv/);
    expect(r.headers["content-disposition"]).toMatch(
      /attachment;\s*filename="cancelled-bills-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const body: string = r.text;
    expect(body.charCodeAt(0)).toBe(0xfeff);
    const { header, rows } = parseCsv(body);
    expect(header).toEqual([
      "Bill #", "Patient", "MRN", "Cancelled By", "Category", "Reason", "Cancelled Date",
    ]);
    const ours = rows.filter((c) => c[0].startsWith(TAG));
    // Both cancelled bills, ignoring pagination (no LIMIT 50 truncation).
    expect(ours.length).toBe(2);
    for (const c of ours) {
      expect(c[1]).toBe("Test Cancelled");
      expect(c[2]).toBe(`${TAG}-pt`);
      expect(c[3]).toBe(`${TAG}-adm`);
      // Cancelled Date is a parseable ISO timestamp.
      expect(Number.isNaN(Date.parse(c[6]))).toBe(false);
    }
    // Category labels are the title-cased resolved labels, not raw slugs.
    const labels = ours.map((c) => c[4]).sort();
    expect(labels).toEqual(["Duplicate", "Re billed t224"]);
  });

  it("respects the active category filter", async () => {
    const r = await request()
      .get("/api/billing/engine/bills?status=cancelled&category=duplicate&format=csv")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const { rows } = parseCsv(r.text);
    const ours = rows.filter((c) => c[0].startsWith(TAG));
    expect(ours.length).toBe(1);
    expect(ours[0][4]).toBe("Duplicate");
  });

  it("rejects format=csv outside the cancelled view with 400", async () => {
    const r = await request()
      .get("/api/billing/engine/bills?status=paid&format=csv")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/cancelled/i);
  });

  it("respects the date range (future-from window excludes today's rows)", async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const r = await request()
      .get(`/api/billing/engine/bills?status=cancelled&format=csv&fromDate=${tomorrow}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    const { rows } = parseCsv(r.text);
    const ours = rows.filter((c) => c[0].startsWith(TAG));
    expect(ours.length).toBe(0);
  });
});
