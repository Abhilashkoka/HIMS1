import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// Task #502 — end-to-end coverage for the admin Webhooks page's
// shared-view-events purger failure surface (Task #428). Task #428
// added unit-level coverage for the API helpers (success/error
// columns, lastTickStatus, status="error" tooltip rows) but nothing
// exercises the React rendering itself: a regression in the banner's
// `severity` prop, the Cell `fill` colour for failed ticks, or the
// custom Tooltip's "Failed: <error>" line would slip past the unit
// suite.
//
// What this spec proves:
//   1. Seeding a single failed tick into
//      `webhook_shared_view_events_purge_history` (success=false,
//      error="<unique-msg>") is enough to flip the shared-view stale-
//      warning banner from amber/hidden to the red ("error") tone and
//      include the captured message — i.e. the React `severity` prop
//      and the message-suffix string interpolation are wired through.
//   2. The trend chart renders that same tick as a red bar — i.e. the
//      per-Cell `data-status` attribute and the red fill assignment
//      survive Recharts' SVG render path.
//   3. Hovering the red bar pops the custom Tooltip and shows the
//      "Failed: <error>" line — i.e. the custom Tooltip content prop
//      receives the per-row `status`/`error` and renders them.
//   4. The "N failed ticks" banner above the chart counts the failure
//      and references it.
//
// The history table is global (process-wide), not org-scoped — so a
// fresh org doesn't isolate us from leftover history rows. We work
// around that by tagging the seeded error with a unique TAG and
// asserting on that exact text rather than on counts. Inserting our
// row last guarantees it has the highest id, which is what
// `getSharedViewEventsRetentionStats` reads via `ORDER BY id DESC
// LIMIT 1` to derive `lastTickStatus`.

