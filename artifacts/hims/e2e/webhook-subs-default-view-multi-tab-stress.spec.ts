import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// Task #891 — multi-tab stress test for the per-admin Default-view
// collision dialog (extends Task #382's two-tab coverage).
//
// Scenario 1: three tabs hydrate from the same seed, tab A wins the
// race, tabs B and C both hold stale watermarks. Tab B resolves with
// "Keep mine" which re-issues the PUT with the fresh watermark from
// the 409 response. Tab C then saves — its watermark is still the
// original seed, so it gets ANOTHER 409 (this time the server's
// current row is B's write, not A's). Tab C resolves with "Keep mine"
// too. After each resolution the chip's `data-set-suffix` must reflect
// the latest writer's `deviceLabel`, proving the resolver re-reads
// the watermark from the live 409 response each time instead of
// caching the original seed watermark.
//
// Scenario 2: network latency on tab A's PUT so tab B's PUT lands
// first, flipping the "winner" identity. Tab A then resolves, followed
// by tab C using "Use theirs" to confirm the chip adopts the latest
// writer's deviceLabel without issuing a new write.

const TAG = `whdvs${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const SEED = {
  subSort: null as null | "bytes_desc" | "bytes_asc" | "rows_desc" | "rows_asc",
  minMb: "",
  minRows: "",
  subUrlQuery: "",
  pageSize: 25,
};

const A_VALUES = {
  subSort: "bytes_desc" as const,
  minMb: "5",
  minRows: "3",
  subUrlQuery: `${TAG}-tab-a`,
  pageSize: 50,
};

const B_VALUES = {
  subSort: "bytes_asc" as const,
  minMb: "9",
  minRows: "7",
  subUrlQuery: `${TAG}-tab-b`,
  pageSize: 100,
};

const C_VALUES = {
  subSort: "bytes_desc" as const,
  minMb: "2",
  minRows: "1",
  subUrlQuery: `${TAG}-tab-c`,
  pageSize: 50,
};

// Task #1018 — fourth tab's bundle. Each filter is intentionally
// distinct from C_VALUES (the row D's 409 will diff against, since
// C is the latest writer at the time D's PUT lands) so the per-field
// merge resolution below has five visibly-different rows. The Save
// merged path then mixes "mine" (D) and "theirs" (C) per field, and
// the asserted DB row carries D's value on every "mine" key and C's
// value on every "theirs" key — proving the resolver writes per the
// dialog selections rather than committing all-of-mine or all-of-theirs.
const D_VALUES = {
  subSort: "bytes_asc" as const,
  minMb: "12",
  minRows: "8",
  subUrlQuery: `${TAG}-tab-d`,
  pageSize: 25,
};

const UA_TAB_A =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const UA_TAB_B =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const UA_TAB_C =
  "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";
// Task #1018 — fourth tab simulates the auto-restoring background tab
// (Edge on a Windows desktop) admins routinely have open in addition
// to their laptop/mobile pair. parseDeviceLabel checks Edg/ before
// Chrome/, so this UA must yield "Edge on Windows".
const UA_TAB_D =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0";

const DEVICE_LABEL_A = "Chrome on Windows";
const DEVICE_LABEL_B = "Safari on Mac";
const DEVICE_LABEL_C = "Firefox on Linux";
const DEVICE_LABEL_D = "Edge on Windows";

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
    CREATE TABLE IF NOT EXISTS webhook_default_views (
      org_id        INTEGER NOT NULL,
      user_id       INTEGER NOT NULL,
      sub_sort      TEXT,
      min_mb        TEXT NOT NULL DEFAULT '',
      min_rows      TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      page_size     INTEGER NOT NULL DEFAULT 25,
      device_label  TEXT,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id)
    );
  `);

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}-tab-a-${TAG}-tab-b-${TAG}-tab-c/hook`,
      `whsec_${TAG}`, `{patient.created}`, userId,
    ],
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
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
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
    // pool.end() intentionally omitted: pool is a process-singleton
    // from @workspace/db shared across every spec in the same worker.
  }
});

async function reseedDefaultView() {
  await q(
    `INSERT INTO webhook_default_views
       (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (org_id, user_id) DO UPDATE SET
       sub_sort      = EXCLUDED.sub_sort,
       min_mb        = EXCLUDED.min_mb,
       min_rows      = EXCLUDED.min_rows,
       sub_url_query = EXCLUDED.sub_url_query,
       page_size     = EXCLUDED.page_size,
       device_label  = EXCLUDED.device_label,
       updated_at    = NOW()`,
    [
      fixtures.orgId,
      fixtures.userId,
      SEED.subSort,
      SEED.minMb,
      SEED.minRows,
      SEED.subUrlQuery,
      SEED.pageSize,
      "Chrome on Linux",
    ],
  );
  await q(
    `DELETE FROM webhook_default_view_history WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  ).catch(() => undefined);
}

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

async function waitForDefaultChipHydrated(page: Page) {
  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  const chip = page.getByTestId("chip-default-view");
  await expect(chip).toBeVisible({ timeout: 10_000 });
  await expect(chip).toHaveAttribute(
    "data-set-suffix",
    /^Set .+ from .+$/,
    { timeout: 10_000 },
  );
}

async function setStorageSort(
  page: Page,
  target: "bytes_desc" | "bytes_asc",
) {
  const sortBtn = page.getByTestId("button-sort-webhook-storage");
  await expect(sortBtn).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 5; i++) {
    const current = await sortBtn.getAttribute("data-sort");
    if (current === target) break;
    await sortBtn.click();
  }
  await expect(sortBtn).toHaveAttribute("data-sort", target);
}

async function applyBundleToToolbar(
  page: Page,
  bundle: {
    subSort: "bytes_desc" | "bytes_asc";
    minMb: string;
    minRows: string;
    subUrlQuery: string;
    pageSize: number;
  },
) {
  await setStorageSort(page, bundle.subSort);
  const pageSizeSel = page.getByTestId("select-subs-page-size");
  await expect(pageSizeSel).toBeVisible({ timeout: 10_000 });
  await pageSizeSel.selectOption(String(bundle.pageSize));
  await page.getByTestId("input-filter-sub-url").fill(bundle.subUrlQuery);
  await page.getByTestId("input-filter-min-mb").fill(bundle.minMb);
  await page.getByTestId("input-filter-min-rows").fill(bundle.minRows);
}

