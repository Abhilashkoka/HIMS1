import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import supertest from "supertest";

import { getVcAiToggles, updateVcAiToggles } from "../services/vc/settings";
import inventoryRouter from "../routes/inventory";

/**
 * Task #1177 — Prove org_settings reads/writes stay isolated when the
 * surrogate `id` PK and the multi-tenant `org_id` deliberately differ.
 *
 * Task #1148 switched every reader/writer to key on `org_settings.org_id`.
 * The pre-existing suite only ever exercised the single-tenant default
 * where `id == org_id == 1`, so a regression that re-introduced an
 * `id`-based lookup would still pass. This file seeds two rows with
 * mismatched id/org_id pairs (id=11770042/org_id=11770007 and
 * id=11770043/org_id=11770009) and confirms four representative call
 * sites — one VC settings helper, one admin route, the inventory PDF
 * letterhead query, and the billing-engine receipt letterhead JOIN —
 * each return the row matching `org_id`, never the row matching `id`.
 */

const TAG = `os1177_${process.pid.toString(36)}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

// IDs chosen well above the seeded sequence for both columns so the
// mismatch is unambiguous: a regression that swaps `org_id` for `id`
// would resolve to the OTHER tenant's row, not "no row".
const ROW_A_ID = 11770042;
const ROW_A_ORG_ID = 11770007;
const ROW_A_NAME = `${TAG} Tenant Seven Hospital`;
// Inventory PDF rendering uses `gstin` (a real column on org_settings)
// rather than `org_name` for letterhead — the existing template reads
// `org.organization_name || "Hospital"` which is the wrong column and
// always falls back to "Hospital". `gstin` is the only org_settings
// field actually surfaced in the rendered HTML, so the inventory route
// assertions key on it instead. Each tenant gets a uniquely tagged
// GSTIN so a wrong-row read is unambiguous.
const ROW_A_GSTIN = `07AAA${TAG.slice(-6)}A1Z5`.slice(0, 15);

const ROW_B_ID = 11770043;
const ROW_B_ORG_ID = 11770009;
const ROW_B_NAME = `${TAG} Tenant Nine Hospital`;
const ROW_B_GSTIN = `09BBB${TAG.slice(-6)}B2Z6`.slice(0, 15);

let app: Express;
let request: () => ReturnType<typeof supertest>;

let branchId = 0;
let patientId = 0;
let billId = 0;
let receiptId = 0;
let vendorId = 0;
let itemId = 0;
let poId = 0;
let poItemId = 0;
let inventoryTestApp: Express;
let inventoryRequest: () => ReturnType<typeof supertest>;

let adminUserAId = 0;
let adminSessionAId = 0;
let adminTokenA = "";
let adminUserBId = 0;
let adminSessionBId = 0;
let adminTokenB = "";

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }
async function execId(q: ReturnType<typeof sql>): Promise<number> {
  const r = (await db.execute(q)) as unknown as { rows: { id: number }[] };
  return Number(r.rows[0]!.id);
}

function tokenFor(userId: number, sessionId: number, orgId: number): string {
  return jwt.sign(
    { userId, username: `${TAG}-u${orgId}`, role: "org_admin", branchId: null, sessionId, orgId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  // Clear any leftovers from a previous failed run.
  await exec(sql`
    DELETE FROM org_settings
    WHERE id IN (${ROW_A_ID}, ${ROW_B_ID})
       OR org_id IN (${ROW_A_ORG_ID}, ${ROW_B_ORG_ID})
  `);

  // Seed two rows whose `id` and `org_id` deliberately diverge AND
  // are deliberately swapped relative to each other: tenant 7's
  // surrogate PK (42) is closer in value to tenant 9's org_id, so a
  // regression that keys on `id` will not accidentally land on the
  // right row.
  await exec(sql`
    INSERT INTO org_settings (id, org_id, org_name, gstin, vc_ai_smart_triage)
    VALUES (${ROW_A_ID}, ${ROW_A_ORG_ID}, ${ROW_A_NAME}, ${ROW_A_GSTIN}, FALSE)
  `);
  await exec(sql`
    INSERT INTO org_settings (id, org_id, org_name, gstin, vc_ai_smart_triage)
    VALUES (${ROW_B_ID}, ${ROW_B_ORG_ID}, ${ROW_B_NAME}, ${ROW_B_GSTIN}, TRUE)
  `);

  // Seed the bare minimum support fixtures the billing-engine receipt
  // JOIN needs. ORG_ID on patient_bills/payment_receipts is whatever
  // the legacy default is — the receipt route's letterhead JOIN keys
  // on `req.user.orgId` (NOT the receipt's org_id), so we deliberately
  // store the receipt under org_id=1 to prove the letterhead column
  // still tracks the JWT's tenant rather than the receipt's tenant.
  branchId = await execId(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true)
    RETURNING id
  `);
  patientId = await execId(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${TAG}-pt`.slice(0, 20)}, 'Org', 'Iso', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  billId = await execId(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status
    )
    VALUES (
      1, ${branchId}, ${`${TAG}-bn`.slice(0, 30)}, ${patientId}, 'opd',
      '[]'::jsonb, 100, 100, 100, 0, 'paid'
    )
    RETURNING id
  `);
  receiptId = await execId(sql`
    INSERT INTO payment_receipts (
      org_id, branch_id, receipt_number, bill_id, patient_id,
      payment_mode, amount
    )
    VALUES (
      1, ${branchId}, ${`${TAG}-rc`.slice(0, 30)}, ${billId}, ${patientId},
      'cash', '100'
    )
    RETURNING id
  `);

  // Inventory PDF route fixtures: vendor → item → PO → PO item.
  vendorId = await execId(sql`
    INSERT INTO inv_vendors (name, phone, email, gstin, address, is_active)
    VALUES (${`${TAG} Vendor`}, '0000', 'v@test.local', '22AAAAA0000A1Z5', 'Vendor address', true)
    RETURNING id
  `);
  itemId = await execId(sql`
    INSERT INTO inv_items (item_code, name, unit_of_measure)
    VALUES (${`${TAG}-it`.slice(0, 30)}, ${`${TAG} Item`}, 'Nos')
    RETURNING id
  `);
  poId = await execId(sql`
    INSERT INTO inv_purchase_orders
      (po_number, branch_id, vendor_id, order_date, status, total_amount, gst_amount, grand_total)
    VALUES (${`${TAG}-po`.slice(0, 30)}, ${branchId}, ${vendorId},
            CURRENT_DATE, 'approved', '100', '18', '118')
    RETURNING id
  `);
  poItemId = await execId(sql`
    INSERT INTO inv_po_items
      (po_id, item_id, quantity, unit_rate, gst_rate, gst_amount, total_amount)
    VALUES (${poId}, ${itemId}, 1, '100', '18', '18', '118')
    RETURNING id
  `);

  // The inventory PDF endpoint is registered as a GET and the inventory
  // router intentionally skips `requireAuth` for safe methods (so a
  // browser print can hit it). That means `req.user` is never populated
  // on the production app for this endpoint, and we cannot drive the
  // route's two tenant codepaths via JWTs alone. To still exercise the
  // ACTUAL route handler — including its `req.user?.orgId ?? 1` fallback
  // and its `org_settings WHERE org_id = $1` query — we mount the same
  // router on a small test-only Express app and inject `req.user.orgId`
  // from a custom header. A regression that re-keys the letterhead
  // SELECT on `id` instead of `org_id` would resolve to a different row
  // (or to no row), and the assertions below would fail.
  inventoryTestApp = express();
  inventoryTestApp.use(express.json());
  inventoryTestApp.use((req: Request, _res: Response, next: NextFunction) => {
    const raw = req.headers["x-test-org-id"];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === "string" && /^\d+$/.test(value)) {
      (req as any).user = { orgId: Number(value), userId: 0, role: "org_admin" };
    }
    next();
  });
  // The inventory router registers its routes at absolute paths
  // (`/inventory/...`) so we mount at `/api`, mirroring how the main
  // app mounts the master router.
  inventoryTestApp.use("/api", inventoryRouter);
  inventoryRequest = () => supertest(inventoryTestApp);

  // Two org_admin users — one whose JWT carries orgId=ROW_A_ORG_ID and
  // one whose JWT carries orgId=ROW_B_ORG_ID. requireAuth checks the
  // session row but org_admin bypasses RBAC, so no role/grant seeding
  // is needed (the setup.ts mock keeps the rest of the chain happy).
  adminUserAId = await execId(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-uA`}, 'x', ${`${TAG}-uA`}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminSessionAId = await execId(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserAId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  adminTokenA = tokenFor(adminUserAId, adminSessionAId, ROW_A_ORG_ID);

  adminUserBId = await execId(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-uB`}, 'x', ${`${TAG}-uB`}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminSessionBId = await execId(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserBId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  adminTokenB = tokenFor(adminUserBId, adminSessionBId, ROW_B_ORG_ID);
});

