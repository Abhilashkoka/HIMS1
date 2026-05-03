import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";
import { pool } from "@workspace/db";

// Exercises the "Copy link" button on the Active subscriptions card
// (Task #289). Asserts that:
//   1. The clipboard receives a URL whose query string carries the
//      currently-applied sort + threshold filters (subSort, minMb, minRows).
//   2. A confirmation toast surfaces the copied URL so the admin sees what
//      they just copied.
//   3. Opening the copied URL in a fresh browser context restores the same
//      filters in the inputs and on the sort header — proving the link
//      really does reproduce the filtered view end-to-end.

const TAG = `whcl${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook spec for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Saved-view fixture used by the `?view=<name>` resolution tests at
// the bottom of this file (Task #357). The name carries a literal
// space so we also exercise the URL-encoding round-trip
// (?view=Heavy%20webhooks). Filter combo is deliberately distinctive
// — a sort + both threshold filters + a URL-substring filter — so a
// passing assertion proves every field of the view was restored, not
// just whichever happens to be the default. The values are unique
// enough that they'd never coincide with the page's idle defaults
// (sort=null, all inputs empty), so a regression that silently
// dropped the view-name resolution couldn't accidentally render the
// same toolbar state.
const SAVED_VIEW_NAME = "Heavy webhooks";
const SAVED_VIEW_SORT = "bytes_desc";
const SAVED_VIEW_MIN_MB = "50";
const SAVED_VIEW_MIN_ROWS = "100";
// The URL-substring filter intentionally does NOT include the seeded
// subscription's URL needle — these tests aren't asserting against
// the row set, only against the toolbar state, so we don't need the
// table to render any matches.
const SAVED_VIEW_URL_QUERY = "partner-x";

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  subscriptionId?: number;
  deliveryIds?: number[];
} = {};

// The first test applies minMb=1.5 and minRows=5 in both the original and
// the otherPage contexts, then asserts that the storage column header
// (`button-sort-webhook-storage`) actually carries `data-sort="bytes_desc"`
// after restoring the copied URL. The server's threshold filter is strict
// `>` (bytes_held > floor(minMb * 1024 * 1024) AND delivery_rows > minRows
// — see artifacts/api-server/src/services/public-api/webhooks.ts ~L1020),
// so the seeded subscription must clear BOTH thresholds for the table —
// and therefore the column headers — to render. Without enough rows the
// "filter-hidden" banner (block-subs-filter-hidden-banner, Task #356)
// replaces the entire table and silently strips the headers we want to
// assert against (Task #447).
//
// The "URL with only minRows=10" partial-link test below applies the
// stricter minRows=10 threshold, so the seed has to clear that too —
// strict `>` means we need at least 11 delivery rows. Sharing one seed
// across every test in this file keeps the fixtures cheap and the
// teardown simple (one DELETE-by-id list), so we size the seed to the
// strictest threshold any test in this file applies (Task #952).
//
// 11 rows × 300_000 response_body bytes = 3_300_000 bytes total, which
// satisfies bytes_held > floor(1.5 * 1024 * 1024) = 1_572_864 AND
// delivery_rows > 10 (and trivially delivery_rows > 5). Using a
// comfortable margin on both sides so a future tweak to the bytes
// accounting (e.g. adding response_headers into bytes_held — already
// counted) doesn't push us back under the threshold.
const DELIVERY_ROW_COUNT = 11;
const DELIVERY_BODY_BYTES = 300_000;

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

  // Make sure the webhook tables exist before we seed a row — the API
  // server bootstraps them on first request, but the browser may hit the
  // page before that happens.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);
  // Same pre-create dance for `webhook_saved_views` — the saved-views
  // route bootstraps it on first call, but the `?view=<name>` tests at
  // the bottom of this file pre-INSERT a row so the browser has the
  // saved view available the moment the saved-views API responds.
  // Without an explicit CREATE we'd race the bootstrap.
  // Mirrors the canonical schema in
  // artifacts/api-server/src/services/public-api/saved-views.ts
  // (`bootstrapSavedViews`) — most importantly the composite
  // PRIMARY KEY (org_id, user_id, name) which the API's upsert
  // path uses as the ON CONFLICT target. Replacing it with a
  // surrogate `id BIGSERIAL` would make every saved-view upsert
  // performed by the page silently fail with "no unique or exclusion
  // constraint matching the ON CONFLICT specification".
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_saved_views (
      org_id        INTEGER     NOT NULL,
      user_id       INTEGER     NOT NULL,
      name          TEXT        NOT NULL,
      sub_sort      TEXT,
      min_mb        TEXT        NOT NULL DEFAULT '',
      min_rows      TEXT        NOT NULL DEFAULT '',
      sub_url_query TEXT        NOT NULL DEFAULT '',
      sort_order    INTEGER     NOT NULL DEFAULT 0,
      scope         TEXT        NOT NULL DEFAULT 'user',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
    CREATE INDEX IF NOT EXISTS webhook_saved_views_owner_idx
      ON webhook_saved_views (org_id, user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS webhook_saved_views_org_shared_uidx
      ON webhook_saved_views (org_id, name) WHERE scope = 'org';
  `);
  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  // At least one subscription so the table has something to render —
  // the copy-link flow doesn't actually depend on it, but the page is
  // friendlier to assert against when not in the empty state.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, `https://example.invalid/${TAG}/hook`, `whsec_${TAG}`, `{patient.created}`, userId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Pre-create webhook_deliveries to mirror the API server's
  // bootstrap (artifacts/api-server/src/services/public-api/webhooks.ts
  // ~L318) so the seed below doesn't race the bootstrap. Only the
  // columns the seed touches need to exist; the API server's
  // bootstrap will ALTER in any other columns it expects on first
  // request. Cascading FK keeps the rows tied to the subscription so
  // the afterAll teardown can rely on either path (explicit DELETE
  // or cascading from the subscription delete).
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
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS response_body TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS webhook_deliv_subevent_uq
      ON webhook_deliveries (subscription_id, event_id);
  `);

  // Seed enough delivery rows that the seeded subscription clears the
  // minMb=1.5 + minRows=5 thresholds the first test applies. See the
  // DELIVERY_ROW_COUNT / DELIVERY_BODY_BYTES comment near the top of
  // this file for why these specific values. Without these rows the
  // table — and the storage column header — collapse into the
  // filter-hidden banner and the otherPage block can't make a true
  // DOM-level assertion about sort restoration (Task #447).
  const body = "x".repeat(DELIVERY_BODY_BYTES);
  const deliveryIds: number[] = [];
  for (let i = 0; i < DELIVERY_ROW_COUNT; i++) {
    const [{ id: deliveryId }] = await q<{ id: number }>(
      `INSERT INTO webhook_deliveries
         (subscription_id, event_id, event_type, payload, status, response_body)
       VALUES ($1, $2, $3, $4::jsonb, 'delivered', $5)
       RETURNING id`,
      [
        subscriptionId,
        `${TAG}-evt-${i}`,
        "patient.created",
        "{}",
        body,
      ],
    );
    deliveryIds.push(deliveryId);
  }
  fixtures.deliveryIds = deliveryIds;

  // Pre-seed the saved view used by the `?view=<known name>` test on
  // the SERVER side (Task #420). Originally that test seeded the chip
  // via `addInitScript` into localStorage so the in-memory list was
  // populated synchronously on first paint — a workaround for the URL-
  // mirror effect stripping `?view=` before the saved-views API
  // resolved. Now that the mirror effect waits for `savedViewsQuery`
  // to finish before touching an unresolved view name, the LS hack is
  // no longer needed and seeding via the same channel a real shared
  // link would use (the per-user server table) is the more honest
  // setup. The other two `?view=` tests deliberately use *unknown*
  // names, so they don't need this row at all.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'user')`,
    [
      orgId,
      userId,
      SAVED_VIEW_NAME,
      SAVED_VIEW_SORT,
      SAVED_VIEW_MIN_MB,
      SAVED_VIEW_MIN_ROWS,
      SAVED_VIEW_URL_QUERY,
    ],
  );

});

