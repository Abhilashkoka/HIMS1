import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// Task #382 — browser-level coverage for the per-admin Default-view
// collision dialog (Task #346). The integration suite at
// artifacts/api-server/src/__tests__/webhook-default-view.integration.test.ts
// already proves the 409 stale_default_view contract on the API side;
// this mirrors the saved-view collision spec (Task #345) at the
// browser layer so visual or behavioural regressions on the
// compare-and-pick dialog are caught automatically.
//
// Two browser contexts authenticated as the same admin both load
// /admin/webhooks with a pre-seeded `webhook_default_views` row. Each
// context reads the same `updated_at` watermark on hydrate. Then:
//   1. Tab A edits the toolbar and clicks "Update default" → server's
//      conditional UPDATE matches the watermark, succeeds, and bumps
//      the watermark.
//   2. Tab B (still holding the now-stale watermark) edits the
//      toolbar to a different bundle and clicks "Update default" →
//      server's conditional UPDATE matches 0 rows, the route emits
//      a 409 stale_default_view, and the page opens the
//      `dialog-default-view-conflict` modal with a per-row diff for
//      sort + thresholds + URL filter + page size.
// Three tests then exercise each of the three resolve buttons:
//   - Use theirs   → discards local, accepts the server's row
//   - Keep mine    → re-saves with the fresh server watermark
//   - Save merged  → commits a per-field merge using the dialog's
//                    mine/theirs toggles

