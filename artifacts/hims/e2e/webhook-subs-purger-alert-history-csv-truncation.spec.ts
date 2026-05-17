import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";

// Task #1348 — End-to-end coverage for the "CSV truncated" warning on
// the PurgerAlertHistoryPanel's Download CSV button.
//
// Task #1336 added a two-channel truncation signal on the CSV route:
//   1. An `X-Purger-Alert-History-Truncated: true` response header
//      (machine-readable, consumed by the panel to raise a destructive
//      toast).
//   2. An in-band `TRUNCATED` sentinel row appended to the CSV body
//      (visible to anyone opening the file directly in Excel without
//      inspecting response headers).
//
// The route-level behaviour is pinned by a vitest integration test and
// the toast wiring by a Vitest panel test. Both run with mocked fetch
// — neither exercises:
//   * the CORS `Access-Control-Expose-Headers` list (without
//     `X-Purger-Alert-History-Truncated` in that list, browsers strip
//     the header and the toast never fires);
//   * the Blob/header-read sequencing in the panel handler (we read
//     the header BEFORE `r.blob()` because some browsers invalidate
//     headers after the body is drained — a regression that reorders
//     these would only fail in a real browser).
//
// This Playwright spec covers exactly that gap: real Vite + Express +
// Postgres stack, real browser fetch, real CORS exposure, real Blob
// download path.
//
// Strategy:
//   * Seed 5 alert-history rows for `delivery_body`.
//   * Use `page.route` to rewrite the Download CSV request URL so
//     `limit=200` (the panel's hard-coded cap) becomes `limit=2`. This
//     lets us trigger truncation with a tiny fixture instead of seeding
//     201 rows — the URL is the only thing we modify, the response
//     still comes from the real Express route.
//   * Capture the response body via `page.waitForResponse` and assert
//     the TRUNCATED sentinel row is present in the CSV stream.
//   * Assert the destructive "CSV truncated" toast appears with the
//     expected limit echoed back from the response header.
//   * As a control, run a second download WITHOUT the rewrite (so
//     `limit=200` is wider than our 5 seeded rows) and assert NO
//     truncation toast appears and the body has NO sentinel row. This
//     pins the fact that the toast is gated on the real header value,
//     not unconditionally fired.

