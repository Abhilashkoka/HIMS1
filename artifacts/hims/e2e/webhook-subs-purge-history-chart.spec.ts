import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #256 — end-to-end coverage for the delivery-body purger trend
// chart card on the admin Webhooks page.
//
// The chart's underlying service (`getDeliveryBodyPurgeHistory`) and
// the `/public-api/webhooks/purge-history` route already have unit /
// integration tests, but nothing exercises the UI itself: the
// `card-webhook-purge-history` Card, the `chart-purge-history`
// ResponsiveContainer, the near-cap amber alert, or the org-admin
// gate. A regression in any of those would slip past the current
// suite. This spec asserts:
//
//   1. As an org-admin, the card mounts and the Recharts chart
//      renders after `/public-api/webhooks/purge-history` resolves.
//   2. With at least one seeded tick whose `cleared` value is well
//      above the 90% near-cap threshold (`floor(0.9 * batchCap)`,
//      e.g. >= 4500 at the default 5000 batch), the amber
//      `alert-purge-near-cap` banner appears. The seed uses an
//      intentionally huge `cleared` (`NEAR_CAP_CLEARED`) so the
//      assertion stays stable if the env-configured batch cap is
//      raised.
//   3. As a branch-admin (no `org_admin` / `super_admin` role), the
//      card is not rendered at all — matching the page's
//      `isOrgAdmin ? <Card …/> : null` gate and the API route's
//      `requireRole("org_admin", "super_admin")`.
//
// `webhook_purge_runs` is a process-wide table (the purger is global,
// not org-scoped). Pre-existing rows in the dev DB don't break our
// assertions: BIGSERIAL guarantees our seeds get the highest ids and
// the chart's `?limit=60` window covers them. We tag our seed via the
// `error` column so cleanup can target only our rows.

const TAG = `whph${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ORG_ADMIN_USERNAME = `${TAG}-orgadmin`;
const BRANCH_ADMIN_USERNAME = `${TAG}-branchadmin`;

// Marker dropped into the `error` column on each seeded tick so the
// afterAll cleanup can DELETE only our rows — without touching any
// real purger history that the dev DB happens to be carrying. The
// `error` column on a successful tick is normally NULL, so this is
// safe to filter on.
const SEED_MARKER = `${TAG}-seed`;

// `cleared` value for the seeded "near-cap" tick. Picked well above
// any realistic `WEBHOOK_DELIVERY_BODY_PURGE_BATCH` so the row always
// satisfies `cleared >= floor(0.9 * batchCap)` and arms the
// `alert-purge-near-cap` banner regardless of the env config.
const NEAR_CAP_CLEARED = 999_999;

const fixtures: {
  orgId?: number;
  branchId?: number;
  orgAdminUserId?: number;
  branchAdminUserId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The `webhook_purge_runs` table is bootstrapped lazily on the
  // first request to a webhooks endpoint. Mirror its production
  // shape (success defaults true, error nullable) so the seed below
  // can always find the columns it expects, even if no admin has hit
  // the page yet on this dev DB.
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

  // Fresh org + branch — the chart is global, but we still need an
  // org_admin (for the visible-card test) and a branch_admin (for
  // the hidden-card test), and roles are per-user-per-org.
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

  const [{ id: branchAdminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [
      orgId,
      BRANCH_ADMIN_USERNAME,
      PASSWORD_HASH,
      `${TAG} Branch Admin`,
      branchId,
    ],
  );
  fixtures.branchAdminUserId = branchAdminId;

  // Seed a few purger ticks so the chart has data to draw. Using
  // distinct `cleared` values keeps the order visually meaningful
  // and ensures at least one bar is non-zero (Recharts skips drawing
  // a path when `cleared` collapses to 0). The third tick uses a
  // deliberately huge `cleared` value — `NEAR_CAP_CLEARED` — so it
  // always satisfies `cleared >= floor(0.9 * batchCap)` regardless
  // of how the env-driven `WEBHOOK_DELIVERY_BODY_PURGE_BATCH` is
  // configured (default 5000, but devs sometimes raise it). Picking
  // a value comfortably above any realistic batch cap keeps the
  // near-cap assertion stable as the env evolves.
  // We insert oldest-first so id order matches chronological order;
  // this isn't strictly required (the chart re-sorts via
  // `slice().reverse()` against id-DESC API order), but it keeps
  // the dev DB tidy.
  await q(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '6 minutes', 120,             18, true, $1),
            (NOW() - INTERVAL '4 minutes', 250,             22, true, $1),
            (NOW() - INTERVAL '2 minutes', $2::int,         95, true, $1)`,
    [SEED_MARKER, NEAR_CAP_CLEARED],
  );
});