const TAG = `whdvc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Seed values for the pre-existing default view row. Both tabs
// hydrate to these on first load. Picking inert defaults here so
// the only way the toolbar matches the seed is if neither tab has
// edited yet — the "Update default" button is gated on the toolbar
// differing from the saved default (`isDefaultActive`).
const SEED = {
  subSort: null as null | "bytes_desc" | "bytes_asc" | "rows_desc" | "rows_asc",
  minMb: "",
  minRows: "",
  subUrlQuery: "",
  pageSize: 25,
};

// What tab A saves first. Distinct on every field from both the
// seed and tab B's pending edit so each per-row diff assertion is
// unambiguous. URL needles intentionally avoid each other so neither
// tab's URL filter would hide the seeded subscription mid-test (the
// pagination block — and therefore the page-size <select> the test
// drives — only renders while subsFilteredTotal > 0).
const A_VALUES = {
  subSort: "bytes_desc" as const,  // 1 click on the storage sort header
  minMb: "5",
  minRows: "3",
  subUrlQuery: `${TAG}-tab-a`,
  pageSize: 50,
};
// What tab B (with stale watermark) tries to save second.
const B_VALUES = {
  subSort: "bytes_asc" as const,   // 2 clicks on the storage sort header
  minMb: "9",
  minRows: "7",
  subUrlQuery: `${TAG}-tab-b`,
  pageSize: 100,
};
// Per-field labels shown in the dialog — assertions below compare
// the rendered cell text against these so we know the dialog is
// rendering the actual values from each side, not just blank cells.
const SORT_LABEL = {
  bytes_desc: "Storage size, largest first",
  bytes_asc: "Storage size, smallest first",
} as const;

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

  // Bootstrap the webhook tables explicitly so the SQL seed below
  // can't race the API server's lazy bootstrap on the first request.
  // Mirrors the corresponding helper in the saved-views collision
  // and default-view-history specs.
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

  // One subscription so the table renders in a non-empty state. The
  // page-size <select> the test drives lives in the pagination block,
  // which only renders while `subsFilteredTotal > 0`. The URL embeds
  // BOTH tabs' url-needles so neither A_VALUES.subUrlQuery nor
  // B_VALUES.subUrlQuery hides the row when applied as a filter.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}-tab-a-${TAG}-tab-b/hook`,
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// (Re)seed the per-user default-view row to the documented baseline
// so each test in this serial block starts from the same hydration
// state regardless of what the previous test left behind. Stamps a
// fresh `updated_at` so the watermark both tabs hydrate is also
// fresh, ruling out an accidental cross-test cache-key collision.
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
  // Also clear any history rows the previous test's PUT may have
  // archived — keeps the per-test state hermetic.
  await q(
    `DELETE FROM webhook_default_view_history WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  ).catch(() => undefined);
}

// Mirror auth-related localStorage entries from `from` into a fresh
// page's init storage; explicitly skips anything under
// `hims.webhookSubs.*` so the two tabs can't smuggle a cached default
// view at each other via shared LS — both must hydrate from the
// server independently. That's what makes the watermark they both
// observe really come from the server SELECT and not a side-channel
// local copy. Same approach as the saved-views collision spec.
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

// Wait for the Default-view chip to hydrate from the server. The
// chip only renders once `defaultView !== null` AND the page-load
// useEffect has stamped `defaultViewMeta`, which is what populates
// `data-set-suffix`. The latter flips from "" to "Set ... from ..."
// once the hydrate-effect lands, so it's a reliable hydration probe.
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

// Click the storage-sort header until `data-sort` matches `target`.
// The header cycles bytes_desc → bytes_asc → rows_desc → rows_asc →
// none, so 4 clicks is always enough to reach any state from any
// starting point. Mirrors the helper in the default-view-history
// spec — kept local rather than shared because the spec families
// move independently.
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

// Apply a complete bundle of toolbar inputs. Used to drive each tab
// to its distinct pending edit before clicking "Update default".
//
// Order matters: the storage-sort header lives inside the
// subscriptions table, and the page-size <select> lives in the
// pagination block — both unmount when `subsFilteredTotal === 0`.
// The seeded subscription has 0 storage and 0 rows, so applying a
// `minMb > 0` or `minRows > 0` filter hides the only row, which
// would also hide both controls. We therefore drive the sort and
// page size FIRST while the table is still visible, then apply the
// hideable filters last.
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
  // URL filter never hides the row in this spec (the seeded sub URL
  // contains both tabs' needles), so it can sit between the
  // sort/page-size and the threshold filters that may hide the row.
  await page.getByTestId("input-filter-sub-url").fill(bundle.subUrlQuery);
  await page.getByTestId("input-filter-min-mb").fill(bundle.minMb);
  await page.getByTestId("input-filter-min-rows").fill(bundle.minRows);
}

// Click "Update default" and return the server's PUT response status.
// We register the response listener BEFORE the click so we can't miss
// the network response (the 409 path also fires invalidate/refetch
// flows that would otherwise be the last response we observe).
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

test("two tabs setting the Default view detect the collision and Use theirs syncs the toolbar", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  // Spin up a second browser context with the same auth cookies but
  // a fresh localStorage (sans webhookSubs.* keys) so neither tab
  // can side-channel the default-view snapshot to the other.
  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(tabB);

  // ── Tab A applies its bundle and saves first ────────────────────
  await applyBundleToToolbar(page, A_VALUES);
  const aStatus = await clickUpdateDefault(page);
  expect(aStatus).toBe(200);

  // Confirm A's bundle landed in the DB before B races, so the 409
  // assertion below isn't a flake risk if B's request beat A's
  // commit.
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null;
          min_mb: string;
          min_rows: string;
          sub_url_query: string;
          page_size: number;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 5_000 },
    )
    .toMatchObject({
      sub_sort: A_VALUES.subSort,
      min_mb: A_VALUES.minMb,
      min_rows: A_VALUES.minRows,
      sub_url_query: A_VALUES.subUrlQuery,
      page_size: A_VALUES.pageSize,
    });

  // ── Tab B applies a different bundle with the now-stale watermark
  await applyBundleToToolbar(tabB, B_VALUES);
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);

  // The collision modal surfaces in tab B with the diff component
  // visible. Title carries the documented copy from the dialog
  // header so admins recognise the situation immediately.
  const conflictDialog = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });
  await expect(
    conflictDialog.getByText("Default view was updated elsewhere"),
  ).toBeVisible({ timeout: 5_000 });

  // ── Per-row diff assertions for all five fields ─────────────────
  // Every field differs between B's pending edit (mine) and the
  // server's authoritative row from A (theirs), so every row must
  // render with data-differs="true" and the correct cell text.
  const rows = {
    sort: tabB.getByTestId("default-view-conflict-row-sort"),
    minMb: tabB.getByTestId("default-view-conflict-row-minMb"),
    minRows: tabB.getByTestId("default-view-conflict-row-minRows"),
    subUrlQuery: tabB.getByTestId("default-view-conflict-row-subUrlQuery"),
    pageSize: tabB.getByTestId("default-view-conflict-row-pageSize"),
  };
  for (const r of Object.values(rows)) {
    await expect(r).toHaveAttribute("data-differs", "true");
    await expect(r).toHaveAttribute("data-merge-choice", "mine");
  }

  // Cell text checks — the dialog must show B's pending value on
  // the "Your edit" side and A's saved value on the "Other tab"
  // side for each field.
  await expect(tabB.getByTestId("default-view-conflict-mine-sort"))
    .toHaveText(SORT_LABEL[B_VALUES.subSort]);
  await expect(tabB.getByTestId("default-view-conflict-theirs-sort"))
    .toHaveText(SORT_LABEL[A_VALUES.subSort]);
  await expect(tabB.getByTestId("default-view-conflict-mine-minMb"))
    .toHaveText(B_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText(A_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-mine-minRows"))
    .toHaveText(B_VALUES.minRows);
  await expect(tabB.getByTestId("default-view-conflict-theirs-minRows"))
    .toHaveText(A_VALUES.minRows);
  await expect(tabB.getByTestId("default-view-conflict-mine-subUrlQuery"))
    .toHaveText(B_VALUES.subUrlQuery);
  await expect(tabB.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText(A_VALUES.subUrlQuery);
  await expect(tabB.getByTestId("default-view-conflict-mine-pageSize"))
    .toHaveText(String(B_VALUES.pageSize));
  await expect(tabB.getByTestId("default-view-conflict-theirs-pageSize"))
    .toHaveText(String(A_VALUES.pageSize));

  // ── Per-row mine/theirs toggles flip data-merge-choice ─────────
  // Click each row's "theirs" cell and verify the data-merge-choice
  // attribute updates; then click the "mine" cell to toggle back.
  // This is the affordance "Save merged" reads at commit time, so
  // we explicitly confirm the toggles wire through to component
  // state (not just visual highlight).
  for (const [key, row] of Object.entries(rows)) {
    await tabB.getByTestId(`default-view-conflict-theirs-${key}`).click();
    await expect(row).toHaveAttribute("data-merge-choice", "theirs");
    await tabB.getByTestId(`default-view-conflict-mine-${key}`).click();
    await expect(row).toHaveAttribute("data-merge-choice", "mine");
  }

  // ── Esc must NOT silently dismiss the dialog ────────────────────
  // Both edits must survive until the admin makes an explicit
  // choice — the dialog suppresses Escape and outside-click for
  // exactly that reason.
  await tabB.keyboard.press("Escape");
  await expect(conflictDialog).toBeVisible();

  // ── DB still has A's bundle, not B's (atomicity proof) ──────────
  // The crucial proof: B's PUT may have returned 409, but if the OCC
  // pre-check were not atomic, the conditional UPDATE could still
  // overwrite the row with B's values. Asserting A's values here
  // proves the conditional fence held.
  const after = await q<{
    sub_sort: string | null;
    min_mb: string;
    min_rows: string;
    sub_url_query: string;
    page_size: number;
  }>(
    `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size
     FROM webhook_default_views WHERE user_id = $1`,
    [fixtures.userId],
  );
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({
    sub_sort: A_VALUES.subSort,
    min_mb: A_VALUES.minMb,
    min_rows: A_VALUES.minRows,
    sub_url_query: A_VALUES.subUrlQuery,
    page_size: A_VALUES.pageSize,
  });

  // ── Tab B picks "Use theirs" → discards local, accepts A's ──────
  // Confirms the explicit "discard my edit, take the server's copy"
  // resolver wires through to local state. The dialog closes, the
  // chip rehydrates, and the live editor now shows A's values
  // because the resolver flagged tab B's toolbar as "wasActive"
  // (B's toolbar matched its pending edit at click time, so the
  // resolver syncs the live inputs to the server's copy too).
  await tabB.getByTestId("button-default-view-conflict-use-theirs").click();
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => tabB.getByTestId("input-filter-min-mb").inputValue(),
      { timeout: 10_000 },
    )
    .toBe(A_VALUES.minMb);
  await expect(tabB.getByTestId("input-filter-min-rows"))
    .toHaveValue(A_VALUES.minRows);
  await expect(tabB.getByTestId("input-filter-sub-url"))
    .toHaveValue(A_VALUES.subUrlQuery);
  // The storage-sort header and page-size <select> live inside the
  // table / pagination block, which unmount once A's `minMb` filter
  // hides the only seeded subscription. Assert the toolbar match
  // via the Default-view chip's `data-active` flag instead — the
  // chip flips to "1" iff EVERY field (sort + thresholds + URL +
  // page size) matches the saved default. So `data-active="1"`
  // here implicitly proves sort and pageSize were synced too,
  // without depending on controls that may have unmounted.
  await expect(tabB.getByTestId("chip-default-view"))
    .toHaveAttribute("data-active", "1", { timeout: 10_000 });

  // The DB must STILL be A's bundle (Use theirs doesn't issue a new
  // write — it just accepts what's already there). This rules out
  // the resolver accidentally re-issuing the PUT with B's values.
  const afterUseTheirs = await q<{
    sub_sort: string | null;
    min_mb: string;
    page_size: number;
  }>(
    `SELECT sub_sort, min_mb, page_size FROM webhook_default_views WHERE user_id = $1`,
    [fixtures.userId],
  );
  expect(afterUseTheirs[0]).toMatchObject({
    sub_sort: A_VALUES.subSort,
    min_mb: A_VALUES.minMb,
    page_size: A_VALUES.pageSize,
  });

  await tabBCtx.close();
});

test("Keep mine on a Default-view collision overwrites the server's copy", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(tabB);

  // Tab A wins the race so tab B's watermark goes stale.
  await applyBundleToToolbar(page, A_VALUES);
  expect(await clickUpdateDefault(page)).toBe(200);
  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string }>(
          `SELECT min_mb FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.min_mb;
      },
      { timeout: 5_000 },
    )
    .toBe(A_VALUES.minMb);

  // Tab B saves with the stale watermark → 409 → modal appears.
  await applyBundleToToolbar(tabB, B_VALUES);
  expect(await clickUpdateDefault(tabB)).toBe(409);
  const conflictDialog = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });

  // Tab B picks "Keep mine". This re-issues the PUT with the
  // server's freshly-observed watermark as the new OCC token, so
  // the second attempt's conditional UPDATE matches the row tab A
  // just wrote and B's values land on top of it.
  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();

  // Modal closes once Keep mine fires the retry.
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });

  // DB now reflects B_VALUES — proves the force-overwrite worked
  // end-to-end and didn't drop B's edit.
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null;
          min_mb: string;
          min_rows: string;
          sub_url_query: string;
          page_size: number;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      sub_sort: B_VALUES.subSort,
      min_mb: B_VALUES.minMb,
      min_rows: B_VALUES.minRows,
      sub_url_query: B_VALUES.subUrlQuery,
      page_size: B_VALUES.pageSize,
    });

  await tabBCtx.close();
});

