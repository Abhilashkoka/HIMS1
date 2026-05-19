import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";

// Task #1371 — End-to-end coverage for the "Could not download CSV"
// destructive toast on the PurgerAlertHistoryPanel's Download CSV
// button.
//
// The Download CSV handler in
// `artifacts/hims/src/pages/admin/WebhookSubscriptions.tsx`
// (~line 2321) has two failure paths:
//   1. A non-OK HTTP response — the handler tries to parse the JSON
//      body, lifts `body.error` into the toast description, and falls
//      back to `Request failed (<status>)` if the body is unreadable.
//   2. A network-level failure (fetch rejects) — the caught `Error`'s
//      message lands in the toast description verbatim.
//
// Neither branch is exercised by any existing browser-level test. A
// regression that swallows the error (e.g. forgets the try/catch,
// stops reading the JSON body, or rewires the toast variant) would
// only surface in production. This spec pins both branches by using
// `page.route` to intercept the real CSV request in the browser and
// either fulfill with a 500 + `{ error }` body or abort the request
// outright.
//
// We don't seed any alert-history rows: the handler reaches the
// failure paths long before it would render anything from the body,
// and the panel itself shows the Download CSV button regardless of
// list contents.

const TAG = `whpaherr${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ORG_ADMIN_USERNAME = `${TAG}-orgadmin`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  orgAdminUserId?: number;
} = {};

async function q<T = any>(sqlText: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sqlText, params);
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

  const [{ id: orgAdminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [
      orgId,
      ORG_ADMIN_USERNAME,
      PASSWORD_HASH,
      `${TAG} Org Admin`,
      branchId,
    ],
  );
  fixtures.orgAdminUserId = orgAdminId;
});

test.afterAll(async () => {
  try {
    if (fixtures.orgAdminUserId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.orgAdminUserId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.orgAdminUserId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [
        fixtures.orgAdminUserId,
      ]).catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [
        fixtures.branchId,
      ]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [
        fixtures.orgId,
      ]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted — process-singleton shared
    // across specs in the same Playwright worker.
  }
});

async function waitForHistoryJsonFetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alert-history") &&
      !r.url().includes("/purger-alert-history.csv") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

async function openPanelAndGetDownloadButton(page: Page) {
  await login(page, { username: ORG_ADMIN_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  const toggle = page.getByTestId("btn-purger-alert-history-toggle");
  await expect(toggle).toBeVisible({ timeout: 15_000 });
  const firstFetch = waitForHistoryJsonFetch(page);
  await toggle.click();
  await firstFetch;

  const downloadBtn = page.getByTestId("btn-purger-alert-history-download-csv");
  await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
  await expect(downloadBtn).toBeEnabled();
  return downloadBtn;
}

test("Download CSV surfaces server error message in destructive toast on 500", async ({
  page,
}) => {
  const downloadBtn = await openPanelAndGetDownloadButton(page);

  // Fulfill the CSV request with a 500 + JSON `{ error }` body. The
  // handler reads the JSON body and lifts `body.error` into the toast
  // description — that's the exact wiring we want to pin. A custom
  // marker string makes the assertion unambiguous and lets a
  // regression that swaps in a generic "Request failed" fallback
  // fail loudly here.
  const serverErrorMessage =
    `${TAG} simulated backend purge-history export failure`;
  await page.route(
    "**/public-api/webhooks/purger-alert-history.csv*",
    async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: serverErrorMessage }),
      });
    },
  );

  await downloadBtn.click();

  const toast = await expectToast(page, /Could not download CSV/);
  await expect(toast).toContainText(serverErrorMessage);

  // Button must recover (the `finally` block clears
  // `downloadingCsv`) so the admin can retry after fixing whatever
  // is upstream — a regression that leaves it stuck in
  // "Downloading…" would only surface in a real browser.
  await expect(downloadBtn).toBeEnabled({ timeout: 5_000 });
  await expect(downloadBtn).toHaveText(/Download CSV/);
});

test("Download CSV surfaces a destructive toast when the network aborts", async ({
  page,
}) => {
  const downloadBtn = await openPanelAndGetDownloadButton(page);

  // route.abort() rejects the in-browser fetch — exactly the shape
  // of a network-level failure (DNS, connection reset, offline).
  // The handler's catch block then drops the caught Error's message
  // into the toast description. We don't pin the exact wording
  // because it's UA/Playwright-specific (e.g. "net::ERR_FAILED",
  // "Failed to fetch") — instead we assert the destructive title
  // appears and the description is a non-empty string.
  await page.route(
    "**/public-api/webhooks/purger-alert-history.csv*",
    async (route) => {
      await route.abort("failed");
    },
  );

  await downloadBtn.click();

  const toast = await expectToast(page, /Could not download CSV/);
  // The description renders inside a sibling node within the same
  // toast LI. Assert it has any non-whitespace text so a regression
  // that ships an empty toast (e.g. `description: undefined`) fails
  // here.
  const description = await toast.innerText();
  expect(description.replace(/Could not download CSV/, "").trim().length)
    .toBeGreaterThan(0);

  await expect(downloadBtn).toBeEnabled({ timeout: 5_000 });
  await expect(downloadBtn).toHaveText(/Download CSV/);
});
