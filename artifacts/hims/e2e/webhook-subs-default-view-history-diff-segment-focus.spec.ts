import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// Task #437 — end-to-end coverage for the clickable diff segments
// inside the "Recent Default view changes" list. Each "min_mb 50 →
// 100" / "url X → Y" / "sort default → bytes desc" segment is a
// button that closes the Manage views dialog and focuses the
// matching toolbar control without mutating the toolbar's value —
// the half-step between "do nothing" and "Restore the whole
// archived bundle". The neighbouring webhook-subs-default-view-
// history.spec.ts already covers the bundle-restore path; this spec
// just exercises the per-field jump.

const TAG = `whdvf${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used by the
// neighbouring webhook specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Two bundles that differ in BOTH the storage sort direction and a
// url-needle so the diff line emits at least two clickable
// segments. The seeded subscription's URL contains both needles so
// flipping the URL filter mid-test never hides it (which would also
// hide the storage sort header that lives in the table body).
const BUNDLE_A = {
  sort: "bytes_desc" as const,
  url: `${TAG}-a`,
};
const BUNDLE_B = {
  sort: "bytes_asc" as const,
  url: `${TAG}-b`,
};

const SEED_VIEW_NAME = `seed ${TAG}`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  subscriptionId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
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

  // Bootstrap the webhook tables ourselves so the SQL seed below
  // doesn't race the API server's lazy bootstrap on the first
  // request — same approach the neighbouring spec uses.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_saved_views (
      org_id        INTEGER NOT NULL,
      user_id       INTEGER NOT NULL,
      name          TEXT    NOT NULL,
      sub_sort      TEXT,
      min_mb        TEXT NOT NULL DEFAULT '',
      min_rows      TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      sort_order    INTEGER NOT NULL DEFAULT 0,
      scope         TEXT NOT NULL DEFAULT 'user',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_default_views (
      org_id        INTEGER NOT NULL,
      user_id       INTEGER NOT NULL,
      sub_sort      TEXT,
      min_mb        TEXT NOT NULL DEFAULT '',
      min_rows      TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      page_size     INTEGER NOT NULL DEFAULT 20,
      device_label  TEXT,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id)
    );
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_default_view_history (
      id BIGSERIAL PRIMARY KEY,
      org_id        INTEGER NOT NULL,
      user_id       INTEGER NOT NULL,
      sub_sort      TEXT,
      min_mb        TEXT NOT NULL DEFAULT '',
      min_rows      TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      page_size     INTEGER NOT NULL DEFAULT 20,
      device_label  TEXT,
      set_at        TIMESTAMPTZ
    );
  `);

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}-a-${TAG}-b/hook`,
      `whsec_${TAG}`, `{patient.created}`, userId,
    ],
  );
  fixtures.subscriptionId = subscriptionId;

  // Seed one personal view so the "Manage views" button renders
  // (the toolbar gates that affordance behind a non-empty list).
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'user')`,
    [orgId, userId, SEED_VIEW_NAME, "rows_desc", "1", "1", ""],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_default_view_history WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_default_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    if (fixtures.subscriptionId) {
      await q(`DELETE FROM webhook_subscriptions WHERE id = $1`,
        [fixtures.subscriptionId]).catch(() => undefined);
    }
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`,
        [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`,
        [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`,
        [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(USERNAME);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), {
    timeout: 15_000,
  });
}

async function applyBundleToToolbar(
  page: Page,
  bundle: { sort: "bytes_desc" | "bytes_asc"; url: string },
) {
  const sortBtn = page.getByTestId("button-sort-webhook-storage");
  await expect(sortBtn).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 4; i++) {
    const current = await sortBtn.getAttribute("data-sort");
    if (current === bundle.sort) break;
    await sortBtn.click();
  }
  await expect(sortBtn).toHaveAttribute("data-sort", bundle.sort);
  await page.getByTestId("input-filter-sub-url").fill(bundle.url);
}

async function persistDefault(page: Page) {
  // The "Set as default" PUT both lays down the live default AND
  // archives whatever was there before, so we wait for the request
  // to settle to make the assertions deterministic.
  const resp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  expect((await resp).status()).toBe(200);
}

test("clicking a diff segment closes the dialog and focuses the matching toolbar control", async ({ page }) => {
  await login(page);
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${SEED_VIEW_NAME}`))
    .toBeVisible({ timeout: 10_000 });

  // BUNDLE_A becomes the live default, then BUNDLE_B overwrites it.
  // After the second save the dialog will show one history row
  // (BUNDLE_A) with a diff line comparing it to the live BUNDLE_B.
  await applyBundleToToolbar(page, BUNDLE_A);
  await persistDefault(page);
  await applyBundleToToolbar(page, BUNDLE_B);
  await persistDefault(page);

  // Open the Manage views dialog and wait for the history list to
  // hydrate.
  const historyResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await historyResp).status()).toBe(200);

  const historyRows = page
    .getByTestId("block-default-view-history")
    .locator('[data-testid^="row-default-view-history-"]');
  await expect(historyRows).toHaveCount(1, { timeout: 10_000 });
  const firstRowTestId = (await historyRows.first().getAttribute("data-testid")) ?? "";
  const firstRowId = firstRowTestId.replace("row-default-view-history-", "");
  expect(firstRowId).toMatch(/^\d+$/);

  // The diff line carries data-diff-kind="changes" once at least one
  // field differs between the archived bundle and the live default.
  const diffLine = page.getByTestId(`text-default-view-history-diff-${firstRowId}`);
  await expect(diffLine).toBeVisible();
  await expect(diffLine).toHaveAttribute("data-diff-kind", "changes");

  // Two segments are expected — sort and url. Each renders as a
  // button whose data-target-testid points at the matching toolbar
  // control. Pin those targets explicitly so a future refactor that
  // points the URL diff segment at, say, the sort header trips the
  // assertion.
  const sortSegment = page.getByTestId(
    `button-default-view-history-diff-segment-subSort-${firstRowId}`,
  );
  const urlSegment = page.getByTestId(
    `button-default-view-history-diff-segment-subUrlQuery-${firstRowId}`,
  );
  await expect(sortSegment).toBeVisible();
  await expect(urlSegment).toBeVisible();
  await expect(sortSegment).toHaveAttribute(
    "data-target-testid",
    "button-sort-webhook-storage",
  );
  await expect(urlSegment).toHaveAttribute(
    "data-target-testid",
    "input-filter-sub-url",
  );
  // The label carries both the old and new value so the admin can
  // read the diff without expanding the row.
  expect((await urlSegment.innerText())).toContain(
    `${BUNDLE_A.url} → ${BUNDLE_B.url}`,
  );

  // Snapshot the live toolbar URL value before clicking — the
  // contract is "focus, do NOT mutate", so the visible value must
  // not move when the segment is clicked.
  const urlInput = page.getByTestId("input-filter-sub-url");
  const urlValueBefore = await urlInput.inputValue();
  expect(urlValueBefore).toBe(BUNDLE_B.url);

  // Click the URL diff segment. The dialog should close and the
  // URL input below it should receive focus, with its value
  // unchanged.
  await urlSegment.click();
  await expect(page.getByTestId("button-manage-saved-views")).toBeVisible({
    timeout: 5_000,
  });
  await expect(urlInput).toBeFocused({ timeout: 5_000 });
  await expect(urlInput).toHaveValue(urlValueBefore);

  // Re-open the dialog and click the SORT segment. It must focus
  // the storage sort header (the prior value bytes_desc lives on
  // that header) and leave its data-sort untouched.
  const reopenResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await reopenResp).status()).toBe(200);

  const sortSegmentAgain = page.getByTestId(
    `button-default-view-history-diff-segment-subSort-${firstRowId}`,
  );
  await expect(sortSegmentAgain).toBeVisible();

  const sortBtn = page.getByTestId("button-sort-webhook-storage");
  const sortBefore = await sortBtn.getAttribute("data-sort");
  expect(sortBefore).toBe(BUNDLE_B.sort);

  await sortSegmentAgain.click();
  await expect(page.getByTestId("button-manage-saved-views")).toBeVisible({
    timeout: 5_000,
  });
  await expect(sortBtn).toBeFocused({ timeout: 5_000 });
  await expect(sortBtn).toHaveAttribute("data-sort", sortBefore!);
});