// Task #1066 — when a tab's "Keep mine" retry itself keeps racing a
// busy winner, the collision dialog re-opens repeatedly. Past a
// threshold (DEFAULT_VIEW_RECOLLISION_WARN_AT = 3 collisions) the
// dialog must surface a destructive banner telling the admin to pause
// edits in their other tabs, so they don't mash "Keep mine" forever.
//
// Scenario: tab A is the relentless winner. Every time tab B opens the
// dialog and picks "Keep mine", tab A has already advanced the
// watermark one more step, so B's retry collides again. After the
// third consecutive 409 the banner appears; we also prove a clean save
// (once A finally stops) resets the counter so the banner is gone on
// the next, unrelated collision.
test("repeated Default-view re-collisions warn the admin to pause other tabs", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(tabB);

  // Tab A wins by bumping only its page size (keeps the seeded row
  // visible so the page-size <select> stays mounted across rounds —
  // unlike the threshold filters, which hide the row and unmount the
  // control). Each call advances the server watermark by one step.
  async function tabAWinWithPageSize(size: number) {
    const sel = page.getByTestId("select-subs-page-size");
    await expect(sel).toBeVisible({ timeout: 10_000 });
    await sel.selectOption(String(size));
    expect(await clickUpdateDefault(page)).toBe(200);
    await expect
      .poll(
        async () => {
          const r = await q<{ page_size: number }>(
            `SELECT page_size FROM webhook_default_views WHERE user_id = $1`,
            [fixtures.userId],
          );
          return r[0]?.page_size;
        },
        { timeout: 5_000 },
      )
      .toBe(size);
  }

  const conflictDialog = tabB.getByTestId("dialog-default-view-conflict");
  const banner = tabB.getByTestId("default-view-conflict-banner");

  // Round 1: A saves first → B's stale save is the FIRST collision.
  await tabAWinWithPageSize(50);
  await applyBundleToToolbar(tabB, B_VALUES);
  expect(await clickUpdateDefault(tabB)).toBe(409);
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });
  // One collision so far — below the threshold, no banner yet.
  await expect(banner).toBeHidden();

  // Round 2: A advances again, THEN B's "Keep mine" retry re-collides
  // (B's watermark is now one step behind). Second collision.
  await tabAWinWithPageSize(100);
  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });
  // Two collisions — still below the warn-at-3 threshold.
  await expect(banner).toBeHidden();

  // Round 3: A advances once more, B retries → THIRD collision → the
  // destructive banner finally appears.
  await tabAWinWithPageSize(25);
  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });
  await expect(banner).toBeVisible({ timeout: 5_000 });
  await expect(
    tabB.getByTestId("text-default-view-recollision-warning"),
  ).toBeVisible();

  // Now let B win: A stops saving, so B's next "Keep mine" lands
  // cleanly. The dialog closes and the counter resets.
  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialog).toBeHidden({ timeout: 10_000 });
  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string }>(
          `SELECT min_mb FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.min_mb;
      },
      { timeout: 10_000 },
    )
    .toBe(B_VALUES.minMb);

  // A fresh, single collision after the clean save must NOT show the
  // banner — proving the counter reset rather than staying latched.
  await tabAWinWithPageSize(75);
  // Re-open B's dialog with a fresh stale save. B's toolbar still holds
  // B_VALUES (row hidden), so nudge the page size after clearing the
  // threshold filters to get a saveable, differing toolbar.
  await tabB.getByTestId("input-filter-min-mb").fill("");
  await tabB.getByTestId("input-filter-min-rows").fill("");
  const selB = tabB.getByTestId("select-subs-page-size");
  await expect(selB).toBeVisible({ timeout: 10_000 });
  await selB.selectOption("100");
  expect(await clickUpdateDefault(tabB)).toBe(409);
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });
  await expect(banner).toBeHidden();

  await tabBCtx.close();
});

// "Save merged" path: each tab edits a different field so the
// dialog opens with exactly two differing rows. Tab B then picks
// one row from "theirs" (A's edit) and leaves the other on "mine"
// (its own edit), then commits Save merged. The DB must end up
// with A's edit AND B's edit — proving the per-field merge commits
// both edits without forcing an all-or-nothing choice. Mirrors the
// equivalent saved-view collision test at the structural level.
test("Save merged on a Default-view collision keeps the per-field selection", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(tabB);

  // Tab A: edit minMb only (the other 4 fields stay at the seed).
  // Saves successfully because A still holds the live watermark.
  await page.getByTestId("input-filter-min-mb").fill(A_VALUES.minMb);
  expect(await clickUpdateDefault(page)).toBe(200);
  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string; sub_url_query: string }>(
          `SELECT min_mb, sub_url_query FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0] && `${r[0].min_mb}|${r[0].sub_url_query}`;
      },
      { timeout: 5_000 },
    )
    .toBe(`${A_VALUES.minMb}|`);

  // Tab B: edit subUrlQuery only and trigger the 409 collision.
  await tabB.getByTestId("input-filter-sub-url").fill(B_VALUES.subUrlQuery);
  expect(await clickUpdateDefault(tabB)).toBe(409);

  // Two differing rows: minMb (mine="" vs theirs=A's edit) and
  // subUrlQuery (mine=B's edit vs theirs=""). Other rows (sort,
  // minRows, pageSize) must NOT differ since neither tab touched
  // them — they're our "untouched" probes.
  const conflictDialog = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });

  const minMbRow = tabB.getByTestId("default-view-conflict-row-minMb");
  const subUrlRow = tabB.getByTestId("default-view-conflict-row-subUrlQuery");
  const sortRow = tabB.getByTestId("default-view-conflict-row-sort");
  const minRowsRow = tabB.getByTestId("default-view-conflict-row-minRows");
  const pageSizeRow = tabB.getByTestId("default-view-conflict-row-pageSize");

  await expect(minMbRow).toHaveAttribute("data-differs", "true");
  await expect(subUrlRow).toHaveAttribute("data-differs", "true");
  await expect(sortRow).toHaveAttribute("data-differs", "false");
  await expect(minRowsRow).toHaveAttribute("data-differs", "false");
  await expect(pageSizeRow).toHaveAttribute("data-differs", "false");

  // Identical rows must not carry a merge-choice marker — the
  // resolver explicitly skips them, and asserting absence here
  // proves the no-touch contract on the rendered DOM too.
  await expect(sortRow).not.toHaveAttribute("data-merge-choice", /.*/);
  await expect(minRowsRow).not.toHaveAttribute("data-merge-choice", /.*/);
  await expect(pageSizeRow).not.toHaveAttribute("data-merge-choice", /.*/);

  // Differing rows default to "mine".
  await expect(minMbRow).toHaveAttribute("data-merge-choice", "mine");
  await expect(subUrlRow).toHaveAttribute("data-merge-choice", "mine");

  // Flip minMb to "theirs" so the merge keeps A's minMb edit, and
  // leave subUrlQuery on "mine" so the merge keeps B's URL edit.
  await tabB.getByTestId("default-view-conflict-theirs-minMb").click();
  await expect(minMbRow).toHaveAttribute("data-merge-choice", "theirs");
  await expect(subUrlRow).toHaveAttribute("data-merge-choice", "mine");

  // Commit the merge. The dialog closes, the upsert re-issues with
  // the server's fresh watermark, and the DB ends up with A's minMb
  // AND B's subUrlQuery — both edits land in a single round-trip.
  await tabB.getByTestId("button-default-view-conflict-save-merged").click();
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null;
          min_mb: string;
          min_rows: string;
          sub_url_query: string;
          page_size: number;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      // Untouched fields stay at the seed — the merge only commits
      // the differing rows the dialog reported.
      sub_sort: SEED.subSort,
      min_rows: SEED.minRows,
      page_size: SEED.pageSize,
      // Differing fields take the side the dialog selected.
      min_mb: A_VALUES.minMb,
      sub_url_query: B_VALUES.subUrlQuery,
    });

  await tabBCtx.close();
});

