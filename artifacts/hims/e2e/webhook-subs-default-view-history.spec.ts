import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #371 — end-to-end coverage for the "Recent Default view changes"
// section of the Manage views dialog (Task #328) and its one-click
// Restore affordance. The integration suite already exercises the API
// surface (PUT/DELETE archives a row, the prune window keeps the list
// bounded, etc), so this spec covers what only the browser can: the
// dialog actually fetches the list when opened, renders rows in
// newest-first order with the device + relative-time hint, and the
// Restore button re-applies the bundle to the toolbar AND saves it
// as the new default (which itself archives the previously-active
// bundle so a NEW history row appears after the restore).

const TAG = `whdvh${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Two distinct filter bundles so the assertions can unambiguously
// tell which one the toolbar / chip / history row is showing.
// Bundles intentionally differ ONLY in sort and url-needle (and
// avoid min-mb/min-rows thresholds the seeded subscription would
// fail) so the seeded subscription stays visible across both
// bundles — the storage sort button lives in the table header,
// which only renders while subs.length > 0, so a bundle that
// hides the sole subscription would also hide the very control
// the next applyBundleToToolbar() call needs to click.
const BUNDLE_A = {
  // First click on the storage sort cycles to bytes_desc.
  sort: "bytes_desc" as const,
  url: `${TAG}-a`,
};
const BUNDLE_B = {
  // Second click on the storage sort cycles to bytes_asc.
  sort: "bytes_asc" as const,
  url: `${TAG}-b`,
};

// Task #455 — bundles for the second test which exercises the
// min-mb / min-rows path that the bundles above intentionally avoid.
// The seeded subscription gets chunky webhook_deliveries rows below
// (~1.5 MB across 3 rows) so both thresholds clear the strict ">"
// the listSubscriptions service applies. URL needles match the seeded
// subscription's URL (which contains both `${TAG}-a` and `${TAG}-b`)
// so neither bundle hides the row mid-test.
const BUNDLE_C = {
  // Strict ">" on bytes — 1 MB requires bytes_held > 1048576. The
  // seeded deliveries hold ~1.5 MB so this clears with margin.
  minMb: "1",
  // Strict ">" on rows — 2 requires delivery_rows > 2. The seeded
  // deliveries are 3 rows.
  minRows: "2",
  url: `${TAG}-a`,
};
const BUNDLE_D = {
  // Looser thresholds so BUNDLE_D also keeps the seeded subscription
  // visible after the overwrite that archives BUNDLE_C.
  minMb: "0.1",
  minRows: "1",
  url: `${TAG}-b`,
};

// A pre-seeded personal saved view exists purely so the "Manage
// views" button renders — the toolbar gates that affordance behind
// `savedViews.length > 0`. The view's name carries the tag so a
// leaked row from a previous run can't collide.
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
  // doesn't race the API server's lazy bootstrap on the very first
  // request.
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
  // Task #455 — bootstrap webhook_deliveries explicitly (rather than
  // relying on the API server's lazy bootstrap) so the chunky-delivery
  // seed below can race the very first /public-api/webhooks/... request
  // without hitting "relation does not exist". Schema mirrors the
  // service's own bootstrap in artifacts/api-server/src/services/public-api/webhooks.ts
  // — only the columns the threshold listSubscriptions query touches
  // (response_body, response_headers) are required for this spec.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id              BIGSERIAL PRIMARY KEY,
      subscription_id BIGINT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
      event_id        TEXT NOT NULL,
      event_type      TEXT NOT NULL,
      payload         JSONB NOT NULL,
      status          TEXT NOT NULL DEFAULT 'pending',
      attempts        INTEGER NOT NULL DEFAULT 0,
      last_error      TEXT,
      response_code   INTEGER,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      delivered_at    TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      response_body   TEXT,
      response_headers JSONB
    );
  `);

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  // One subscription is required: the storage sort button under
  // test lives in the subscriptions table header, which only
  // renders while subs.length > 0. The URL deliberately contains
  // BOTH bundle url-needles so neither BUNDLE_A nor BUNDLE_B's
  // url filter hides the row mid-test.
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

  // Task #455 — give the seeded subscription enough simulated storage
  // and delivery rows to clear the second test's BUNDLE_C / BUNDLE_D
  // thresholds (minMb=1 → bytes_held > 1048576 strict; minRows=2 →
  // delivery_rows > 2 strict). Three rows × 512 KiB of response_body
  // = ~1.5 MB across 3 rows, which clears both with margin.
  // listSubscriptions sums octet_length(response_body) +
  // octet_length(response_headers::text) per row, so the body alone
  // is enough — no headers needed. Inserted in beforeAll (rather than
  // per-test) because deliveries don't affect the FIRST test's
  // bundles, which only sort by bytes/rows and never filter on them.
  const RESPONSE_BODY_BYTES = 524_288; // 512 KiB
  for (let i = 0; i < 3; i++) {
    await q(
      `INSERT INTO webhook_deliveries
         (subscription_id, event_id, event_type, payload, status, response_body)
       VALUES ($1, $2, 'patient.created', '{}'::jsonb, 'delivered', repeat('a', $3))`,
      [subscriptionId, `${TAG}-evt-${i}`, RESPONSE_BODY_BYTES],
    );
  }

  // Seed one personal saved view so the "Manage views" button
  // renders (the toolbar gates that button behind a non-empty
  // savedViews list).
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Drive the toolbar inputs to a specific bundle. The storage sort
// cycles desc → asc → none on each click of the same header, so we
// click as many times as needed to land on the requested direction
// from a known starting point.
async function applyBundleToToolbar(
  page: Page,
  bundle: { sort: "bytes_desc" | "bytes_asc"; url: string },
) {
  const sortBtn = page.getByTestId("button-sort-webhook-storage");
  // Sort header lives in the table header which only renders while
  // subs.length > 0, so wait for it before reading data-sort.
  await expect(sortBtn).toBeVisible({ timeout: 15_000 });
  // Click until the data-sort attribute matches the desired sort.
  // The header advertises the live sort via data-sort, which the
  // saved-views/reload spec also relies on.
  for (let i = 0; i < 4; i++) {
    const current = await sortBtn.getAttribute("data-sort");
    if (current === bundle.sort) break;
    await sortBtn.click();
  }
  await expect(sortBtn).toHaveAttribute("data-sort", bundle.sort);

  await page.getByTestId("input-filter-sub-url").fill(bundle.url);
}

