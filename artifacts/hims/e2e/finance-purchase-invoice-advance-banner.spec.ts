import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

/**
 * Task #857: End-to-end check for the supplier-advances banner on the
 * Purchase Invoice review panel (added by Task #779).
 *
 * Task #779 surfaces a supplier's approved, still-outstanding advance
 * payments directly on the three-way-match review panel so an accountant
 * can apply one against the invoice in a single click — instead of leaving
 * for the Vendor Payments tab. The banner only renders when the selected
 * invoice's supplier has at least one approved advance with remaining
 * balance, and the "Apply" button settles min(remaining advance, invoice
 * outstanding) via POST /finance/vendor-payments/:id/settle.
 *
 * A unit/integration test can pin the settle invariants (see
 * artifacts/api-server/src/__tests__/vendor-advance-settle.integration.test.ts),
 * but only an e2e run proves the real wiring: the banner querying the
 * supplier's approved advances, rendering the advance number + remaining
 * balance, the Apply click hitting the settle route, and the in-place
 * refresh of BOTH the advance's remaining balance and the invoice's
 * outstanding balance afterwards.
 *
 * SEEDING STRATEGY
 * ----------------
 * Finance posting needs a fully bootstrapped chart of accounts (1150
 * "Advance to Suppliers", 2101 "Accounts Payable", a bank account) plus an
 * open financial period. The API server seeds all of that for org 1 on
 * boot, so this spec seeds against ORG 1 rather than a throwaway org (which
 * would have no accounts/period). We create only the throwaway tenants of
 * org 1 — a branch, a supplier, and an org_admin — directly in the DB, then
 * seed the advance + draft invoice through the REAL HTTP API (login →
 * create advance → approve → create invoice), exactly as the task requires.
 *
 * The advance (10,000) is intentionally larger than the invoice outstanding
 * (4,000) so that after applying it the advance still has a remaining
 * balance (6,000) and the banner stays on screen — letting us assert the
 * refreshed remaining balance in place, alongside the invoice dropping to 0.
 */