// ── Task #892: deleted-row branch coverage ──────────────────────────
// When the other tab DELETED the default-view row (not merely
// overwritten), the server returns 409 with `current.view: null`. The
// dialog's deleted-row fallback (WebhookSubscriptions.tsx ~line 18179)
// synthesises an empty bundle so "theirs" cells render as "—" / "Default"
// instead of crashing. These two tests exercise the "Use theirs" and
// "Keep mine" resolutions on that deleted-row branch so a future change
// can't silently regress the fallback.

test("Use theirs on a deleted-row Default-view collision accepts the empty state", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(tabB);

  // ── Tab A deletes the default-view row via the clear button ────
  // Simulates an admin resetting their default from another tab or
  // device while tab B still holds the stale watermark.
  const deleteResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "DELETE",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-clear-default-view").click();
  expect((await deleteResp).status()).toBe(200);

  // Confirm the row is really gone before tab B races.
  await expect
    .poll(
      async () => {
        const r = await q<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.cnt;
      },
      { timeout: 5_000 },
    )
    .toBe("0");

  // ── Tab B applies its bundle and clicks "Update default" ───────
  // The watermark tab B hydrated is now stale (the row no longer
  // exists), so the server's conditional UPDATE matches 0 rows and
  // returns 409 with `current.view: null`.
  await applyBundleToToolbar(tabB, B_VALUES);
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);

  // ── The collision dialog surfaces with empty "theirs" cells ────
  const conflictDialog = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });
  await expect(
    conflictDialog.getByText("Default view was updated elsewhere"),
  ).toBeVisible({ timeout: 5_000 });

  // ── Per-row diff assertions ────────────────────────────────────
  // The deleted-row fallback sets theirs to empty defaults:
  //   sort → null → "Default"
  //   minMb / minRows / subUrlQuery → "" → "—"
  //   pageSize → pending.pageSize (no diff with mine)
  // So 4 rows differ and pageSize does not.
  const rows = {
    sort: tabB.getByTestId("default-view-conflict-row-sort"),
    minMb: tabB.getByTestId("default-view-conflict-row-minMb"),
    minRows: tabB.getByTestId("default-view-conflict-row-minRows"),
    subUrlQuery: tabB.getByTestId("default-view-conflict-row-subUrlQuery"),
    pageSize: tabB.getByTestId("default-view-conflict-row-pageSize"),
  };

  await expect(rows.sort).toHaveAttribute("data-differs", "true");
  await expect(rows.minMb).toHaveAttribute("data-differs", "true");
  await expect(rows.minRows).toHaveAttribute("data-differs", "true");
  await expect(rows.subUrlQuery).toHaveAttribute("data-differs", "true");
  await expect(rows.pageSize).toHaveAttribute("data-differs", "false");

  // "Theirs" cells render the empty/dash fallback values.
  await expect(tabB.getByTestId("default-view-conflict-theirs-sort"))
    .toHaveText("Default");
  await expect(tabB.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText("—");
  await expect(tabB.getByTestId("default-view-conflict-theirs-minRows"))
    .toHaveText("—");
  await expect(tabB.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText("—");
  await expect(tabB.getByTestId("default-view-conflict-theirs-pageSize"))
    .toHaveText(String(B_VALUES.pageSize));

  // "Mine" cells render B's pending edit.
  await expect(tabB.getByTestId("default-view-conflict-mine-sort"))
    .toHaveText(SORT_LABEL[B_VALUES.subSort]);
  await expect(tabB.getByTestId("default-view-conflict-mine-minMb"))
    .toHaveText(B_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-mine-minRows"))
    .toHaveText(B_VALUES.minRows);
  await expect(tabB.getByTestId("default-view-conflict-mine-subUrlQuery"))
    .toHaveText(B_VALUES.subUrlQuery);
  await expect(tabB.getByTestId("default-view-conflict-mine-pageSize"))
    .toHaveText(String(B_VALUES.pageSize));

  // ── Differing rows default to "mine", pageSize has no choice ───
  for (const key of ["sort", "minMb", "minRows", "subUrlQuery"] as const) {
    await expect(rows[key]).toHaveAttribute("data-merge-choice", "mine");
  }
  await expect(rows.pageSize).not.toHaveAttribute("data-merge-choice", /.*/);

  // ── Tab B picks "Use theirs" → accepts the deletion ────────────
  // The resolver sets defaultView=null, clears localStorage, and
  // — because the toolbar was still showing B's pending edit
  // (wasActive) — resets the live editor inputs to the same empty/
  // seed bundle the dialog's "theirs" column displayed. The chip
  // hides because defaultView is now null.
  await tabB.getByTestId("button-default-view-conflict-use-theirs").click();
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });

  // The chip must disappear since defaultView is now null.
  await expect(tabB.getByTestId("chip-default-view"))
    .toBeHidden({ timeout: 10_000 });

  // ── Toolbar resets to the empty/seed bundle ────────────────────
  // The three filter inputs clear to empty because "theirs" was the
  // deleted/empty state. Sort header and page-size live inside the
  // table/pagination block which re-renders once the threshold
  // filters clear (exposing the seeded subscription row again), so
  // we can verify the sort header too.
  await expect
    .poll(
      async () => tabB.getByTestId("input-filter-min-mb").inputValue(),
      { timeout: 10_000 },
    )
    .toBe("");
  await expect(tabB.getByTestId("input-filter-min-rows"))
    .toHaveValue("");
  await expect(tabB.getByTestId("input-filter-sub-url"))
    .toHaveValue("");
  // With the threshold filters cleared, the seeded subscription is
  // visible again, which means the sort header is accessible. The
  // empty/seed bundle has subSort=null → the header resets to the
  // default sort indicator (no active column sort).
  const sortBtn = tabB.getByTestId("button-sort-webhook-storage");
  await expect(sortBtn).toBeVisible({ timeout: 10_000 });
  await expect(sortBtn).toHaveAttribute("data-sort", "none");

  // DB must still have no row — Use theirs on a deleted row doesn't
  // re-create anything.
  const afterUseTheirs = await q<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM webhook_default_views WHERE user_id = $1`,
    [fixtures.userId],
  );
  expect(afterUseTheirs[0]?.cnt).toBe("0");

  await tabBCtx.close();
});

test("Keep mine on a deleted-row collision re-creates the row with the admin's values", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(tabB);

  // Tab A deletes the default-view row via the clear button.
  const deleteResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "DELETE",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-clear-default-view").click();
  expect((await deleteResp).status()).toBe(200);

  await expect
    .poll(
      async () => {
        const r = await q<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.cnt;
      },
      { timeout: 5_000 },
    )
    .toBe("0");

  // Tab B applies its bundle and triggers the 409 collision.
  await applyBundleToToolbar(tabB, B_VALUES);
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);

  const conflictDialog = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });

  // Quick-check: "theirs" cells show the empty/dash fallback (same
  // as the Use-theirs test above; abbreviated here for the Keep-mine
  // focus).
  await expect(tabB.getByTestId("default-view-conflict-theirs-sort"))
    .toHaveText("Default");
  await expect(tabB.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText("—");
  await expect(tabB.getByTestId("default-view-conflict-theirs-minRows"))
    .toHaveText("—");
  await expect(tabB.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText("—");

  // ── Tab B picks "Keep mine" → re-creates the row ───────────────
  // Because the server returned updatedAt=null (row deleted), the
  // retry's `expectedUpdatedAt` is undefined and falls through to
  // the legacy/first-write INSERT path, which creates a brand-new
  // row with B's values.
  await tabB.getByTestId("button-default-view-conflict-keep-mine").click();
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });

  // DB must now contain a new row with B's values.
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null;
          min_mb: string;
          min_rows: string;
          sub_url_query: string;
          page_size: number;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      sub_sort: B_VALUES.subSort,
      min_mb: B_VALUES.minMb,
      min_rows: B_VALUES.minRows,
      sub_url_query: B_VALUES.subUrlQuery,
      page_size: B_VALUES.pageSize,
    });

  await tabBCtx.close();
});

// "Save merged" on the deleted-row branch. Task #892 covered Use-theirs
// and Keep-mine for the deleted server row; this exercises the third
// resolver button on the same branch. With the server row deleted, the
// dialog's "theirs" side is the synthesised empty bundle
// (subSort=null, minMb/minRows/subUrlQuery="", pageSize=pending). Tab B
// flips SOME rows to "theirs" (→ empty default) and leaves others on
// "mine" (→ its own edit), then commits Save merged. The resolver's
// deleted-row fallback (WebhookSubscriptions.tsx ~line 11378) must build
// `merged` from that empty `cur` for the theirs picks and from `pending`
// for the mine picks, and — because current.updatedAt is null — re-issue
// the upsert with expectedUpdatedAt=undefined, which re-creates the row
// via the INSERT path holding the committed per-field blend.
test("Save merged on a deleted-row collision commits the per-field mix", async ({ page, context, browser }) => {
  await reseedDefaultView();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForDefaultChipHydrated(tabB);

  // Tab A deletes the default-view row via the clear button.
  const deleteResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "DELETE",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-clear-default-view").click();
  expect((await deleteResp).status()).toBe(200);

  // Confirm the row is really gone before tab B races.
  await expect
    .poll(
      async () => {
        const r = await q<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0]?.cnt;
      },
      { timeout: 5_000 },
    )
    .toBe("0");

  // Tab B applies its full bundle and triggers the 409 collision. All
  // four non-pageSize fields differ from the synthesised empty
  // "theirs" bundle, so all four rows render with data-differs="true".
  await applyBundleToToolbar(tabB, B_VALUES);
  const bStatus = await clickUpdateDefault(tabB);
  expect(bStatus).toBe(409);

  const conflictDialog = tabB.getByTestId("dialog-default-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 10_000 });

  const rows = {
    sort: tabB.getByTestId("default-view-conflict-row-sort"),
    minMb: tabB.getByTestId("default-view-conflict-row-minMb"),
    minRows: tabB.getByTestId("default-view-conflict-row-minRows"),
    subUrlQuery: tabB.getByTestId("default-view-conflict-row-subUrlQuery"),
    pageSize: tabB.getByTestId("default-view-conflict-row-pageSize"),
  };

  // Four rows differ; pageSize matches (cur.pageSize === pending.pageSize).
  await expect(rows.sort).toHaveAttribute("data-differs", "true");
  await expect(rows.minMb).toHaveAttribute("data-differs", "true");
  await expect(rows.minRows).toHaveAttribute("data-differs", "true");
  await expect(rows.subUrlQuery).toHaveAttribute("data-differs", "true");
  await expect(rows.pageSize).toHaveAttribute("data-differs", "false");

  // "Theirs" cells render the deleted/empty fallback; "mine" cells
  // render B's pending edit — same fallback the sibling deleted-row
  // tests assert, repeated here so the merge picks below are
  // unambiguous about which side each value comes from.
  await expect(tabB.getByTestId("default-view-conflict-theirs-sort"))
    .toHaveText("Default");
  await expect(tabB.getByTestId("default-view-conflict-theirs-minMb"))
    .toHaveText("—");
  await expect(tabB.getByTestId("default-view-conflict-theirs-minRows"))
    .toHaveText("—");
  await expect(tabB.getByTestId("default-view-conflict-theirs-subUrlQuery"))
    .toHaveText("—");
  await expect(tabB.getByTestId("default-view-conflict-mine-sort"))
    .toHaveText(SORT_LABEL[B_VALUES.subSort]);
  await expect(tabB.getByTestId("default-view-conflict-mine-minMb"))
    .toHaveText(B_VALUES.minMb);
  await expect(tabB.getByTestId("default-view-conflict-mine-minRows"))
    .toHaveText(B_VALUES.minRows);
  await expect(tabB.getByTestId("default-view-conflict-mine-subUrlQuery"))
    .toHaveText(B_VALUES.subUrlQuery);

  // All four differing rows default to "mine".
  for (const key of ["sort", "minMb", "minRows", "subUrlQuery"] as const) {
    await expect(rows[key]).toHaveAttribute("data-merge-choice", "mine");
  }

  // ── Build the per-field mix ────────────────────────────────────
  // Flip minMb and subUrlQuery to "theirs" (→ empty default) and
  // leave sort and minRows on "mine" (→ B's edit). The merge must
  // therefore commit a genuine blend: two fields wiped to their
  // empty defaults, two carrying B's values, plus the untouched
  // pageSize riding along from pending.
  await tabB.getByTestId("default-view-conflict-theirs-minMb").click();
  await expect(rows.minMb).toHaveAttribute("data-merge-choice", "theirs");
  await tabB.getByTestId("default-view-conflict-theirs-subUrlQuery").click();
  await expect(rows.subUrlQuery).toHaveAttribute("data-merge-choice", "theirs");
  // Sort and minRows stay on "mine".
  await expect(rows.sort).toHaveAttribute("data-merge-choice", "mine");
  await expect(rows.minRows).toHaveAttribute("data-merge-choice", "mine");

  // Commit the merge. The deleted row means expectedUpdatedAt is
  // undefined, so the upsert re-creates the row via INSERT carrying
  // the blended values.
  await tabB.getByTestId("button-default-view-conflict-save-merged").click();
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });

  // The DB row is re-created with the exact per-field blend: sort and
  // minRows from B (mine), minMb and subUrlQuery wiped to empty
  // (theirs), pageSize from pending.
  await expect
    .poll(
      async () => {
        const r = await q<{
          sub_sort: string | null;
          min_mb: string;
          min_rows: string;
          sub_url_query: string;
          page_size: number;
        }>(
          `SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size
           FROM webhook_default_views WHERE user_id = $1`,
          [fixtures.userId],
        );
        return r[0];
      },
      { timeout: 10_000 },
    )
    .toMatchObject({
      // Mine picks — B's edits survive.
      sub_sort: B_VALUES.subSort,
      min_rows: B_VALUES.minRows,
      // Theirs picks — wiped to the deleted-row empty defaults.
      min_mb: "",
      sub_url_query: "",
      // Untouched — rides along from pending.
      page_size: B_VALUES.pageSize,
    });

  // Exactly one row exists — the merge re-created it rather than
  // leaving a duplicate or stale copy behind.
  const finalCount = await q<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM webhook_default_views WHERE user_id = $1`,
    [fixtures.userId],
  );
  expect(finalCount[0]?.cnt).toBe("1");

  await tabBCtx.close();
});
