import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #968 — end-to-end coverage for the "Adopt this shared view as
// my Default" flow (Task #309). When an admin opens a teammate's
// shareable Default-view link (`?adoptDefault=1&...filter params...`),
// the URL-sync effect already hydrates the toolbar from the link's
// raw filter params; the banner that appears alongside the toolbar
// then offers a one-click affordance to PUT that bundle as the
// admin's own personal Default view.
//
// The integration suite already exercises the API surface (PUT
// archives the prior default, OCC headers, etc) and Task #454 audited
// every Default-view mutation call site to make sure they pass the
// `{ view, expectedUpdatedAt?, previousView? }` shape. What remained
// uncovered was the browser-driven adopt path itself: a regression
// that dropped the adopt call site back to the empty-body
// `setDefaultViewMut.mutate(bareView)` shape (the same Task #371 bug
// Task #454 documented) would silently no-op server-side without any
// test catching it. This spec drives the banner end-to-end and
// asserts the live `webhook_default_views` row matches the bundle
// the URL advertised — the only check that meaningfully locks the
// server-effect.

const TAG = `whdva${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// The shared bundle the admin lands on. Includes EVERY Default-view
// field — sort, both thresholds, URL needle, and a non-default page
// size — so the post-adopt DB-poll assertion meaningfully proves the
// PUT carried the full bundle (not just a partial body that happens
// to match on the fields the toolbar inputs reflect). The seeded
// subscription's URL contains the needle and the seeded deliveries
// (~1.5 MB across 3 rows) clear both `> 1 MB` and `> 2 rows` strict
// thresholds with margin so the row stays visible across the test
// — same approach the BUNDLE_C/D pair takes in the neighbouring
// history spec.
const SHARED_BUNDLE = {
  subSort: "bytes_desc" as const,
  minMb: "1",
  minRows: "2",
  url: `${TAG}-a`,
  pageSize: 50,
};

// A pre-seeded personal saved view exists purely so the saved-views
// query has hydrated by the time we click adopt — keeps parity with
// the reference history spec.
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
  // doesn't race the API server's lazy bootstrap on the first
  // request — same approach the neighbouring specs use.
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

  // One subscription whose URL contains the bundle's needle so the
  // bundle's `url:` filter doesn't hide the row mid-test.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}-a/hook`,
      `whsec_${TAG}`, `{patient.created}`, userId,
    ],
  );
  fixtures.subscriptionId = subscriptionId;

  // Three 512 KiB delivery rows = ~1.5 MB across 3 rows so the
  // bundle's strict `> 1 MB` AND `> 2 rows` thresholds both clear
  // with margin and the seeded subscription stays visible while the
  // toolbar hydrates from the URL.
  const RESPONSE_BODY_BYTES = 524_288;
  for (let i = 0; i < 3; i++) {
    await q(
      `INSERT INTO webhook_deliveries
         (subscription_id, event_id, event_type, payload, status, response_body)
       VALUES ($1, $2, 'patient.created', '{}'::jsonb, 'delivered', repeat('a', $3))`,
      [subscriptionId, `${TAG}-evt-${i}`, RESPONSE_BODY_BYTES],
    );
  }

  // Seed one personal saved view so the saved-views query has
  // something to hydrate before the adopt click.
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
    // pool.end() intentionally omitted: pool is a process-singleton
    // from @workspace/db and is shared across every spec in the same
    // Playwright worker. Closing it here would break every spec that
    // runs after this one.
  }
});