async function clickUpdateDefault(page: Page): Promise<number> {
  const putResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  return (await putResp).status();
}

async function spawnTab(
  browser: import("@playwright/test").Browser,
  loginPage: Page,
  loginCtx: BrowserContext,
  userAgent: string,
  abortStreams = false,
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ userAgent });
  await ctx.addCookies(await loginCtx.cookies());
  const p = await ctx.newPage();
  await seedAuthStorage(p, await copyAuthStorage(loginPage));
  // Opt-in: abort the long-lived EventSource streams (the only requests
  // whose path ends in `/stream`) before navigating so they never claim
  // a slot in the HTTP/1.1 6-connection pool. Tests that assert on
  // SSE-driven cross-tab chip updates must leave this off (default).
  if (abortStreams) {
    await p.route(
      (url) => url.pathname.endsWith("/stream"),
      (route) => route.abort(),
    );
  }
  await p.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(p);
  return { ctx, page: p };
}

test("3 concurrent tabs: only the first PUT wins, losers get cascading 409s, chip tracks deviceLabel through each resolution", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const { ctx: ctxA, page: tabA } = await spawnTab(browser, page, context, UA_TAB_A);
  const { ctx: ctxB, page: tabB } = await spawnTab(browser, page, context, UA_TAB_B);
  const { ctx: ctxC, page: tabC } = await spawnTab(browser, page, context, UA_TAB_C);

  // ── Tab A applies its bundle and saves first ────────────────────────
  await applyBundleToToolbar(tabA, A_VALUES);
  const aStatus = await clickUpdateDefault(tabA);
  expect(aStatus).toBe(200);

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 5_000 },
    )
    .toBe(DEVICE_LABEL_A);

  await expect(tabA.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_A}$`),
    { timeout: 10_000 },
  );

  // ── Tab B: stale watermark → 409 → "Keep mine" ─────────────────────
  await applyBundleToToolbar(tabB, B_VALUES);
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);

  const conflictDialogB = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogB).toBeVisible({ timeout: 10_000 });

  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogB).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 10_000 },
    )
    .toBe(DEVICE_LABEL_B);

  await expect(tabB.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_B}$`),
    { timeout: 10_000 },
  );

  // ── Tab C: doubly-stale watermark → 409 → "Keep mine" ──────────────
  // Tab C's watermark is from the original seed (before A or B wrote).
  // The 409 response's `current` now contains B's write. The resolver
  // must re-read the watermark from THIS 409 response — if it caches
  // the seed watermark or A's watermark the retry will fail.
  await applyBundleToToolbar(tabC, C_VALUES);
  const cStatus = await clickUpdateDefault(tabC);
  expect(cStatus).toBe(409);

  const conflictDialogC = tabC.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogC).toBeVisible({ timeout: 10_000 });

  await tabC.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogC).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 10_000 },
    )
    .toBe(DEVICE_LABEL_C);

  await expect(tabC.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_C}$`),
    { timeout: 10_000 },
  );

  // ── Final DB assertion: C's values won the last round ───────────────
  const dbRow = await q<{
    sub_sort: string | null;
    min_mb: string;
    min_rows: string;
    sub_url_query: string;
    page_size: number;
    device_label: string | null;
  }>(
    `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label
     FROM webhook_default_views WHERE user_id = $1`,
    [fixtures.userId],
  );
  expect(dbRow).toHaveLength(1);
  expect(dbRow[0]).toMatchObject({
    sub_sort: C_VALUES.subSort,
    min_mb: C_VALUES.minMb,
    min_rows: C_VALUES.minRows,
    sub_url_query: C_VALUES.subUrlQuery,
    page_size: C_VALUES.pageSize,
    device_label: DEVICE_LABEL_C,
  });

  await ctxA.close();
  await ctxB.close();
  await ctxC.close();
});

// Task #1019 — verify the collision dialog re-opens if the "Keep mine"
// retry PUT *itself* races another concurrent write. After Tab B
// resolves the first 409 with "Keep mine" the resolver re-issues the
// PUT carrying the watermark from that 409 response. We gate this
// retry mid-flight, sneak Tab C's commit in between (so the DB
// watermark advances again), then release the gate. The retry must
// then return 409 a second time, the dialog must re-open showing
// Tab C's values as "theirs" (not Tab A's stale values from the first
// dialog), and a second "Keep mine" must finally land Tab B's bundle.
// Without the re-open the resolver would silently swallow the second
// 409 and the chip would get stuck on a never-committed bundle.
test("Keep-mine retry that itself collides re-opens the dialog with the newest writer's values, and a second Keep-mine resolves it", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const { ctx: ctxA, page: tabA } = await spawnTab(browser, page, context, UA_TAB_A);
  const { ctx: ctxB, page: tabB } = await spawnTab(browser, page, context, UA_TAB_B);
  const { ctx: ctxC, page: tabC } = await spawnTab(browser, page, context, UA_TAB_C);

  // ── Tab A wins the initial race ─────────────────────────────────────
  await applyBundleToToolbar(tabA, A_VALUES);
  const aStatus = await clickUpdateDefault(tabA);
  expect(aStatus).toBe(200);

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 5_000 },
    )
    .toBe(DEVICE_LABEL_A);

  // ── Tab B saves with seed watermark → first 409 ─────────────────────
  await applyBundleToToolbar(tabB, B_VALUES);
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);

  const conflictDialogB = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogB).toBeVisible({ timeout: 10_000 });

  // Sanity: first dialog shows Tab A's values as "theirs" (the
  // server's authoritative row at the moment of the first conflict).
  await expect(tabB.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText(A_VALUES.subUrlQuery);
  await expect(tabB.getByTestId("default-view-conflict-theirs-pageSize"))
    .toHaveText(String(A_VALUES.pageSize));

  // ── Gate Tab B's *next* PUT (the Keep-mine retry) ───────────────────
  // Once the retry enters the route handler it's held by `retryGate`.
  // Subsequent PUTs (the second Keep-mine after the dialog re-opens)
  // bypass the gate via the `retryHeld` latch so they aren't blocked
  // by the same handler.
  let releaseRetry: (() => void) | null = null;
  const retryGate = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  let retryHeld = false;

  await tabB.route(
    (url) =>
      url.pathname.includes("/public-api/webhooks/default-view")
      && !url.pathname.includes("/history"),
    async (route) => {
      if (route.request().method() === "PUT" && !retryHeld) {
        retryHeld = true;
        await retryGate;
        await route.continue();
      } else {
        await route.continue();
      }
    },
  );

  // Click Keep mine — resolver synchronously closes the dialog and
  // fires the retry PUT (which is now held by the gate above).
  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogB).toBeHidden({ timeout: 5_000 });

  // ── While Tab B's retry is gated, Tab C writes ──────────────────────
  // Tab C still holds the seed watermark (it spawned before Tab A's
  // commit) so its first PUT 409s against A's row. We resolve C with
  // "Keep mine" — its own retry uses A's watermark from that 409 and
  // commits cleanly (Tab B's gate is per-page, so it doesn't affect
  // Tab C). After this dance the DB row is C's bundle / DEVICE_LABEL_C.
  await applyBundleToToolbar(tabC, C_VALUES);
  const cStatus = await clickUpdateDefault(tabC);
  expect(cStatus).toBe(409);

  const conflictDialogC = tabC.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogC).toBeVisible({ timeout: 10_000 });
  await tabC.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogC).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 10_000 },
    )
    .toBe(DEVICE_LABEL_C);

  // ── Release Tab B's retry — it now races C's already-committed row,
  // so the conditional UPDATE (expectedUpdatedAt = A's watermark) no
  // longer matches and the server replies 409 a second time.
  releaseRetry!();

  // The dialog must re-open from the *second* 409 and the diff must
  // now compare Tab B's pending bundle against TAB C's row — proving
  // the resolver re-read `current` from the live retry response
  // instead of caching the original 409's `current` (Tab A's row) or
  // silently swallowing the second collision.
  await expect(conflictDialogB).toBeVisible({ timeout: 10_000 });

  await expect(tabB.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText(C_VALUES.subUrlQuery, { timeout: 5_000 });
  await expect(tabB.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText(C_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-theirs-minRows"))
    .toHaveText(C_VALUES.minRows);
  await expect(tabB.getByTestId("default-view-conflict-theirs-pageSize"))
    .toHaveText(String(C_VALUES.pageSize));
  // C_VALUES.subSort = "bytes_desc" → readable label below.
  await expect(tabB.getByTestId("default-view-conflict-theirs-sort"))
    .toHaveText("Storage size, largest first");

  // The "mine" side must still reflect Tab B's bundle (the resolver
  // keeps `pending` across the retry so the admin's edit isn't lost).
  await expect(tabB.getByTestId("default-view-conflict-mine-subUrlQuery"))
    .toHaveText(B_VALUES.subUrlQuery);
  await expect(tabB.getByTestId("default-view-conflict-mine-pageSize"))
    .toHaveText(String(B_VALUES.pageSize));

  // ── Second Keep-mine: the new retry uses C's watermark and lands.
  // The retry is no longer gated (retryHeld latch lets it through).
  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogB).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 10_000 },
    )
    .toBe(DEVICE_LABEL_B);

  await expect(tabB.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_B}$`),
    { timeout: 10_000 },
  );

  // ── Final DB assertion: Tab B's bundle is the durable winner ────────
  const dbRow = await q<{
    sub_sort: string | null;
    min_mb: string;
    min_rows: string;
    sub_url_query: string;
    page_size: number;
    device_label: string | null;
  }>(
    `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label
     FROM webhook_default_views WHERE user_id = $1`,
    [fixtures.userId],
  );
  expect(dbRow).toHaveLength(1);
  expect(dbRow[0]).toMatchObject({
    sub_sort: B_VALUES.subSort,
    min_mb: B_VALUES.minMb,
    min_rows: B_VALUES.minRows,
    sub_url_query: B_VALUES.subUrlQuery,
    page_size: B_VALUES.pageSize,
    device_label: DEVICE_LABEL_B,
  });

  await ctxA.close();
  await ctxB.close();
  await ctxC.close();
});

