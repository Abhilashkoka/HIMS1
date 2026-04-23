import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Task #212: Cover the new `category=` query param on GET /api/v1/bills.
 *
 * Drives the actual HTTP route end-to-end through the public-api router,
 * authenticating with a real `public_api_keys` row, and asserts:
 *   1. A valid built-in category narrows results to that bucket only and
 *      implicitly restricts to cancelled bills.
 *   2. An admin-defined custom category (via `cancellation_category_mappings`)
 *      is accepted as a valid value.
 *   3. An invalid category returns 400 and lists the allowed vocabulary
 *      (built-ins + the org's custom categories).
 *   4. Tenant scoping is preserved — an API key for org A never sees
 *      bills belonging to org B even when both share the same category.
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__billscat__${process.pid}`;
const ORG_A = 90001;
const ORG_B = 90002;

let branchAId = 0;
let branchBId = 0;
let patientAId = 0;
let patientBId = 0;
let apiKeyA = "";
let apiKeyB = "";

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function insertBill(opts: {
  orgId: number;
  branchId: number;
  patientId: number;
  cancelled: boolean;
  category?: string | null;
  reason?: string | null;
}): Promise<number> {
  const cancelled = opts.cancelled;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status,
      is_cancelled, cancellation_reason, cancellation_category
    )
    VALUES (
      ${opts.orgId}, ${opts.branchId},
      ${`bc-${opts.orgId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`},
      ${opts.patientId}, 'opd', '[]'::jsonb, 500, 500, 0, 500, 'pending',
      ${cancelled}, ${opts.reason ?? null}, ${opts.category ?? null}
    ) RETURNING id
  `);
  return Number((r.rows[0] as any).id);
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

  // Make sure the cancellation_category column exists on patient_bills (the
  // production boot path runs the same backfill helper).
  const { backfillBillCancellationCategories } = await import(
    "../services/cancellation-category-backfill"
  );
  await backfillBillCancellationCategories();

  // Two branches in two different orgs to drive the tenant-scoping case.
  const ba = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-A`}, ${`${TAG} A`}, 'branch', true) RETURNING id
  `);
  branchAId = Number((ba.rows[0] as any).id);
  const bb = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-B`}, ${`${TAG} B`}, 'branch', true) RETURNING id
  `);
  branchBId = Number((bb.rows[0] as any).id);

  const pa = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pA`}, 'Pat', 'A', '1990-01-01', 'M', '0000000001', 'active', ${branchAId})
    RETURNING id
  `);
  patientAId = Number((pa.rows[0] as any).id);
  const pb = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pB`}, 'Pat', 'B', '1990-01-01', 'M', '0000000002', 'active', ${branchBId})
    RETURNING id
  `);
  patientBId = Number((pb.rows[0] as any).id);

  // One API key per org, both org-wide (branchId=null) so the route's
  // org-only branch filter applies and we isolate the tenant-scoping
  // assertion to the org_id check alone.
  const { createApiKey } = await import("../services/public-api/api-keys");
  const ka = await createApiKey({
    orgId: ORG_A, branchId: null, name: `${TAG}-A`, scopes: ["bills:read"],
  });
  apiKeyA = ka.fullKey;
  const kb = await createApiKey({
    orgId: ORG_B, branchId: null, name: `${TAG}-B`, scopes: ["bills:read"],
  });
  apiKeyB = kb.fullKey;
});

