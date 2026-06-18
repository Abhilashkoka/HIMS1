import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #875 — end-to-end coverage for the delivery-body purger's
// "View full history" diagnostics dialog (Task #264) on the admin
// Webhooks page.
//
// Task #264 adds a Radix `Dialog` over the existing retention card.
// The vitest case asserts the data + filter + pagination wiring, but
// Radix portals, sticky-table scroll-overflow, and focus management
// behave differently in jsdom than in a real browser. This sibling
// spec mirrors `webhook-subs-purge-history-chart.spec.ts` and proves
// the dialog itself works end-to-end:
//
//   1. The "View full history" trigger (`button-open-purge-tick-
//      diagnostics`, org-admin-gated) opens the Radix dialog
//      (`dialog-purge-tick-diagnostics`), which fetches the full
//      200-row window from /public-api/webhooks/purge-history?limit=200
//      and renders one table row per recorded tick.
//   2. Pagination works: with > 25 ticks (the page size), the "Next"
//      button advances to page 2 and reveals the next slice of rows
//      (row testids carry the absolute index, so page 2's first row is
//      `row-purge-diagnostics-25`).
//   3. The "Show failed ticks only" checkbox filters the table down to
//      the seeded failed ticks (identified by their unique tagged error
//      message, which only renders in the error column for failed rows).
//   4. The dialog closes cleanly (Escape) and unmounts from the DOM.
//
// `webhook_purge_runs` is a process-wide table (the purger is global,
// not org-scoped), so a fresh org doesn't isolate us from leftover
// history rows. We work around that the same way the chart spec does:
//   - BIGSERIAL guarantees our freshly-seeded rows get the highest ids,
//     and the dialog renders newest-first, so OUR rows always occupy
//     the first page(s) — making `row-purge-diagnostics-0..29`
//     deterministically ours.
//   - We tag every seeded row via the `error` column (prefixed with a
//     unique marker) so afterAll can DELETE only our rows. On a
//     successful tick the `error` column is normally NULL and the UI
//     only renders it for failed rows, so tagging ok rows is invisible
//     in the UI but still lets cleanup target them.

const TAG = `whtd${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ORG_ADMIN_USERNAME = `${TAG}-orgadmin`;

// Marker prefixed onto the `error` column of every seeded tick so the
// afterAll cleanup can DELETE only our rows (via `LIKE 'marker%'`)
// without touching real purger history the dev DB happens to carry.
const SEED_MARKER = `${TAG}-seed`;
// Distinctive error message for the two seeded FAILED ticks. Carries
// the marker (so cleanup's LIKE matches it) and a recognisable suffix
// we can assert on in the dialog's error column under the failed-only
// filter.
const FAILED_ERROR = `${SEED_MARKER}: relation does not exist (boom)`;

// Seed comfortably more than one page (PURGE_DIAGNOSTICS_PAGE_SIZE = 25)
// so the Next button is enabled and page 2 has rows. 30 total = page 1
// (rows 0–24) + page 2 (rows 25–29, all still ours).
const OK_TICKS = 28;
const FAILED_TICKS = 2;
const TOTAL_SEEDED = OK_TICKS + FAILED_TICKS;

const fixtures: {
  orgId?: number;
  branchId?: number;
  orgAdminUserId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The `webhook_purge_runs` table is bootstrapped lazily on the first
  // request to a webhooks endpoint. Mirror its production shape
  // (success defaults true, error nullable) so the seed below always
  // finds the columns it expects, even if no admin has hit the page
  // yet on this dev DB.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_purge_runs (
      id           BIGSERIAL PRIMARY KEY,
      ran_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cleared      INTEGER NOT NULL DEFAULT 0,
      duration_ms  INTEGER NOT NULL DEFAULT 0
    );
  `);
  await q(`
    ALTER TABLE webhook_purge_runs
      ADD COLUMN IF NOT EXISTS success BOOLEAN NOT NULL DEFAULT true;
  `);
  await q(`
    ALTER TABLE webhook_purge_runs
      ADD COLUMN IF NOT EXISTS error TEXT;
  `);

  // Fresh org + branch + org_admin so the diagnostics trigger renders
  // (it's gated on `isOrgAdmin`, matching the server-side role gate on
  // /public-api/webhooks/purge-history).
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
    [orgId, ORG_ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Org Admin`, branchId],
  );
  fixtures.orgAdminUserId = orgAdminId;

  // Seed the OK ticks oldest-first so ids ascend chronologically, then
  // the two FAILED ticks LAST so they claim the highest ids. Because
  // the dialog renders newest-first, our failed ticks land at the top
  // of both the unfiltered list (rows 0–1) and the failed-only list —
  // making the failed-filter assertion deterministic even when the dev
  // DB carries unrelated failed history rows. `cleared` varies so the
  // rows look realistic; values don't affect the dialog assertions.
  for (let i = 0; i < OK_TICKS; i++) {
    await q(
      `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
       VALUES (NOW() - ($1 || ' minutes')::interval, $2, $3, true, $4)`,
      [String(TOTAL_SEEDED - i), 100 + i * 5, 20 + i, SEED_MARKER],
    );
  }
  await q(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '2 minutes', 0, 11, false, $1),
            (NOW() - INTERVAL '1 minutes', 0, 13, false, $1)`,
    [FAILED_ERROR],
  );
});

