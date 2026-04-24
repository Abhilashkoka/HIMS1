import { test, expect, type BrowserContext, type Page } from "@playwright/test";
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
});

test.afterAll(async () => {
  try {
    if (fixtures.subscriptionId) {
      await q(`DELETE FROM webhook_subscriptions WHERE id = $1`, [fixtures.subscriptionId]);
    }
    if (fixtures.userId) {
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
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

async function grantClipboard(context: BrowserContext) {
  // Chromium needs explicit permission for the async clipboard API; without
  // this navigator.clipboard.writeText silently rejects in headless mode.
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
}

test("copy-link button shares the exact filtered subscriptions view", async ({ page, context, browser }) => {
  await grantClipboard(context);
  await login(page);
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
  const toast = page.getByText(/Link to this filtered view copied:/i);
  await expect(toast).toBeVisible({ timeout: 5_000 });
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
  // hold the same values and the storage header advertises bytes_desc.
  await expect(otherPage.getByTestId("input-filter-min-mb")).toHaveValue(MIN_MB);
  await expect(otherPage.getByTestId("input-filter-min-rows")).toHaveValue(MIN_ROWS);
  await expect(otherPage.getByTestId("button-sort-webhook-storage")).toHaveAttribute(
    "data-sort",
    "bytes_desc",
  );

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

  await login(page);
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

  await login(page);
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

  // Sort-state assertion: we deliberately can't probe the column
  // headers' data-sort attribute here because the seeded subscription
  // (zero delivery rows) is filtered out by minRows=10, so the table
  // — and therefore the column headers — collapse to the empty state.
  // Instead, prove subSort stayed at the default (null) by asserting
  // the mirror-to-URL effect did NOT add a subSort param to the
  // address bar: it only writes subSort= when the underlying state
  // is non-null. Same proof, just observed through the URL contract.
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

  await login(page);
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
