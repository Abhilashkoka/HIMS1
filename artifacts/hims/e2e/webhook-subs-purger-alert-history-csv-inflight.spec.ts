import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";

// Task #1384 — In-flight coverage for the Download CSV handler on
// the PurgerAlertHistoryPanel in
// `artifacts/hims/src/pages/admin/WebhookSubscriptions.tsx`
// (~line 2321).
//
// Task #1371 pinned the 500 and network-abort branches of the
// handler's catch block. Task #1396 then added a real bail-out for a
// stuck download: an AbortController wired into `authFetch`, a visible
// "Cancel" button while in flight, and a 30s client-side timeout
// backstop. These specs lock in that:
//
//   1. While the CSV fetch is in flight (response delayed but
//      eventually arriving), the button visibly switches to
//      "Downloading…" and stays disabled, then re-enables and
//      restores its label once the response lands.
//   2. When the response hangs, the admin can click the Cancel button
//      to abort the download — the handler aborts the fetch, surfaces a
//      destructive "Download cancelled" toast, and re-enables the
//      Download button so they can retry. This is the recovery
//      contract that replaces the old "stays disabled forever"
//      behaviour.
//
// We don't seed alert-history rows: the handler's in-flight state
// is independent of body contents, and the panel renders the
// Download CSV button regardless of the list.

const TAG = `whpahinf${Math.random().toString(36).slice(2, 8)}`;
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

test("Download CSV button shows Downloading… while slow response is in flight, then recovers", async ({
  page,
}) => {
  const downloadBtn = await openPanelAndGetDownloadButton(page);

  // Delay the CSV response by ~3s, then fulfill with a valid tiny
  // CSV payload. That gives us a wide window to observe the
  // in-flight state without flaking, while still allowing the
  // handler's normal happy-path completion (download triggered,
  // `finally` clears `downloadingCsv`) to run end-to-end.
  const DELAY_MS = 3_000;
  await page.route(
    "**/public-api/webhooks/purger-alert-history.csv*",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
      await route.fulfill({
        status: 200,
        contentType: "text/csv",
        headers: {
          "content-disposition":
            "attachment; filename=purger-alert-history.csv",
        },
        body:
          "occurred_at,event_type,purger,detail\n" +
          "2026-05-19T00:00:00Z,alerted,delivery_body,seed\n",
      });
    },
  );

  // Suppress the browser's actual download prompt — we just need
  // the fetch to resolve so the handler exits the in-flight state.
  page.on("download", (d) => {
    void d.cancel().catch(() => undefined);
  });

  await downloadBtn.click();

  // The button must visibly switch to the in-flight state. This is
  // exactly what a regression that drops `setDownloadingCsv(true)`
  // (or rewires the label) would break. We assert both label and
  // disabled state — admins need *both* to understand a download is
  // in progress.
  await expect(downloadBtn).toHaveText(/Downloading…/, { timeout: 2_000 });
  await expect(downloadBtn).toBeDisabled();

  // Halfway through the delay the button must still be stuck in
  // the in-flight state — a regression that prematurely flips
  // `downloadingCsv` back to false (e.g. setting it before the
  // await resolves) would let this assertion fail.
  await page.waitForTimeout(Math.floor(DELAY_MS / 2));
  await expect(downloadBtn).toHaveText(/Downloading…/);
  await expect(downloadBtn).toBeDisabled();

  // Once the delayed response lands, the `finally` block clears
  // `downloadingCsv` and the button re-enables with its original
  // label. The generous timeout covers the remaining route delay
  // plus the blob/anchor/click cleanup work in the handler.
  await expect(downloadBtn).toBeEnabled({ timeout: 10_000 });
  await expect(downloadBtn).toHaveText(/Download CSV/);
});

test("admin can cancel a hung Download CSV and retry (toast + re-enabled button)", async ({
  page,
}) => {
  const downloadBtn = await openPanelAndGetDownloadButton(page);

  // Stall the response indefinitely. The route handler simply
  // never calls `route.fulfill` / `route.abort` / `route.continue`,
  // so the in-browser fetch stays pending until the admin cancels.
  // This is the closest reproduction of a hung upstream server we
  // can stage in Playwright.
  //
  // We intentionally do NOT resolve this promise — the Cancel button
  // aborts the in-flight fetch, and Playwright tears the route down
  // when the test ends.
  await page.route(
    "**/public-api/webhooks/purger-alert-history.csv*",
    async () => {
      await new Promise<void>(() => {
        /* never resolves — simulates a hung server */
      });
    },
  );

  // No real download will fire, but cancel any that somehow does
  // so the test runner isn't left holding a partial file.
  page.on("download", (d) => {
    void d.cancel().catch(() => undefined);
  });

  await downloadBtn.click();

  // Button enters the in-flight state immediately on click.
  await expect(downloadBtn).toHaveText(/Downloading…/, { timeout: 2_000 });
  await expect(downloadBtn).toBeDisabled();

  // The Cancel affordance appears alongside the spinning button so
  // the admin has a visible way to bail out of the stuck download.
  const cancelBtn = page.getByTestId("btn-purger-alert-history-cancel-csv");
  await expect(cancelBtn).toBeVisible({ timeout: 5_000 });
  await expect(cancelBtn).toBeEnabled();

  // Hold the in-flight state for a beat to prove the button doesn't
  // silently recover on its own before the admin acts.
  await page.waitForTimeout(1_500);
  await expect(downloadBtn).toHaveText(/Downloading…/);
  await expect(downloadBtn).toBeDisabled();

  // Clicking Cancel aborts the in-flight fetch. The handler's catch
  // block recognises the abort (signal.reason "cancel") and surfaces
  // a destructive "Download cancelled" toast.
  await cancelBtn.click();
  await expectToast(page, /Download cancelled/);

  // The `finally` block clears `downloadingCsv`, so the Download
  // button re-enables with its original label and the Cancel button
  // disappears — the admin can retry immediately.
  await expect(downloadBtn).toBeEnabled({ timeout: 5_000 });
  await expect(downloadBtn).toHaveText(/Download CSV/);
  await expect(cancelBtn).toBeHidden();
});
