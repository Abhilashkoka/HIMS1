import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #855 — end-to-end coverage for the delivery-body purger trend
// chart card's *failed-tick* path on the admin Webhooks page.
//
// Task #256 added e2e coverage for this card's happy path (the card
// mounting, the chart rendering, and the near-cap amber alert). The
// neighbouring shared-view-events purger card has a failed-tick spec
// (webhook-subs-purger-failed-tick-banner.spec.ts) that proves seeding
// a tick with success=false / error="..." flips its banner red, draws
// a red bar, and surfaces "Failed: <error>" in the hover tooltip. The
// delivery-body card uses the same code paths (the `alert-purge-errors`
// banner, the `#ef4444` red Cell fill, the custom Tooltip's
// "Failed: <error>" line) but no spec exercised them — a regression
// that broke the failure colouring or the tooltip on THIS sub-card
// would slip past the suite. This spec closes that gap.
//
// What this spec proves:
//   1. Seeding a single failed tick into `webhook_purge_runs`
//      (success=false, error="<unique-msg>") makes the
//      `alert-purge-errors` banner appear and count the failure — i.e.
//      the `purgeErrorCount` memo saw the seeded `status: "error"` row
//      and the React conditional rendered.
//   2. The trend chart renders that same tick as a red bar — i.e. the
//      per-Cell `data-status="error"` attribute and the `#ef4444` fill
//      assignment survive Recharts' SVG render path.
//   3. Hovering the red bar pops the custom Tooltip and shows the
//      "Failed: <error>" line — i.e. the custom Tooltip content prop
//      receives the per-row `status`/`error` and renders them.
//
// `webhook_purge_runs` is a process-wide table (the purger is global,
// not org-scoped) — so a fresh org doesn't isolate us from leftover
// history rows. We tag the seeded error with a unique TAG and locate
// OUR specific tick by index in the chart, rather than asserting on
// "any failed bar". The banner assertion is pinned to the count being
// at least 1 (other unrelated failed rows in the dev DB would only
// raise it), and the bar/tooltip assertions are pinned to the exact
// index we computed from the API payload.

