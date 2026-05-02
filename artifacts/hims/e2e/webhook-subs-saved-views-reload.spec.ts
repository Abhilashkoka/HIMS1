import { test, expect, type Page } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// Exercises the saved-views ?view=<name> reload symmetry on the Active
// subscriptions card (Task #305). Asserts that:
//   1. After saving a named view from the live filter state, the URL
//      collapses to the shorter `?view=<name>` form.
//   2. Navigating away and reopening that URL restores the exact same
//      sort + threshold + URL-filter combination — proving the saved
//      view round-trips end-to-end via the URL alone.
//   3. An unknown view name with raw filter params still falls back to
//      those raw params (the `view=` arg is ignored, the rest applies).
//   4. An unknown view name with no other params applies no filters at
//      all — the page settles into its empty default state.

const TAG = `whsv${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
// Substring of the seeded subscription URL that we'll feed into the
// "URL contains" filter — unique to this test so the saved view's
// filter combo is unambiguous on assertion.
const URL_NEEDLE = TAG;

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

  // Make sure the webhook tables exist before we seed a row — the API
  // server bootstraps them on first request, but the browser may hit
  // the page before that happens.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  // One subscription so the table has something to render — the
  // saved-view flow doesn't depend on it, but the page is friendlier
  // to assert against when not in the empty state.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, `https://example.invalid/${URL_NEEDLE}/hook`, `whsec_${TAG}`, `{patient.created}`, userId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Bootstrap webhook_deliveries (the API also creates this on first
  // request, but we need it now so we can pre-seed enough rows for
  // the seeded subscription to clear the saved view's `min storage
  // 1.5 MB` and `min 5 rows` thresholds — otherwise the row gets
  // filtered out and the table (with the sort header we assert on)
  // is replaced by the "no matches" banner.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id BIGSERIAL PRIMARY KEY,
      subscription_id BIGINT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL, event_type TEXT NOT NULL, payload JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, response_code INTEGER,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      delivered_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      request_body TEXT, response_body TEXT, response_headers JSONB
    );
  `);
  // 8 deliveries × ~350 KB response_body each ≈ 2.73 MB total, which
  // beats every threshold the test exercises with a small safety
  // margin: the saved view uses min storage 1.5 MB / min 5 rows, and
  // the unknown-view-with-raw-params scenario lower in this file
  // bumps both to 2.5 MB / 7 rows. Bytes-held in the API is
  // `SUM(octet_length(response_body)) +
  // SUM(octet_length(response_headers::text))` (see
  // services/public-api/webhooks.ts), so a fat response_body alone
  // suffices; we don't need to inflate response_headers too.
  const RESPONSE_BODY = "x".repeat(350 * 1024);
  for (let i = 0; i < 8; i++) {
    await q(
      `INSERT INTO webhook_deliveries
         (subscription_id, event_id, event_type, payload, status,
          attempts, response_code, delivered_at, response_body, response_headers)
       VALUES ($1, $2, 'patient.created', '{}'::jsonb, 'delivered',
               1, 200, NOW(), $3, '{"content-type":"application/json"}'::jsonb)`,
      [subscriptionId, `${TAG}-evt-${i}`, RESPONSE_BODY],
    );
  }
});