describe("Task #212: GET /api/v1/bills?category= filter", () => {
  it("(1) a valid built-in category narrows to cancelled bills in that bucket", async () => {
    // Two cancelled bills in the same org, different categories, plus one
    // non-cancelled control row that should never appear.
    const dupId = await insertBill({
      orgId: ORG_A, branchId: branchAId, patientId: patientAId,
      cancelled: true, category: "duplicate", reason: "duplicate bill",
    });
    const apptId = await insertBill({
      orgId: ORG_A, branchId: branchAId, patientId: patientAId,
      cancelled: true, category: "appointment_cancelled",
      reason: "appointment cancelled",
    });
    const liveId = await insertBill({
      orgId: ORG_A, branchId: branchAId, patientId: patientAId,
      cancelled: false,
    });

    const r = await request()
      .get("/api/v1/bills?category=duplicate&limit=200")
      .set("X-Api-Key", apiKeyA);
    expect(r.status).toBe(200);
    const ids = (r.body.data as Array<{ id: number; cancellation_category: string; is_cancelled: boolean }>);
    const seen = ids.find((row) => row.id === dupId);
    expect(seen).toBeDefined();
    expect(seen!.cancellation_category).toBe("duplicate");
    expect(seen!.is_cancelled).toBe(true);
    // Other-category and non-cancelled rows from the same org must NOT appear.
    expect(ids.find((row) => row.id === apptId)).toBeUndefined();
    expect(ids.find((row) => row.id === liveId)).toBeUndefined();
    // Every row returned must match the requested category.
    for (const row of ids) {
      expect(row.cancellation_category).toBe("duplicate");
      expect(row.is_cancelled).toBe(true);
    }
  });

  it("(2) an admin-defined custom category is accepted", async () => {
    const { createMapping } = await import(
      "../services/public-api/cancellation-categories"
    );
    await createMapping({
      orgId: ORG_A, phrase: `${TAG}-rebilled`, category: "re_billed",
    });
    const customId = await insertBill({
      orgId: ORG_A, branchId: branchAId, patientId: patientAId,
      cancelled: true, category: "re_billed", reason: `${TAG}-rebilled today`,
    });

    const r = await request()
      .get("/api/v1/bills?category=re_billed&limit=200")
      .set("X-Api-Key", apiKeyA);
    expect(r.status).toBe(200);
    const rows = r.body.data as Array<{ id: number; cancellation_category: string }>;
    expect(rows.find((row) => row.id === customId)).toBeDefined();
    for (const row of rows) {
      expect(row.cancellation_category).toBe("re_billed");
    }
  });

  it("(3) an invalid category returns 400 with the allowed vocabulary", async () => {
    // Register an org-specific custom category here (rather than relying on
    // the mapping created in test 2) so this case stands on its own.
    const { createMapping } = await import(
      "../services/public-api/cancellation-categories"
    );
    await createMapping({
      orgId: ORG_A, phrase: `${TAG}-walked-out`, category: "walked_out",
    });

    const r = await request()
      .get("/api/v1/bills?category=not_a_real_category")
      .set("X-Api-Key", apiKeyA);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid category");
    expect(Array.isArray(r.body.allowed)).toBe(true);
    // Built-ins are always present.
    for (const c of ["duplicate", "appointment_cancelled", "patient_request", "other"]) {
      expect(r.body.allowed).toContain(c);
    }
    // The org's own custom mapping is included too.
    expect(r.body.allowed).toContain("walked_out");
  });

  it("(4) tenant scoping is preserved: org A's key never sees org B's bills", async () => {
    const orgBBillId = await insertBill({
      orgId: ORG_B, branchId: branchBId, patientId: patientBId,
      cancelled: true, category: "duplicate", reason: "duplicate bill in org B",
    });

    // Org A's key, asking for the same category, must NOT see org B's row.
    const ra = await request()
      .get("/api/v1/bills?category=duplicate&limit=200")
      .set("X-Api-Key", apiKeyA);
    expect(ra.status).toBe(200);
    const aIds = (ra.body.data as Array<{ id: number }>).map((r) => r.id);
    expect(aIds).not.toContain(orgBBillId);

    // Org B's key sees its own row.
    const rb = await request()
      .get("/api/v1/bills?category=duplicate&limit=200")
      .set("X-Api-Key", apiKeyB);
    expect(rb.status).toBe(200);
    const bIds = (rb.body.data as Array<{ id: number }>).map((r) => r.id);
    expect(bIds).toContain(orgBBillId);
  });
});
