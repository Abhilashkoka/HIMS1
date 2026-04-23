import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

const TAG = `ccm${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — matches indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Phrase / category fixtures used through the add → edit → delete flow.
// All values are tagged so concurrent runs against the shared dev DB
// don't collide on the (org_id, lower(phrase)) unique index.
const PHRASE_INITIAL = `${TAG} re-billed`;
const PHRASE_EDITED = `${TAG} pt walked out`;
const CATEGORY_INITIAL = `${TAG.toLowerCase()}_re_billed`;
const CATEGORY_EDITED = `${TAG.toLowerCase()}_walked_out`;
// Fails the server-side regex /^[a-z0-9_][a-z0-9_-]{0,63}$/ — uppercase
// + space — so the API responds 400 and the UI must surface the error
// as a destructive toast.
const CATEGORY_BAD = "Bad Category!";

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The mappings live per-org (org_id) and the route requires the
  // `org_admin` (or `super_admin`) role, so we provision a fresh org
  // and admin user dedicated to this spec.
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
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      // The mappings table is bootstrapped lazily on first request, so
      // a guarded delete keeps cleanup safe even if no test wrote a
      // row (e.g. early failure in beforeAll).
      await q(
        `DELETE FROM cancellation_category_mappings WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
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
    await pool.end().catch(() => undefined);
  }
});

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(USERNAME);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

// Find the row for a given phrase. The row id is dynamic (BIGSERIAL),
// so we locate by the rendered phrase text inside the active-mappings
// table and walk back up to the <tr data-testid="row-mapping-…">.
function rowForPhrase(page: Page, phrase: string) {
  return page
    .locator('tr[data-testid^="row-mapping-"]')
    .filter({ hasText: phrase });
}

test("admin can navigate from webhooks → mappings page", async ({ page }) => {
  await login(page);
  await page.goto("/admin/webhooks");

  // The link is gated on `isOrgAdmin`; our fixture user is org_admin so
  // it must render and be the documented entry point into this page.
  const link = page.getByTestId("link-cancellation-mappings");
  await expect(link).toBeVisible({ timeout: 15_000 });
  await link.click();

  await expect(page).toHaveURL(/\/admin\/webhooks\/cancellation-mappings$/);
  await expect(
    page.getByRole("heading", { name: /cancellation phrase mappings/i }),
  ).toBeVisible();
  // The built-in categories card lists the fallback vocabulary the
  // API returns alongside the rows; if the GET call works we should
  // see at least one badge here.
  await expect(page.getByText(/built-in categories/i)).toBeVisible();
});

test("admin can add, edit, and delete a mapping", async ({ page }) => {
  await login(page);
  await page.goto("/admin/webhooks/cancellation-mappings");

  // ── Add ──────────────────────────────────────────────────────────────
  await page.getByTestId("input-mapping-phrase").fill(PHRASE_INITIAL);
  await page.getByTestId("input-mapping-category").fill(CATEGORY_INITIAL);
  await page.getByTestId("button-add-mapping").click();

  // Success toast from the create mutation.
  await expect(page.getByText("Mapping added")).toBeVisible();

  // The new row appears in the active-mappings table.
  const addedRow = rowForPhrase(page, PHRASE_INITIAL);
  await expect(addedRow).toBeVisible();
  await expect(addedRow).toContainText(CATEGORY_INITIAL);

  // The form clears after a successful add so the admin can chain
  // entries without re-clearing the inputs themselves.
  await expect(page.getByTestId("input-mapping-phrase")).toHaveValue("");
  await expect(page.getByTestId("input-mapping-category")).toHaveValue("");

  // ── Edit ─────────────────────────────────────────────────────────────
  // Resolve the row's numeric id from data-testid so we can target the
  // inline edit inputs/buttons (which are id-suffixed).
  const rowTestId = await addedRow.getAttribute("data-testid");
  const mappingId = rowTestId!.replace("row-mapping-", "");

  await page.getByTestId(`button-edit-mapping-${mappingId}`).click();

  const editPhrase = page.getByTestId(`input-edit-phrase-${mappingId}`);
  const editCategory = page.getByTestId(`input-edit-category-${mappingId}`);
  await expect(editPhrase).toHaveValue(PHRASE_INITIAL);
  await expect(editCategory).toHaveValue(CATEGORY_INITIAL);

  await editPhrase.fill(PHRASE_EDITED);
  await editCategory.fill(CATEGORY_EDITED);
  await page.getByTestId(`button-save-mapping-${mappingId}`).click();

  await expect(page.getByText("Mapping updated")).toBeVisible();
  const editedRow = rowForPhrase(page, PHRASE_EDITED);
  await expect(editedRow).toBeVisible();
  await expect(editedRow).toContainText(CATEGORY_EDITED);
  // Old phrase should no longer be present.
  await expect(rowForPhrase(page, PHRASE_INITIAL)).toHaveCount(0);

  // ── Delete ───────────────────────────────────────────────────────────
  // The delete handler uses window.confirm, which Playwright must
  // accept via a one-shot dialog handler.
  page.once("dialog", (d) => d.accept());
  await page.getByTestId(`button-delete-mapping-${mappingId}`).click();

  await expect(page.getByText("Mapping removed")).toBeVisible();
  await expect(rowForPhrase(page, PHRASE_EDITED)).toHaveCount(0);
});

test("validation errors surface as destructive toasts", async ({ page }) => {
  await login(page);
  await page.goto("/admin/webhooks/cancellation-mappings");

  // Empty-phrase guard: the Add button is disabled while either
  // input is blank, which is the UI's primary defence against the
  // server's "phrase required" error. We assert the guard rather than
  // bypassing it, because the frontend never lets you POST an empty
  // phrase from the form.
  const addBtn = page.getByTestId("button-add-mapping");
  await page.getByTestId("input-mapping-category").fill("ok_category");
  await expect(addBtn).toBeDisabled();
  await page.getByTestId("input-mapping-phrase").fill("   "); // whitespace only
  await expect(addBtn).toBeDisabled();

  // Malformed category: the regex check
  // (`^[a-z0-9_][a-z0-9_-]{0,63}$`) lives on the server, so we have
  // to actually POST it. The mutation's onError surfaces the API's
  // "category must be lowercase letters, digits, _ or -" message
  // inside a destructive toast.
  await page.getByTestId("input-mapping-phrase").fill(`${TAG} bad-input`);
  await page.getByTestId("input-mapping-category").fill(CATEGORY_BAD);
  await expect(addBtn).toBeEnabled();
  await addBtn.click();

  await expect(page.getByText("Could not add")).toBeVisible();
  await expect(
    page.getByText(/category must be lowercase letters, digits, _ or -/i),
  ).toBeVisible();

  // The bad row must not have been persisted.
  await expect(rowForPhrase(page, `${TAG} bad-input`)).toHaveCount(0);
});