afterAll(async () => {
  if (receiptId) await exec(sql`DELETE FROM payment_receipts WHERE id = ${receiptId}`).catch(() => {});
  if (billId)    await exec(sql`DELETE FROM patient_bills WHERE id = ${billId}`).catch(() => {});
  if (poItemId)  await exec(sql`DELETE FROM inv_po_items WHERE id = ${poItemId}`).catch(() => {});
  if (poId)      await exec(sql`DELETE FROM inv_purchase_orders WHERE id = ${poId}`).catch(() => {});
  if (itemId)    await exec(sql`DELETE FROM inv_items WHERE id = ${itemId}`).catch(() => {});
  if (vendorId)  await exec(sql`DELETE FROM inv_vendors WHERE id = ${vendorId}`).catch(() => {});
  if (patientId) await exec(sql`DELETE FROM patients WHERE id = ${patientId}`).catch(() => {});
  if (adminSessionAId) await exec(sql`DELETE FROM auth_sessions WHERE id = ${adminSessionAId}`).catch(() => {});
  if (adminSessionBId) await exec(sql`DELETE FROM auth_sessions WHERE id = ${adminSessionBId}`).catch(() => {});
  if (adminUserAId)    await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserAId}`).catch(() => {});
  if (adminUserBId)    await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserBId}`).catch(() => {});
  if (branchId)        await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`).catch(() => {});
  await exec(sql`
    DELETE FROM org_settings
    WHERE id IN (${ROW_A_ID}, ${ROW_B_ID})
       OR org_id IN (${ROW_A_ORG_ID}, ${ROW_B_ORG_ID})
  `).catch(() => {});
});

describe("Task #1177: org_settings stays isolated when id and org_id diverge", () => {
  it("seed sanity: both rows exist and id != org_id for each", async () => {
    const r = await exec(sql`
      SELECT id, org_id, org_name FROM org_settings
      WHERE org_id IN (${ROW_A_ORG_ID}, ${ROW_B_ORG_ID})
      ORDER BY org_id
    `);
    const rows = (r as any).rows as Array<{ id: number; org_id: number; org_name: string }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: ROW_A_ID, org_id: ROW_A_ORG_ID, org_name: ROW_A_NAME });
    expect(rows[1]).toMatchObject({ id: ROW_B_ID, org_id: ROW_B_ORG_ID, org_name: ROW_B_NAME });
    // Hard guard: a regression that re-keys on `id` would silently swap
    // tenants. The numeric distance below makes that swap visible.
    expect(rows[0].id).not.toBe(rows[0].org_id);
    expect(rows[1].id).not.toBe(rows[1].org_id);
  });

  it("getVcAiToggles(orgId) returns the row keyed by org_id, not id", async () => {
    // Row A was seeded with vc_ai_smart_triage = FALSE; Row B with TRUE.
    // A regression that re-keyed on `id` would resolve org_id=7 to the
    // wrong row (or to no row, depending on which fallback fires) and
    // surface the wrong toggle value here.
    const a = await getVcAiToggles(ROW_A_ORG_ID);
    expect(a.vcAiSmartTriage).toBe(false);
    const b = await getVcAiToggles(ROW_B_ORG_ID);
    expect(b.vcAiSmartTriage).toBe(true);

    // Confirm the writer side stays scoped too: flipping tenant A must
    // NOT mutate tenant B's row.
    await updateVcAiToggles(ROW_A_ORG_ID, { toggles: { vcAiSmartTriage: true } });
    const a2 = await getVcAiToggles(ROW_A_ORG_ID);
    const b2 = await getVcAiToggles(ROW_B_ORG_ID);
    expect(a2.vcAiSmartTriage).toBe(true);
    expect(b2.vcAiSmartTriage).toBe(true); // unchanged
    // Restore so other tests see deterministic state.
    await updateVcAiToggles(ROW_A_ORG_ID, { toggles: { vcAiSmartTriage: false } });
  });

  it("GET /admin/org returns the row keyed by JWT orgId, not by id", async () => {
    const ra = await request().get("/api/admin/org").set("Authorization", `Bearer ${adminTokenA}`);
    expect(ra.status).toBe(200);
    expect(ra.body).not.toBeNull();
    expect(ra.body.orgId).toBe(ROW_A_ORG_ID);
    expect(ra.body.orgName).toBe(ROW_A_NAME);

    const rb = await request().get("/api/admin/org").set("Authorization", `Bearer ${adminTokenB}`);
    expect(rb.status).toBe(200);
    expect(rb.body).not.toBeNull();
    expect(rb.body.orgId).toBe(ROW_B_ORG_ID);
    expect(rb.body.orgName).toBe(ROW_B_NAME);
  });

  it("inventory PDF route renders the letterhead keyed by caller orgId, not by org_settings.id", async () => {
    // Drives the actual `/inventory/purchase-orders/:id/pdf` handler
    // from `routes/inventory.ts` (~line 1556). The handler reads
    // `req.user?.orgId ?? 1` and then does `SELECT * FROM org_settings
    // WHERE org_id = $1`. The test app injects `req.user.orgId` from
    // the X-Test-Org-Id header so we can drive both tenant codepaths
    // through the real route. A regression that re-keys the query on
    // `id` (or pins `org_id = 1`) would render the wrong tenant's
    // org_name in the rendered HTML and these assertions would fail.
    const ra = await inventoryRequest()
      .get(`/api/inventory/purchase-orders/${poId}/pdf`)
      .set("X-Test-Org-Id", String(ROW_A_ORG_ID));
    expect(ra.status).toBe(200);
    expect(ra.text).toContain(ROW_A_GSTIN);
    expect(ra.text).not.toContain(ROW_B_GSTIN);

    const rb = await inventoryRequest()
      .get(`/api/inventory/purchase-orders/${poId}/pdf`)
      .set("X-Test-Org-Id", String(ROW_B_ORG_ID));
    expect(rb.status).toBe(200);
    expect(rb.text).toContain(ROW_B_GSTIN);
    expect(rb.text).not.toContain(ROW_A_GSTIN);
  });

  it("billing-engine receipt JOIN renders the letterhead keyed by JWT orgId, not by id", async () => {
    // Same receipt row hit twice with two different JWTs. The receipt
    // itself is org_id=1, but the letterhead columns must follow the
    // caller's JWT orgId (this is what the LEFT JOIN org_settings os
    // ON os.org_id = ${receiptOrgId} enforces). A regression that
    // joined on `os.id = 1` (the legacy hardcode) or on `os.id =
    // ${receiptOrgId}` would surface either a single fixed letterhead
    // or the wrong tenant's letterhead here.
    const ra = await request()
      .get(`/api/billing/engine/receipts/${receiptId}`)
      .set("Authorization", `Bearer ${adminTokenA}`);
    expect(ra.status).toBe(200);
    expect(ra.body.org_name).toBe(ROW_A_NAME);

    const rb = await request()
      .get(`/api/billing/engine/receipts/${receiptId}`)
      .set("Authorization", `Bearer ${adminTokenB}`);
    expect(rb.status).toBe(200);
    expect(rb.body.org_name).toBe(ROW_B_NAME);
  });
});