test("history list shows previous defaults and Restore re-saves the bundle", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the toolbar to settle. The seeded saved view also needs
  // to be visible so we know the saved-views query has hydrated and
  // the Manage views button is mountable.
  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${SEED_VIEW_NAME}`))
    .toBeVisible({ timeout: 10_000 });

  // ── Set the FIRST default (BUNDLE_A) ─────────────────────────────
  // This is the "previous" baseline that should later show up in the
  // history list once we overwrite it.
  await applyBundleToToolbar(page, BUNDLE_A);
  const firstSaveResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  expect((await firstSaveResp).status()).toBe(200);

  // The chip carries the server-side updatedAt suffix in
  // data-set-suffix once the mutation's onSuccess lands. Anything
  // matching "Set ... from <browser> on <os>" proves the chip
  // tooltip wiring is alive.
  const chip = page.getByTestId("chip-default-view");
  await expect(chip).toBeVisible({ timeout: 10_000 });
  await expect(chip).toHaveAttribute(
    "data-set-suffix",
    /^Set .+ from .+$/,
    { timeout: 10_000 },
  );

  // ── Overwrite with the SECOND default (BUNDLE_B) ─────────────────
  // This archives BUNDLE_A into the history table on the server;
  // BUNDLE_B becomes the live default.
  await applyBundleToToolbar(page, BUNDLE_B);
  const secondSaveResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  expect((await secondSaveResp).status()).toBe(200);

  // The DB has the live default = BUNDLE_B and exactly one history
  // row carrying BUNDLE_A — sanity-check that the archive step ran
  // before we drive the dialog.
  await expect.poll(
    async () => {
      const r = await q<{ sub_sort: string; sub_url_query: string }>(
        `SELECT sub_sort, sub_url_query
         FROM webhook_default_view_history
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r;
    },
    { timeout: 5_000 },
  ).toEqual([
    {
      sub_sort: BUNDLE_A.sort,
      sub_url_query: BUNDLE_A.url,
    },
  ]);

  // ── Open the Manage views dialog ────────────────────────────────
  // The dialog only fetches the history when it opens (the query is
  // gated on `manageViewsOpen`), so this is what actually exercises
  // the wiring under test.
  const historyResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await historyResp).status()).toBe(200);

  // The history block appears with exactly one row (the BUNDLE_A
  // archive). The data-testid suffix carries the row id, so we can
  // query it generically and grab the id back out.
  const historyBlock = page.getByTestId("block-default-view-history");
  await expect(historyBlock).toBeVisible({ timeout: 10_000 });
  const historyRows = historyBlock.locator(
    '[data-testid^="row-default-view-history-"]',
  );
  await expect(historyRows).toHaveCount(1, { timeout: 10_000 });

  const firstRow = historyRows.first();
  const firstRowTestId = (await firstRow.getAttribute("data-testid")) ?? "";
  const firstRowId = firstRowTestId.replace(
    "row-default-view-history-",
    "",
  );
  expect(firstRowId).toMatch(/^\d+$/);

  // The "Set ... from <device>" line uses the same relative-time
  // bucketing as the chip tooltip. The browser context is Chromium
  // running headless on Linux, so the parsed device label is "Chrome
  // on Linux" — the regex still tolerates other UA shapes in case
  // the harness changes browsers.
  const whenText = await page
    .getByTestId(`text-default-view-history-when-${firstRowId}`)
    .innerText();
  expect(whenText).toMatch(/^Set (just now|\d+ \w+ ago) from \w+ on \w+$/);

  // Compact summary lists the archived bundle's filters in the same
  // order the component constructs them: sort · url:needle ·
  // pagesize/page. Looking for the substrings (rather than the
  // exact string) keeps the test robust against the page-size
  // value the toolbar happens to be on.
  const summaryText = await page
    .getByTestId(`text-default-view-history-summary-${firstRowId}`)
    .innerText();
  expect(summaryText).toContain(BUNDLE_A.sort.replace(/_/g, " "));
  expect(summaryText).toContain(`url:${BUNDLE_A.url}`);

  // Capture the chip's data-set-suffix BEFORE the restore so we can
  // assert the post-restore value reflects a new server timestamp.
  // The string carries the relative-time bucket which is "just now"
  // for both the pre- and post-restore states, so we additionally
  // assert the LIVE default row's updated_at strictly increases below.
  const beforeUpdatedAt = await q<{ updated_at: Date }>(
    `SELECT updated_at FROM webhook_default_views
     WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );
  expect(beforeUpdatedAt).toHaveLength(1);
  const beforeMs = new Date(beforeUpdatedAt[0].updated_at).getTime();

  // ── Click Restore on the BUNDLE_A history row ───────────────────
  // The restore button fires the same PUT as "Set as default", which
  // both archives the now-live BUNDLE_B AND lays BUNDLE_A back down
  // as the live default. The dialog stays open so we can verify the
  // history list refetches with the new archive entry.
  const restorePutResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId(`button-restore-default-view-${firstRowId}`).click();
  expect((await restorePutResp).status()).toBe(200);

  // (a) Toolbar inputs snap back to BUNDLE_A.
  await expect(page.getByTestId("input-filter-sub-url"))
    .toHaveValue(BUNDLE_A.url);
  await expect(page.getByTestId("button-sort-webhook-storage"))
    .toHaveAttribute("data-sort", BUNDLE_A.sort);

  // (b) Chip tooltip refreshes to reflect the restore — the live
  // default's updated_at strictly advances after the restore PUT.
  // Polling on the DB is the most precise way to assert "the chip's
  // tooltip is reading a fresh server timestamp" without relying on
  // the relative-time bucket flipping (it stays "just now" through
  // both writes).
  await expect.poll(
    async () => {
      const r = await q<{ updated_at: Date }>(
        `SELECT updated_at FROM webhook_default_views
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r[0] ? new Date(r[0].updated_at).getTime() : 0;
    },
    { timeout: 10_000 },
  ).toBeGreaterThan(beforeMs);

  // The chip itself must also be re-rendered with a non-empty suffix
  // matching the same "Set … from …" shape so the tooltip is alive.
  await expect(chip).toHaveAttribute(
    "data-set-suffix",
    /^Set .+ from .+$/,
    { timeout: 10_000 },
  );
  // And the live default in the DB now matches BUNDLE_A — proves
  // the restore PUT carried the entry's bundle (not an empty body
  // or a stale view).
  await expect.poll(
    async () => {
      const r = await q<{
        sub_sort: string | null; sub_url_query: string;
      }>(
        `SELECT sub_sort, sub_url_query
         FROM webhook_default_views
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r[0];
    },
    { timeout: 10_000 },
  ).toEqual({
    sub_sort: BUNDLE_A.sort,
    sub_url_query: BUNDLE_A.url,
  });

  // (c) A NEW history row appears for the bundle that just got
  // overwritten — i.e. BUNDLE_B (the live default at the moment of
  // restore). The mutation's onSuccess invalidates the history
  // query, so the dialog refetches and re-renders with two rows
  // (BUNDLE_B newest, BUNDLE_A second).
  await expect(historyRows).toHaveCount(2, { timeout: 10_000 });

  // Pull the visible row summaries IN DOM ORDER and assert
  // newest-first: row[0] is the freshly-archived BUNDLE_B (the
  // bundle that was live at the moment of restore), row[1] is the
  // original BUNDLE_A archive. This is the actual UI ordering
  // contract the dialog promises — the DB-side ORDER BY check
  // below is only a sanity floor, not a substitute.
  const rowSummaries = await historyBlock
    .locator('[data-testid^="text-default-view-history-summary-"]')
    .allInnerTexts();
  expect(rowSummaries).toHaveLength(2);
  // Newest row (DOM index 0) carries BUNDLE_B's sort + url.
  expect(rowSummaries[0]).toContain(BUNDLE_B.sort.replace(/_/g, " "));
  expect(rowSummaries[0]).toContain(`url:${BUNDLE_B.url}`);
  // Older row (DOM index 1) is still the original BUNDLE_A archive.
  expect(rowSummaries[1]).toContain(BUNDLE_A.sort.replace(/_/g, " "));
  expect(rowSummaries[1]).toContain(`url:${BUNDLE_A.url}`);

  // The original BUNDLE_A row is the one we initially captured by
  // testid; after restore it must have moved to DOM index 1, not
  // disappeared and not still be at index 0. Pin that explicitly so
  // a regression that re-renders rows in oldest-first order fails
  // here, not in the looser "find a matching summary" check above.
  const rowTestIds = await historyBlock
    .locator('[data-testid^="row-default-view-history-"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  expect(rowTestIds).toHaveLength(2);
  expect(rowTestIds[1]).toBe(`row-default-view-history-${firstRowId}`);
  expect(rowTestIds[0]).not.toBe(`row-default-view-history-${firstRowId}`);

  // Sanity: the DB also reflects two history rows, BUNDLE_B newest
  // (most recent set_at) — proves the order rendered above is the
  // server's "newest first" order, not just two rows in any order.
  const dbRows = await q<{
    min_mb: string;
    sub_url_query: string;
    set_at: Date | null;
  }>(
    `SELECT min_mb, sub_url_query, set_at
     FROM webhook_default_view_history
     WHERE org_id = $1 AND user_id = $2
     ORDER BY set_at DESC, id DESC`,
    [fixtures.orgId, fixtures.userId],
  );
  expect(dbRows).toHaveLength(2);
  expect(dbRows[0].sub_url_query).toBe(BUNDLE_B.url);
  expect(dbRows[1].sub_url_query).toBe(BUNDLE_A.url);
});

// Task #455 — the spec above intentionally uses bundles with no
// min-mb / min-rows thresholds because those filters would have
// hidden the only seeded subscription (and with it the storage-sort
// header it depends on). This second test fills the gap: a bundle
// with non-trivial thresholds is saved, archived, and restored, and
// the test asserts that BOTH the toolbar inputs AND the dialog's
// summary string surface the "≥X MB" / "≥N rows" pieces verbatim.
// The seeded subscription gets chunky webhook_deliveries rows in
// beforeAll above so it survives the threshold filters across the
// save → archive → restore round-trip.
test("history summary and Restore preserve min-mb / min-rows thresholds", async ({ page }) => {
  // The first test left a live default + history rows behind.
  // Wipe just the Default-view tables for this user so this test
  // owns its own slate without disturbing the seeded subscription,
  // saved view, or webhook_deliveries fixtures.
  await q(
    `DELETE FROM webhook_default_view_history WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );
  await q(
    `DELETE FROM webhook_default_views WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the toolbar to settle. The seeded saved view also needs
  // to be visible so we know the saved-views query has hydrated and
  // the Manage views button is mountable.
  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${SEED_VIEW_NAME}`))
    .toBeVisible({ timeout: 10_000 });

  // ── Save BUNDLE_C (the non-trivial threshold bundle) as the first
  //    default. setCurrentAsDefault reads minMb.trim() / minRows.trim()
  //    / subUrlQuery.trim() straight off React state, so filling the
  //    inputs directly is enough — no debounce timing to wait on.
  await page.getByTestId("input-filter-min-mb").fill(BUNDLE_C.minMb);
  await page.getByTestId("input-filter-min-rows").fill(BUNDLE_C.minRows);
  await page.getByTestId("input-filter-sub-url").fill(BUNDLE_C.url);

  const firstSaveResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  expect((await firstSaveResp).status()).toBe(200);

  // ── Overwrite with BUNDLE_D so BUNDLE_C is archived. fill() on a
  //    controlled input replaces the previous value, so this clears
  //    BUNDLE_C's "1" / "2" before typing BUNDLE_D's looser values.
  await page.getByTestId("input-filter-min-mb").fill(BUNDLE_D.minMb);
  await page.getByTestId("input-filter-min-rows").fill(BUNDLE_D.minRows);
  await page.getByTestId("input-filter-sub-url").fill(BUNDLE_D.url);

  const secondSaveResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  expect((await secondSaveResp).status()).toBe(200);

  // The DB has the live default = BUNDLE_D and exactly one history row
  // carrying BUNDLE_C's thresholds — sanity-check the archive ran with
  // the right payload before we drive the dialog.
  await expect.poll(
    async () => {
      const r = await q<{
        min_mb: string; min_rows: string; sub_url_query: string;
      }>(
        `SELECT min_mb, min_rows, sub_url_query
         FROM webhook_default_view_history
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r;
    },
    { timeout: 5_000 },
  ).toEqual([
    {
      min_mb: BUNDLE_C.minMb,
      min_rows: BUNDLE_C.minRows,
      sub_url_query: BUNDLE_C.url,
    },
  ]);

  // ── Open the Manage views dialog so the dialog's history query
  //    actually fetches (it's gated on `manageViewsOpen`).
  const historyResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await historyResp).status()).toBe(200);

  const historyBlock = page.getByTestId("block-default-view-history");
  await expect(historyBlock).toBeVisible({ timeout: 10_000 });
  const historyRows = historyBlock.locator(
    '[data-testid^="row-default-view-history-"]',
  );
  await expect(historyRows).toHaveCount(1, { timeout: 10_000 });

  const archivedRow = historyRows.first();
  const archivedTestId = (await archivedRow.getAttribute("data-testid")) ?? "";
  const archivedRowId = archivedTestId.replace(
    "row-default-view-history-",
    "",
  );
  expect(archivedRowId).toMatch(/^\d+$/);

  // The summary string is built from `parts` joined with " · " in the
  // exact "≥${minMb}MB" / "≥${minRows} rows" shape the component emits
  // (WebhookSubscriptions.tsx). Asserting the substrings (rather than
  // an exact join) keeps the test robust against the trailing
  // pageSize segment whose value depends on the toolbar's current
  // page-size selection.
  const summaryText = await page
    .getByTestId(`text-default-view-history-summary-${archivedRowId}`)
    .innerText();
  expect(summaryText).toContain(`≥${BUNDLE_C.minMb}MB`);
  expect(summaryText).toContain(`≥${BUNDLE_C.minRows} rows`);
  expect(summaryText).toContain(`url:${BUNDLE_C.url}`);

  // ── Click Restore on the BUNDLE_C archive row ───────────────────
  // The handler calls applyDefaultView(entry.view), which both pushes
  // the bundle into React state (so the toolbar inputs flip) AND
  // fires a PUT to re-save the bundle as the live default.
  const restoreResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId(`button-restore-default-view-${archivedRowId}`)
    .click();
  expect((await restoreResp).status()).toBe(200);

  // (a) Toolbar threshold inputs snap back to BUNDLE_C — this is the
  // user-visible signal that Restore re-applied the bundle. The URL
  // input is asserted too so a regression that only restores subSort
  // (Task #371's path) and silently drops min-mb / min-rows would
  // fail here, not in a looser DB-only check.
  await expect(page.getByTestId("input-filter-min-mb"))
    .toHaveValue(BUNDLE_C.minMb);
  await expect(page.getByTestId("input-filter-min-rows"))
    .toHaveValue(BUNDLE_C.minRows);
  await expect(page.getByTestId("input-filter-sub-url"))
    .toHaveValue(BUNDLE_C.url);

  // (b) The live default in the DB matches BUNDLE_C — proves the
  // restore PUT carried the entry's full bundle (including the
  // thresholds), not an empty body or just the sort.
  await expect.poll(
    async () => {
      const r = await q<{
        min_mb: string; min_rows: string; sub_url_query: string;
      }>(
        `SELECT min_mb, min_rows, sub_url_query
         FROM webhook_default_views
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r[0];
    },
    { timeout: 10_000 },
  ).toEqual({
    min_mb: BUNDLE_C.minMb,
    min_rows: BUNDLE_C.minRows,
    sub_url_query: BUNDLE_C.url,
  });
});