// Task #1067 — the same retry-collision guarantee Task #1019 proved for
// "Keep mine" must also hold for "Save merged". The merge resolver
// (`resolveStaleDefaultViewMerge`) re-issues the PUT through the exact
// same `setDefaultViewMut` plumbing with the conflict-response
// watermark, so it has the identical failure mode: if the merged retry
// itself 409s against another concurrent write, the dialog must re-open
// for re-resolution — this time showing the *merged bundle* (not the
// original pending edit) as "mine" and the latest writer's row as
// "theirs". We gate Tab B's first Save-merged retry mid-flight, sneak
// Tab C's commit in between, then release the gate. The retry then 409s
// a second time and the re-opened dialog must:
//   • show C's values as "theirs" (the fresh server row), and
//   • show the FIRST merge's output as "mine" — i.e. fields B kept from
//     its own edit AND the fields B pulled from Tab A's row in round
//     one (minMb=5, minRows=3), proving the resolver carried the merged
//     bundle forward as the new pending rather than reverting to B's
//     untouched original (minMb=9, minRows=7).
// A second Save-merged (with a different per-field mix) then finalises
// the write, and the DB row must reflect that second resolution — a
// blend whose values trace back to all three tabs (B's sort, A's
// min-storage/min-rows via round one, C's URL/page-size via round two).
test("Save-merged retry that itself collides re-opens the dialog with the merged bundle as mine and the newest writer's values as theirs, and a second Save-merged resolves it", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  // Free the HTTP/1.1 connection pool: with four pages (main + three
  // tabs) each holding the subscriptions / audit-filter / saved-views
  // EventSource streams open, the 6-connection budget saturates and the
  // one-shot subscriptions-list fetch can hang at "Loading…", which keeps
  // the pagination toolbar (page-size select) from ever rendering. The
  // real-time streams are irrelevant to this conflict-resolution flow
  // (every assertion reads the DB directly or off the 409 response), so
  // abort them on every page to keep the list fetch unblocked.
  await page.route(
    (url) => url.pathname.endsWith("/stream"),
    (route) => route.abort(),
  );
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const { ctx: ctxA, page: tabA } = await spawnTab(browser, page, context, UA_TAB_A, true);
  const { ctx: ctxB, page: tabB } = await spawnTab(browser, page, context, UA_TAB_B, true);
  const { ctx: ctxC, page: tabC } = await spawnTab(browser, page, context, UA_TAB_C, true);

  // ── Tab A wins the initial race ─────────────────────────────────────
  await applyBundleToToolbar(tabA, A_VALUES);
  const aStatus = await clickUpdateDefault(tabA);
  expect(aStatus).toBe(200);

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 5_000 },
    )
    .toBe(DEVICE_LABEL_A);

  // ── Tab B saves with seed watermark → first 409 ─────────────────────
  await applyBundleToToolbar(tabB, B_VALUES);
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);

  const conflictDialogB = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogB).toBeVisible({ timeout: 10_000 });

  // Sanity: first dialog diffs Tab B's pending edit against Tab A's row
  // (the server's authoritative row at the moment of the first 409).
  await expect(tabB.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText(A_VALUES.subUrlQuery);
  await expect(tabB.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText(A_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-theirs-minRows"))
    .toHaveText(A_VALUES.minRows);
  await expect(tabB.getByTestId("default-view-conflict-mine-minMb"))
    .toHaveText(B_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-mine-minRows"))
    .toHaveText(B_VALUES.minRows);

  // ── First Save merged: pull minMb + minRows from Tab A (theirs),
  // keep the other three from Tab B (mine). The merge resolver
  // pre-seeds every choice to "mine", so flip exactly those two. The
  // live tally must confirm the 3-mine / 2-theirs split before commit.
  await tabB.getByTestId("default-view-conflict-theirs-minMb").click();
  await tabB.getByTestId("default-view-conflict-theirs-minRows").click();
  await expect(tabB.getByTestId("default-view-conflict-merge-summary"))
    .toHaveAttribute("data-mine-count", "3");
  await expect(tabB.getByTestId("default-view-conflict-merge-summary"))
    .toHaveAttribute("data-theirs-count", "2");

  // The merged bundle B is about to PUT (and which must resurface as
  // "mine" if the retry collides):
  //   sort=bytes_asc (B), minMb=5 (A), minRows=3 (A),
  //   subUrlQuery=tab-b (B), pageSize=100 (B).
  const MERGED1 = {
    subSort: B_VALUES.subSort,
    minMb: A_VALUES.minMb,
    minRows: A_VALUES.minRows,
    subUrlQuery: B_VALUES.subUrlQuery,
    pageSize: B_VALUES.pageSize,
  };

  // ── Gate Tab B's *next* PUT (the Save-merged retry) ─────────────────
  // Once the retry enters the route handler it's held by `retryGate`.
  // The second Save-merged (after the dialog re-opens) bypasses the
  // gate via the `retryHeld` latch so it isn't blocked by the same
  // handler.
  let releaseRetry: (() => void) | null = null;
  const retryGate = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  let retryHeld = false;

  await tabB.route(
    (url) =>
      url.pathname.includes("/public-api/webhooks/default-view")
      && !url.pathname.includes("/history"),
    async (route) => {
      if (route.request().method() === "PUT" && !retryHeld) {
        retryHeld = true;
        await retryGate;
        await route.continue();
      } else {
        await route.continue();
      }
    },
  );

  // Click Save merged — resolver synchronously closes the dialog and
  // fires the merged retry PUT (now held by the gate above).
  await tabB.getByTestId("button-default-view-conflict-save-merged").click();
  await expect(conflictDialogB).toBeHidden({ timeout: 5_000 });

  // ── While Tab B's retry is gated, Tab C writes ──────────────────────
  // Tab C still holds the seed watermark (spawned before Tab A's
  // commit) so its first PUT 409s against A's row. We resolve C with
  // "Keep mine" — its retry uses A's watermark from that 409 and
  // commits cleanly (Tab B's gate is per-page, so it doesn't affect
  // Tab C). After this the DB row is C's bundle / DEVICE_LABEL_C.
  await applyBundleToToolbar(tabC, C_VALUES);
  const cStatus = await clickUpdateDefault(tabC);
  expect(cStatus).toBe(409);

  const conflictDialogC = tabC.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogC).toBeVisible({ timeout: 10_000 });
  await tabC.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogC).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 10_000 },
    )
    .toBe(DEVICE_LABEL_C);

  // ── Release Tab B's merged retry — it now races C's already-committed
  // row, so the conditional UPDATE (expectedUpdatedAt = A's watermark)
  // no longer matches and the server replies 409 a second time.
  releaseRetry!();

  // The dialog must re-open from the *second* 409.
  await expect(conflictDialogB).toBeVisible({ timeout: 10_000 });

  // "theirs" must now be Tab C's row (the latest writer) — proving the
  // resolver re-read `current` from the live retry response instead of
  // caching the original 409's `current` (Tab A's row).
  await expect(tabB.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText(C_VALUES.subUrlQuery, { timeout: 5_000 });
  await expect(tabB.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText(C_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-theirs-minRows"))
    .toHaveText(C_VALUES.minRows);
  await expect(tabB.getByTestId("default-view-conflict-theirs-pageSize"))
    .toHaveText(String(C_VALUES.pageSize));
  // C_VALUES.subSort = "bytes_desc" → readable label.
  await expect(tabB.getByTestId("default-view-conflict-theirs-sort"))
    .toHaveText("Storage size, largest first");

  // "mine" must be the FIRST merge's output, NOT Tab B's untouched
  // original. minMb/minRows came from Tab A in round one, so they must
  // read 5/3 here — if the resolver had reverted to the original
  // pending they would read B's 9/7. This is the headline assertion
  // for this task: the merged bundle is what gets surfaced for
  // re-resolution.
  await expect(tabB.getByTestId("default-view-conflict-mine-minMb"))
    .toHaveText(MERGED1.minMb);
  await expect(tabB.getByTestId("default-view-conflict-mine-minRows"))
    .toHaveText(MERGED1.minRows);
  await expect(tabB.getByTestId("default-view-conflict-mine-subUrlQuery"))
    .toHaveText(MERGED1.subUrlQuery);
  await expect(tabB.getByTestId("default-view-conflict-mine-pageSize"))
    .toHaveText(String(MERGED1.pageSize));
  // MERGED1.subSort = B_VALUES.subSort = "bytes_asc" → readable label.
  await expect(tabB.getByTestId("default-view-conflict-mine-sort"))
    .toHaveText("Storage size, smallest first");

  // ── Second Save merged: a different per-field mix. Keep sort/minMb/
  // minRows from the merged bundle (mine), pull subUrlQuery + pageSize
  // from Tab C (theirs). The choices reset to all-mine when the dialog
  // re-opened, so flip exactly those two.
  await tabB.getByTestId("default-view-conflict-theirs-subUrlQuery").click();
  await tabB.getByTestId("default-view-conflict-theirs-pageSize").click();
  await expect(tabB.getByTestId("default-view-conflict-merge-summary"))
    .toHaveAttribute("data-mine-count", "3");
  await expect(tabB.getByTestId("default-view-conflict-merge-summary"))
    .toHaveAttribute("data-theirs-count", "2");

  // Wait for the PUT triggered by the second Save merged (no longer
  // gated — the `retryHeld` latch lets it through) so the assertions
  // don't race the in-flight upsert.
  const mergePutResp = tabB.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await tabB.getByTestId("button-default-view-conflict-save-merged").click();
  expect((await mergePutResp).status()).toBe(200);
  await expect(conflictDialogB).toBeHidden({ timeout: 5_000 });

  // ── DB must reflect the SECOND resolution ───────────────────────────
  // A blend tracing back to all three tabs:
  //   sort        = bytes_asc (B, kept through both merges)
  //   min_mb      = 5         (A, pulled in round one, kept in round two)
  //   min_rows    = 3         (A, pulled in round one, kept in round two)
  //   sub_url     = tab-c     (C, pulled in round two)
  //   page_size   = 50        (C, pulled in round two)
  //   device_label= Safari/Mac (B wrote the row — parseDeviceLabel
  //                 re-stamps the writer column on every upsert; the
  //                 resolver must NOT carry C's deviceLabel forward).
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null;
          min_mb: string;
          min_rows: string;
          sub_url_query: string;
          page_size: number;
          device_label: string | null;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      sub_sort: B_VALUES.subSort,          // mine (carried through both merges)
      min_mb: A_VALUES.minMb,              // theirs round 1 → mine round 2
      min_rows: A_VALUES.minRows,          // theirs round 1 → mine round 2
      sub_url_query: C_VALUES.subUrlQuery, // theirs round 2
      page_size: C_VALUES.pageSize,        // theirs round 2
      device_label: DEVICE_LABEL_B,
    });

  // The chip on B must show B's deviceLabel — the latest writer — not
  // C's (the resolver's stale `current.deviceLabel`).
  await expect(tabB.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_B}$`),
    { timeout: 10_000 },
  );

  await ctxA.close();
  await ctxB.close();
  await ctxC.close();
});

test("network latency on Tab A flips winner: delayed PUT loses to Tab B, third tab cascades correctly", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const { ctx: ctxA, page: tabA } = await spawnTab(browser, page, context, UA_TAB_A);
  const { ctx: ctxB, page: tabB } = await spawnTab(browser, page, context, UA_TAB_B);
  const { ctx: ctxC, page: tabC } = await spawnTab(browser, page, context, UA_TAB_C);

  // Apply bundles on A and B before firing any PUTs so both hold the
  // same seed watermark when the race starts.
  await applyBundleToToolbar(tabA, A_VALUES);
  await applyBundleToToolbar(tabB, B_VALUES);

  // ── Gate Tab A's PUT so Tab B's lands first ─────────────────────────
  let releasePut: (() => void) | null = null;
  const putGate = new Promise<void>((resolve) => {
    releasePut = resolve;
  });

  await tabA.route(
    (url) =>
      url.pathname.includes("/public-api/webhooks/default-view")
      && !url.pathname.includes("/history"),
    async (route) => {
      if (route.request().method() === "PUT") {
        await putGate;
        await route.continue();
      } else {
        await route.continue();
      }
    },
  );

  const aPutPromise = clickUpdateDefault(tabA);

  // Brief pause so Tab A's request is in flight (held by the gate).
  await tabA.waitForTimeout(300);

  // Tab B fires while A is still held — B's PUT arrives first.
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(200);

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 5_000 },
    )
    .toBe(DEVICE_LABEL_B);

  // ── Release Tab A's PUT — it now races against B's already-committed
  // write and must get a 409 because the seed watermark no longer
  // matches.
  releasePut!();

  const aStatus = await aPutPromise;
  expect(aStatus).toBe(409);

  await tabA.unroute(
    (url) =>
      url.pathname.includes("/public-api/webhooks/default-view")
      && !url.pathname.includes("/history"),
  );

  const conflictDialogA = tabA.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogA).toBeVisible({ timeout: 10_000 });

  // Tab A resolves with "Keep mine" — overwrites B's winning row.
  await tabA.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogA).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 10_000 },
    )
    .toBe(DEVICE_LABEL_A);

  await expect(tabA.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_A}$`),
    { timeout: 10_000 },
  );

  // ── Tab C: stale watermark → 409 → "Use theirs" ────────────────────
  // Exercises the "Use theirs" resolver on the third tab to prove it
  // adopts the latest writer's deviceLabel without issuing a new PUT.
  await applyBundleToToolbar(tabC, C_VALUES);
  const cStatus = await clickUpdateDefault(tabC);
  expect(cStatus).toBe(409);

  const conflictDialogC = tabC.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogC).toBeVisible({ timeout: 10_000 });

  await tabC.getByTestId("button-default-view-conflict-use-theirs").click();
  await expect(conflictDialogC).toBeHidden({ timeout: 5_000 });

  // "Use theirs" syncs the toolbar to the server's row (A's values),
  // so `data-active` flips to "1" proving every field matched.
  await expect(tabC.getByTestId("chip-default-view"))
    .toHaveAttribute("data-active", "1", { timeout: 10_000 });

  // The chip must show Tab A's deviceLabel — the latest writer — not
  // the seed's "Chrome on Linux" or Tab B's label. "Use theirs" reads
  // current.deviceLabel from the 409 payload, which is Tab A's write.
  await expect(tabC.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_A}$`),
    { timeout: 10_000 },
  );

  // DB must still be A's values (Use theirs doesn't write).
  const dbRow = await q<{
    sub_sort: string | null;
    min_mb: string;
    min_rows: string;
    sub_url_query: string;
    page_size: number;
    device_label: string | null;
  }>(
    `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label
     FROM webhook_default_views WHERE user_id = $1`,
    [fixtures.userId],
  );
  expect(dbRow).toHaveLength(1);
  expect(dbRow[0]).toMatchObject({
    sub_sort: A_VALUES.subSort,
    min_mb: A_VALUES.minMb,
    min_rows: A_VALUES.minRows,
    sub_url_query: A_VALUES.subUrlQuery,
    page_size: A_VALUES.pageSize,
    device_label: DEVICE_LABEL_A,
  });

  await ctxA.close();
  await ctxB.close();
  await ctxC.close();
});

// Task #1018 — 4-tab stress: A wins, B and C resolve via "Keep mine"
// in sequence (each bumping the watermark), then D — which has been
// holding the original seed watermark the entire time and therefore
// sees a triply-stale 409 — resolves via "Save merged" with mixed
// per-field choices. The covered edge case is: the merge resolver
// must read its retry watermark from D's most recent 409 response
// (which by then carries C's row, not B's, not A's, not the seed),
// AND the per-field choices must be honoured even after the row has
// been overwritten three times since the dialog was opened. A bug
// where the resolver caches the seed watermark would surface as
// another 409 from D's retry; a bug where the merge picks one side
// wholesale would surface as a DB row that doesn't match the
// asserted mix; a bug where the chip's deviceLabel sticks to the
// resolver's stale `current.deviceLabel` (instead of the just-
// stamped writer label) would surface in the data-set-suffix
// assertion below.
test("4 concurrent tabs: A wins, B+C cascade via Keep mine, D resolves via Save merged with mixed per-field choices", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const { ctx: ctxA, page: tabA } = await spawnTab(browser, page, context, UA_TAB_A);
  const { ctx: ctxB, page: tabB } = await spawnTab(browser, page, context, UA_TAB_B);
  const { ctx: ctxC, page: tabC } = await spawnTab(browser, page, context, UA_TAB_C);
  const { ctx: ctxD, page: tabD } = await spawnTab(browser, page, context, UA_TAB_D);

  // Apply each tab's bundle BEFORE any tab fires its PUT so all four
  // hold the same seed watermark when the race kicks off. D's bundle
  // is captured here too so its eventual 409 carries D_VALUES as the
  // pending edit rather than whatever the toolbar happened to be
  // showing when the resolver opens.
  await applyBundleToToolbar(tabA, A_VALUES);
  await applyBundleToToolbar(tabB, B_VALUES);
  await applyBundleToToolbar(tabC, C_VALUES);
  await applyBundleToToolbar(tabD, D_VALUES);

  // ── Tab A wins the race ─────────────────────────────────────────────
  const aStatus = await clickUpdateDefault(tabA);
  expect(aStatus).toBe(200);

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 5_000 },
    )
    .toBe(DEVICE_LABEL_A);

  // ── Tab B: stale watermark → 409 → "Keep mine" ─────────────────────
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);
  const conflictDialogB = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogB).toBeVisible({ timeout: 10_000 });
  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogB).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 10_000 },
    )
    .toBe(DEVICE_LABEL_B);

  // ── Tab C: doubly-stale watermark → 409 → "Keep mine" ──────────────
  const cStatus = await clickUpdateDefault(tabC);
  expect(cStatus).toBe(409);
  const conflictDialogC = tabC.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogC).toBeVisible({ timeout: 10_000 });
  await tabC.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialogC).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 10_000 },
    )
    .toBe(DEVICE_LABEL_C);

  // ── Tab D: triply-stale watermark → 409 → "Save merged" ────────────
  // D's PUT goes out only now, AFTER A/B/C have already each
  // overwritten the row. D's watermark is still the original seed
  // (D opened before the race), so the server must reject with 409
  // and hand back C's row (the latest writer) as `current`. The
  // merge resolver pre-seeds every choice to "mine", so we explicitly
  // flip two fields to "theirs" — proving the dialog's per-field
  // toggles are honoured by the commit and that the retry uses C's
  // freshly-observed watermark (NOT the seed, NOT A's, NOT B's).
  const dStatus = await clickUpdateDefault(tabD);
  expect(dStatus).toBe(409);

  const conflictDialogD = tabD.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogD).toBeVisible({ timeout: 10_000 });

  // Sanity-check the dialog is diffing D's pending edit against C's
  // server row (not against A/B/seed) before we touch any toggles —
  // a regression where the resolver caches an older `current` would
  // mis-render these "theirs" cells, so catching it here keeps the
  // failure pinned to the resolver rather than the post-merge DB row.
  await expect(
    tabD.getByTestId("default-view-conflict-row-sort"),
  ).toHaveAttribute("data-differs", "true");
  await expect(
    tabD.getByTestId("default-view-conflict-theirs-sort"),
  ).toHaveText(/largest first/);
  await expect(
    tabD.getByTestId("default-view-conflict-theirs-minMb"),
  ).toHaveText(C_VALUES.minMb);
  await expect(
    tabD.getByTestId("default-view-conflict-theirs-minRows"),
  ).toHaveText(C_VALUES.minRows);
  await expect(
    tabD.getByTestId("default-view-conflict-theirs-subUrlQuery"),
  ).toHaveText(C_VALUES.subUrlQuery);

  // Pick "theirs" for sort + minRows; leave the other three on
  // "mine". The dialog's live merge-summary tally must reflect the
  // mix before we hit Save merged so a future regression in the
  // toggle wiring fails this assertion instead of silently writing
  // an all-of-one-side row.
  await tabD.getByTestId("default-view-conflict-theirs-sort").click();
  await tabD.getByTestId("default-view-conflict-theirs-minRows").click();
  await expect(
    tabD.getByTestId("default-view-conflict-merge-summary"),
  ).toHaveAttribute("data-mine-count", "3");
  await expect(
    tabD.getByTestId("default-view-conflict-merge-summary"),
  ).toHaveAttribute("data-theirs-count", "2");

  // Wait for the PUT triggered by "Save merged" — without this the
  // assertions race the in-flight upsert and would flake on slower
  // runs even though the resolver is correct.
  const mergePutResp = tabD.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await tabD.getByTestId("button-default-view-conflict-save-merged").click();
  expect((await mergePutResp).status()).toBe(200);
  await expect(conflictDialogD).toBeHidden({ timeout: 5_000 });

  // ── DB must reflect the per-field mix, not all-of-mine/theirs ──────
  // sub_sort + min_rows came from C (theirs); the other three came
  // from D (mine). device_label must be D's because the merge issued
  // a PUT and parseDeviceLabel re-stamps the writer column on every
  // successful upsert — the resolver MUST NOT carry C's deviceLabel
  // forward by mistake.
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null;
          min_mb: string;
          min_rows: string;
          sub_url_query: string;
          page_size: number;
          device_label: string | null;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      sub_sort: C_VALUES.subSort,          // theirs
      min_mb: D_VALUES.minMb,              // mine
      min_rows: C_VALUES.minRows,          // theirs
      sub_url_query: D_VALUES.subUrlQuery, // mine
      page_size: D_VALUES.pageSize,        // mine
      device_label: DEVICE_LABEL_D,
    });

  // The chip on D must show D's deviceLabel — the latest writer —
  // not C's (the resolver's stale `current.deviceLabel`) and not the
  // seed's "Chrome on Linux". This is the headline assertion: a
  // resolver that forgot to refresh the meta after Save merged would
  // leave the chip suffixed with C's label even though D wrote the
  // row, which is exactly the "stale chip state" this task is about.
  await expect(tabD.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_D}$`),
    { timeout: 10_000 },
  );

  // The other three tabs (A, B, C) all hold stale watermarks now.
  // None of them is showing the conflict dialog — they each closed
  // theirs after their own resolution (A never opened one) — so a
  // regression where another tab's resolver lingers in stale state
  // would fail one of these isHidden checks.
  await expect(tabA.getByTestId("dialog-default-view-conflict")).toBeHidden();
  await expect(tabB.getByTestId("dialog-default-view-conflict")).toBeHidden();
  await expect(tabC.getByTestId("dialog-default-view-conflict")).toBeHidden();

  await ctxA.close();
  await ctxB.close();
  await ctxC.close();
  await ctxD.close();
});