test.afterAll(async () => {
  try {
    if (fixtures.subscriptionId) {
      await q(`DELETE FROM webhook_subscriptions WHERE id = $1`, [fixtures.subscriptionId]);
    }
    if (fixtures.userId) {
      // Clear the per-user saved-views row so the next test run for
      // this username (if any) starts from a clean slate.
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

// Mirror only auth-related localStorage entries from `from` into a fresh
// page's init storage; explicitly skips anything under the
// hims.webhookSubs.* prefix so the fresh tab can't smuggle in persisted
// filter state. That's important when we want to prove the URL alone
// hydrates the inputs.
async function copyAuthStorage(from: Page) {
  return from.evaluate(() => {
    const out: Record<string, string> = {};
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      if (k.startsWith("hims.webhookSubs.")) continue;
      out[k] = window.localStorage.getItem(k) ?? "";
    }
    return out;
  });
}

async function seedAuthStorage(target: Page, entries: Record<string, string>) {
  await target.addInitScript((e) => {
    for (const [k, v] of Object.entries(e)) {
      try { window.localStorage.setItem(k, v); } catch { /* ignore */ }
    }
  }, entries);
}

test("saved subscription views also restore on reload via the URL", async ({ page, context, browser }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the toolbar to render before driving the inputs — the
  // Active subscriptions card sits below the create form so the
  // initial paint can take a moment on a cold dev server.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  // ── Build the filter combo we're going to save ────────────────────
  // Sort by storage (cycles to bytes_desc on first click).
  await page.getByTestId("button-sort-webhook-storage").click();

  const MIN_MB = "1.5";
  const MIN_ROWS = "5";
  await page.getByTestId("input-filter-min-mb").fill(MIN_MB);
  await page.getByTestId("input-filter-min-rows").fill(MIN_ROWS);
  await page.getByTestId("input-filter-sub-url").fill(URL_NEEDLE);

  // Wait for the mirror-to-URL effect to flush before saving — saving
  // before the effect fires wouldn't change correctness, but the
  // collapse-to-?view= effect is also running so we want a known
  // baseline first.
  await expect
    .poll(() => new URL(page.url()).searchParams.get("subSort"), { timeout: 5_000 })
    .toBe("bytes_desc");
  await expect
    .poll(() => new URL(page.url()).searchParams.get("minMb"), { timeout: 5_000 })
    .toBe(MIN_MB);
  await expect
    .poll(() => new URL(page.url()).searchParams.get("minRows"), { timeout: 5_000 })
    .toBe(MIN_ROWS);
  await expect
    .poll(() => new URL(page.url()).searchParams.get("url"), { timeout: 5_000 })
    .toBe(URL_NEEDLE);

  // ── Save the view ────────────────────────────────────────────────
  // The view name has a tag suffix to keep it unique across runs and
  // a space so we also exercise the URL-encoding round-trip
  // (?view=Big%20webhooks%20<tag>).
  const VIEW_NAME = `Big webhooks ${TAG}`;
  await page.getByTestId("button-save-subs-view").click();
  const nameInput = page.getByTestId("input-saved-view-name");
  await expect(nameInput).toBeVisible({ timeout: 5_000 });
  await nameInput.fill(VIEW_NAME);
  await page.getByTestId("button-saved-view-confirm").click();

  // Once activeView is derived (savedViews now contains the new one),
  // the URL effect collapses the raw param soup to ?view=<name>.
  await expect
    .poll(() => new URL(page.url()).searchParams.get("view"), { timeout: 5_000 })
    .toBe(VIEW_NAME);
  // Raw params should be gone — ?view= is the canonical form.
  for (const k of ["subSort", "minMb", "minRows", "url"]) {
    expect(new URL(page.url()).searchParams.get(k)).toBeNull();
  }
  // The chip rendered for our view is marked active.
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_NAME}`),
  ).toHaveAttribute("data-active", "1");

  // Snapshot the canonical saved-view URL — this is what an admin
  // would copy and paste into another tab/share with a teammate.
  const savedViewUrl = page.url();

  // Capture the row set under the saved view so we can compare after
  // reload. Subscription rows expose data-testid="row-subscription-<id>"
  // (server-filtered), so a stable id list is the cleanest way to
  // assert "same filter → same rows".
  async function visibleSubIds(p: Page): Promise<string[]> {
    return p.evaluate(() => {
      const rows = document.querySelectorAll('[data-testid^="row-webhook-"]');
      const ids: string[] = [];
      rows.forEach((r) => {
        const t = r.getAttribute("data-testid");
        if (t) ids.push(t);
      });
      return ids.sort();
    });
  }
  // Let the table settle (subscriptions query refetches when filters
  // change) before snapshotting.
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const idsBefore = await visibleSubIds(page);

  // ── Reopen the saved-view URL in a FRESH browser context ────────
  // The saved-views list is per-user on the server, so a fresh
  // context with the same auth cookies still sees the view we just
  // saved — but its localStorage is empty. We deliberately strip the
  // `hims.webhookSubs.*` keys when seeding so neither the persisted
  // filter values nor the LS-cached saved-views list can mask a
  // regression in `?view=<name>` resolution: the only path that can
  // reproduce the saved combo here is "URL parsed → server-hydrated
  // savedViews → applySavedView".
  const reloadCtx = await browser.newContext();
  await reloadCtx.addCookies(await context.cookies());
  const reloadPage = await reloadCtx.newPage();
  await seedAuthStorage(reloadPage, await copyAuthStorage(page));

  await reloadPage.goto(savedViewUrl);

  // Inputs reflect the saved view's filters — proves ?view=<name>
  // resolved against the (server-hydrated) saved-views list and
  // applied them.
  await expect(reloadPage.getByTestId("input-filter-min-mb")).toHaveValue(MIN_MB);
  await expect(reloadPage.getByTestId("input-filter-min-rows")).toHaveValue(MIN_ROWS);
  await expect(reloadPage.getByTestId("input-filter-sub-url")).toHaveValue(URL_NEEDLE);
  // Sort header advertises bytes_desc.
  await expect(reloadPage.getByTestId("button-sort-webhook-storage")).toHaveAttribute(
    "data-sort",
    "bytes_desc",
  );
  // Chip is still active after the round-trip.
  await expect(
    reloadPage.getByTestId(`chip-saved-view-${VIEW_NAME}`),
  ).toHaveAttribute("data-active", "1", { timeout: 10_000 });

  // The URL the page settled on still carries `view=` (no fallback to
  // raw params) — the canonical form survives the round-trip.
  await expect
    .poll(() => new URL(reloadPage.url()).searchParams.get("view"), { timeout: 5_000 })
    .toBe(VIEW_NAME);

  // And the row set matches what was visible before — proves the
  // resulting filtered query is identical.
  await reloadPage.waitForLoadState("networkidle").catch(() => undefined);
  const idsAfter = await visibleSubIds(reloadPage);
  expect(idsAfter).toEqual(idsBefore);

  // ── Edit a filter after `?view=` hydration → URL exits canonical form ─
  // Once the saved view has hydrated from `?view=<known>`, the user
  // tweaking any filter should drop the toolbar out of "matches a
  // saved view" state, which means the URL-mirror must STOP using
  // `?view=` and switch to raw `subSort/minMb/minRows/url` params.
  // Regression guard for #420 follow-up: an over-broad URL-mirror gate
  // would leave the canonical `?view=<name>` in the address bar even
  // though the toolbar no longer matches it, contradicting the
  // documented "shorter `?view=` form only when state matches a saved
  // view exactly" contract.
  await reloadPage.getByTestId("input-filter-min-mb").fill("9.5");
  // Tab out so the controlled-input commit fires, mirroring real-user
  // intent (debounced state change → URL mirror runs).
  await reloadPage.getByTestId("input-filter-min-mb").press("Tab");

  await expect
    .poll(() => new URL(reloadPage.url()).searchParams.get("view"), {
      timeout: 5_000,
    })
    .toBeNull();
  await expect
    .poll(() => new URL(reloadPage.url()).searchParams.get("minMb"), {
      timeout: 5_000,
    })
    .toBe("9.5");
  // Other filters from the saved view are still echoed into raw params
  // (the mirror flushes the full toolbar state, not just the diff).
  await expect
    .poll(() => new URL(reloadPage.url()).searchParams.get("minRows"), {
      timeout: 2_000,
    })
    .toBe(MIN_ROWS);
  await expect
    .poll(() => new URL(reloadPage.url()).searchParams.get("url"), {
      timeout: 2_000,
    })
    .toBe(URL_NEEDLE);
  // Chip de-activates: state no longer matches the saved view's combo.
  await expect(
    reloadPage.getByTestId(`chip-saved-view-${VIEW_NAME}`),
  ).toHaveAttribute("data-active", "0", { timeout: 5_000 });

  await reloadCtx.close();

  // ── Unknown view name + raw params → raw params win ──────────────
  // Use a fresh browser context with no webhook localStorage and no
  // server-side saved view by that name, so the only way the assertions
  // below can pass is if the readUrlParams() fallback honours the raw
  // params when the view name doesn't resolve.
  const otherCtx = await browser.newContext();
  await otherCtx.addCookies(await context.cookies());
  const otherPage = await otherCtx.newPage();
  const authStorage = await copyAuthStorage(page);
  await seedAuthStorage(otherPage, authStorage);

  const UNKNOWN_NAME = `NoSuchView_${TAG}`;
  await otherPage.goto(
    `/admin/webhooks?view=${encodeURIComponent(UNKNOWN_NAME)}` +
      `&subSort=rows_desc&minMb=2.5&minRows=7&url=${encodeURIComponent(URL_NEEDLE)}`,
  );

  await expect(otherPage.getByTestId("input-filter-min-mb")).toHaveValue("2.5");
  await expect(otherPage.getByTestId("input-filter-min-rows")).toHaveValue("7");
  await expect(otherPage.getByTestId("input-filter-sub-url")).toHaveValue(URL_NEEDLE);
  await expect(otherPage.getByTestId("button-sort-webhook-storage")).toHaveAttribute(
    "data-sort",
    "rows_desc",
  );
  // The unknown `view` param doesn't get echoed back into a chip — no
  // saved view by that name exists. The chip block may not even render
  // (if the user has no saved views in this fresh context).
  await expect(otherPage.getByTestId(`chip-saved-view-${UNKNOWN_NAME}`)).toHaveCount(0);

  // ── Unknown view name + nothing else → no filters applied ────────
  // Yet another fresh context so we start from a known-empty filter
  // baseline — anything other than "no filters" here would be a
  // regression in the readUrlParams() fallback.
  const bareCtx = await browser.newContext();
  await bareCtx.addCookies(await context.cookies());
  const barePage = await bareCtx.newPage();
  await seedAuthStorage(barePage, await copyAuthStorage(page));

  await barePage.goto(`/admin/webhooks?view=${encodeURIComponent(UNKNOWN_NAME)}`);

  await expect(barePage.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
  await expect(barePage.getByTestId("input-filter-min-mb")).toHaveValue("");
  await expect(barePage.getByTestId("input-filter-min-rows")).toHaveValue("");
  await expect(barePage.getByTestId("input-filter-sub-url")).toHaveValue("");
  await expect(barePage.getByTestId("button-sort-webhook-storage")).toHaveAttribute(
    "data-sort",
    "none",
  );

  await otherCtx.close();
  await bareCtx.close();
});