// Task #967 — the two specs above exercise sort + url and the
// min-mb / min-rows thresholds, but the Default-view bundle also
// carries a `pageSize` which is the 5th leg of the round-trip. A
// regression that silently dropped pageSize on Restore (or set the
// wrong default) wouldn't be caught above. This test saves a
// Default with a non-default page size, overwrites it with a
// different page size to archive the first bundle, then clicks
// Restore on the archived row and asserts that:
//   (a) the history-row summary's "${pageSize}/page" segment
//       renders the correct number for the archived bundle,
//   (b) the page-size selector snaps back to the original value,
//   (c) the live default's `page_size` column matches too.
// SUB_PAGE_SIZE_OPTIONS in WebhookSubscriptions.tsx is
// [10, 25, 50, 100] and DEFAULT_SUB_PAGE_SIZE is 25, so 100 / 10
// are both non-defaults that are also distinct from each other.
const BUNDLE_E_PAGE_SIZE = 100;
const BUNDLE_F_PAGE_SIZE = 10;

test("history summary and Restore preserve the saved page size", async ({ page }) => {
  // Wipe just this user's Default-view tables so this test owns its
  // own slate without touching the seeded subscription, saved view,
  // or webhook_deliveries fixtures the previous tests relied on.
  await q(
    `DELETE FROM webhook_default_view_history WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );
  await q(
    `DELETE FROM webhook_default_views WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${SEED_VIEW_NAME}`))
    .toBeVisible({ timeout: 10_000 });

  // The page-size selector lives inside the pagination block, which
  // only renders while subsFilteredTotal > 0. Wait for the seeded
  // subscription's row to appear before reaching for it.
  const pageSizeSelect = page.getByTestId("select-subs-page-size");
  await expect(pageSizeSelect).toBeVisible({ timeout: 15_000 });

  // ── Save BUNDLE_E (page size = 100) as the first default ────────
  await pageSizeSelect.selectOption(String(BUNDLE_E_PAGE_SIZE));
  await expect(pageSizeSelect).toHaveValue(String(BUNDLE_E_PAGE_SIZE));

  const firstSaveResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  expect((await firstSaveResp).status()).toBe(200);

  // ── Overwrite with BUNDLE_F (page size = 10) so BUNDLE_E is
  //    archived into the history table.
  await pageSizeSelect.selectOption(String(BUNDLE_F_PAGE_SIZE));
  await expect(pageSizeSelect).toHaveValue(String(BUNDLE_F_PAGE_SIZE));

  const secondSaveResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  expect((await secondSaveResp).status()).toBe(200);

  // The DB has the live default = BUNDLE_F (page_size = 10) and
  // exactly one history row carrying BUNDLE_E's page_size = 100.
  // Sanity-check the archive ran with the right payload before
  // driving the dialog.
  await expect.poll(
    async () => {
      const r = await q<{ page_size: number }>(
        `SELECT page_size FROM webhook_default_view_history
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r;
    },
    { timeout: 5_000 },
  ).toEqual([{ page_size: BUNDLE_E_PAGE_SIZE }]);

  // ── Open the Manage views dialog so its history query fetches.
  const historyResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await historyResp).status()).toBe(200);

  const historyBlock = page.getByTestId("block-default-view-history");
  await expect(historyBlock).toBeVisible({ timeout: 10_000 });
  const historyRows = historyBlock.locator(
    '[data-testid^="row-default-view-history-"]',
  );
  await expect(historyRows).toHaveCount(1, { timeout: 10_000 });

  const archivedRow = historyRows.first();
  const archivedTestId = (await archivedRow.getAttribute("data-testid")) ?? "";
  const archivedRowId = archivedTestId.replace(
    "row-default-view-history-",
    "",
  );
  expect(archivedRowId).toMatch(/^\d+$/);

  // (a) The summary's "${v.pageSize}/page" segment renders the
  // archived bundle's page-size — proves the dialog reads pageSize
  // off the archived bundle (not off the live toolbar). The live
  // default is on BUNDLE_F (10/page), so a regression that read the
  // wrong source would surface "10/page" here instead of "100/page".
  const summaryText = await page
    .getByTestId(`text-default-view-history-summary-${archivedRowId}`)
    .innerText();
  expect(summaryText).toContain(`${BUNDLE_E_PAGE_SIZE}/page`);
  expect(summaryText).not.toContain(`${BUNDLE_F_PAGE_SIZE}/page`);

  // ── Click Restore on the BUNDLE_E archive row ───────────────────
  const restoreResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId(`button-restore-default-view-${archivedRowId}`)
    .click();
  expect((await restoreResp).status()).toBe(200);

  // (b) Toolbar page-size selector snaps back to BUNDLE_E's value.
  await expect(pageSizeSelect).toHaveValue(String(BUNDLE_E_PAGE_SIZE));

  // (c) The live default's page_size column matches BUNDLE_E too —
  // proves the restore PUT carried the entry's page_size (not just
  // the sort/url/threshold legs).
  await expect.poll(
    async () => {
      const r = await q<{ page_size: number }>(
        `SELECT page_size FROM webhook_default_views
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r[0];
    },
    { timeout: 10_000 },
  ).toEqual({ page_size: BUNDLE_E_PAGE_SIZE });
});
