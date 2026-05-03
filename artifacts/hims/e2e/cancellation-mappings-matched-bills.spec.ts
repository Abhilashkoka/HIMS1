import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

/**
 * Task #930 — end-to-end smoke for the matched-bills drill-down behind
 * the Usage badge in the Active mappings table (Task #878).
 *
 * Unit + service-level coverage already pin the SQL attribution and the
 * dialog markup in isolation, but neither catches a regression in the
 * full wire-up: the `mapping-usage-${id}` button → React Query gate →
 * `dialog-matched-bills*` rendering. This spec drives that real flow
 * end-to-end:
 *   1. Sign in as an org_admin.
 *   2. Click a non-zero Usage badge and assert the dialog renders the
 *      seeded bills.
 *   3. Click a zero-count Usage cell on a freshly-added mapping (no
 *      matching bills) and assert the empty state copy renders.
 *
 * Per Task #878 the zero-count cell is intentionally still clickable
 * (so admins can confirm a dead mapping before pruning it), but it is
 * rendered as plain text rather than a Badge component — i.e. visually
 * non-interactive. We assert that rendering distinction too.
 */

const TAG = `cmd${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same as the sibling
// cancellation-mappings-admin spec.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Phrase that two seeded cancelled bills will match. Tagged so
// concurrent runs against the shared dev DB don't collide on the
// (org_id, lower(phrase)) unique index.
const HIT_PHRASE = `${TAG} re-billed`;
const HIT_CATEGORY = `${TAG.toLowerCase()}_re_billed`;
// Phrase guaranteed not to appear in any seeded bill — drives the
// zero-count branch and the empty-state assertion.
const ZERO_PHRASE = `${TAG} never appears anywhere`;
const ZERO_CATEGORY = `${TAG.toLowerCase()}_never`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  patientId?: number;
  hitMappingId?: number;
  zeroMappingId?: number;
  billIds: number[];
} = { billIds: [] };

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Provision a fresh org / branch / admin user dedicated to this
  // spec — the route requires `org_admin` and the matched-bills
  // attribution is per-org.
  const [{ id: orgId }] = await q<{ id: number }>(
    `INSERT INTO auth_organizations (name, short_code, is_active)
     VALUES ($1, $2, true) RETURNING id`,
    [`${TAG} Org`, `${TAG.slice(0, 12)}o`],
  );
  fixtures.orgId = orgId;

  const [{ id: branchId }] = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [orgId, `${TAG}-br`, `${TAG} branch`],
  );
  fixtures.branchId = branchId;

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  const [{ id: patientId }] = await q<{ id: number }>(
    `INSERT INTO patients (org_id, mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
     VALUES ($1, $2, 'Test', 'Drilldown', '1990-01-01', 'M', '0000000000', 'active', $3)
     RETURNING id`,
    [orgId, `${TAG}-pt`, branchId],
  );
  fixtures.patientId = patientId;
});

test.afterAll(async () => {
  try {
    if (fixtures.billIds.length > 0) {
      await q(
        `DELETE FROM patient_bills WHERE id = ANY($1::int[])`,
        [fixtures.billIds],
      ).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(
        `DELETE FROM cancellation_category_mappings WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    if (fixtures.patientId) {
      await q(`DELETE FROM patients WHERE id = $1`, [
        fixtures.patientId,
      ]).catch(() => undefined);
    }
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [
        fixtures.orgId,
      ]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted — see the sibling spec for the
    // rationale (singleton pool shared across the worker).
  }
});

function rowForPhrase(page: Page, phrase: string) {
  return page
    .locator('tr[data-testid^="row-mapping-"]')
    .filter({ hasText: phrase });
}