const TAG = `pia${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash for the shared e2e password "TestPass123!" (same fixture hash
// the other admin specs use).
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;

const ORG_ID = 1;
const INVOICE_NUMBER = `${TAG}-INV`;
const ADVANCE_GROSS = 10000;
const INVOICE_GROSS = 4000;
const APPLIED = Math.min(ADVANCE_GROSS, INVOICE_GROSS); // 4000
const REMAINING_AFTER = ADVANCE_GROSS - APPLIED; // 6000

// The API server is reachable directly on :8080 in CI (and the dev server
// proxies /api → :8080 too). Hit it directly for seeding so we don't depend
// on the dev server being up just to seed.
const API_BASE = process.env.HIMS_API_URL ?? "http://localhost:8080";

const fixtures: {
  branchId?: number;
  supplierId?: number;
  adminId?: number;
  advanceId?: number;
  advanceNumber?: string;
  advanceJournalId?: number;
  invoiceId?: number;
  settlementJournalId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

async function waitForRow(sql: string, params: any[], maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  let last: Error | null = null;
  while (Date.now() < deadline) {
    try {
      const rows = await q(sql, params);
      if (rows.length > 0) return rows[0];
    } catch (e: any) {
      last = e;
    }
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error(
    `Timed out waiting for row from: ${sql}${last ? ` (last error: ${last.message})` : ""}`,
  );
}

async function apiPost(path: string, token: string, body: unknown) {
  const r = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body ?? {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // leave json null; surface raw text in the error below
  }
  if (!r.ok) {
    throw new Error(`POST ${path} → ${r.status}: ${text}`);
  }
  return json;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The finance bootstrap seeds the chart of accounts + an open financial
  // period for org 1 asynchronously after the API server boots. Wait for the
  // accounts and an open period before seeding any finance rows.
  await waitForRow(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '1150' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  await waitForRow(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '2101' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  const bank = await waitForRow<{ id: number }>(
    `SELECT id FROM fin_account_master WHERE org_id = $1 AND account_code = '1111' AND deleted_at IS NULL`,
    [ORG_ID],
  );
  await waitForRow(
    `SELECT id FROM fin_financial_periods WHERE org_id = $1 AND status = 'open' LIMIT 1`,
    [ORG_ID],
  );
  const bankAccountId = Number((bank as any).id);

  // Throwaway branch in org 1 so the advance + invoice land in the same
  // branch (the settle route requires invoice.branch_id IS NOT DISTINCT FROM
  // payment.branch_id). Giving the admin this branch means the login JWT
  // carries a numeric branchId, which both POST handlers use to tag writes.
  const [{ id: branchId }] = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [ORG_ID, `${TAG}-br`, `${TAG} branch`],
  );
  fixtures.branchId = branchId;

  const [{ id: supplierId }] = await q<{ id: number }>(
    `INSERT INTO fin_suppliers (org_id, supplier_name, supplier_code, current_outstanding)
     VALUES ($1, $2, $2, $3) RETURNING id`,
    [ORG_ID, `${TAG}-sup`, INVOICE_GROSS],
  );
  fixtures.supplierId = supplierId;

  // org_admin so list endpoints return org-wide rows (scope === null) and the
  // settle branch guard is satisfied. branch_id is the throwaway branch so the
  // JWT carries it through to the create handlers.
  const [{ id: adminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [ORG_ID, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.adminId = adminId;

  // --- Seed the advance + invoice through the real HTTP API ----------------
  const loginResp = await apiPost("/api/auth/login", "", {
    username: ADMIN_USERNAME,
    password: PASSWORD,
  });
  const token: string = loginResp.accessToken;
  if (!token) throw new Error("API login did not return an accessToken");

  // 1) Draft advance, then approve it (posts Dr 1150 / Cr bank and seeds
  //    advance_outstanding = gross).
  const advance = await apiPost("/api/finance/vendor-payments", token, {
    payment_date: new Date().toISOString().slice(0, 10),
    supplier_id: supplierId,
    payment_mode: "neft",
    bank_account_id: bankAccountId,
    gross_amount: ADVANCE_GROSS,
    tds_amount: 0,
    utr_number: `${TAG}-${Math.random().toString(36).slice(2, 10)}`,
    is_advance: true,
    notes: "task-857 e2e advance",
  });
  fixtures.advanceId = Number(advance.id);
  fixtures.advanceNumber = String(advance.payment_number);

  const approved = await apiPost(
    `/api/finance/vendor-payments/${fixtures.advanceId}/approve`,
    token,
    {},
  );
  fixtures.advanceJournalId = approved.journal_entry_id
    ? Number(approved.journal_entry_id)
    : undefined;

  // 2) Draft purchase invoice (amount_outstanding = net payable = gross).
  const invoice = await apiPost("/api/finance/purchase-invoices", token, {
    supplier_id: supplierId,
    invoice_number: INVOICE_NUMBER,
    invoice_date: new Date().toISOString().slice(0, 10),
    gross_amount: INVOICE_GROSS,
  });
  fixtures.invoiceId = Number(invoice.id);

  // Sanity: the seed produced the expected starting balances.
  const advRow = await q<{ advance_outstanding: string; status: string }>(
    `SELECT advance_outstanding, status FROM fin_vendor_payments WHERE id = $1`,
    [fixtures.advanceId],
  );
  expect(advRow[0].status).toBe("approved");
  expect(Number(advRow[0].advance_outstanding)).toBeCloseTo(ADVANCE_GROSS, 2);

  const invRow = await q<{ amount_outstanding: string; status: string }>(
    `SELECT amount_outstanding, status FROM fin_purchase_invoices WHERE id = $1`,
    [fixtures.invoiceId],
  );
  expect(invRow[0].status).toBe("draft");
  expect(Number(invRow[0].amount_outstanding)).toBeCloseTo(INVOICE_GROSS, 2);
});

test.afterAll(async () => {
  try {
    if (fixtures.settlementJournalId) {
      await q(`DELETE FROM fin_journal_lines WHERE journal_entry_id = $1`, [
        fixtures.settlementJournalId,
      ]).catch(() => undefined);
      await q(`DELETE FROM fin_journal_entries WHERE id = $1`, [
        fixtures.settlementJournalId,
      ]).catch(() => undefined);
    }
    if (fixtures.advanceJournalId) {
      await q(`DELETE FROM fin_journal_lines WHERE journal_entry_id = $1`, [
        fixtures.advanceJournalId,
      ]).catch(() => undefined);
      await q(`DELETE FROM fin_journal_entries WHERE id = $1`, [
        fixtures.advanceJournalId,
      ]).catch(() => undefined);
    }
    if (fixtures.advanceId) {
      await q(`DELETE FROM fin_vendor_payments WHERE id = $1`, [
        fixtures.advanceId,
      ]).catch(() => undefined);
    }
    if (fixtures.invoiceId) {
      await q(`DELETE FROM fin_purchase_invoice_items WHERE invoice_id = $1`, [
        fixtures.invoiceId,
      ]).catch(() => undefined);
      await q(`DELETE FROM fin_purchase_invoices WHERE id = $1`, [
        fixtures.invoiceId,
      ]).catch(() => undefined);
    }
    if (fixtures.supplierId) {
      await q(`DELETE FROM fin_suppliers WHERE id = $1`, [
        fixtures.supplierId,
      ]).catch(() => undefined);
    }
    if (fixtures.adminId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.adminId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.adminId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.adminId]).catch(
        () => undefined,
      );
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [
        fixtures.branchId,
      ]).catch(() => undefined);
    }
  } catch {
    // best-effort cleanup; never fail the suite on teardown
  }
  // pool.end() intentionally omitted: pool is a process-singleton shared by
  // every spec in the worker; Playwright closes it when the worker exits.
});

test("supplier advance banner renders on the invoice review panel and applies against the invoice", async ({
  page,
}: {
  page: Page;
}) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  // The app shell / NotificationBell open long-lived SSE streams. Over the
  // HTTP/1.1 dev server the browser caps ~6 connections per origin, so those
  // persistent sockets can starve the pool and hang later requests. This test
  // needs none of them — abort up front to keep the pool free.
  await page.route(/\/stream(\?|$)/, (route) => route.abort());

  await page.goto("/finance");

  // Open the Purchase Invoices tab.
  await page
    .getByRole("button", { name: "Purchase Invoices", exact: true })
    .click();

  // Locate our seeded invoice row and open its review panel.
  const invoiceRow = page.locator("tr", { hasText: INVOICE_NUMBER });
  await expect(invoiceRow).toBeVisible({ timeout: 15_000 });
  // Outstanding cell (6th column) starts at the full invoice amount.
  const outstandingCell = invoiceRow.locator("td").nth(5);
  await expect(outstandingCell).toHaveText(/Rs\. 4,000/);

  await invoiceRow.getByText("Review & Approve").click();

  // The supplier-advances banner should render for the selected invoice.
  const banner = page.getByTestId("supplier-advances-banner");
  await expect(banner).toBeVisible({ timeout: 15_000 });

  // It shows the advance number and the remaining balance.
  const advanceNumber = fixtures.advanceNumber!;
  await expect(banner).toContainText(advanceNumber);
  await expect(banner).toContainText(/remaining Rs\. 10,000/);

  // The Apply button settles min(remaining advance, invoice outstanding) = 4,000.
  const applyBtn = page.getByTestId(`apply-advance-${fixtures.advanceId}`);
  await expect(applyBtn).toBeVisible();
  await expect(applyBtn).toBeEnabled();
  await expect(applyBtn).toContainText(/Apply Rs\. 4,000/);

  // Click Apply and wait for the real settle call to come back 200.
  const settleResp = page.waitForResponse(
    (r) =>
      r.url().includes(`/vendor-payments/${fixtures.advanceId}/settle`) &&
      r.request().method() === "POST",
    { timeout: 30_000 },
  );
  await applyBtn.click();
  const resp = await settleResp;
  expect(resp.status()).toBe(200);

  // Success message names the applied amount + advance number.
  await expect(banner).toContainText(
    new RegExp(`Applied Rs\\. 4,000 from ${escapeRegExp(advanceNumber)} to this invoice`),
    { timeout: 15_000 },
  );

  // Refreshed advance balance: remaining drops 10,000 → 6,000 in place (the
  // banner stays because the advance still has a balance).
  await expect(banner).toContainText(/remaining Rs\. 6,000/, { timeout: 15_000 });
  // The invoice is now fully paid, so the Apply button is disabled.
  await expect(applyBtn).toBeDisabled();

  // Refreshed invoice balance: the row's outstanding cell drops to 0 and the
  // status flips to paid (the Review & Approve action disappears).
  await expect(outstandingCell).toHaveText(/Rs\. 0/, { timeout: 15_000 });
  await expect(invoiceRow).toContainText(/paid/i);

  // Data-layer confirmation of the refreshed balances.
  const advAfter = await q<{ advance_outstanding: string }>(
    `SELECT advance_outstanding FROM fin_vendor_payments WHERE id = $1`,
    [fixtures.advanceId],
  );
  expect(Number(advAfter[0].advance_outstanding)).toBeCloseTo(REMAINING_AFTER, 2);

  const invAfter = await q<{ amount_outstanding: string; status: string }>(
    `SELECT amount_outstanding, status FROM fin_purchase_invoices WHERE id = $1`,
    [fixtures.invoiceId],
  );
  expect(Number(invAfter[0].amount_outstanding)).toBeCloseTo(0, 2);

  // Capture the settlement journal id for cleanup.
  const settleRow = await q<{ advance_settlements: any }>(
    `SELECT advance_settlements FROM fin_vendor_payments WHERE id = $1`,
    [fixtures.advanceId],
  );
  const settlements = Array.isArray(settleRow[0].advance_settlements)
    ? settleRow[0].advance_settlements
    : JSON.parse(settleRow[0].advance_settlements || "[]");
  if (settlements[0]?.journal_entry_id) {
    fixtures.settlementJournalId = Number(settlements[0].journal_entry_id);
  }
});

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