test.afterAll(async () => {
  try {
    // Targeted delete on our seeded rows only — leaves any unrelated
    // history rows the dev DB already had alone.
    await q(
      `DELETE FROM webhook_purge_runs WHERE error = $1`,
      [SEED_MARKER],
    ).catch(() => undefined);

    for (const userId of [
      fixtures.orgAdminUserId,
      fixtures.branchAdminUserId,
    ]) {
      if (!userId) continue;
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(
        () => undefined,
      );
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(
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
// register the listener BEFORE navigating so we don't race the
// initial request that fires on mount.
async function waitForPurgeHistoryFetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purge-history") &&
      // The CSV export endpoint shares the prefix; filter it out so
      // we only listen to the JSON chart-data fetch.
      !r.url().includes("/purge-history.csv") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

test("admin Webhooks page shows the purger trend chart and the near-cap alert when a tick clears at the batch cap", async ({
  page,
}) => {
  await login(page, { username: ORG_ADMIN_USERNAME, password: PASSWORD });

  const historyResp = waitForPurgeHistoryFetch(page);
  await page.goto("/admin/webhooks");
  const resp = await historyResp;
  expect(resp.status()).toBe(200);

  // ── 1. The card itself mounts (gated on `isOrgAdmin`) ──────────────
  const card = page.getByTestId("card-webhook-purge-history");
  await expect(card).toBeVisible({ timeout: 15_000 });

  // ── 2. The Recharts chart container renders ────────────────────────
  // `chart-purge-history` is the wrapper div; the bars + duration
  // line live inside it. We also wait until at least one bar Cell
  // (`bar-purge-tick-${i}`) has rendered, which proves Recharts has
  // actually painted the chart and not just mounted an empty
  // container while waiting on the data.
  const chart = page.getByTestId("chart-purge-history");
  await expect(chart).toBeVisible({ timeout: 15_000 });
  await expect(
    chart.locator('[data-testid^="bar-purge-tick-"]').first(),
  ).toBeVisible({ timeout: 15_000 });

  // ── 3. The amber near-cap alert is wired up ────────────────────────
  // Our `NEAR_CAP_CLEARED`-row seeded tick sits comfortably above
  // the 90% near-cap threshold for any realistic batch cap (default
  // 5000 → threshold 4500), so the `purgeAtCapCount` memo must
  // include it and the banner must render. The visible text proves the count
  // suffix the component composes from `purgeAtCapCount` is wired
  // to the same data the chart consumed.
  const nearCapAlert = page.getByTestId("alert-purge-near-cap");
  await expect(nearCapAlert).toBeVisible({ timeout: 10_000 });
  await expect(nearCapAlert).toContainText(/at or near.*the batch cap/i);
  await expect(nearCapAlert).toContainText(
    /WEBHOOK_DELIVERY_BODY_PURGE_BATCH/,
  );

  // ── 4. The amber Cell fill for the near-cap bar is exercised ───────
  // The `<Cell>` inside the `<Bar>` picks `#f59e0b` (amber) when a
  // tick has `nearCap === true` and didn't error. Our
  // `NEAR_CAP_CLEARED` seed is the only tick we inserted that
  // satisfies both, so at least
  // one bar Cell in the rendered SVG must carry the amber fill.
  // Asserting the fill (in addition to the alert banner above) keeps
  // the visible chart styling honest against a regression that
  // changes the colour map without updating the alert text — a drift
  // we'd otherwise miss because the banner only consumes counts.
  await expect(
    chart
      .locator('[data-testid^="bar-purge-tick-"][data-status="ok"][fill="#f59e0b"]')
      .first(),
  ).toBeVisible({ timeout: 10_000 });

  // ── 5. The duration line series is rendered ────────────────────────
  // The chart is a `<ComposedChart>` with both a `<Bar>` (rows
  // cleared, left axis) and a `<Line>` (duration ms, right axis).
  // The Legend text "Duration (ms)" is the most stable signal that
  // the Line series mounted — it's driven by the `<Line name="…">`
  // prop and only renders when Recharts has wired both series up.
  // Without this we'd have no coverage that someone removing the
  // duration overlay (the line that gives the card its name "trend
  // chart") would be caught.
  await expect(chart.getByText("Duration (ms)").first()).toBeVisible({
    timeout: 10_000,
  });
  await expect(chart.getByText("Rows cleared").first()).toBeVisible({
    timeout: 10_000,
  });
});

test("branch-admin sees the Webhooks page but not the purger trend card", async ({
  page,
}) => {
  await login(page, {
    username: BRANCH_ADMIN_USERNAME,
    password: PASSWORD,
  });
  await page.goto("/admin/webhooks");

  // The page itself loads for branch_admin (the subscriptions list
  // is not org-admin-gated). We use the page heading as a "page
  // mounted" signal so the absence-assertion below is meaningful —
  // otherwise an empty `card-webhook-purge-history` could simply
  // mean we're still on a loading screen. The h1 reads "Webhook
  // Subscriptions" (singular "Webhook"), so the regex matches the
  // exact title and not just any "/webhooks/" substring.
  await expect(
    page.getByRole("heading", { name: /Webhook Subscriptions/i }).first(),
  ).toBeVisible({ timeout: 15_000 });

  // The card is gated on `isOrgAdmin = hasRole("org_admin",
  // "super_admin")`. branch_admin doesn't satisfy either role, so
  // the entire `<Card data-testid="card-webhook-purge-history">`
  // block is `null` in the rendered tree. Asserting `toHaveCount(0)`
  // is stricter than `not.toBeVisible()` because the latter also
  // passes when the element is just off-screen / display:none —
  // here we want to prove it's not in the DOM at all.
  await expect(
    page.getByTestId("card-webhook-purge-history"),
  ).toHaveCount(0);
  // Belt-and-braces: the chart and near-cap alert that live inside
  // the card must also be absent. A regression that moves either
  // outside the card without re-checking the role gate would slip
  // past the previous assertion.
  await expect(page.getByTestId("chart-purge-history")).toHaveCount(0);
  await expect(page.getByTestId("alert-purge-near-cap")).toHaveCount(0);
});