const TAG = `whdbf${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
// Distinctive error message so we can pin the assertions to OUR
// seeded failure even if the dev DB has unrelated history rows. The
// API truncates long error messages server-side, but anything well
// under ~200 chars rides through unmodified.
const ERROR_MESSAGE = `${TAG}: delivery-body purge boom (relation missing)`;

// Non-zero `cleared` value for the seeded failed tick. The
// delivery-body Bar now carries a `minPointSize` floor on error rows
// (so even a zero-height failed bar paints), but we keep a small
// positive value here so the test stays robust regardless of that
// floor. Kept well below any realistic near-cap threshold so the
// failure (red) colouring — not the near-cap (amber) colouring — is
// what we exercise.
const FAILED_CLEARED = 42;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  historyRowId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The `webhook_purge_runs` table is bootstrapped lazily on the first
  // request to a webhooks endpoint. Mirror its production shape
  // (success defaults true, error nullable) so the seed below can
  // always find the columns it expects, even if no admin has hit the
  // page yet on this dev DB.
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

  // Fresh org + admin so the chart's `enabled: isOrgAdmin` gate
  // resolves true and the failed-tick chart actually renders. The card
  // and its `alert-purge-errors` banner are gated on org_admin,
  // matching the /webhooks/purge-history route's role gate.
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

  // Seed a single failed tick. `success=false` + a distinctive error
  // is enough to drive `status: "error"` through the API, which the
  // chart maps onto the red Cell fill, the `data-status` attribute,
  // the `purgeErrorCount` banner, and the custom tooltip. The unique
  // `error` text doubles as our cleanup tag (afterAll deletes by it).
  const [{ id: historyRowId }] = await q<{ id: number }>(
    `INSERT INTO webhook_purge_runs
       (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW(), $1, 17, false, $2)
     RETURNING id`,
    [FAILED_CLEARED, ERROR_MESSAGE],
  );
  fixtures.historyRowId = historyRowId;
});

test.afterAll(async () => {
  try {
    // Targeted delete on the seeded row only — leaves any unrelated
    // history rows the dev DB already had alone. The unique error text
    // is our tag.
    await q(`DELETE FROM webhook_purge_runs WHERE error = $1`, [
      ERROR_MESSAGE,
    ]).catch(() => undefined);

    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]).catch(
        () => undefined,
      );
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

// Wait for the React Query fetch the chart depends on to land. We
// register the listener BEFORE navigating so we don't race the initial
// request that fires on mount. The CSV export endpoint shares the
// prefix, so filter it out and keep only the JSON chart-data fetch.
async function waitForPurgeHistoryFetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purge-history") &&
      !r.url().includes("/purge-history.csv") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

test("admin Webhooks page surfaces a seeded failed delivery-body purger tick as the error banner and a red bar with the captured error in its tooltip", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  const historyResp = waitForPurgeHistoryFetch(page);
  await page.goto("/admin/webhooks");
  const resp = await historyResp;
  expect(resp.status()).toBe(200);

  // Capture the purge-history payload so we can locate OUR specific
  // seeded tick by index in the chart, not just "any failed bar". On a
  // shared/dirty dev DB other failed rows may exist.
  //
  // The API returns `{ runs }` ordered newest-first (ORDER BY id DESC
  // in `getDeliveryBodyPurgeHistory`). The chart memo (`purgeChartData`)
  // reverses that into oldest-first before feeding it to <Bar>. So the
  // chart bar index for our seeded row is `runs.length - 1 - apiIndex`.
  // Cells get their `data-testid="bar-purge-tick-${idx}"` from that
  // chart-data index.
  const historyJson = (await resp.json().catch(() => null)) as
    | {
        runs?: Array<{ error?: string | null; status?: "ok" | "error" }>;
      }
    | null;
  const runs = historyJson?.runs ?? [];
  const apiIndex = runs.findIndex(
    (r) => typeof r?.error === "string" && r.error === ERROR_MESSAGE,
  );
  expect(
    apiIndex,
    "purge-history API should return our seeded failed tick",
  ).toBeGreaterThanOrEqual(0);
  const seededBarIndex = runs.length - 1 - apiIndex;

  // ── 1. The card + chart mount (gated on `isOrgAdmin`) ──────────────
  const card = page.getByTestId("card-webhook-purge-history");
  await expect(card).toBeVisible({ timeout: 15_000 });
  const chart = page.getByTestId("chart-purge-history");
  await expect(chart).toBeVisible({ timeout: 15_000 });

  // ── 2. The "N ticks failed" banner appears and counts the failure ──
  // `alert-purge-errors` only renders when `purgeErrorCount > 0`. Its
  // presence proves the chart-level memo saw our seeded `status:
  // "error"` row. The visible text references the failed-tick count and
  // the red-bar hint.
  const errorsBanner = page.getByTestId("alert-purge-errors");
  await expect(errorsBanner).toBeVisible({ timeout: 10_000 });
  await expect(errorsBanner).toContainText(/ticks failed/i);

  // ── 3. The chart renders our failed tick as a red bar ──────────────
  // Recharts forwards Cell-level props onto the rendered SVG <path>,
  // including the `data-status`, `data-testid`, and `fill` we set on
  // each Cell. We pin the bar by the index we computed from the API
  // payload so this assertion is exact even when the dev DB has
  // unrelated history rows. We assert BOTH `data-status="error"` (the
  // structured contract) and the red `#ef4444` fill (the visible signal
  // admins react to) so a drift between them doesn't slip through.
  const seededBar = chart.locator(
    `[data-testid="bar-purge-tick-${seededBarIndex}"]`,
  );
  await expect(seededBar).toBeVisible({ timeout: 10_000 });
  await expect(seededBar).toHaveAttribute("data-status", "error");
  await expect(seededBar).toHaveAttribute("fill", "#ef4444");

  // ── 4. Hovering the red bar opens the custom Tooltip with the msg ──
  // The custom Recharts Tooltip content renders a "Failed: <error>"
  // line in red text when the row's status is "error". Hovering forces
  // Recharts to evaluate `active` + `payload` for that specific bar.
  await seededBar.hover({ force: true });

  // The Tooltip is a popover-style div Recharts renders into the chart
  // wrapper. We look for our seeded error message inside it rather than
  // guessing at a Recharts-internal class name. Polling accommodates
  // the small render delay between `hover()` resolving and Recharts
  // re-rendering the tooltip with the active payload.
  await expect
    .poll(
      async () =>
        chart
          .locator(`text=Failed: ${ERROR_MESSAGE}`)
          .first()
          .isVisible()
          .catch(() => false),
      { timeout: 10_000 },
    )
    .toBe(true);
});