const TAG = `whpf${Math.random().toString(36).slice(2, 8)}`;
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
const ERROR_MESSAGE = `${TAG}: relation does not exist (boom)`;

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
  // Ensure the history table exists before we seed — the API server
  // bootstraps it lazily on first request to a webhooks endpoint, but
  // the SQL seed below has to find the table already present. Mirror
  // the production schema (success defaults true, error nullable) so
  // the `getSharedViewEventsRetentionStats` SELECT finds the columns
  // it expects.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_events_purge_history (
      id           BIGSERIAL PRIMARY KEY,
      ran_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cleared      INTEGER NOT NULL DEFAULT 0,
      duration_ms  INTEGER NOT NULL DEFAULT 0
    );
  `);
  await q(`
    ALTER TABLE webhook_shared_view_events_purge_history
      ADD COLUMN IF NOT EXISTS success BOOLEAN NOT NULL DEFAULT true;
  `);
  await q(`
    ALTER TABLE webhook_shared_view_events_purge_history
      ADD COLUMN IF NOT EXISTS error TEXT;
  `);

  // Fresh org + admin so the chart's `enabled: isOrgAdmin` gate
  // resolves true and the failed-tick chart actually renders. The
  // retention card itself renders for any role, but the chart
  // (`block-shared-view-events-purge-history`) and the "N failed
  // ticks" banner above it are gated on org_admin, matching the
  // /shared-view-events/purge-history route's role gate.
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

  // Seed the failed tick LAST so it claims the highest id. The
  // `getSharedViewEventsRetentionStats` SELECT reads
  // `ORDER BY id DESC LIMIT 1` to pick the tick that drives
  // `lastTickStatus`, so a row inserted after ours by a concurrent
  // process or a leftover seed could otherwise mask the failure. We
  // re-check this just before the test runs (see below) to keep the
  // assertion ground truth honest.
  //
  // `cleared = 1` (rather than 0) so the bar has non-zero height and
  // therefore actually renders. Recharts skips drawing a path when
  // both height and y-extent collapse to zero, so a failed tick that
  // recorded `cleared = 0` would render as an invisible bar — the
  // tooltip data is wired through, but there's no path to hover. A
  // partial-clear-then-fail (cleared > 0, success=false) is a
  // realistic failure shape and is what we want to assert on.
  const [{ id: historyRowId }] = await q<{ id: number }>(
    `INSERT INTO webhook_shared_view_events_purge_history
       (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW(), 1, 12, false, $1)
     RETURNING id`,
    [ERROR_MESSAGE],
  );
  fixtures.historyRowId = historyRowId;
});

test.afterAll(async () => {
  try {
    if (fixtures.historyRowId) {
      // Targeted delete on the seeded row only — leaves any unrelated
      // history rows the dev DB already had alone.
      await q(
        `DELETE FROM webhook_shared_view_events_purge_history WHERE id = $1`,
        [fixtures.historyRowId],
      ).catch(() => undefined);
    }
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
    await pool.end().catch(() => undefined);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(USERNAME);
  await page.getByLabel(/password/i).fill(PASSWORD);
  const loginResp = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/auth/login") && r.request().method() === "POST",
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: /sign in/i }).click();
  const resp = await loginResp;
  expect(resp.status()).toBe(200);
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), {
    timeout: 15_000,
  });
}

test("admin Webhooks page surfaces a seeded failed shared-view-events tick as a red banner and a red bar with the captured error in its tooltip", async ({
  page,
}) => {
  // Sanity: confirm OUR seeded row is still the latest in the history
  // table at the moment the test runs. If a concurrent process (or a
  // leftover seed from a previous failed run) snuck a row in after
  // beforeAll, `lastTickStatus` would resolve to that newer row and
  // the banner assertions below would be meaningless. We re-insert
  // ours if we lost the race, so the test is self-healing rather
  // than flaky.
  const latest = await q<{ id: number }>(
    `SELECT id FROM webhook_shared_view_events_purge_history
     ORDER BY id DESC LIMIT 1`,
  );
  if (latest[0]?.id !== fixtures.historyRowId) {
    const [{ id }] = await q<{ id: number }>(
      `INSERT INTO webhook_shared_view_events_purge_history
         (ran_at, cleared, duration_ms, success, error)
       VALUES (NOW(), 1, 12, false, $1)
       RETURNING id`,
      [ERROR_MESSAGE],
    );
    // Replace the tracked row id so afterAll deletes the survivor.
    if (fixtures.historyRowId) {
      await q(
        `DELETE FROM webhook_shared_view_events_purge_history WHERE id = $1`,
        [fixtures.historyRowId],
      ).catch(() => undefined);
    }
    fixtures.historyRowId = id;
  }

  await login(page);

  // Wait for the retention-stats and purge-history responses to land
  // before asserting on the rendered surface — both are independent
  // React Query fetches kicked off by the page mount, and the failure
  // surface only appears once both have resolved with our seeded row.
  const retentionResp = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          "/public-api/webhooks/shared-view-events/retention-stats",
        ) && r.request().method() === "GET",
    { timeout: 20_000 },
  );
  const historyResp = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          "/public-api/webhooks/shared-view-events/purge-history",
        ) && r.request().method() === "GET",
    { timeout: 20_000 },
  );

  await page.goto("/admin/webhooks");

  const [, history] = await Promise.all([retentionResp, historyResp]);
  // Capture the purge-history payload so we can locate OUR specific
  // seeded tick by index in the chart, not just "any failed tick". On
  // a shared/dirty dev DB other failed history rows may exist; the
  // banner assertions are already pinned by unique TAG, but the chart
  // tooltip step is the one place where "first red bar" wouldn't be
  // deterministic without this lookup.
  //
  // The API returns `{ runs }` ordered newest-first (ORDER BY id DESC
  // in `getSharedViewEventsPurgeHistory`). The chart memo
  // (`sharedViewEventsPurgeChartData`) reverses that into oldest-first
  // before feeding it to <Bar>. So the chart bar index for our
  // seeded row is `runs.length - 1 - apiIndex`. Cells get their
  // `data-testid="bar-shared-view-events-purge-tick-${idx}"` from
  // that chart-data index.
  const historyJson = (await history.json().catch(() => null)) as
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

  // ── 1. Stale-warning banner is in error tone with the captured msg ─
  // The component's `sharedViewEventsStaleness` memo flips to
  // severity="error" whenever the most recent recorded tick errored,
  // independently of the staleness/no-tick heuristics. The banner
  // surfaces the captured error as an "Error: <message>" suffix.
  const staleBanner = page.getByTestId("text-shared-view-events-stale-warning");
  await expect(staleBanner).toBeVisible({ timeout: 15_000 });
  await expect(staleBanner).toHaveAttribute("data-severity", "error");
  await expect(staleBanner).toHaveAttribute("role", "alert");
  await expect(staleBanner).toContainText(/errored on its most recent tick/i);
  await expect(staleBanner).toContainText(ERROR_MESSAGE);

  // ── 2. Per-chart "N failed ticks" banner counts the failure ────────
  // This banner sits above the chart and only appears when
  // `sharedViewEventsPurgeErrorCount > 0`. Its presence proves that
  // the chart-level memo also saw the seeded `status: "error"` row
  // (separate code path from the staleness banner above).
  const errorsBanner = page.getByTestId("alert-shared-view-events-purge-errors");
  await expect(errorsBanner).toBeVisible({ timeout: 10_000 });
  await expect(errorsBanner).toContainText(/ticks failed/i);

  // ── 3. The chart renders our failed tick as a red bar ─────────────
  // Recharts forwards Cell-level props onto the rendered SVG <path>,
  // including the `data-status`, `data-testid`, and `fill` we set on
  // each Cell. We pin the bar by the index we computed from the API
  // payload so this assertion is exact even when the dev DB has
  // unrelated history rows alongside ours. `data-status="error"` is
  // the structured contract Task #428 added; the red fill colour
  // (#ef4444) is the visible signal admins react to — we assert both
  // so a drift between them (someone refactors the colour map but
  // not the data attr, or vice versa) doesn't slip through.
  const chart = page.getByTestId("chart-shared-view-events-purge-history");
  await expect(chart).toBeVisible({ timeout: 10_000 });
  const seededBar = chart.locator(
    `[data-testid="bar-shared-view-events-purge-tick-${seededBarIndex}"]`,
  );
  await expect(seededBar).toBeVisible({ timeout: 10_000 });
  await expect(seededBar).toHaveAttribute("data-status", "error");
  await expect(seededBar).toHaveAttribute("fill", "#ef4444");

  // ── 4. Hovering the red bar opens the custom Tooltip with the msg ─
  // The custom Recharts Tooltip content (defined inline on the
  // ComposedChart) renders a "Failed: <error>" line in red text when
  // the row's status is "error". Hovering forces Recharts to evaluate
  // `active` + `payload` for that specific bar. We don't rely on a
  // single synthetic `mouse` event because Recharts attaches its
  // hover detection to the chart container; the locator's `.hover()`
  // moves the pointer to the bar's centre which is sufficient.
  await seededBar.hover({ force: true });

  // The Tooltip is a popover-style div Recharts renders into the
  // chart wrapper. We look for our seeded error message inside it
  // rather than guessing at a Recharts-internal class name. Polling
  // accommodates the small render delay between `hover()` resolving
  // and Recharts re-rendering the tooltip with the active payload.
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