test.afterAll(async () => {
  try {
    // Delete the seeded delivery rows explicitly. The FK is
    // ON DELETE CASCADE, so dropping the subscription below would
    // also clean these up, but an explicit DELETE here keeps the
    // teardown honest about what this spec wrote — and survives a
    // future change to the subscription cleanup that no longer
    // cascades (e.g. a switch to soft-delete).
    if (fixtures.deliveryIds && fixtures.deliveryIds.length > 0) {
      await q(
        `DELETE FROM webhook_deliveries WHERE id = ANY($1::bigint[])`,
        [fixtures.deliveryIds],
      ).catch(() => undefined);
    }
    if (fixtures.subscriptionId) {
      await q(`DELETE FROM webhook_subscriptions WHERE id = $1`, [fixtures.subscriptionId]);
    }
    if (fixtures.userId) {
      // Clear the per-user saved-views row we pre-seeded for the
      // `?view=<known name>` test so a re-run for this same username
      // (if any) starts from a clean slate.
      await q(
        `DELETE FROM webhook_saved_views WHERE user_id = $1`,
        [fixtures.userId],
      ).catch(() => undefined);
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

async function grantClipboard(context: BrowserContext) {
  // Chromium needs explicit permission for the async clipboard API; without
  // this navigator.clipboard.writeText silently rejects in headless mode.
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
}

test("copy-link button shares the exact filtered subscriptions view", async ({ page, context, browser }) => {
  await grantClipboard(context);
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the copy-link button to render — the Active subscriptions
  // card is below the create form, and its filters/sort live in the same
  // header.
  const copyBtn = page.getByTestId("button-copy-subs-link");
  await expect(copyBtn).toBeVisible({ timeout: 15_000 });

  // Apply a sort by clicking the Storage header once (cycles to bytes_desc
  // from the default null state).
  await page.getByTestId("button-sort-webhook-storage").click();

  // Apply both threshold filters. Using values that survive the
  // sanitiser (positive finite numbers) so the URL definitely picks
  // them up.
  const MIN_MB = "1.5";
  const MIN_ROWS = "5";
  await page.getByTestId("input-filter-min-mb").fill(MIN_MB);
  await page.getByTestId("input-filter-min-rows").fill(MIN_ROWS);

  // The component mirrors state into the URL via replaceState in a
  // useEffect, so wait for the address bar to reflect every param
  // before clicking copy — otherwise we'd race the effect.
  await expect
    .poll(() => new URL(page.url()).searchParams.get("subSort"), { timeout: 5_000 })
    .toBe("bytes_desc");
  await expect
    .poll(() => new URL(page.url()).searchParams.get("minMb"), { timeout: 5_000 })
    .toBe(MIN_MB);
  await expect
    .poll(() => new URL(page.url()).searchParams.get("minRows"), { timeout: 5_000 })
    .toBe(MIN_ROWS);

  await copyBtn.click();

  // ── Clipboard carries the filtered URL ──────────────────────────────
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBeTruthy();
  const copiedUrl = new URL(copied);
  expect(copiedUrl.pathname).toBe("/admin/webhooks");
  expect(copiedUrl.searchParams.get("subSort")).toBe("bytes_desc");
  expect(copiedUrl.searchParams.get("minMb")).toBe(MIN_MB);
  expect(copiedUrl.searchParams.get("minRows")).toBe(MIN_ROWS);

  // ── Confirmation toast surfaces the copied URL ─────────────────────
  // Routed through the shared expectToast helper which scopes to the
  // visible Toast root (role="status"). Radix mirrors the title +
  // description into an sr-only "announce" live region for screen
  // readers, so a plain getByText would resolve to two elements and
  // trip strict-mode — see _helpers/toast.ts.
  const toast = await expectToast(
    page,
    /Link to this filtered view copied:/i,
    { timeout: 5_000 },
  );
  await expect(toast).toContainText(copied);

  // ── Fresh context: the copied URL reproduces the same filters ──────
  const otherContext = await browser.newContext();
  await grantClipboard(otherContext);
  // Seed the auth cookies/storage from the original context so the
  // fresh page lands on /admin/webhooks instead of being bounced to
  // /login. Cheaper than logging in a second time.
  await otherContext.addCookies(await context.cookies());
  const otherPage = await otherContext.newPage();
  // Mirror localStorage too in case the auth tokens live there.
  // We deliberately scope this to non-webhook keys so we don't smuggle
  // in the persisted webhook filters — that would defeat the test,
  // since we want to prove the URL itself is what restores the filters.
  const originStorage = await page.evaluate(() => {
    const out: Record<string, string> = {};
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      // Only carry auth-related entries forward; never the webhook
      // filter persistence keys, otherwise we couldn't tell whether the
      // URL or localStorage hydrated the inputs.
      if (k.startsWith("hims.webhookSubs.")) continue;
      out[k] = window.localStorage.getItem(k) ?? "";
    }
    return out;
  });
  await otherPage.addInitScript((entries) => {
    for (const [k, v] of Object.entries(entries)) {
      try { window.localStorage.setItem(k, v); } catch { /* ignore */ }
    }
  }, originStorage);

  await otherPage.goto(copied);

  // The page should restore the exact filters from the URL — the inputs
  // hold the same values, and the storage column header advertises the
  // restored sort direction. The seeded subscription clears both
  // thresholds (DELIVERY_ROW_COUNT rows × DELIVERY_BODY_BYTES bytes
  // each — see the constant block at the top of this file), so the
  // table renders here rather than collapsing into the "filter-hidden"
  // banner that Task #356 added (block-subs-filter-hidden-banner) —
  // which is why the data-sort probe below is a real DOM-level
  // regression guard for the sort header restoration, not just a
  // URL-mirror echo (Task #447).
  await expect(otherPage.getByTestId("input-filter-min-mb")).toHaveValue(MIN_MB);
  await expect(otherPage.getByTestId("input-filter-min-rows")).toHaveValue(MIN_ROWS);
  await expect(
    otherPage.getByTestId("button-sort-webhook-storage"),
  ).toHaveAttribute("data-sort", "bytes_desc", { timeout: 10_000 });

  // And the URL the fresh page settles on still carries our params
  // (the mirror-to-URL effect must not have stripped them).
  await expect
    .poll(() => new URL(otherPage.url()).searchParams.get("subSort"), { timeout: 5_000 })
    .toBe("bytes_desc");
  await expect
    .poll(() => new URL(otherPage.url()).searchParams.get("minMb"), { timeout: 5_000 })
    .toBe(MIN_MB);
  await expect
    .poll(() => new URL(otherPage.url()).searchParams.get("minRows"), { timeout: 5_000 })
    .toBe(MIN_ROWS);

  await otherContext.close();
});

// Partial-link coverage (Task #292). The happy-path test above only
// exercises a fully-populated link (subSort + minMb + minRows). The
// page's URL parser explicitly handles partial params and unknown
// sort modes — a regression there would silently drop filters when
// an admin shares a partial link, so each branch gets its own case.
//
// Each test runs in its own browser context so localStorage from a
// prior case can't leak into the next one and accidentally hydrate
// the inputs from cache instead of from the URL we're testing.

test("URL with only subSort=url_asc restores just the sort, threshold inputs stay empty", async ({ page }) => {
  // Fail fast on any uncaught render-time exception — the parser is
  // supposed to sanitise its inputs, not throw.
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks?subSort=url_asc");

  // The URL sort header advertises url_asc.
  const urlSortBtn = page.getByTestId("button-sort-webhook-url");
  await expect(urlSortBtn).toBeVisible({ timeout: 15_000 });
  await expect(urlSortBtn).toHaveAttribute("data-sort", "url_asc");

  // No threshold params in the URL means the inputs stay blank — the
  // parser must not invent values and the LS fallback must not kick
  // in (the URL itself is what wins when any of our params are set).
  await expect(page.getByTestId("input-filter-min-mb")).toHaveValue("");
  await expect(page.getByTestId("input-filter-min-rows")).toHaveValue("");

  // The other sort headers stay at the default "none" — only one
  // column can be the active sort at a time.
  await expect(page.getByTestId("button-sort-webhook-storage")).toHaveAttribute(
    "data-sort",
    "none",
  );
  await expect(page.getByTestId("button-sort-webhook-branch")).toHaveAttribute(
    "data-sort",
    "none",
  );

  // The mirror-to-URL effect must round-trip url_asc back into the
  // address bar without smuggling in the absent threshold params.
  await expect
    .poll(() => new URL(page.url()).searchParams.get("subSort"), { timeout: 5_000 })
    .toBe("url_asc");
  expect(new URL(page.url()).searchParams.get("minMb")).toBeNull();
  expect(new URL(page.url()).searchParams.get("minRows")).toBeNull();

  expect(pageErrors).toEqual([]);
});

test("URL with only minRows=10 populates just the rows input, sort stays at default", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks?minRows=10");

  // The Active subscriptions toolbar should be on screen — anchor
  // the assertions on a stable testid so we don't race the render.
  // The toolbar (which carries the threshold inputs) is sibling to
  // the table itself, so it renders regardless of whether the row
  // filter ends up matching anything.
  const minRowsInput = page.getByTestId("input-filter-min-rows");
  await expect(minRowsInput).toBeVisible({ timeout: 15_000 });

  // Only the rows input picks up the URL value; the MB input stays
  // empty because the URL doesn't carry minMb.
  await expect(minRowsInput).toHaveValue("10");
  await expect(page.getByTestId("input-filter-min-mb")).toHaveValue("");

  // Sort-state assertion: every column header should carry the
  // default `data-sort="none"` because the URL only set minRows, not
  // subSort. This is the DOM-level proof we want — a regression that
  // silently dropped a sort default would surface here as a per-header
  // mismatch, not just as a missing URL param.
  //
  // The seed in beforeAll provisions DELIVERY_ROW_COUNT=11 delivery
  // rows on the subscription, which clears the strict `delivery_rows
  // > 10` server filter (see webhooks.ts ~L1020). Without that seed
  // the subscription would be hidden by the filter-hidden banner
  // (Task #356), the table would collapse, and the headers we want to
  // probe wouldn't exist in the DOM (Task #952).
  for (const headerKey of ["url", "branch", "events", "storage"] as const) {
    await expect(
      page.getByTestId(`button-sort-webhook-${headerKey}`),
    ).toHaveAttribute("data-sort", "none");
  }

  // The mirror-to-URL effect should have written minRows=10 back to
  // the address bar without smuggling in subSort or minMb — the URL
  // contract is the indirect proof that complements the DOM check
  // above.
  await expect
    .poll(() => new URL(page.url()).searchParams.get("minRows"), { timeout: 5_000 })
    .toBe("10");
  expect(new URL(page.url()).searchParams.get("subSort")).toBeNull();
  expect(new URL(page.url()).searchParams.get("minMb")).toBeNull();

  expect(pageErrors).toEqual([]);
});

test("URL with malformed params (subSort=bogus, minMb=-5) falls back to defaults without throwing", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks?subSort=bogus&minMb=-5");

  // The page must render — a thrown render-time error would leave
  // the toolbar absent. Wait on a stable element from the toolbar to
  // prove we got past the first commit.
  const minMbInput = page.getByTestId("input-filter-min-mb");
  await expect(minMbInput).toBeVisible({ timeout: 15_000 });

  // bogus sort -> sanitised to null. -5 -> sanitised to "" (the
  // parser only keeps finite, non-negative numbers). Both inputs
  // and every sort header should be at the default state.
  await expect(minMbInput).toHaveValue("");
  await expect(page.getByTestId("input-filter-min-rows")).toHaveValue("");
  await expect(page.getByTestId("button-sort-webhook-url")).toHaveAttribute(
    "data-sort",
    "none",
  );
  await expect(page.getByTestId("button-sort-webhook-storage")).toHaveAttribute(
    "data-sort",
    "none",
  );
  await expect(page.getByTestId("button-sort-webhook-branch")).toHaveAttribute(
    "data-sort",
    "none",
  );

  // The mirror-to-URL effect strips params whose underlying state is
  // empty/null, so the address bar should clear the malformed params
  // back out — proving the page actively normalised the bad input
  // rather than just silently rendering on top of it.
  await expect
    .poll(() => new URL(page.url()).searchParams.get("subSort"), { timeout: 5_000 })
    .toBeNull();
  await expect
    .poll(() => new URL(page.url()).searchParams.get("minMb"), { timeout: 5_000 })
    .toBeNull();

  // No render-time exception was raised — the parser handled the
  // garbage input without crashing the page.
  expect(pageErrors).toEqual([]);
});

// Saved-view name resolution coverage (Task #357). The URL parser has
// a third resolution mode that the partial-link tests above don't
// exercise: when the URL carries `?view=<name>`, the parser looks the
// name up in the persisted saved-views list and applies that view's
// full filter combo. Unknown names are supposed to fall back to the
// raw subSort/minMb/minRows params, then to "no URL state".
//
// The saved view is seeded server-side in `beforeAll` (per-user row
// in `webhook_saved_views`). Earlier revisions of this file pre-seeded
// the `hims.webhookSubs.savedViews` localStorage cache via
// `addInitScript` instead, because the URL-mirror effect used to
// strip `?view=` from the address bar before the saved-views API
// resolved (the in-memory list was empty on first render, no
// `activeView` could derive, the `view=` param was deleted, and the
// late URL-parse re-run had nothing to recover from). Task #420
// fixed that race — the mirror effect now waits for
// `savedViewsQuery.isFetched` before touching an unresolved view name
// — so seeding via the same channel a real shared link would use is
// the more honest setup. Each test runs in its own page so the
// seeded view can't smuggle anything into the unknown-view fallback
// cases below (those use deliberately different names).

test("URL with ?view=<known name> applies the seeded saved view's full filter combo", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(
    `/admin/webhooks?view=${encodeURIComponent(SAVED_VIEW_NAME)}`,
  );

  // Wait until the toolbar paints. The saved view is on the server
  // (seeded in beforeAll), and the URL-mirror effect now holds off
  // on stripping `?view=<name>` until `savedViewsQuery.isFetched` is
  // true (Task #420), so the param survives the API round-trip and
  // the URL-parse effect re-runs once the list arrives — no LS
  // pre-seeding needed.
  const minMbInput = page.getByTestId("input-filter-min-mb");
  await expect(minMbInput).toBeVisible({ timeout: 15_000 });

  // Every field of the seeded view is reflected in the toolbar —
  // sort header, both threshold filters, and the URL substring
  // filter. A regression that dropped any one field would surface
  // here as a per-input mismatch.
  await expect(minMbInput).toHaveValue(SAVED_VIEW_MIN_MB, { timeout: 10_000 });
  await expect(page.getByTestId("input-filter-min-rows")).toHaveValue(
    SAVED_VIEW_MIN_ROWS,
  );
  await expect(page.getByTestId("input-filter-sub-url")).toHaveValue(
    SAVED_VIEW_URL_QUERY,
  );

  // The mirror-to-URL effect prefers the canonical `?view=<name>`
  // form once `activeView` derives a match — proving the address
  // bar didn't decay back to the raw subSort/minMb/minRows soup.
  // The presence of `?view=Heavy webhooks` (and absence of the raw
  // params) is also concrete proof that `subSort` got applied: the
  // `activeView` memo only matches when ALL four fields (subSort +
  // minMb + minRows + subUrlQuery) equal the saved view's stored
  // values, so the URL collapse to `?view=` couldn't happen unless
  // subSort was set to bytes_desc. We deliberately don't read the
  // sort header DOM here — with these (intentionally restrictive)
  // thresholds the seeded fixture row falls below the cutoff and
  // the table renders an empty state with no headers in the DOM.
  await expect
    .poll(() => new URL(page.url()).searchParams.get("view"), { timeout: 10_000 })
    .toBe(SAVED_VIEW_NAME);
  for (const k of ["subSort", "minMb", "minRows", "url"]) {
    expect(new URL(page.url()).searchParams.get(k)).toBeNull();
  }

  expect(pageErrors).toEqual([]);
});

