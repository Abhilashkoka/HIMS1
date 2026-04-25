import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the device-local saved-views migration
// retry/back-off path on the webhooks admin page (Task #299):
//
//   1. When the migration POST keeps failing, the page must back off
//      after SAVED_VIEWS_MIGRATION_MAX_ATTEMPTS=3 attempts and surface
//      the "Couldn't sync your saved views" toast — never silently
//      retry forever, which would hammer the API and burn battery on
//      a permanently-broken local view (the original "retry forever"
//      bug Task #299 fixed).
//
//   2. The give-up toast's "Retry" button must reset the per-user
//      attempt counter and re-run the migration, so an admin who hit
//      a transient blip (network drop, server 5xx) can recover with
//      one click instead of having to clear localStorage by hand.
//
// Without this coverage a future refactor of the back-off effect
// could quietly bring back the retry-forever behaviour or break the
// retry toast and we'd only find out from production noise.

const TAG = `whmig${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
// View name carries the per-run TAG so a leaked row from a previous
// run (the afterAll cleanup deletes them, but defensive) can't mask
// the assertion that the migration POST really did fire.
const VIEW_NAME = `Local view ${TAG}`;

const SUB_SAVED_VIEWS_KEY = "hims.webhookSubs.savedViews";

const fixtures: { orgId?: number; branchId?: number; userId?: number } = {};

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

  // Make sure the saved-views table exists before the spec runs — the
  // API server bootstraps it lazily on first hit, which would race
  // our test if Playwright wins the boot race.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_saved_views (
      id           BIGSERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL,
      user_id      INTEGER NOT NULL,
      name         TEXT NOT NULL,
      sub_sort     TEXT,
      min_mb       TEXT NOT NULL DEFAULT '',
      min_rows     TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      sort_order   INTEGER NOT NULL DEFAULT 0,
      scope        TEXT NOT NULL DEFAULT 'user',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.beforeEach(async () => {
  // Each test must start from a clean slate: no server-side saved
  // views for our admin (the migration only fires when there's
  // something local that the server doesn't already have). The retry
  // test in particular runs after the back-off test — without a
  // wipe here it would inherit any rows left behind on the
  // "endpoint-becomes-healthy" leg.
  if (fixtures.userId) {
    await q(
      `DELETE FROM webhook_saved_views WHERE user_id = $1`,
      [fixtures.userId],
    ).catch(() => undefined);
  }
});

test.afterAll(async () => {
  try {
    if (fixtures.userId) {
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
    await pool.end().catch(() => undefined);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(USERNAME);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  // The Login page never explicitly redirects on success — it just
  // re-renders into the protected route tree once AuthContext flips
  // `isAuthenticated`. The most reliable signal that login actually
  // succeeded is the access token landing in localStorage (set by
  // AuthContext.login() in `setStored`). Polling the URL for change
  // is unreliable here because the URL stays at `/login` until the
  // caller navigates to a protected page.
  await expect
    .poll(
      async () =>
        await page.evaluate(
          () => window.localStorage.getItem("hims_access_token"),
        ),
      { timeout: 15_000, message: "login should set hims_access_token in localStorage" },
    )
    .not.toBeNull();
}

// Seed one device-local saved view that doesn't exist on the server
// for this admin. Persists across reloads via addInitScript so each
// reload re-presents the legacy LS payload to the migration effect
// (the page itself never overwrites this key while migration keeps
// failing — but addInitScript is belt-and-braces against that).
async function seedLocalSavedView(page: Page) {
  await page.addInitScript(({ key, value }) => {
    try { window.localStorage.setItem(key, value); } catch { /* ignore */ }
  }, {
    key: SUB_SAVED_VIEWS_KEY,
    value: JSON.stringify([{
      name: VIEW_NAME,
      subSort: "bytes_desc",
      minMb: "1.0",
      minRows: "1",
      subUrlQuery: "",
      scope: "user",
    }]),
  });
}

// Returns true iff the request body looks like the migration POST
// shape (`{ views: [...] }`) and not the single-view upsert shape
// (`{ name, subSort, expectedUpdatedAt? }`). The migration is the
// only POST that ships an array under `views`; the dialog upsert
// posts a single view object directly.
function isMigrationPostBody(body: string | null | undefined): boolean {
  if (!body) return false;
  return /"views"\s*:\s*\[/.test(body);
}

test("the saved-views migration backs off after 3 failed attempts and stops POSTing", async ({ page }) => {
  // Track every migration POST that hits the wire. This is the
  // primary assertion: the cap is respected even across page
  // reloads (the cap lives in localStorage so it MUST survive a
  // fresh component mount).
  const migrationPosts: string[] = [];
  page.on("request", (req) => {
    if (
      req.method() === "POST"
      && /\/api\/public-api\/webhooks\/saved-views(?:\?|$)/.test(req.url())
      && isMigrationPostBody(req.postData())
    ) {
      migrationPosts.push(req.url());
    }
  });

  // Force every migration POST to fail. The single-view upsert and
  // the events-poll GET must keep working — the route handler
  // `continue()`s anything that isn't the migration shape so the
  // saved-views GET (which the migration effect depends on) still
  // hydrates normally.
  await page.route(/\/api\/public-api\/webhooks\/saved-views(?:\?|$)/, async (route) => {
    const req = route.request();
    if (req.method() === "POST" && isMigrationPostBody(req.postData())) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "boom" }),
      });
      return;
    }
    await route.continue();
  });

  await login(page);
  // addInitScript registered AFTER login so the login page's own
  // navigations don't matter — the seed lands on /admin/webhooks
  // and every subsequent reload of it.
  await seedLocalSavedView(page);

  // ── Visit 1: migration POST fires, fails (attempts → 1) ────────
  await page.goto("/admin/webhooks");
  await expect.poll(
    () => migrationPosts.length,
    { timeout: 15_000, message: "migration POST should fire on first visit" },
  ).toBeGreaterThanOrEqual(1);

  // ── Visit 2: migration POST fires again, fails (attempts → 2) ──
  await page.reload();
  await expect.poll(
    () => migrationPosts.length,
    { timeout: 15_000, message: "migration POST should retry on the second visit" },
  ).toBeGreaterThanOrEqual(2);

  // ── Visit 3: third failure trips the give-up toast ─────────────
  await page.reload();
  await expect.poll(
    () => migrationPosts.length,
    { timeout: 15_000, message: "migration POST should retry on the third visit" },
  ).toBeGreaterThanOrEqual(3);

  // The give-up toast is the user-facing signal that we've stopped
  // trying. Title text matches the literal copy in the component so
  // a wording change without an accompanying test update is loud.
  // The toast renders the title twice — once as the visible
  // ToastTitle div and once inside an aria-live status region for
  // screen readers — so `getByText` would match in strict mode.
  // Scope to the visible ToastTitle by walking up to the toast root
  // (region.role="status") and asserting it's visible.
  await expect(
    page.locator('[data-component-name="ToastTitle"]', {
      hasText: "Couldn't sync your saved views",
    }),
  ).toBeVisible({ timeout: 10_000 });
  // The Retry action is rendered as a button inside the toast — its
  // presence is the precondition for Test 2.
  await expect(
    page.getByRole("button", { name: /^Retry$/ }),
  ).toBeVisible();

  // Snapshot the count BEFORE the next reload so we can assert
  // exactly nothing else fired (rather than just "no growth").
  const countBeforeFinalReload = migrationPosts.length;

  // ── Visit 4: cap reached → no further POST goes out ────────────
  // This is the load-bearing assertion. If the back-off ever
  // regresses to "retry forever", this reload would tick the
  // counter to 4 and the test would fail.
  await page.reload();
  // Give the page enough time to mount, hydrate the saved-views
  // query, run the migration effect and (potentially) fire a POST
  // before we assert that none did. 3s is well above the local
  // round-trip budget but short enough not to bloat the suite.
  await page.waitForTimeout(3000);
  expect(
    migrationPosts.length,
    "no further migration POSTs should fire once the attempt cap is reached",
  ).toBe(countBeforeFinalReload);
});

test("clicking Retry on the give-up toast against a healthy endpoint completes the migration", async ({ page }) => {
  // Same setup as Test 1, but the route handler is a one-shot:
  // first 3 POSTs fail (so we land on the give-up toast naturally),
  // then subsequent POSTs are passed through to the real backend.
  // Letting the real backend handle the retry is the cleanest way
  // to assert "migration completes": the success toast in the
  // component fires off the .then() of an authFetch that received
  // a real `{ rows: [...] }` payload, so a stubbed 200 wouldn't
  // exercise the same code path.
  let failuresLeft = 3;
  await page.route(/\/api\/public-api\/webhooks\/saved-views(?:\?|$)/, async (route) => {
    const req = route.request();
    if (req.method() === "POST" && isMigrationPostBody(req.postData())) {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "boom" }),
        });
        return;
      }
    }
    await route.continue();
  });

  await login(page);
  await seedLocalSavedView(page);

  // Three visits to exhaust the failure budget and surface the
  // give-up toast — same shape as Test 1 but condensed because the
  // back-off behaviour itself is already covered there.
  await page.goto("/admin/webhooks");
  await page.reload();
  await page.reload();
  await expect(
    page.locator('[data-component-name="ToastTitle"]', {
      hasText: "Couldn't sync your saved views",
    }),
  ).toBeVisible({ timeout: 10_000 });

  // Sanity: the route handler really did fail 3 times. If
  // `failuresLeft` were still > 0 here the next click below could
  // also fail and the test would be ambiguous about which leg
  // broke.
  expect(failuresLeft).toBe(0);

  // The page's reconcile/merge effect (mergeSavedViews) drops any
  // local view that doesn't carry an `__optimistic` flag once the
  // server says it's empty, and the centralised write-through
  // effect then mirrors that empty list back to LS. Our seeded
  // view has no `__optimistic` flag, so by the time we hit Retry
  // the LS is already wiped — meaning the migration effect would
  // compute toMigrate=[] and short-circuit via finish() WITHOUT
  // firing a POST, and the success toast would never appear. Re-
  // seed the LS view in-page (no reload — Retry only exists on the
  // currently-rendered toast) so the next migration pass has
  // something to send. addInitScript only runs on navigation, not
  // on plain in-page state changes, which is why we evaluate
  // directly here.
  await page.evaluate(({ key, value }) => {
    window.localStorage.setItem(key, value);
  }, {
    key: SUB_SAVED_VIEWS_KEY,
    value: JSON.stringify([{
      name: VIEW_NAME,
      subSort: "bytes_desc",
      minMb: "1.0",
      minRows: "1",
      subUrlQuery: "",
      scope: "user",
    }]),
  });

  // Click Retry. The handler resets the per-user attempt counter,
  // clears the notified flag and bumps `migrationRetryNonce` so the
  // migration effect re-runs against the now-healthy endpoint.
  await page.getByRole("button", { name: /^Retry$/ }).click();

  // Success toast confirms the .then() branch fired — that is, the
  // POST returned 200, the rows were merged into local state and
  // the success copy was shown. This is the literal title used in
  // the component.
  await expect(
    page.locator('[data-component-name="ToastTitle"]', {
      hasText: "Saved views synced",
    }),
  ).toBeVisible({ timeout: 15_000 });

  // Belt-and-braces: the DB now holds the migrated row for our
  // admin. Without this, a regression that swallowed the POST body
  // server-side could still flash the success toast (the toast
  // fires on a 200 regardless of payload shape). Asserting the row
  // landed proves the migration completed end-to-end.
  await expect.poll(
    async () => {
      const rows = await q<{ name: string }>(
        `SELECT name FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
        [fixtures.userId, VIEW_NAME],
      );
      return rows.length;
    },
    { timeout: 10_000, message: "migrated saved view should land in the DB" },
  ).toBe(1);
});