// Task #1068 — 4-tab stress where EVERY losing tab (B, C, D) resolves
// its 409 via "Save merged" (not just the last one). The previous
// Task #1018 spec only exercised one merge at the tail; this variant
// chains three merges in sequence, so each subsequent tab's
// 409.current is the *previous tab's merged row*, not a raw bundle.
//
// The composition is the whole point. Each tab keeps most of its own
// (mine) values but pulls a couple of fields from "theirs" — and
// because "theirs" is the prior merged row, an inherited value can
// ride through multiple merges. Concretely min_mb travels
// A → B → C → D: tab A seeds "5", B takes A's "5" (theirs), C takes
// B's carried "5" (theirs), D takes C's carried "5" (theirs). The
// final row's min_mb being "5" — A's original — proves all three
// Save-merged commits composed against the live 409.current rather
// than caching the seed/A/B watermarks.
//
// This catches a class of bug the single-merge spec can't: a resolver
// that writes the *toolbar's* stale pending value instead of the
// dialog's chosen "theirs" value would, on every merge, overwrite the
// inherited field with the local bundle. That regression only
// surfaces when "theirs" is selected on a field whose chosen value
// differs from the tab's own pending value — which is exactly the
// min_mb / sort columns asserted below.
//
// Final expected row (merged_D against merged_C):
//   merged_B = { bytes_desc(A,theirs), 5(A,theirs), 7(B), tab-b(B), 100(B) }
//   merged_C = { bytes_desc(=),        5(B→theirs), 1(C), tab-c(C), 100(B→theirs) }
//   merged_D = { bytes_desc(C,theirs), 5(C,theirs), 8(D), tab-d(D), 25(D) }
test("4 concurrent tabs: A wins, B+C+D ALL resolve via Save merged, and the per-field choices compose down the chain", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const { ctx: ctxA, page: tabA } = await spawnTab(browser, page, context, UA_TAB_A);
  const { ctx: ctxB, page: tabB } = await spawnTab(browser, page, context, UA_TAB_B);
  const { ctx: ctxC, page: tabC } = await spawnTab(browser, page, context, UA_TAB_C);
  const { ctx: ctxD, page: tabD } = await spawnTab(browser, page, context, UA_TAB_D);

  // Every tab applies its bundle while still holding the seed
  // watermark, so all four collide off the same baseline.
  await applyBundleToToolbar(tabA, A_VALUES);
  await applyBundleToToolbar(tabB, B_VALUES);
  await applyBundleToToolbar(tabC, C_VALUES);
  await applyBundleToToolbar(tabD, D_VALUES);

  // Small helper: pick "theirs" on the given field keys in a default-
  // view conflict dialog, then fire Save merged and assert the retry
  // PUT lands 200. Leaves untouched keys on their default ("mine").
  async function saveMergedPickingTheirs(
    tab: Page,
    theirsKeys: string[],
  ): Promise<void> {
    for (const key of theirsKeys) {
      await tab.getByTestId(`default-view-conflict-theirs-${key}`).click();
    }
    const mergePutResp = tab.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/default-view")
        && !r.url().includes("/history")
        && r.request().method() === "PUT",
      { timeout: 10_000 },
    );
    await tab.getByTestId("button-default-view-conflict-save-merged").click();
    expect((await mergePutResp).status()).toBe(200);
  }

  // ── Tab A wins the race ─────────────────────────────────────────────
  const aStatus = await clickUpdateDefault(tabA);
  expect(aStatus).toBe(200);
  await expect
    .poll(
      async () => {
        const r = await q<{ device_label: string | null }>(
          `SELECT device_label FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.device_label;
      },
      { timeout: 5_000 },
    )
    .toBe(DEVICE_LABEL_A);

  // ── Tab B: seed watermark → 409 against A → Save merged ────────────
  // B diffs against A on all five fields. B takes A's sort + minMb
  // (theirs) and keeps its own minRows/subUrlQuery/pageSize (mine).
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);
  const conflictDialogB = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogB).toBeVisible({ timeout: 10_000 });

  // Sanity: B's "theirs" column is A's row (not the seed).
  await expect(tabB.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText(A_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-theirs-sort"))
    .toHaveText("Storage size, largest first"); // A = bytes_desc

  await saveMergedPickingTheirs(tabB, ["sort", "minMb"]);
  await expect(conflictDialogB).toBeHidden({ timeout: 5_000 });

  // merged_B = { bytes_desc, "5", "7", tab-b, 100 }, device B.
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null; min_mb: string; min_rows: string;
          sub_url_query: string; page_size: number; device_label: string | null;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      sub_sort: A_VALUES.subSort,        // theirs (A)
      min_mb: A_VALUES.minMb,            // theirs (A) — now "5" on the row
      min_rows: B_VALUES.minRows,        // mine
      sub_url_query: B_VALUES.subUrlQuery, // mine
      page_size: B_VALUES.pageSize,      // mine
      device_label: DEVICE_LABEL_B,
    });

  // ── Tab C: seed watermark → 409 against merged_B → Save merged ─────
  // C's "theirs" column is now merged_B (carrying A's "5" in minMb and
  // B's 100 in pageSize). C takes minMb + pageSize from theirs, keeps
  // its own minRows/subUrlQuery (mine). sort is identical on both
  // sides here (C and merged_B are both bytes_desc) so it stays put.
  const cStatus = await clickUpdateDefault(tabC);
  expect(cStatus).toBe(409);
  const conflictDialogC = tabC.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogC).toBeVisible({ timeout: 10_000 });

  // Sanity: C is diffing against B's MERGED row — its theirs-minMb is
  // A's carried "5" (not B's raw "9"), proving the chain composed.
  await expect(tabC.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText(A_VALUES.minMb); // "5", carried A → B
  await expect(tabC.getByTestId("default-view-conflict-theirs-pageSize"))
    .toHaveText(String(B_VALUES.pageSize)); // 100, B's own
  await expect(tabC.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText(B_VALUES.subUrlQuery); // tab-b
  // sort matches on both sides → row marked non-differing.
  await expect(tabC.getByTestId("default-view-conflict-row-sort"))
    .toHaveAttribute("data-differs", "false");

  await saveMergedPickingTheirs(tabC, ["minMb", "pageSize"]);
  await expect(conflictDialogC).toBeHidden({ timeout: 5_000 });

  // merged_C = { bytes_desc, "5", "1", tab-c, 100 }, device C.
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null; min_mb: string; min_rows: string;
          sub_url_query: string; page_size: number; device_label: string | null;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      sub_sort: C_VALUES.subSort,        // bytes_desc (same on both sides)
      min_mb: A_VALUES.minMb,            // theirs — "5" carried A → B → C
      min_rows: C_VALUES.minRows,        // mine
      sub_url_query: C_VALUES.subUrlQuery, // mine
      page_size: B_VALUES.pageSize,      // theirs — 100 carried B → C
      device_label: DEVICE_LABEL_C,
    });

  // ── Tab D: seed watermark → 409 against merged_C → Save merged ─────
  // D diffs against merged_C on all five fields. D takes sort + minMb
  // from theirs (both trace back to A), keeps its own
  // minRows/subUrlQuery/pageSize (mine).
  const dStatus = await clickUpdateDefault(tabD);
  expect(dStatus).toBe(409);
  const conflictDialogD = tabD.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialogD).toBeVisible({ timeout: 10_000 });

  // Sanity: D is diffing against C's MERGED row. theirs-minMb is the
  // thrice-carried "5"; theirs-pageSize is the twice-carried 100.
  await expect(tabD.getByTestId("default-view-conflict-row-sort"))
    .toHaveAttribute("data-differs", "true");
  await expect(tabD.getByTestId("default-view-conflict-theirs-sort"))
    .toHaveText("Storage size, largest first"); // merged_C = bytes_desc
  await expect(tabD.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText(A_VALUES.minMb); // "5", carried A → B → C
  await expect(tabD.getByTestId("default-view-conflict-theirs-pageSize"))
    .toHaveText(String(B_VALUES.pageSize)); // 100, carried B → C
  await expect(tabD.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText(C_VALUES.subUrlQuery); // tab-c

  // D picks theirs for sort + minMb (3 mine / 2 theirs). Verify the
  // live tally before committing so a toggle-wiring regression fails
  // here rather than silently in the DB.
  await tabD.getByTestId("default-view-conflict-theirs-sort").click();
  await tabD.getByTestId("default-view-conflict-theirs-minMb").click();
  await expect(tabD.getByTestId("default-view-conflict-merge-summary"))
    .toHaveAttribute("data-mine-count", "3");
  await expect(tabD.getByTestId("default-view-conflict-merge-summary"))
    .toHaveAttribute("data-theirs-count", "2");

  const mergePutRespD = tabD.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await tabD.getByTestId("button-default-view-conflict-save-merged").click();
  expect((await mergePutRespD).status()).toBe(200);
  await expect(conflictDialogD).toBeHidden({ timeout: 5_000 });

  // ── Final DB row: merged_D against merged_C ────────────────────────
  // min_mb being "5" is the headline: it is A_VALUES.minMb, distinct
  // from B(9)/C(2)/D(12), so it can only be there because the value
  // chained through three independent Save-merged commits. A resolver
  // that wrote the toolbar's stale pending value would have stamped
  // D's "12" here instead.
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null; min_mb: string; min_rows: string;
          sub_url_query: string; page_size: number; device_label: string | null;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size, device_label
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      sub_sort: C_VALUES.subSort,          // theirs — bytes_desc (A → … → C)
      min_mb: A_VALUES.minMb,              // theirs — "5" (A → B → C → D)
      min_rows: D_VALUES.minRows,          // mine
      sub_url_query: D_VALUES.subUrlQuery, // mine
      page_size: D_VALUES.pageSize,        // mine
      device_label: DEVICE_LABEL_D,
    });

  // The chip on D must show D's deviceLabel — the latest writer — not
  // C's carried-forward label and not the seed's.
  await expect(tabD.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    new RegExp(`from ${DEVICE_LABEL_D}$`),
    { timeout: 10_000 },
  );

  // No tab should be left holding an open conflict dialog.
  await expect(tabA.getByTestId("dialog-default-view-conflict")).toBeHidden();
  await expect(tabB.getByTestId("dialog-default-view-conflict")).toBeHidden();
  await expect(tabC.getByTestId("dialog-default-view-conflict")).toBeHidden();

  await ctxA.close();
  await ctxB.close();
  await ctxC.close();
  await ctxD.close();
});
