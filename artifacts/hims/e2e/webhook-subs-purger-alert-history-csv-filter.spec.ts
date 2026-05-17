import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1299 — End-to-end coverage for the "Download CSV" button on
// the PurgerAlertHistoryPanel.
//
// The CSV route is a server-rendered companion to the panel's JSON
// fetch. The panel's job is to make sure that when an admin has
// narrowed the panel to a single purger (e.g. "delivery_body") the
// download URL carries the same `purgerKey` query param — otherwise
// the spreadsheet would silently include rows the admin can't see on
// screen and post-incident reviews would mislead on-call.
//
// The route-level checks (BOM, header row stability, role gate,
// `purgerKey` actually narrowing the rows) live in the matching
// vitest integration test. Here we exercise the wiring end-to-end:
//
//   1. The Past purger alerts panel mounts for an org_admin.
//   2. With no filter applied, clicking "Download CSV" issues a
//      request whose URL has NO `purgerKey` query param.
//   3. After clicking the "Delivery body" filter chip, the next
//      "Download CSV" click issues a request whose URL DOES carry
//      `purgerKey=delivery_body`.
//   4. The response is captured as a download (Content-Disposition:
//      attachment with the daily-stamped filename) and the filename
//      starts with `purger-alert-history-`.

const TAG = `whpacsv${Math.random().toString(36).slice(2, 8)}`;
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
  // Ensure the alert history table exists before we seed into it —
  // the service module creates it lazily on first read/write so a
  // fresh dev DB might not have it yet when this spec runs in
  // isolation.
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

  // Seed at least one row per purger so the panel's filter chips
  // have something to count and the JSON pre-fetch resolves with
  // events. The values themselves don't matter — we only assert on
  // the URL the Download CSV button asks for.
  await q(
    `INSERT INTO purger_failure_alert_history
       (purger_key, event_type, severity, streak_count, streak_started_at,
        failure_hours_elapsed, latest_error,
        email_attempted, email_sent, email_recipient_count,
        slack_attempted, slack_sent,
        webhook_attempted, webhook_sent, escalated, occurred_at)
     VALUES
       ('delivery_body',      'alerted',   'warning', 3, NOW() - INTERVAL '2 hours',
        4, $1,
        true, true, 1,
        false, false,
        false, false, false, NOW() - INTERVAL '15 minutes'),
       ('shared_view_events', 'alerted',   'critical', 5, NOW() - INTERVAL '3 hours',
        6, $1,
        true, true, 1,
        false, false,
        false, false, false, NOW() - INTERVAL '20 minutes')`,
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
    // pool.end() intentionally omitted: the pool is a process-singleton
    // shared with every other spec running in the same Playwright
    // worker. Closing it would break neighbouring suites.
  }
});

// Wait for the panel's JSON fetch — `enabled: expanded` defers it
// until the toggle is opened, so we register the listener BEFORE
// clicking and resolve as soon as the panel data lands.
async function waitForHistoryJsonFetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alert-history") &&
      // The CSV route shares the prefix; filter it out so we only
      // listen for the JSON list this assertion cares about.
      !r.url().includes("/purger-alert-history.csv") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

