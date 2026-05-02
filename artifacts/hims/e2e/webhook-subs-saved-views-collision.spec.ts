import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// Multi-tab edit-collision regression test for the saved-views OCC
// path (Task #307). Two browser contexts authenticated as the same
// admin both load /admin/webhooks with a pre-seeded personal saved
// view. Each context reads the same `updated_at` watermark for that
// chip on hydrate. Then:
//   1. Context A tweaks a filter and re-saves the view → server's
//      conditional UPDATE matches the watermark, succeeds, and bumps
//      the watermark.
//   2. Context B (still holding the now-stale watermark) tweaks a
//      different filter and re-saves the view → server's conditional
//      UPDATE matches 0 rows, route emits a 409 stale_view, the page
//      shows the "View was updated elsewhere" toast, and the DB
//      retains context A's values (no silent clobber).
//
// Together this proves the OCC token round-trips end-to-end through
// the network layer AND that two browsers racing the same chip can't
// silently overwrite each other.

const TAG = `whocc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
// View name carries the per-run TAG so it's unambiguous if a previous
// run leaked rows (the afterAll cleanup deletes them, but defensive).
const VIEW_NAME = `Race ${TAG}`;
// Initial seed values — both tabs hydrate to these.
const SEED_MIN_MB = "1.0";
const SEED_MIN_ROWS = "1";
// What context A saves first.
const A_MIN_MB = "5.0";
// What context B (with stale watermark) tries to save second — must
// differ from A's value so the "DB has A's values, not B's" assertion
// is unambiguous.
const B_MIN_MB = "9.0";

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

  // Make sure both webhook tables exist before the spec runs — the
  // API server bootstraps them lazily on first hit, which would race
  // our SQL seed below if Playwright wins the boot race.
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

  // One subscription so the table renders in a non-empty state — the
  // OCC flow doesn't depend on subscription rows but the page is
  // friendlier to interact with when not in the empty state.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}/hook`,
      `whsec_${TAG}`, `{patient.created}`, userId,
    ],
  );

  // Pre-seed a personal saved view so both browser contexts hydrate
  // to the same chip with the same `updated_at` watermark — the
  // necessary precondition for the multi-tab collision test below.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'user')`,
    [orgId, userId, VIEW_NAME, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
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

// Mirror auth-related localStorage entries from `from` into a fresh
// page's init storage; explicitly skips anything under the
// hims.webhookSubs.* prefix so the two tabs can't smuggle a stale
// saved-views snapshot at each other via shared LS — both must
// hydrate from the server independently. That's important so the
// shared watermark really does come from the server SELECT and not
// from a side-channel local copy.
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

// Drive the Save-view dialog to upsert the seeded chip with a new
// minMb threshold. Returns the response status of the upsert request
// so the caller can assert success/conflict precisely. We listen for
// the network response BEFORE clicking Confirm so we can't miss it
// (the 409 path also fires invalidate→re-fetch which would otherwise
// be the last response we observe).
async function saveViewWithMinMb(page: Page, minMb: string): Promise<number> {
  // Apply the existing chip first so its filters become the live
  // state — without this, clicking Save with an empty filter combo
  // would short-circuit on "Set a sort or filter before saving a
  // view." inside commitSavedView.
  await page.getByTestId(`chip-saved-view-${VIEW_NAME}`).click();
  await expect(page.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);

  // Tweak the threshold so the save is meaningful — the assertion at
  // the end of the test is "DB has A's value", which only proves
  // anything if A and B chose distinct values that both differ from
  // the seed.
  await page.getByTestId("input-filter-min-mb").fill(minMb);

  // Open the Save dialog. The view-name input pre-fills with the
  // active chip's name, so confirming Save updates the existing row
  // (matching the OCC code path we're trying to exercise).
  await page.getByTestId("button-save-subs-view").click();
  const nameInput = page.getByTestId("input-saved-view-name");
  await expect(nameInput).toBeVisible({ timeout: 5_000 });
  await nameInput.fill(VIEW_NAME);

  const upsertResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views")
      && r.request().method() === "POST"
      // Skip the wholesale-replace migration POST (carries `views`
      // array body, no expectedUpdatedAt) — we only care about the
      // single-view upsert that the dialog Confirm triggers.
      && !/\bviews\s*:/.test(r.request().postData() ?? "")
      && /expectedUpdatedAt|"name"/.test(r.request().postData() ?? ""),
    { timeout: 10_000 },
  );
  await page.getByTestId("button-saved-view-confirm").click();
  const resp = await upsertResp;
  return resp.status();
}