test.afterAll(async () => {
  try {
    // Targeted delete on our seeded rows only (marker-prefixed error) —
    // leaves any unrelated history rows the dev DB already had alone.
    await q(`DELETE FROM webhook_purge_runs WHERE error LIKE $1`, [
      `${SEED_MARKER}%`,
    ]).catch(() => undefined);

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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Wait for the diagnostics dialog's own data fetch to land. It's the
// `?limit=200` variant — distinct from the trend chart's default-limit
// fetch that fires on page mount, and from the CSV export endpoint that
// shares the prefix. We register the listener BEFORE clicking open so
// we don't race the request the dialog kicks off on mount.
async function waitForDiagnosticsFetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purge-history") &&
      r.url().includes("limit=200") &&
      !r.url().includes("/purge-history.csv") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

test("org-admin opens the purge-tick diagnostics dialog, pages through ticks, filters to failures, and closes it cleanly", async ({
  page,
}) => {
  await login(page, { username: ORG_ADMIN_USERNAME, password: PASSWORD });

  // The Webhooks page opens two long-lived SSE streams on mount
  // (`/webhooks/subscriptions/stream` and
  // `/webhooks/audit-history/filters/stream`). On HTTP/1.1 these hold
  // open sockets and, together, can saturate the browser's per-host
  // connection pool — so a fetch issued LATER (the dialog's `?limit=200`
  // load, which only fires on open) can hang indefinitely waiting for a
  // free socket. The trend-chart sibling never hits this because its
  // fetch fires on mount, before the streams are established. We don't
  // exercise realtime here, so abort the streams up front to keep a
  // socket free for the dialog's fetch.
  await page.route(
    (url) => url.pathname.includes("/public-api/webhooks/") && url.pathname.endsWith("/stream"),
    (route) => route.abort(),
  );

  await page.goto("/admin/webhooks");

  // ── 1. The diagnostics trigger renders (org-admin-gated) ───────────
  // The sparkline + "View full history" button only render once the
  // retention-stats fetch lands with at least one recent tick — our
  // seed guarantees that.
  const openBtn = page.getByTestId("button-open-purge-tick-diagnostics");
  await expect(openBtn).toBeVisible({ timeout: 20_000 });

  // ── 2. Clicking it opens the dialog and loads the full window ───────
  const diagFetch = waitForDiagnosticsFetch(page);
  await openBtn.click();
  const resp = await diagFetch;
  expect(resp.status()).toBe(200);

  const dialog = page.getByTestId("dialog-purge-tick-diagnostics");
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(
    dialog.getByRole("heading", { name: /Purge tick diagnostics/i }),
  ).toBeVisible();

  // ── 3. One table row per recorded tick, page 1 is full ─────────────
  // The table caps each page at PURGE_DIAGNOSTICS_PAGE_SIZE (25). Our
  // seed (30 rows) sits at the top (highest ids → newest), so page 1 is
  // a full 25 rows and `row-purge-diagnostics-0` is one of ours.
  const region = page.getByTestId("region-purge-diagnostics-table");
  await expect(region).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("row-purge-diagnostics-0")).toBeVisible();
  await expect(
    region.locator('[data-testid^="row-purge-diagnostics-"]'),
  ).toHaveCount(25);
  // The totals line reflects the loaded window (>= our seeded count).
  await expect(
    page.getByTestId("text-purge-diagnostics-totals"),
  ).toContainText(/failed of \d+ loaded/i);

  // ── 4. Pagination: Next advances to page 2 and reveals new rows ─────
  const pageLabel = page.getByTestId("text-purge-diagnostics-page");
  await expect(pageLabel).toContainText(/Page 1 of/i);
  const nextBtn = page.getByTestId("button-purge-diagnostics-next");
  await expect(nextBtn).toBeEnabled();
  await nextBtn.click();
  await expect(pageLabel).toContainText(/Page 2 of/i);
  // Row testids carry the absolute index within the filtered list, so
  // page 2's first row is index 25 (still one of our 30 seeded rows).
  await expect(page.getByTestId("row-purge-diagnostics-25")).toBeVisible();
  await expect(page.getByTestId("row-purge-diagnostics-0")).toHaveCount(0);
  // Back to page 1 via Previous so the failed-only filter (which resets
  // to page 1) is exercised from a known state.
  await page.getByTestId("button-purge-diagnostics-prev").click();
  await expect(pageLabel).toContainText(/Page 1 of/i);

  // ── 5. "Show failed ticks only" filters down to the failures ───────
  // Flipping the filter resets to page 1 and narrows the table to
  // error-status ticks. Our two seeded failures are the newest failed
  // rows, so they sit at the top; their tagged error message renders in
  // the error column (only populated for failed rows), which we assert
  // on to prove the filter kept OUR failures and dropped the ok rows.
  const failedOnly = page.getByTestId("checkbox-purge-diagnostics-failed-only");
  await failedOnly.click();
  await expect(pageLabel).toContainText(/Page 1 of/i);
  await expect(region.getByText(FAILED_ERROR).first()).toBeVisible({
    timeout: 10_000,
  });
  // Every visible row must be a failure now (no ok-status rows leaked
  // through the filter).
  await expect(
    region.locator('[data-testid^="row-purge-diagnostics-"][data-status="ok"]'),
  ).toHaveCount(0);
  await expect(
    region
      .locator('[data-testid^="row-purge-diagnostics-"][data-status="error"]')
      .first(),
  ).toBeVisible();

  // ── 6. The dialog closes cleanly (Escape unmounts the portal) ──────
  await page.keyboard.press("Escape");
  await expect(
    page.getByTestId("dialog-purge-tick-diagnostics"),
  ).toHaveCount(0);
  // The trigger is still on the page, so the dialog can be reopened —
  // proving the unmount didn't tear down its host card.
  await expect(openBtn).toBeVisible();
});