test("adopting a shared Default-view link PUTs the full bundle as the admin's personal Default", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Open the share link the same shape `buildDefaultViewShareUrl`
  // produces (subSort + minMb + minRows + url + pageSize +
  // adoptDefault=1). The URL-sync effect on mount hydrates the
  // toolbar from these raw params and the banner appears alongside.
  const shareParams = new URLSearchParams({
    subSort: SHARED_BUNDLE.subSort,
    minMb: SHARED_BUNDLE.minMb,
    minRows: SHARED_BUNDLE.minRows,
    url: SHARED_BUNDLE.url,
    pageSize: String(SHARED_BUNDLE.pageSize),
    adoptDefault: "1",
  });
  await page.goto(`/admin/webhooks?${shareParams.toString()}`);

  // Toolbar settles and the seeded saved view is visible — proves
  // the saved-views query has hydrated, same gate the reference
  // history spec uses.
  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${SEED_VIEW_NAME}`))
    .toBeVisible({ timeout: 10_000 });

  // The adopt banner is rendered because `?adoptDefault=1` is
  // present, and the toolbar inputs reflect the shared bundle
  // because the URL-sync effect already applied the raw params.
  await expect(page.getByTestId("banner-adopt-default-view"))
    .toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("input-filter-sub-url"))
    .toHaveValue(SHARED_BUNDLE.url);
  await expect(page.getByTestId("input-filter-min-mb"))
    .toHaveValue(SHARED_BUNDLE.minMb);
  await expect(page.getByTestId("input-filter-min-rows"))
    .toHaveValue(SHARED_BUNDLE.minRows);
  await expect(page.getByTestId("select-subs-page-size"))
    .toHaveValue(String(SHARED_BUNDLE.pageSize));
  await expect(page.getByTestId("button-sort-webhook-storage"))
    .toHaveAttribute("data-sort", SHARED_BUNDLE.subSort);

  // Sanity floor: no live default exists for this admin yet, so the
  // upcoming PUT MUST insert one rather than coincidentally matching
  // a stale row from a leaked previous run.
  const before = await q(
    `SELECT 1 FROM webhook_default_views WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );
  expect(before).toHaveLength(0);

  // ── Click "Set this as my Default" ───────────────────────────────
  // Same mutation as the toolbar's "Set as default" button, just
  // front-loaded behind the banner. Wait for the PUT to settle.
  const adoptResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-adopt-default-view").click();
  expect((await adoptResp).status()).toBe(200);

  // (a) Banner disappears (adopt strips `?adoptDefault=1` and flips
  // the local visibility flag false).
  await expect(page.getByTestId("banner-adopt-default-view"))
    .toBeHidden({ timeout: 10_000 });

  // (b) Toolbar inputs still reflect the shared bundle — the adopt
  // path doesn't touch the toolbar (it just snapshots its current
  // state), so a regression that wired adopt to a "reset" code path
  // would also fail here.
  await expect(page.getByTestId("input-filter-sub-url"))
    .toHaveValue(SHARED_BUNDLE.url);
  await expect(page.getByTestId("input-filter-min-mb"))
    .toHaveValue(SHARED_BUNDLE.minMb);
  await expect(page.getByTestId("input-filter-min-rows"))
    .toHaveValue(SHARED_BUNDLE.minRows);
  await expect(page.getByTestId("select-subs-page-size"))
    .toHaveValue(String(SHARED_BUNDLE.pageSize));
  await expect(page.getByTestId("button-sort-webhook-storage"))
    .toHaveAttribute("data-sort", SHARED_BUNDLE.subSort);

  // (c) Chip surfaces the freshly-saved Default with a non-empty
  // "Set ... from <browser> on <os>" suffix — proves the mutation's
  // onSuccess landed and the chip's tooltip metadata is alive.
  // `data-active="1"` confirms the toolbar matches the saved
  // bundle, which is the strongest UI-side proof that the PUT
  // carried the full bundle (not a partial body).
  const chip = page.getByTestId("chip-default-view");
  await expect(chip).toBeVisible({ timeout: 10_000 });
  await expect(chip).toHaveAttribute("data-active", "1", { timeout: 10_000 });
  await expect(chip).toHaveAttribute(
    "data-set-suffix",
    /^Set .+ from .+$/,
    { timeout: 10_000 },
  );

  // (d) The DB row is the canonical lock: it MUST carry the entire
  // bundle the URL advertised. This is the assertion that catches
  // the Task #371-style empty-body regression — a bare
  // `setDefaultViewMut.mutate(view)` call would either no-op
  // server-side or write a default that doesn't match this bundle.
  await expect.poll(
    async () => {
      const r = await q<{
        sub_sort: string | null;
        min_mb: string;
        min_rows: string;
        sub_url_query: string;
        page_size: number;
      }>(
        `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size
         FROM webhook_default_views
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r[0];
    },
    { timeout: 10_000 },
  ).toEqual({
    sub_sort: SHARED_BUNDLE.subSort,
    min_mb: SHARED_BUNDLE.minMb,
    min_rows: SHARED_BUNDLE.minRows,
    sub_url_query: SHARED_BUNDLE.url,
    page_size: SHARED_BUNDLE.pageSize,
  });
});