const TAG = `whptcsv${Math.random().toString(36).slice(2, 8)}`;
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
  // The service module creates this table lazily on first read/write,
  // so make sure it exists before seeding in case this spec runs in
  // isolation against a fresh DB.
  await q(`
    CREATE TABLE IF NOT EXISTS purger_failure_alert_history (
      id                       BIGSERIAL PRIMARY KEY,
      purger_key               TEXT NOT NULL,
      event_type               TEXT NOT NULL,
      severity                 TEXT,
      streak_count             INTEGER NOT NULL DEFAULT 0,
      streak_started_at        TIMESTAMPTZ,
      failure_hours_elapsed    DOUBLE PRECISION,
      latest_error             TEXT,
      email_attempted          BOOLEAN NOT NULL DEFAULT false,
      email_sent               BOOLEAN NOT NULL DEFAULT false,
      email_recipient_count    INTEGER NOT NULL DEFAULT 0,
      slack_attempted          BOOLEAN NOT NULL DEFAULT false,
      slack_sent               BOOLEAN NOT NULL DEFAULT false,
      webhook_attempted        BOOLEAN NOT NULL DEFAULT false,
      webhook_sent             BOOLEAN NOT NULL DEFAULT false,
      escalated                BOOLEAN NOT NULL DEFAULT false,
      occurred_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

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

  // Seed 5 alert-history rows. With `limit=2` rewritten onto the
  // request URL the route will return 2 events and flag
  // `truncated: true` because more existed than the cap. We tag
  // every row's latest_error with the spec's TAG so afterAll can
  // delete only what we inserted, even when other specs are sharing
  // the DB.
  await q(
    `INSERT INTO purger_failure_alert_history
       (purger_key, event_type, severity, streak_count, streak_started_at,
        failure_hours_elapsed, latest_error,
        email_attempted, email_sent, email_recipient_count,
        slack_attempted, slack_sent,
        webhook_attempted, webhook_sent, escalated, occurred_at)
     SELECT
       'delivery_body',
       'alerted',
       'warning',
       gs,
       NOW() - (gs || ' hours')::interval,
       gs,
       $1,
       true, true, 1,
       false, false,
       false, false, false,
       NOW() - (gs || ' minutes')::interval
     FROM generate_series(1, 5) AS gs`,
    [`${TAG}-seed`],
  );
});

test.afterAll(async () => {
  try {
    await q(
      `DELETE FROM purger_failure_alert_history WHERE latest_error LIKE $1`,
      [`${TAG}-%`],
    ).catch(() => undefined);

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

test("Download CSV shows truncation toast and sentinel row when limit overflows", async ({
  page,
}) => {
  await login(page, { username: ORG_ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/admin/webhooks");

  // Open the panel so the Download CSV button and JSON pre-fetch
  // fire — the panel defers both behind the `expanded` toggle.
  const toggle = page.getByTestId("btn-purger-alert-history-toggle");
  await expect(toggle).toBeVisible({ timeout: 15_000 });
  const firstFetch = waitForHistoryJsonFetch(page);
  await toggle.click();
  await firstFetch;

  const downloadBtn = page.getByTestId("btn-purger-alert-history-download-csv");
  await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
  await expect(downloadBtn).toBeEnabled();

  // --- Truncation case ---
  // Rewrite the CSV request URL: swap the panel's hard-coded
  // `limit=200` for `limit=2`. We only change the URL — the request
  // continues to the real Express route, which then returns 2 of our
  // 5 seeded rows AND sets the truncation header + sentinel row.
  // Using `page.route` instead of seeding 201 rows keeps the spec
  // fast and self-contained.
  await page.route(
    "**/public-api/webhooks/purger-alert-history.csv*",
    async (route, request) => {
      const u = new URL(request.url());
      u.searchParams.set("limit", "2");
      await route.continue({ url: u.toString() });
    },
  );

  const truncResponsePromise = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alert-history.csv") &&
      r.request().method() === "GET",
    { timeout: 15_000 },
  );
  const truncDownloadPromise = page.waitForEvent("download", {
    timeout: 15_000,
  });
  await downloadBtn.click();
  const truncResponse = await truncResponsePromise;

  // Header must be exposed across CORS — otherwise the panel
  // handler would read `null` here and never fire the toast. This
  // line is the regression check for the
  // `Access-Control-Expose-Headers` list.
  expect(
    truncResponse.headers()["x-purger-alert-history-truncated"],
  ).toBe("true");
  expect(truncResponse.headers()["x-purger-alert-history-limit"]).toBe(
    "2",
  );

  // In-band sentinel row must be present in the CSV body — this is
  // what protects admins who open the file in Excel without ever
  // looking at the panel. We pin both the literal "TRUNCATED"
  // marker and the human-readable warning text so a regression that
  // either drops the row or silently relabels it surfaces here.
  const truncBody = (await truncResponse.body()).toString("utf-8");
  expect(truncBody).toContain("TRUNCATED");
  expect(truncBody).toMatch(/Export truncated to the most recent 2 rows/);

  // The download still completes — we don't want truncation to
  // block the file landing in the user's Downloads folder.
  const truncDownload = await truncDownloadPromise;
  expect(truncDownload.suggestedFilename()).toMatch(
    /^purger-alert-history-\d{4}-\d{2}-\d{2}\.csv$/,
  );

  // And the destructive toast must appear with the limit echoed
  // back from the header. The Vitest panel test pins the exact
  // copy; here we just confirm the wiring fires in a real browser.
  const truncToast = await expectToast(page, /CSV truncated/);
  await expect(truncToast).toContainText(
    /Only the most recent 2 rows were exported/,
  );

  // --- Control case ---
  // Replace the rewrite with one that pins BOTH a high limit
  // (above PURGER_ALERT_HISTORY_MAX_LIMIT, which the server clamps
  // to anyway) AND a tight `from` time-window covering only our
  // seeded rows (occurred_at = NOW - 1..5 minutes). The dual
  // narrowing makes the assertion deterministic regardless of how
  // many `delivery_body` rows other specs left in the table:
  //   * `limit=10000` ensures the route never clips for cap
  //     reasons.
  //   * `from=<10 minutes ago>` ensures only this spec's seed (5
  //     rows) is in scope, since Playwright runs the e2e suite
  //     serially (`fullyParallel: false` in playwright.config.ts)
  //     so no other spec is concurrently inserting fresh rows.
  // Together they guarantee `truncated=false` is reflecting our
  // intent, not ambient DB volume.
  await page.unroute("**/public-api/webhooks/purger-alert-history.csv*");
  const tightFromIso = new Date(Date.now() - 10 * 60_000).toISOString();
  await page.route(
    "**/public-api/webhooks/purger-alert-history.csv*",
    async (route, request) => {
      const u = new URL(request.url());
      u.searchParams.set("limit", "10000");
      u.searchParams.set("from", tightFromIso);
      await route.continue({ url: u.toString() });
    },
  );

  // Dismiss the existing toast so the control assertion can't
  // accidentally re-match it. Radix Toasts auto-dismiss after a
  // few seconds, but we don't want to depend on timing.
  await truncToast.evaluate((el) => {
    const closeBtn = el.querySelector<HTMLButtonElement>(
      'button[toast-close=""], button[aria-label="Close"]',
    );
    closeBtn?.click();
  });

  const okResponsePromise = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alert-history.csv") &&
      r.request().method() === "GET",
    { timeout: 15_000 },
  );
  const okDownloadPromise = page.waitForEvent("download", {
    timeout: 15_000,
  });
  await downloadBtn.click();
  const okResponse = await okResponsePromise;
  expect(okResponse.headers()["x-purger-alert-history-truncated"]).toBe(
    "false",
  );
  const okBody = (await okResponse.body()).toString("utf-8");
  expect(okBody).not.toContain("TRUNCATED");
  expect(okBody).not.toMatch(/Export truncated/);
  await okDownloadPromise;

  // Assert no "CSV truncated" toast appears.
  //
  // We must hold the absence across the full window — a single
  // count==0 sample at t=0 doesn't prove the toast never appears,
  // because the Download CSV handler raises the toast AFTER
  // awaiting `r.blob()` plus a Blob→<a download> click→cleanup
  // microtask chain. So we sample the locator over 2.5s (more
  // than 10x the time the truncation case above took to surface
  // its toast) and fail on ANY non-zero sample. A naive
  // `expect.poll(...).toBe(0)` returns immediately on first 0,
  // which would race the toast and silently pass.
  const csvTruncatedToast = page
    .locator('li[data-state="open"]')
    .filter({ hasText: /CSV truncated/ });
  const WINDOW_MS = 2_500;
  const INTERVAL_MS = 100;
  const deadline = Date.now() + WINDOW_MS;
  while (Date.now() < deadline) {
    const count = await csvTruncatedToast.count();
    expect(count, "CSV truncated toast appeared in the control case").toBe(0);
    await page.waitForTimeout(INTERVAL_MS);
  }
});