async function waitForChipHydrated(page: Page) {
  // The chip only appears after the saved-views query hydrates. We
  // also explicitly wait for the toolbar so the dev server's first
  // paint has settled before driving inputs.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_NAME}`)).toBeVisible({ timeout: 10_000 });
}

test("two tabs editing the same saved view detect the collision", async ({ page, context, browser }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForChipHydrated(page);

  // ── Spin up a second browser context with the same auth ─────────
  // A fresh BrowserContext with the same cookies = a second "browser"
  // for the same admin. Its localStorage starts empty; we mirror only
  // the auth keys so neither tab can side-channel the saved-views
  // snapshot to the other.
  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForChipHydrated(tabB);

  // ── Sanity: DB row exists with the seeded values ────────────────
  const before = await q<{ min_mb: string }>(
    `SELECT min_mb FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
    [fixtures.userId, VIEW_NAME],
  );
  expect(before).toHaveLength(1);
  expect(before[0].min_mb).toBe(SEED_MIN_MB);

  // ── Tab A saves first; assert success ───────────────────────────
  // Tab A's watermark matches the DB → conditional UPDATE matches
  // exactly one row → 200.
  const aStatus = await saveViewWithMinMb(page, A_MIN_MB);
  expect(aStatus).toBe(200);

  // Confirm A's value landed before B races so the test order is
  // unambiguous; otherwise the 409 below would be a flake risk if
  // B's request beat A's commit.
  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string }>(
          `SELECT min_mb FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
          [fixtures.userId, VIEW_NAME],
        );
        return r[0]?.min_mb;
      },
      { timeout: 5_000 },
    )
    .toBe(A_MIN_MB);

  // ── Tab B saves second with a stale watermark ───────────────────
  // Tab B never saw A's update — it still holds the original token.
  // The server's conditional UPDATE matches 0 rows, the route emits
  // a 409 stale_view, and the page shows the collision modal
  // (Task #334) with a side-by-side diff of B's pending edit vs.
  // the server's current row.
  const bStatus = await saveViewWithMinMb(tabB, B_MIN_MB);
  expect(bStatus).toBe(409);

  // The OCC modal surfaces in tab B with the diff component visible.
  // Title carries the same wording as the older toast so admins
  // accustomed to the old copy still recognise the situation.
  const conflictDialog = tabB.getByTestId("dialog-saved-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 5_000 });
  await expect(
    conflictDialog.getByText("View was updated elsewhere"),
  ).toBeVisible({ timeout: 5_000 });
  await expect(
    conflictDialog.getByText(
      new RegExp(`["“]?${VIEW_NAME}["”]?\\s+changed in another tab`),
    ),
  ).toBeVisible({ timeout: 5_000 });

  // The diff row for `minMb` shows tab B's pending value on the
  // "Your edit" side and tab A's saved value on the "Other tab"
  // side, and is flagged as a difference. This is the core
  // affordance the task spec asks for.
  const minMbRow = tabB.getByTestId("saved-view-conflict-row-minMb");
  await expect(minMbRow).toHaveAttribute("data-differs", "true");
  await expect(
    tabB.getByTestId("saved-view-conflict-mine-minMb"),
  ).toHaveText(B_MIN_MB);
  await expect(
    tabB.getByTestId("saved-view-conflict-theirs-minMb"),
  ).toHaveText(A_MIN_MB);

  // The Esc key must NOT silently dismiss the dialog — both edits
  // must survive until the admin makes an explicit choice.
  await tabB.keyboard.press("Escape");
  await expect(conflictDialog).toBeVisible();

  // ── DB still has A's values, not B's ────────────────────────────
  // The crucial proof: B's POST may have returned 409, but if the
  // OCC pre-check were not atomic, two concurrent writers with the
  // same token would both UPDATE successfully (last write wins) and
  // we'd be reading B_MIN_MB here. Asserting A_MIN_MB proves the
  // conditional UPDATE/RETURNING fence held.
  const after = await q<{ min_mb: string }>(
    `SELECT min_mb FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
    [fixtures.userId, VIEW_NAME],
  );
  expect(after).toHaveLength(1);
  expect(after[0].min_mb).toBe(A_MIN_MB);

  // ── Tab B picks "Use theirs" → discards local, accepts A's ──────
  // Confirms the explicit "discard my edit, take the server's copy"
  // resolver wires through to local state. The dialog closes, the
  // chip rehydrates, and the live editor shows A's value.
  await tabB
    .getByTestId("button-saved-view-conflict-use-theirs")
    .click();
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });
  await expect
    .poll(
      async () =>
        await tabB.getByTestId("input-filter-min-mb").inputValue(),
      { timeout: 10_000 },
    )
    .toBe(A_MIN_MB);

  await tabBCtx.close();
});

// ── "Keep mine" path: re-save the local edit on top of the new
// server watermark, proving the OCC-collision modal can also force-
// overwrite without requiring the admin to reopen the Save dialog
// and start from scratch (Task #334).
test("Keep mine on a saved-view collision overwrites the server's copy", async ({ page, context, browser }) => {
  // Reset the seed row so this test doesn't inherit whatever the
  // previous test in the serial block left behind. Each test in this
  // file expects to start from the (SEED_MIN_MB, SEED_MIN_ROWS)
  // baseline so the assertions are independent.
  await q(
    `UPDATE webhook_saved_views
       SET min_mb = $3, min_rows = $4, sub_url_query = '', updated_at = NOW()
     WHERE user_id = $1 AND name = $2`,
    [fixtures.userId, VIEW_NAME, SEED_MIN_MB, SEED_MIN_ROWS],
  );

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForChipHydrated(tabB);

  // Tab A bumps the chip first so tab B's watermark is stale.
  // We pick distinct values across both tabs (A_MIN_MB / B_MIN_MB)
  // so the final DB state unambiguously identifies whose write won.
  const aStatus = await saveViewWithMinMb(page, A_MIN_MB);
  expect(aStatus).toBe(200);
  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string }>(
          `SELECT min_mb FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
          [fixtures.userId, VIEW_NAME],
        );
        return r[0]?.min_mb;
      },
      { timeout: 5_000 },
    )
    .toBe(A_MIN_MB);

  // Tab B saves with the stale watermark → 409 → modal appears.
  const bStatus = await saveViewWithMinMb(tabB, B_MIN_MB);
  expect(bStatus).toBe(409);
  await expect(
    tabB.getByTestId("dialog-saved-view-conflict"),
  ).toBeVisible({ timeout: 5_000 });

  // Tab B picks "Keep mine". This re-issues the upsert with the
  // server's freshly-observed watermark as the new OCC token, so
  // the second attempt's conditional UPDATE matches the row that
  // tab A just wrote and B's value lands on top of it.
  await tabB
    .getByTestId("button-saved-view-conflict-keep-mine")
    .click();

  // Modal closes after the admin commits to "Keep mine".
  await expect(
    tabB.getByTestId("dialog-saved-view-conflict"),
  ).toBeHidden({ timeout: 5_000 });

  // DB now reflects B_MIN_MB — proves the force-overwrite worked
  // end-to-end and we didn't drop B's edit.
  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string }>(
          `SELECT min_mb FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
          [fixtures.userId, VIEW_NAME],
        );
        return r[0]?.min_mb;
      },
      { timeout: 10_000 },
    )
    .toBe(B_MIN_MB);

  await tabBCtx.close();
});

// ── "Save merged" path: pick one field per side and commit a merged
// result. Tab A bumps minMb only; tab B bumps minRows only. After
// the collision, tab B selects "use mine" for minRows and
// "use theirs" for minMb, then clicks Save merged. The DB should end
// up with A's minMb AND B's minRows — proving the per-field merge
// commits both edits without forcing the admin into all-or-nothing.
// (Task #345.)
test("Save merged on a saved-view collision keeps the per-field selection", async ({ page, context, browser }) => {
  // Reset the seed row so this test doesn't inherit whatever the
  // previous test in the serial block left behind. Each test in this
  // file expects to start from the (SEED_MIN_MB, SEED_MIN_ROWS)
  // baseline so the assertions are independent.
  await q(
    `UPDATE webhook_saved_views
       SET min_mb = $3, min_rows = $4, sub_url_query = '', updated_at = NOW()
     WHERE user_id = $1 AND name = $2`,
    [fixtures.userId, VIEW_NAME, SEED_MIN_MB, SEED_MIN_ROWS],
  );

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForChipHydrated(tabB);

  // Tab A: edit minMb only (leave minRows at the seed). Saves
  // successfully because A still has the live watermark.
  const aStatus = await saveViewWithMinMb(page, A_MIN_MB);
  expect(aStatus).toBe(200);
  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string; min_rows: string }>(
          `SELECT min_mb, min_rows FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
          [fixtures.userId, VIEW_NAME],
        );
        return r[0] && `${r[0].min_mb}|${r[0].min_rows}`;
      },
      { timeout: 5_000 },
    )
    .toBe(`${A_MIN_MB}|${SEED_MIN_ROWS}`);

  // Tab B: apply the chip, then edit minRows only (NOT minMb), open
  // the Save dialog and confirm. We can't reuse saveViewWithMinMb
  // because it tweaks minMb — the whole point of this test is that
  // the two tabs edited DIFFERENT fields, so the merge can keep
  // both.
  const B_MIN_ROWS = "7";
  await tabB.getByTestId(`chip-saved-view-${VIEW_NAME}`).click();
  await expect(tabB.getByTestId("input-filter-min-rows")).toHaveValue(SEED_MIN_ROWS);
  await tabB.getByTestId("input-filter-min-rows").fill(B_MIN_ROWS);
  await tabB.getByTestId("button-save-subs-view").click();
  const bNameInput = tabB.getByTestId("input-saved-view-name");
  await expect(bNameInput).toBeVisible({ timeout: 5_000 });
  await bNameInput.fill(VIEW_NAME);
  const bUpsertResp = tabB.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views")
      && r.request().method() === "POST"
      && !/\bviews\s*:/.test(r.request().postData() ?? "")
      && /expectedUpdatedAt|"name"/.test(r.request().postData() ?? ""),
    { timeout: 10_000 },
  );
  await tabB.getByTestId("button-saved-view-confirm").click();
  const bResp = await bUpsertResp;
  expect(bResp.status()).toBe(409);

  // Collision dialog opens with two differing rows: minMb (A's value
  // vs the seed B was holding) and minRows (B's pending edit vs the
  // seed A left alone). The merge UI defaults every choice to "mine"
  // when the dialog opens, so we explicitly flip minMb to "theirs"
  // and leave minRows at "mine".
  const conflictDialog = tabB.getByTestId("dialog-saved-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 5_000 });
  const minMbRow = tabB.getByTestId("saved-view-conflict-row-minMb");
  await expect(minMbRow).toHaveAttribute("data-differs", "true");
  const minRowsRow = tabB.getByTestId("saved-view-conflict-row-minRows");
  await expect(minRowsRow).toHaveAttribute("data-differs", "true");

  // Click the "theirs" cell on the minMb row to flip that field's
  // selection to A's value. The minRows row is left at the default
  // ("mine"), so B's value will be used for it.
  await tabB.getByTestId("saved-view-conflict-theirs-minMb").click();
  await expect(minMbRow).toHaveAttribute("data-merge-choice", "theirs");
  await expect(minRowsRow).toHaveAttribute("data-merge-choice", "mine");

  // Commit the merge. The dialog closes, the upsert re-issues with
  // the server's fresh watermark, and the DB ends up with A's minMb
  // AND B's minRows.
  await tabB
    .getByTestId("button-saved-view-conflict-save-merged")
    .click();
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string; min_rows: string }>(
          `SELECT min_mb, min_rows FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
          [fixtures.userId, VIEW_NAME],
        );
        return r[0] && `${r[0].min_mb}|${r[0].min_rows}`;
      },
      { timeout: 10_000 },
    )
    .toBe(`${A_MIN_MB}|${B_MIN_ROWS}`);

  await tabBCtx.close();
});

// ── Bulk reset path: after toggling individual rows the admin can
// snap every differing row back to one side with a single click,
// without touching rows where both sides agree (Task #379). Tab A
// bumps minMb only and tab B bumps minRows only, mirroring the merge
// test setup so we get exactly two differing rows in the dialog.
// We toggle one row, then click "Reset all to theirs" and verify
// every differing row flipped to "theirs" while the no-diff row
// (sort) stayed untouched. Then we click "Reset all to mine" and
// verify the inverse, then commit Save merged and assert the DB
// reflects an all-mine merge — proving the reset really did move
// the per-field choices, not just the visual indicators.
test("Reset all to mine/theirs bulk-flips every differing row in the collision dialog", async ({ page, context, browser }) => {
  // Reset the seed row so this test starts from the documented
  // baseline regardless of what previous tests left behind.
  await q(
    `UPDATE webhook_saved_views
       SET min_mb = $3, min_rows = $4, sub_url_query = '', updated_at = NOW()
     WHERE user_id = $1 AND name = $2`,
    [fixtures.userId, VIEW_NAME, SEED_MIN_MB, SEED_MIN_ROWS],
  );

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitForChipHydrated(page);

  const tabBCtx: BrowserContext = await browser.newContext();
  await tabBCtx.addCookies(await context.cookies());
  const tabB = await tabBCtx.newPage();
  await seedAuthStorage(tabB, await copyAuthStorage(page));
  await tabB.goto("/admin/webhooks");
  await waitForChipHydrated(tabB);

  // Tab A bumps minMb only, leaving minRows at the seed.
  const aStatus = await saveViewWithMinMb(page, A_MIN_MB);
  expect(aStatus).toBe(200);
  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string; min_rows: string }>(
          `SELECT min_mb, min_rows FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
          [fixtures.userId, VIEW_NAME],
        );
        return r[0] && `${r[0].min_mb}|${r[0].min_rows}`;
      },
      { timeout: 5_000 },
    )
    .toBe(`${A_MIN_MB}|${SEED_MIN_ROWS}`);

  // Tab B edits minRows only and triggers the 409 collision.
  const B_MIN_ROWS = "7";
  await tabB.getByTestId(`chip-saved-view-${VIEW_NAME}`).click();
  await expect(tabB.getByTestId("input-filter-min-rows")).toHaveValue(SEED_MIN_ROWS);
  await tabB.getByTestId("input-filter-min-rows").fill(B_MIN_ROWS);
  await tabB.getByTestId("button-save-subs-view").click();
  const bNameInput = tabB.getByTestId("input-saved-view-name");
  await expect(bNameInput).toBeVisible({ timeout: 5_000 });
  await bNameInput.fill(VIEW_NAME);
  const bUpsertResp = tabB.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views")
      && r.request().method() === "POST"
      && !/\bviews\s*:/.test(r.request().postData() ?? "")
      && /expectedUpdatedAt|"name"/.test(r.request().postData() ?? ""),
    { timeout: 10_000 },
  );
  await tabB.getByTestId("button-saved-view-confirm").click();
  const bResp = await bUpsertResp;
  expect(bResp.status()).toBe(409);

  const conflictDialog = tabB.getByTestId("dialog-saved-view-conflict");
  await expect(conflictDialog).toBeVisible({ timeout: 5_000 });

  // Two differing rows: minMb (A's value vs the seed B held) and
  // minRows (B's pending edit vs the seed A left alone). The sort
  // row should NOT differ — we use it as the "untouched" probe.
  const minMbRow = tabB.getByTestId("saved-view-conflict-row-minMb");
  const minRowsRow = tabB.getByTestId("saved-view-conflict-row-minRows");
  const sortRow = tabB.getByTestId("saved-view-conflict-row-sort");
  await expect(minMbRow).toHaveAttribute("data-differs", "true");
  await expect(minRowsRow).toHaveAttribute("data-differs", "true");
  await expect(sortRow).toHaveAttribute("data-differs", "false");
  // Identical rows must not carry a merge-choice marker — the reset
  // buttons explicitly skip them, and asserting absence here proves
  // the no-touch contract on the rendered DOM too.
  await expect(sortRow).not.toHaveAttribute("data-merge-choice", /.*/);

  // Default state: every differing row starts at "mine".
  await expect(minMbRow).toHaveAttribute("data-merge-choice", "mine");
  await expect(minRowsRow).toHaveAttribute("data-merge-choice", "mine");

  // Task #398 — the merge-summary line tallies the live "mine vs
  // theirs" split across differing rows. With both rows defaulting
  // to "mine" we should see 2-and-0, and the wording should
  // pluralise correctly ("fields" not "field"). It also mirrors the
  // count via data attributes so the assertions don't depend on
  // whitespace or copy tweaks. The summary is gated behind the same
  // `anyDiff` guard the merge-hint uses, so it stays hidden when
  // both versions agree.
  const mergeSummary = tabB.getByTestId("saved-view-conflict-merge-summary");
  await expect(mergeSummary).toBeVisible();
  await expect(mergeSummary).toHaveAttribute("data-mine-count", "2");
  await expect(mergeSummary).toHaveAttribute("data-theirs-count", "0");
  await expect(mergeSummary).toContainText(
    "Saving 2 fields from your edit and 0 from the other tab",
  );

  // Toggle one row to "theirs" so the reset has something to undo.
  await tabB.getByTestId("saved-view-conflict-theirs-minMb").click();
  await expect(minMbRow).toHaveAttribute("data-merge-choice", "theirs");
  await expect(minRowsRow).toHaveAttribute("data-merge-choice", "mine");
  // The summary should track the toggle: 1 mine, 1 theirs, both
  // singular ("field", not "fields").
  await expect(mergeSummary).toHaveAttribute("data-mine-count", "1");
  await expect(mergeSummary).toHaveAttribute("data-theirs-count", "1");
  await expect(mergeSummary).toContainText(
    "Saving 1 field from your edit and 1 from the other tab",
  );

  // ── Reset all to theirs ────────────────────────────────────────
  // Every differing row should flip to "theirs"; the sort row (no
  // diff) must stay flat with no merge-choice attribute.
  await tabB.getByTestId("button-saved-view-conflict-reset-theirs").click();
  await expect(minMbRow).toHaveAttribute("data-merge-choice", "theirs");
  await expect(minRowsRow).toHaveAttribute("data-merge-choice", "theirs");
  await expect(sortRow).toHaveAttribute("data-differs", "false");
  await expect(sortRow).not.toHaveAttribute("data-merge-choice", /.*/);
  // Summary follows the bulk reset: 0 mine, 2 theirs.
  await expect(mergeSummary).toHaveAttribute("data-mine-count", "0");
  await expect(mergeSummary).toHaveAttribute("data-theirs-count", "2");
  await expect(mergeSummary).toContainText(
    "Saving 0 fields from your edit and 2 from the other tab",
  );

  // ── Reset all to mine ──────────────────────────────────────────
  // And back the other way — the inverse of the previous bulk action.
  await tabB.getByTestId("button-saved-view-conflict-reset-mine").click();
  await expect(minMbRow).toHaveAttribute("data-merge-choice", "mine");
  await expect(minRowsRow).toHaveAttribute("data-merge-choice", "mine");
  await expect(sortRow).toHaveAttribute("data-differs", "false");
  await expect(sortRow).not.toHaveAttribute("data-merge-choice", /.*/);
  // Summary mirrors the inverse bulk reset: 2 mine, 0 theirs.
  await expect(mergeSummary).toHaveAttribute("data-mine-count", "2");
  await expect(mergeSummary).toHaveAttribute("data-theirs-count", "0");

  // Per-field toggles must keep working after a bulk reset — flip
  // one row by hand to confirm the click handlers haven't been
  // shadowed by the new buttons.
  await tabB.getByTestId("saved-view-conflict-theirs-minRows").click();
  await expect(minRowsRow).toHaveAttribute("data-merge-choice", "theirs");
  await expect(mergeSummary).toHaveAttribute("data-mine-count", "1");
  await expect(mergeSummary).toHaveAttribute("data-theirs-count", "1");
  // Reset back to all-mine for the commit assertion below.
  await tabB.getByTestId("button-saved-view-conflict-reset-mine").click();
  await expect(minRowsRow).toHaveAttribute("data-merge-choice", "mine");
  await expect(mergeSummary).toHaveAttribute("data-mine-count", "2");
  await expect(mergeSummary).toHaveAttribute("data-theirs-count", "0");

  // Commit the merge with everything set to "mine". Both differing
  // rows take B's local value: minMb stays at the seed (B never
  // edited it, so "mine" === seed) and minRows takes B's edit. The
  // DB should therefore land at (SEED_MIN_MB, B_MIN_ROWS), proving
  // the bulk reset really moved the per-field choices and didn't
  // just paint the UI.
  await tabB
    .getByTestId("button-saved-view-conflict-save-merged")
    .click();
  await expect(conflictDialog).toBeHidden({ timeout: 5_000 });

  await expect
    .poll(
      async () => {
        const r = await q<{ min_mb: string; min_rows: string }>(
          `SELECT min_mb, min_rows FROM webhook_saved_views WHERE user_id = $1 AND name = $2`,
          [fixtures.userId, VIEW_NAME],
        );
        return r[0] && `${r[0].min_mb}|${r[0].min_rows}`;
      },
      { timeout: 10_000 },
    )
    .toBe(`${SEED_MIN_MB}|${B_MIN_ROWS}`);

  await tabBCtx.close();
});
