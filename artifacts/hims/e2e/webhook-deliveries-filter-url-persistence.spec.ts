import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Exercises the URL-backed persistence of the Recent deliveries log
// filters (Task #287). Asserts that:
//   1. Setting each filter (status, event, url, branch, pageSize) writes
//      the matching `del*` param into the URL.
//   2. Reloading the page restores every filter from the URL — proving
//      the URL (not just localStorage) is the source of truth.
//   3. Unrelated subscriptions-table query params (subSort, minMb,
//      pageSize) survive every deliveries-filter mutation untouched.

const TAG = `whdf${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used by the
// neighbouring webhook specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
const EVENT_TYPE = `patient.${TAG.toLowerCase()}`;
const SUB_URL = `https://example.invalid/${TAG}/hook`;
// Substring of EVENT_TYPE that is unique to this test so the deliveries
// query ?eventType=… won't accidentally match unrelated rows in the
// shared dev DB.
const EVENT_NEEDLE = TAG;
// Substring of SUB_URL — same uniqueness reasoning as the event needle.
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

  // Make sure the webhook tables exist before we seed — the API server
  // bootstraps them on first request, but the SQL seed below needs them
  // present already.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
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

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, SUB_URL, `whsec_${TAG}`, `{${EVENT_TYPE}}`, userId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Seed 60 delivered rows so the "Load 50 more" button (which is what
  // bumps pageSize past the default 50) actually renders. All rows
  // share status=delivered, event_type=EVENT_TYPE, and the
  // subscription's URL/branch so the four UI filters we're about to
  // apply each leave at least one matching row visible.
  await q(
    `INSERT INTO webhook_deliveries
       (subscription_id, event_id, event_type, payload, status, attempts,
        response_code, delivered_at, created_at)
     SELECT $1, 'evt_' || $2 || '_' || g, $3, '{}'::jsonb, 'delivered', 1, 200,
            NOW(), NOW()
     FROM generate_series(1, 60) AS g`,
    [subscriptionId, TAG, EVENT_TYPE],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.subscriptionId) {
      // ON DELETE CASCADE clears the deliveries we seeded.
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Convenience: read a query param straight from the address bar at
// the moment of the call. Wrapped so the test reads naturally.
function paramOf(page: Page, name: string): string | null {
  return new URL(page.url()).searchParams.get(name);
}

test("deliveries log filters survive a reload via the URL", async ({ page, context, browser }) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Land on the page with two unrelated subscriptions-table params
  // already in the URL. These belong to a different feature on the
  // same page — proving they're preserved end-to-end is the third
  // assertion the task calls out.
  await page.goto("/admin/webhooks?subSort=bytes_desc&minMb=2&pageSize=50");

  // Sanity: the deliveries log header has rendered (the seeded rows
  // are loading).
  await expect(page.getByTestId("select-delivery-status")).toBeVisible({ timeout: 15_000 });

  // ── Apply each filter via the UI ───────────────────────────────────

  // Status → "delivered"
  await page.getByTestId("select-delivery-status").click();
  await page.getByRole("option", { name: "Delivered" }).click();

  // Event type contains → unique tag
  await page.getByTestId("input-delivery-event").fill(EVENT_NEEDLE);

  // URL contains → unique tag
  await page.getByTestId("input-delivery-url").fill(URL_NEEDLE);

  // Branch → our seeded branch
  await page.getByTestId("select-delivery-branch").click();
  await page.getByRole("option", { name: `${TAG} branch` }).click();

  // The mirror-to-URL useEffect needs a tick; poll until every del*
  // param appears in the address bar before continuing.
  await expect
    .poll(() => paramOf(page, "delStatus"), { timeout: 5_000 })
    .toBe("delivered");
  await expect
    .poll(() => paramOf(page, "delEvent"), { timeout: 5_000 })
    .toBe(EVENT_NEEDLE);
  await expect
    .poll(() => paramOf(page, "delUrl"), { timeout: 5_000 })
    .toBe(URL_NEEDLE);
  await expect
    .poll(() => paramOf(page, "delBranch"), { timeout: 5_000 })
    .toBe(String(fixtures.branchId!));

  // Bump pageSize via "Load 50 more" → 50 + 50 = 100. The button only
  // appears once the deliveries query has confirmed total > current
  // pageSize, which our 60 seeded rows guarantee.
  const loadMore = page.getByTestId("button-load-more-deliveries");
  await expect(loadMore).toBeVisible({ timeout: 15_000 });
  await loadMore.click();
  await expect
    .poll(() => paramOf(page, "delPageSize"), { timeout: 5_000 })
    .toBe("100");

  // ── Unrelated subscriptions-table params survived all of the above ─
  expect(paramOf(page, "subSort")).toBe("bytes_desc");
  expect(paramOf(page, "minMb")).toBe("2");
  expect(paramOf(page, "pageSize")).toBe("50");

  const urlBeforeReload = page.url();

  // ── Force divergence: poison localStorage with WRONG values ─────────
  // If a regression caused reload to hydrate from localStorage instead
  // of the URL, the post-reload assertions below would observe these
  // poisoned values and fail. With the current URL-wins behaviour the
  // poisoned values must be ignored.
  await page.evaluate(() => {
    window.localStorage.setItem("hims.webhookDeliveries.status", "failed");
    window.localStorage.setItem("hims.webhookDeliveries.event", "ls-poison-event");
    window.localStorage.setItem("hims.webhookDeliveries.url", "ls-poison-url");
    window.localStorage.setItem("hims.webhookDeliveries.branch", "999999");
    window.localStorage.setItem("hims.webhookDeliveries.pageSize", "200");
  });

  // ── Reload: state must be restored from the URL ────────────────────
  await page.reload();

  // Inputs hold the same values as before the reload — proves the URL
  // (not the localStorage fallback) hydrated them.
  await expect(page.getByTestId("input-delivery-event")).toHaveValue(EVENT_NEEDLE);
  await expect(page.getByTestId("input-delivery-url")).toHaveValue(URL_NEEDLE);
  await expect(page.getByTestId("select-delivery-status")).toContainText(/Delivered/i);
  await expect(page.getByTestId("select-delivery-branch")).toContainText(`${TAG} branch`);

  // The "Load 50 more" button reappearing means pageSize is back at
  // 100 (60 seeded < 100, so if pageSize had reset to 50 there'd still
  // be a "Load 50 more (10 remaining)" button — so a stronger check
  // is the URL itself).
  await expect
    .poll(() => paramOf(page, "delStatus"), { timeout: 10_000 })
    .toBe("delivered");
  expect(paramOf(page, "delEvent")).toBe(EVENT_NEEDLE);
  expect(paramOf(page, "delUrl")).toBe(URL_NEEDLE);
  expect(paramOf(page, "delBranch")).toBe(String(fixtures.branchId!));
  expect(paramOf(page, "delPageSize")).toBe("100");

  // Subscriptions-table params are still there post-reload.
  expect(paramOf(page, "subSort")).toBe("bytes_desc");
  expect(paramOf(page, "minMb")).toBe("2");
  expect(paramOf(page, "pageSize")).toBe("50");

  // The URL settled by the post-reload render must match what we
  // copied before the reload (param ordering aside) — concrete proof
  // the round-trip is lossless.
  const before = new URL(urlBeforeReload);
  const after = new URL(page.url());
  expect(after.pathname).toBe(before.pathname);
  for (const k of [
    "delStatus", "delEvent", "delUrl", "delBranch", "delPageSize",
    "subSort", "minMb", "pageSize",
  ]) {
    expect(after.searchParams.get(k)).toBe(before.searchParams.get(k));
  }

  // ── Shared link: a fresh context with NO webhook localStorage at all
  // must still hydrate every filter from the URL alone. This is the
  // canonical "paste a teammate's link into a new browser" scenario,
  // and it's the cleanest proof that the URL — not localStorage — is
  // the source of truth on cold start.
  const otherContext = await browser.newContext();
  // Carry the auth cookies forward so the fresh page lands on
  // /admin/webhooks instead of being bounced to /login.
  await otherContext.addCookies(await context.cookies());
  const otherPage = await otherContext.newPage();
  // Mirror only auth-related localStorage entries; skip anything under
  // the hims.webhookDeliveries.* prefix so the fresh tab genuinely has
  // no persisted filter state to fall back on.
  const originStorage = await page.evaluate(() => {
    const out: Record<string, string> = {};
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      if (k.startsWith("hims.webhookDeliveries.")) continue;
      out[k] = window.localStorage.getItem(k) ?? "";
    }
    return out;
  });
  await otherPage.addInitScript((entries) => {
    for (const [k, v] of Object.entries(entries)) {
      try { window.localStorage.setItem(k, v); } catch { /* ignore */ }
    }
  }, originStorage);

  await otherPage.goto(urlBeforeReload);

  // Inputs hydrate from the URL alone.
  await expect(otherPage.getByTestId("input-delivery-event")).toHaveValue(EVENT_NEEDLE);
  await expect(otherPage.getByTestId("input-delivery-url")).toHaveValue(URL_NEEDLE);
  await expect(otherPage.getByTestId("select-delivery-status")).toContainText(/Delivered/i);
  await expect(otherPage.getByTestId("select-delivery-branch")).toContainText(`${TAG} branch`);
  await expect
    .poll(() => paramOf(otherPage, "delPageSize"), { timeout: 10_000 })
    .toBe("100");
  expect(paramOf(otherPage, "delStatus")).toBe("delivered");
  expect(paramOf(otherPage, "delEvent")).toBe(EVENT_NEEDLE);
  expect(paramOf(otherPage, "delUrl")).toBe(URL_NEEDLE);
  expect(paramOf(otherPage, "delBranch")).toBe(String(fixtures.branchId!));
  // Unrelated subscriptions params still ride along.
  expect(paramOf(otherPage, "subSort")).toBe("bytes_desc");
  expect(paramOf(otherPage, "minMb")).toBe("2");
  expect(paramOf(otherPage, "pageSize")).toBe("50");

  await otherContext.close();
});