test("admin opens drill-down with rows and an empty state for an unused mapping", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // First visit triggers the lazy bootstrap of the
  // `cancellation_category_mappings` table and the defensive
  // `patient_bills.cancelled_at` / `cancellation_reason` column adds
  // (see services/public-api/cancellation-categories.ts). After this
  // load the SQL we run below is guaranteed to find the schema in
  // place.
  await page.goto("/admin/webhooks/cancellation-mappings");
  await expect(
    page.getByRole("heading", { name: /cancellation phrase mappings/i }),
  ).toBeVisible();

  // Seed the "hit" mapping plus two cancelled bills whose
  // cancellation_reason contains HIT_PHRASE so the trailing-window
  // attribution credits them. `cancelled_at` is set to "now" so the
  // 30-day default window definitely covers them.
  const [{ id: hitMappingId }] = await q<{ id: number }>(
    `INSERT INTO cancellation_category_mappings (org_id, phrase, category, created_by)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [fixtures.orgId, HIT_PHRASE, HIT_CATEGORY, fixtures.userId],
  );
  fixtures.hitMappingId = hitMappingId;

  for (let i = 0; i < 2; i++) {
    const billNumber = `${TAG}-bill-${i}-${Date.now()}`;
    const reason = `Patient ${HIT_PHRASE} (case ${i})`;
    const [{ id: billId }] = await q<{ id: number }>(
      `INSERT INTO patient_bills (
         org_id, branch_id, bill_number, patient_id, bill_type,
         items, subtotal, net_amount, amount_paid, balance_due, payment_status,
         is_cancelled, cancelled_at, cancellation_reason, cancellation_category
       )
       VALUES (
         $1, $2, $3, $4, 'opd',
         '[]'::jsonb, 500, 500, 0, 500, 'pending',
         true, NOW(), $5, $6
       ) RETURNING id`,
      [
        fixtures.orgId,
        fixtures.branchId,
        billNumber,
        fixtures.patientId,
        reason,
        HIT_CATEGORY,
      ],
    );
    fixtures.billIds.push(billId);
  }

  // Reload so React Query refetches the list + usage with the seeded
  // rows present.
  await page.reload();

  const hitRow = rowForPhrase(page, HIT_PHRASE);
  await expect(hitRow).toBeVisible();
  const hitUsage = page.getByTestId(`mapping-usage-${hitMappingId}`);
  // Usage query is non-blocking — wait for the placeholder ("…") to
  // resolve to the real count before clicking.
  await expect(hitUsage).toContainText("2", { timeout: 15_000 });
  // Non-zero render uses the secondary Badge variant — assert the
  // Badge element is present so a regression to "plain text 2" is
  // caught.
  await expect(
    hitUsage.locator(".cursor-pointer"),
  ).toHaveCount(1);

  await hitUsage.click();

  const dialog = page.getByTestId("dialog-matched-bills");
  await expect(dialog).toBeVisible();
  // Loading state should resolve into the summary + table.
  await expect(
    page.getByTestId("dialog-matched-bills-loading"),
  ).toHaveCount(0, { timeout: 15_000 });
  await expect(
    page.getByTestId("dialog-matched-bills-error"),
  ).toHaveCount(0);
  const summary = page.getByTestId("dialog-matched-bills-summary");
  await expect(summary).toBeVisible();
  await expect(summary).toContainText(/Showing 2 of 2 matches/);
  for (const billId of fixtures.billIds) {
    await expect(
      page.getByTestId(`matched-bill-row-${billId}`),
    ).toBeVisible();
  }

  // Close — Radix Dialog closes on Escape; the onOpenChange handler
  // clears `matchedBillsMappingId`, hiding the modal.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // ── Zero-count drill-down ──────────────────────────────────────────
  // Add a mapping via the UI so it appears in the table without a
  // reload, mirroring how an admin would land here right after
  // creating a fresh phrase.
  await page.getByTestId("input-mapping-phrase").fill(ZERO_PHRASE);
  await page.getByTestId("input-mapping-category").fill(ZERO_CATEGORY);
  await page.getByTestId("button-add-mapping").click();

  const zeroRow = rowForPhrase(page, ZERO_PHRASE);
  await expect(zeroRow).toBeVisible();
  const zeroRowTestId = await zeroRow.getAttribute("data-testid");
  const zeroMappingId = Number(zeroRowTestId!.replace("row-mapping-", ""));
  fixtures.zeroMappingId = zeroMappingId;

  const zeroUsage = page.getByTestId(`mapping-usage-${zeroMappingId}`);
  await expect(zeroUsage).toContainText("0", { timeout: 15_000 });
  // Visual non-interactivity: the zero-count branch renders a plain
  // <span> rather than a Badge with the cursor-pointer hover style
  // that the non-zero rendering uses. Catch any regression that
  // accidentally makes the zero state look like a clickable badge.
  await expect(
    zeroUsage.locator(".cursor-pointer"),
  ).toHaveCount(0);

  await zeroUsage.click();
  await expect(dialog).toBeVisible();
  const empty = page.getByTestId("dialog-matched-bills-empty");
  await expect(empty).toBeVisible({ timeout: 15_000 });
  await expect(empty).toContainText(/no cancelled bills matched/i);
  // Summary + bill rows must be absent in the empty branch.
  await expect(
    page.getByTestId("dialog-matched-bills-summary"),
  ).toHaveCount(0);
});