test("URL with ?view=<unknown name>&minMb=1.5 ignores the view name and applies the raw param", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  // Unknown by construction — the random suffix can't collide with
  // any seeded view (and is a `_` rather than a space so the URL
  // doesn't need extra encoding for clarity).
  const UNKNOWN = `nope_${TAG}`;
  const RAW_MIN_MB = "1.5";

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(
    `/admin/webhooks?view=${encodeURIComponent(UNKNOWN)}&minMb=${RAW_MIN_MB}`,
  );

  // Toolbar landmark — same wait-for-render rationale as above.
  const minMbInput = page.getByTestId("input-filter-min-mb");
  await expect(minMbInput).toBeVisible({ timeout: 15_000 });

  // The raw `minMb=1.5` is honoured because the view name didn't
  // resolve. The other inputs/sort stay at their defaults — proving
  // the parser fell back to the raw-param branch *only*, not to the
  // seeded view (whose values would have populated min-rows + url +
  // sort instead).
  await expect(minMbInput).toHaveValue(RAW_MIN_MB, { timeout: 10_000 });
  await expect(page.getByTestId("input-filter-min-rows")).toHaveValue("");
  await expect(page.getByTestId("input-filter-sub-url")).toHaveValue("");

  // The mirror-to-URL effect strips the unresolved `view` name (it
  // can't survive without an `activeView`) and keeps the raw
  // `minMb` it actually applied — concrete proof that the raw-param
  // branch won, not the view branch. The absence of `subSort` in
  // the URL is also our proof that no sort got applied (sort header
  // DOM isn't asserted here because this minMb threshold filters
  // the seeded fixture row out of the table, collapsing the table
  // to its empty state with no headers rendered).
  await expect
    .poll(() => new URL(page.url()).searchParams.get("view"), { timeout: 10_000 })
    .toBeNull();
  await expect
    .poll(() => new URL(page.url()).searchParams.get("minMb"), { timeout: 5_000 })
    .toBe(RAW_MIN_MB);
  expect(new URL(page.url()).searchParams.get("minRows")).toBeNull();
  expect(new URL(page.url()).searchParams.get("subSort")).toBeNull();

  expect(pageErrors).toEqual([]);
});