test("Download CSV URL stays in sync with the purger filter chip", async ({
  page,
}) => {
  await login(page, { username: ORG_ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/admin/webhooks");

  // 1. Open the panel — the panel only fires its query (and renders
  //    the filter chips + Download CSV button) once expanded.
  const toggle = page.getByTestId("btn-purger-alert-history-toggle");
  await expect(toggle).toBeVisible({ timeout: 15_000 });
  const firstFetch = waitForHistoryJsonFetch(page);
  await toggle.click();
  await firstFetch;

  const downloadBtn = page.getByTestId("btn-purger-alert-history-download-csv");
  await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
  await expect(downloadBtn).toBeEnabled();

  // 2. With the filter still on its default ("all"), the CSV
  //    request must NOT carry a `purgerKey` query param. Listen
  //    for the request itself (not just the response) so we see
  //    the exact URL the button issued; pair with a `download`
  //    event to confirm the response was actually streamed back
  //    as a file.
  const allCsvReqPromise = page.waitForRequest(
    (req) =>
      req.url().includes("/public-api/webhooks/purger-alert-history.csv") &&
      req.method() === "GET",
    { timeout: 15_000 },
  );
  const allDownloadPromise = page.waitForEvent("download", { timeout: 15_000 });
  await downloadBtn.click();
  const allCsvReq = await allCsvReqPromise;
  expect(allCsvReq.url()).not.toMatch(/[?&]purgerKey=/);
  // limit=200 is the panel's intentional cap and worth pinning so
  // a future "drop the limit" refactor doesn't quietly start
  // streaming the entire retention window.
  expect(allCsvReq.url()).toMatch(/[?&]limit=200/);
  const allDownload = await allDownloadPromise;
  expect(allDownload.suggestedFilename()).toMatch(
    /^purger-alert-history-\d{4}-\d{2}-\d{2}\.csv$/,
  );

  // 3. Click the "Delivery body" filter chip. The panel's JSON
  //    re-fetch fires with the new `purgerKey`; wait for it so we
  //    don't race the state update before clicking Download CSV
  //    again.
  const deliveryFetch = waitForHistoryJsonFetch(page);
  await page
    .getByTestId("btn-purger-alert-history-filter-delivery_body")
    .click();
  const deliveryJson = await deliveryFetch;
  expect(deliveryJson.url()).toContain("purgerKey=delivery_body");

  // 4. Now the Download CSV request URL must carry the same
  //    `purgerKey=delivery_body` filter — that's the contract
  //    "stays in sync with the panel filter" pins down. A
  //    regression that drops the filter (e.g. accidentally reads
  //    state from a stale closure) would surface here.
  const deliveryCsvReqPromise = page.waitForRequest(
    (req) =>
      req.url().includes("/public-api/webhooks/purger-alert-history.csv") &&
      req.method() === "GET",
    { timeout: 15_000 },
  );
  const deliveryDownloadPromise = page.waitForEvent("download", {
    timeout: 15_000,
  });
  await downloadBtn.click();
  const deliveryCsvReq = await deliveryCsvReqPromise;
  expect(deliveryCsvReq.url()).toContain("purgerKey=delivery_body");
  expect(deliveryCsvReq.url()).toMatch(/[?&]limit=200/);
  // Negative side: shared_view_events must not have leaked into
  // the URL — the panel's filter is single-select, so seeing both
  // would indicate the button is concatenating prior filters.
  expect(deliveryCsvReq.url()).not.toContain("shared_view_events");
  const deliveryDownload = await deliveryDownloadPromise;
  expect(deliveryDownload.suggestedFilename()).toMatch(
    /^purger-alert-history-\d{4}-\d{2}-\d{2}\.csv$/,
  );
});

// Task #1357 — the quick-pick preset row (24h / Last 7d / Last 30d /
// Custom) above the from/to inputs is unit-tested at the helper
// level, but the wiring is what regresses: a future refactor could
// keep the buttons highlighting correctly while silently dropping
// the new range from the JSON list or the CSV download URL. This
// case exercises the buttons end-to-end on the live panel.
//
// We verify that:
//   1. Clicking "24h" updates both date inputs to today and triggers
//      a JSON refetch whose URL carries a `from`/`to` range that
//      starts at today's local midnight, and the subsequent CSV
//      download URL carries the same range.
//   2. Clicking "Last 7d" expands the window 7 days, refetches the
//      JSON list, and the CSV download URL picks up the new from/to.
//   3. Typing into the "from" picker flips the highlighted preset
//      button from "Last 7d" back to "Custom" — without that flip
//      the highlight would lie about what's actually being queried.
function localYmd(d: Date): string {
  const y = d.getFullYear();
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${day}`;
}

test("quick-pick presets update inputs, JSON refetch, and CSV URL", async ({
  page,
}) => {
  await login(page, { username: ORG_ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/admin/webhooks");

  const toggle = page.getByTestId("btn-purger-alert-history-toggle");
  await expect(toggle).toBeVisible({ timeout: 15_000 });
  const firstFetch = waitForHistoryJsonFetch(page);
  await toggle.click();
  await firstFetch;

  const fromInput = page.getByTestId("input-purger-alert-history-from");
  const toInputEl = page.getByTestId("input-purger-alert-history-to");
  const downloadBtn = page.getByTestId("btn-purger-alert-history-download-csv");
  await expect(downloadBtn).toBeVisible({ timeout: 10_000 });

  const preset24h = page.getByTestId("btn-purger-alert-history-preset-24h");
  const preset7d = page.getByTestId("btn-purger-alert-history-preset-7d");
  const preset30d = page.getByTestId("btn-purger-alert-history-preset-30d");
  const presetCustom = page.getByTestId(
    "btn-purger-alert-history-preset-custom",
  );

  // The panel initialises with "30d" highlighted (see PurgerAlertHistoryPanel).
  await expect(preset30d).toHaveAttribute("aria-pressed", "true");

  // --- Case 1: click "24h" ---
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayYmd = localYmd(today);

  const fetch24h = waitForHistoryJsonFetch(page);
  await preset24h.click();
  const json24h = await fetch24h;

  await expect(fromInput).toHaveValue(todayYmd);
  await expect(toInputEl).toHaveValue(todayYmd);
  await expect(preset24h).toHaveAttribute("aria-pressed", "true");
  await expect(preset30d).toHaveAttribute("aria-pressed", "false");
  // The JSON list refetched with the new range — both `from` and
  // `to` must now appear on the URL.
  expect(json24h.url()).toMatch(/[?&]from=/);
  expect(json24h.url()).toMatch(/[?&]to=/);

  // CSV download must carry the same from/to range — that's the
  // contract Task #1357 pins down.
  const csv24hReqPromise = page.waitForRequest(
    (req) =>
      req.url().includes("/public-api/webhooks/purger-alert-history.csv") &&
      req.method() === "GET",
    { timeout: 15_000 },
  );
  const csv24hDownloadPromise = page.waitForEvent("download", {
    timeout: 15_000,
  });
  await downloadBtn.click();
  const csv24hReq = await csv24hReqPromise;
  const csv24hUrl = new URL(csv24hReq.url(), "http://x");
  expect(csv24hUrl.searchParams.get("from")).toBe(
    json24h.url().match(/[?&]from=([^&]+)/)![1],
  );
  expect(csv24hUrl.searchParams.get("to")).toBe(
    json24h.url().match(/[?&]to=([^&]+)/)![1],
  );
  await csv24hDownloadPromise;

  // --- Case 2: click "Last 7d" ---
  const sevenDaysAgo = new Date(today);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
  const sevenDaysAgoYmd = localYmd(sevenDaysAgo);

  const fetch7d = waitForHistoryJsonFetch(page);
  await preset7d.click();
  const json7d = await fetch7d;

  await expect(fromInput).toHaveValue(sevenDaysAgoYmd);
  await expect(toInputEl).toHaveValue(todayYmd);
  await expect(preset7d).toHaveAttribute("aria-pressed", "true");
  await expect(preset24h).toHaveAttribute("aria-pressed", "false");
  expect(json7d.url()).toMatch(/[?&]from=/);
  expect(json7d.url()).toMatch(/[?&]to=/);
  // The new from value must differ from the 24h preset's — a
  // regression that kept the prior range would show identical
  // `from=` params here.
  const from24h = json24h.url().match(/[?&]from=([^&]+)/)![1];
  const from7d = json7d.url().match(/[?&]from=([^&]+)/)![1];
  expect(from7d).not.toBe(from24h);

  const csv7dReqPromise = page.waitForRequest(
    (req) =>
      req.url().includes("/public-api/webhooks/purger-alert-history.csv") &&
      req.method() === "GET",
    { timeout: 15_000 },
  );
  const csv7dDownloadPromise = page.waitForEvent("download", {
    timeout: 15_000,
  });
  await downloadBtn.click();
  const csv7dReq = await csv7dReqPromise;
  const csv7dUrl = new URL(csv7dReq.url(), "http://x");
  expect(csv7dUrl.searchParams.get("from")).toBe(from7d);
  expect(csv7dUrl.searchParams.get("to")).toBe(
    json7d.url().match(/[?&]to=([^&]+)/)![1],
  );
  await csv7dDownloadPromise;

  // --- Case 3: typing into the "from" picker flips highlight to Custom ---
  // Use fill() to simulate an admin typing a date directly into the
  // picker — the panel listens on onChange and should immediately
  // demote the active preset. Use a date that differs from the
  // current "Last 7d" value so the change event is guaranteed to
  // fire and we're not relying on no-op fill semantics.
  const threeDaysAgo = new Date(today);
  threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
  const threeDaysAgoYmd = localYmd(threeDaysAgo);
  await expect(presetCustom).toHaveAttribute("aria-pressed", "false");
  await fromInput.fill(threeDaysAgoYmd);
  await expect(fromInput).toHaveValue(threeDaysAgoYmd);
  await expect(presetCustom).toHaveAttribute("aria-pressed", "true");
  await expect(preset7d).toHaveAttribute("aria-pressed", "false");
});
