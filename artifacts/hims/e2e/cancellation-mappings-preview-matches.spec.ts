import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

/**
 * End-to-end smoke for the "Preview matches" affordance on the Add
 * cancellation phrase mapping form.
 *
 * The phrase-preview SQL (`previewPhraseMatches`) is already pinned at
 * the service layer against a mocked DB, but no e2e test exercises the
 * full path: signing in as an org_admin, opening the mappings page,
 * typing a phrase, clicking "Preview matches", and asserting the
 * count + sample render. This spec drives that real flow end-to-end and
 * also confirms that Preview is read-only — hitting it must NOT insert a
 * mapping into the Active mappings list (it's a sanity-check, not a
 * save). That catches regressions in the route wiring (POST
 * /public-api/cancellation-mappings/preview-matches), the org_admin
 * role gate, and the UI plumbing that the unit tests can't reach.
 */

const TAG = `cmp${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same as the sibling
// cancellation-mappings specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Phrase that the seeded cancelled bills will match. Tagged so
// concurrent runs against the shared dev DB don't collide.
const HIT_PHRASE = `${TAG} re-billed`;
// Phrase guaranteed not to appear in any seeded bill — drives the
// empty-state branch of the preview.
const MISS_PHRASE = `${TAG} never appears anywhere`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  patientId?: number;
  billIds: number[];
} = { billIds: [] };

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Provision a fresh org / branch / admin user dedicated to this spec —
  // the preview route requires `org_admin` and matches are per-org.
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
     VALUES ($1, $2, 'Test', 'Preview', '1990-01-01', 'M', '0000000000', 'active', $3)
     RETURNING id`,
    [orgId, `${TAG}-pt`, branchId],
  );
  fixtures.patientId = patientId;
});

test.afterAll(async () => {
  try {
    if (fixtures.billIds.length > 0) {
      await q(`DELETE FROM patient_bills WHERE id = ANY($1::int[])`, [
        fixtures.billIds,
      ]).catch(() => undefined);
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
    // pool.end() intentionally omitted — singleton pool shared across
    // the worker (see the sibling matched-bills spec).
  }
});

function rowForPhrase(page: Page, phrase: string) {
  return page
    .locator('tr[data-testid^="row-mapping-"]')
    .filter({ hasText: phrase });
}

test("admin previews phrase matches without saving a mapping", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // First visit triggers the lazy bootstrap of the
  // `cancellation_category_mappings` table and the defensive
  // `patient_bills.cancelled_at` / `cancellation_reason` column adds
  // (see services/public-api/cancellation-categories.ts). After this
  // load the SQL we run below is guaranteed to find the schema in place.
  await page.goto("/admin/webhooks/cancellation-mappings");
  await expect(
    page.getByRole("heading", { name: /cancellation phrase mappings/i }),
  ).toBeVisible();

  // Seed three cancelled bills whose cancellation_reason contains
  // HIT_PHRASE so the preview attributes them. Two share the *same*
  // reason text (so they collapse into one sample row with count 2) and
  // one is a distinct reason — exercising the distinct-reason count and
  // the per-sample count badge. `cancelled_at` is "now" so the default
  // preview window definitely covers them.
  const sharedReason = `Patient ${HIT_PHRASE} (re-issued)`;
  const distinctReason = `Front desk ${HIT_PHRASE} after correction`;
  const reasons = [sharedReason, sharedReason, distinctReason];
  for (let i = 0; i < reasons.length; i++) {
    const billNumber = `${TAG}-bill-${i}-${Date.now()}`;
    const [{ id: billId }] = await q<{ id: number }>(
      `INSERT INTO patient_bills (
         org_id, branch_id, bill_number, patient_id, bill_type,
         items, subtotal, net_amount, amount_paid, balance_due, payment_status,
         is_cancelled, cancelled_at, cancellation_reason
       )
       VALUES (
         $1, $2, $3, $4, 'opd',
         '[]'::jsonb, 500, 500, 0, 500, 'pending',
         true, NOW(), $5
       ) RETURNING id`,
      [
        fixtures.orgId,
        fixtures.branchId,
        billNumber,
        fixtures.patientId,
        reasons[i],
      ],
    );
    fixtures.billIds.push(billId);
  }

  // ── Preview a phrase that matches the seeded bills ──────────────────
  await page.getByTestId("input-mapping-phrase").fill(HIT_PHRASE);
  await page.getByTestId("button-preview-matches").click();

  const result = page.getByTestId("preview-matches-result");
  await expect(result).toBeVisible({ timeout: 15_000 });

  // 3 total cancellations across 2 distinct reasons matched the phrase.
  const count = page.getByTestId("preview-matches-count");
  await expect(count).toBeVisible();
  await expect(count).toContainText("3");
  await expect(page.getByTestId("preview-matches-distinct")).toHaveText("2");

  // Sample list renders the matched reasons. The shared reason (count 2)
  // sorts first by COUNT(*) DESC, so sample-0 carries the ×2 badge.
  await expect(page.getByTestId("preview-matches-sample-0")).toBeVisible();
  await expect(
    page.getByTestId("preview-matches-sample-count-0"),
  ).toContainText("2");
  await expect(page.getByTestId("preview-matches-sample-0")).toContainText(
    sharedReason,
  );
  await expect(page.getByTestId("preview-matches-sample-1")).toContainText(
    distinctReason,
  );

  // Preview is read-only: no mapping for this phrase should have been
  // saved into the Active mappings list.
  await expect(rowForPhrase(page, HIT_PHRASE)).toHaveCount(0);
  // And the DB confirms it — nothing was written for this org.
  const [{ n }] = await q<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM cancellation_category_mappings WHERE org_id = $1`,
    [fixtures.orgId],
  );
  expect(n).toBe(0);

  // ── Preview a phrase that matches nothing ───────────────────────────
  // Editing the phrase clears the stale result so the count never
  // disagrees with the input box.
  await page.getByTestId("input-mapping-phrase").fill(MISS_PHRASE);
  await expect(page.getByTestId("preview-matches-result")).toHaveCount(0);

  await page.getByTestId("button-preview-matches").click();
  await expect(page.getByTestId("preview-matches-result")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("preview-matches-empty")).toBeVisible();
  // No count badge in the empty branch.
  await expect(page.getByTestId("preview-matches-count")).toHaveCount(0);

  // Still nothing saved after a second preview.
  await expect(rowForPhrase(page, MISS_PHRASE)).toHaveCount(0);
  const [{ n: n2 }] = await q<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM cancellation_category_mappings WHERE org_id = $1`,
    [fixtures.orgId],
  );
  expect(n2).toBe(0);
});