test("URL with ?view=<unknown name> alone leaves the toolbar in its no-URL-state default", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  const UNKNOWN = `nope_${TAG}`;

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/admin/webhooks?view=${encodeURIComponent(UNKNOWN)}`);

  // Toolbar landmark — same wait-for-render rationale as above.
  const minMbInput = page.getByTestId("input-filter-min-mb");
  await expect(minMbInput).toBeVisible({ timeout: 15_000 });

  // Unknown view + no raw params = readUrlParams returns null and the
  // page falls through to its no-URL-state default. With no LS-
  // persisted filters for this fresh test page either, every input
  // and every sort header should sit at the empty/none baseline.
  await expect(minMbInput).toHaveValue("");
  await expect(page.getByTestId("input-filter-min-rows")).toHaveValue("");
  await expect(page.getByTestId("input-filter-sub-url")).toHaveValue("");
  await expect(page.getByTestId("button-sort-webhook-storage")).toHaveAttribute(
    "data-sort",
    "none",
  );
  await expect(page.getByTestId("button-sort-webhook-url")).toHaveAttribute(
    "data-sort",
    "none",
  );
  await expect(page.getByTestId("button-sort-webhook-branch")).toHaveAttribute(
    "data-sort",
    "none",
  );

  // The address bar should clear the unresolved `view` param (the
  // mirror-to-URL effect drops it because no activeView matches),
  // and no other filter params materialise out of nowhere.
  await expect
    .poll(() => new URL(page.url()).searchParams.get("view"), { timeout: 10_000 })
    .toBeNull();
  for (const k of ["subSort", "minMb", "minRows", "url"]) {
    expect(new URL(page.url()).searchParams.get(k)).toBeNull();
  }

  expect(pageErrors).toEqual([]);
});
