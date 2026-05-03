import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// Task #911 — end-to-end coverage for the per-segment "Use prior"
// affordance inside the "Recent Default view changes" list. Task
// #437 already made each diff segment focus the matching toolbar
// control without mutating it; this spec exercises the new opt-in
// adjacent button that ALSO writes the prior value AND saves a new
// Default-view bundle that differs from the live one only in that
// single field. The neighbouring focus-only spec
// (webhook-subs-default-view-history-diff-segment-focus.spec.ts)
// pins the focus contract; this one pins the apply-and-persist one.

const TAG = `whdva${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used by the
// neighbouring webhook specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Two bundles that differ in BOTH the storage sort direction and a
// url-needle so the diff line emits at least two clickable
// segments. The seeded subscription's URL contains both needles so
// flipping the URL filter mid-test never hides it (which would also
// hide the storage sort header that lives in the table body).
const BUNDLE_A = {
  sort: "bytes_desc" as const,
  url: `${TAG}-a`,
};
const BUNDLE_B = {
  sort: "bytes_asc" as const,
  url: `${TAG}-b`,
};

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

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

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

  // Seed one personal view so the "Manage views" button renders
  // (the toolbar gates that affordance behind a non-empty list).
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
    await pool.end().catch(() => undefined);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(USERNAME);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), {
    timeout: 15_000,
  });
}

async function applyBundleToToolbar(
  page: Page,
  bundle: { sort: "bytes_desc" | "bytes_asc"; url: string },
) {
  const sortBtn = page.getByTestId("button-sort-webhook-storage");
  await expect(sortBtn).toBeVisible({ timeout: 15_000 });
  for (let i = 0; i < 4; i++) {
    const current = await sortBtn.getAttribute("data-sort");
    if (current === bundle.sort) break;
    await sortBtn.click();
  }
  await expect(sortBtn).toHaveAttribute("data-sort", bundle.sort);
  await page.getByTestId("input-filter-sub-url").fill(bundle.url);
}

async function persistDefault(page: Page) {
  // The "Set as default" PUT both lays down the live default AND
  // archives whatever was there before, so we wait for the request
  // to settle to make the assertions deterministic.
  const resp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-set-default-view").click();
  expect((await resp).status()).toBe(200);
}

test("clicking Use prior on a single segment patches that one field, persists a new Default, and survives reload", async ({ page }) => {
  await login(page);
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${SEED_VIEW_NAME}`))
    .toBeVisible({ timeout: 10_000 });

  // BUNDLE_A becomes the live default, then BUNDLE_B overwrites it.
  // After the second save the dialog will show one history row
  // (BUNDLE_A) with a diff line comparing it to the live BUNDLE_B —
  // two segments (subSort and subUrlQuery) carry the prior values
  // we'll use to revert one field at a time.
  await applyBundleToToolbar(page, BUNDLE_A);
  await persistDefault(page);
  await applyBundleToToolbar(page, BUNDLE_B);
  await persistDefault(page);

  // Open the Manage views dialog and wait for the history list to
  // hydrate.
  const historyResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await historyResp).status()).toBe(200);

  const historyRows = page
    .getByTestId("block-default-view-history")
    .locator('[data-testid^="row-default-view-history-"]');
  await expect(historyRows).toHaveCount(1, { timeout: 10_000 });
  const firstRowTestId = (await historyRows.first().getAttribute("data-testid")) ?? "";
  const firstRowId = firstRowTestId.replace("row-default-view-history-", "");
  expect(firstRowId).toMatch(/^\d+$/);

  // The focus-only segment from Task #437 must still exist alongside
  // the new "Use prior" button — Task #911 is additive, not a
  // replacement. Pin both buttons explicitly so a regression that
  // collapses the two affordances trips here.
  const focusSegment = page.getByTestId(
    `button-default-view-history-diff-segment-subUrlQuery-${firstRowId}`,
  );
  const applySegment = page.getByTestId(
    `button-default-view-history-diff-segment-apply-subUrlQuery-${firstRowId}`,
  );
  await expect(focusSegment).toBeVisible();
  await expect(applySegment).toBeVisible();
  await expect(applySegment).toHaveText(/use prior/i);

  // Snapshot the live toolbar URL value before clicking — once
  // "Use prior" runs, the toolbar must snap to BUNDLE_A's url
  // (and ONLY that field — the sort stays on BUNDLE_B because we
  // didn't touch its segment).
  const urlInput = page.getByTestId("input-filter-sub-url");
  await expect(urlInput).toHaveValue(BUNDLE_B.url);

  // Capture pre-apply chip watermark so we can assert the live
  // default's updated_at advanced server-side after the patch.
  const beforeUpdatedAt = await q<{ updated_at: Date }>(
    `SELECT updated_at FROM webhook_default_views
     WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );
  expect(beforeUpdatedAt).toHaveLength(1);
  const beforeMs = new Date(beforeUpdatedAt[0].updated_at).getTime();

  // Click "Use prior" on the URL segment. The dialog should close,
  // the URL input should snap to BUNDLE_A's url, the storage sort
  // should stay on BUNDLE_B's sort (not touched), and the live
  // default in the DB should now be the patched bundle.
  const applyPutResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await applySegment.click();
  expect((await applyPutResp).status()).toBe(200);

  // (a) Manage views dialog has closed.
  await expect(page.getByTestId("button-manage-saved-views")).toBeVisible({
    timeout: 5_000,
  });

  // (b) Toolbar URL input shows the prior value; storage sort
  //     stayed on BUNDLE_B's direction (single-field revert).
  await expect(urlInput).toHaveValue(BUNDLE_A.url);
  await expect(page.getByTestId("button-sort-webhook-storage"))
    .toHaveAttribute("data-sort", BUNDLE_B.sort);

  // (c) The success toast carries an Undo affordance — proves the
  //     recovery path the task spec required is wired up.
  const undoBtn = page.getByTestId(
    "button-undo-default-view-history-diff-segment-apply-subUrlQuery",
  );
  await expect(undoBtn).toBeVisible({ timeout: 5_000 });

  // (c.1) Task #454 — clicking Undo must actually roll the live
  //     default back to the pre-apply value (BUNDLE_B.url) via a
  //     fresh PUT with the rollback bundle. This catches the same
  //     "popular helper called with the wrong shape → empty body
  //     → silent server no-op" bug pattern Task #371 fixed on the
  //     Restore button: if the Undo handler ever regressed to
  //     `setDefaultViewMut.mutate(rollbackView)` (bare view) the
  //     server would receive `{ expectedUpdatedAt: ... }` only and
  //     the live default would still read BUNDLE_A.url after the
  //     PUT, even though the toolbar optimistically snapped back.
  //     We assert against the DB row directly so the assertion
  //     can't be satisfied by the optimistic local rollback alone.
  const undoPutResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await undoBtn.click();
  expect((await undoPutResp).status()).toBe(200);

  // Toolbar URL input snaps back to BUNDLE_B (the rollback view).
  await expect(urlInput).toHaveValue(BUNDLE_B.url);

  // The live default in the DB is now BUNDLE_B again — proves the
  // Undo PUT carried the rollback bundle, not an empty body.
  await expect.poll(
    async () => {
      const r = await q<{ sub_url_query: string }>(
        `SELECT sub_url_query FROM webhook_default_views
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r[0]?.sub_url_query;
    },
    { timeout: 10_000 },
  ).toBe(BUNDLE_B.url);

  // Re-apply BUNDLE_A's url segment so the rest of the test (the
  // reload + persistence assertions below) continues to verify the
  // patched-default state it was written for. Open the dialog
  // again, wait for history, click "Use prior" on subUrlQuery a
  // second time. The history list now has TWO rows because the
  // Undo PUT archived the patched default — pick the row that
  // still carries BUNDLE_A's url-needle to drive the apply.
  const reopenHistoryResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await reopenHistoryResp).status()).toBe(200);
  const replayApply = page
    .getByTestId("block-default-view-history")
    .locator(
      `[data-testid$="-subUrlQuery-${firstRowId}"][data-testid^="button-default-view-history-diff-segment-apply-"]`,
    );
  await expect(replayApply).toBeVisible({ timeout: 10_000 });
  const replayPutResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await replayApply.click();
  expect((await replayPutResp).status()).toBe(200);
  await expect(urlInput).toHaveValue(BUNDLE_A.url);

  // (d) Server's live default is now the patched bundle (BUNDLE_A
  //     url + BUNDLE_B sort), and updated_at advanced.
  await expect.poll(
    async () => {
      const r = await q<{
        sub_sort: string | null;
        sub_url_query: string;
        updated_at: Date;
      }>(
        `SELECT sub_sort, sub_url_query, updated_at FROM webhook_default_views
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r[0] ? {
        sub_sort: r[0].sub_sort,
        sub_url_query: r[0].sub_url_query,
        advanced: new Date(r[0].updated_at).getTime() > beforeMs,
      } : null;
    },
    { timeout: 10_000 },
  ).toEqual({
    sub_sort: BUNDLE_B.sort,
    sub_url_query: BUNDLE_A.url,
    advanced: true,
  });

  // (e) Reload the page — the toolbar (which mirrors the URL query
  //     string the optimistic apply just rewrote) must still show
  //     the patched url. The chip's tooltip suffix must also be
  //     populated, proving the persisted default round-tripped.
  await page.reload();
  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("input-filter-sub-url"))
    .toHaveValue(BUNDLE_A.url);
  await expect(page.getByTestId("button-sort-webhook-storage"))
    .toHaveAttribute("data-sort", BUNDLE_B.sort, { timeout: 10_000 });
  await expect(page.getByTestId("chip-default-view")).toHaveAttribute(
    "data-set-suffix",
    /^Set .+ from .+$/,
    { timeout: 10_000 },
  );

  // (f) Sanity: the DB still reflects the patched default after
  //     reload — proves persistence wasn't a transient optimistic
  //     write that got rolled back.
  const afterReloadDb = await q<{
    sub_sort: string | null; sub_url_query: string;
  }>(
    `SELECT sub_sort, sub_url_query FROM webhook_default_views
     WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );
  expect(afterReloadDb[0]).toEqual({
    sub_sort: BUNDLE_B.sort,
    sub_url_query: BUNDLE_A.url,
  });
});

// Task #948 — the toast Undo (Task #911) is one-shot and dismissable;
// if the admin closes it (or it auto-expires) the only recovery used
// to be reopening Manage views and hunting for the now-archived
// bundle. This spec pins the persistent "Undo last patch" affordance
// inside the Manage views dialog: patch a single field via "Use
// prior", dismiss the toast, open Manage views, click the persistent
// undo, assert the live default is restored.
test("persistent 'Undo last patch' control in Manage views recovers from a 'Use prior' patch after the toast is dismissed", async ({ page }) => {
  await login(page);
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${SEED_VIEW_NAME}`))
    .toBeVisible({ timeout: 10_000 });

  // Reset history from the previous test so we start clean: BUNDLE_A
  // becomes the live default, then BUNDLE_B overwrites it. After the
  // second save the Manage views dialog will show one history row
  // (BUNDLE_A) and the live default (BUNDLE_B) — exactly the shape
  // the per-segment "Use prior" path expects.
  await q(
    `DELETE FROM webhook_default_view_history WHERE org_id = $1`,
    [fixtures.orgId],
  );
  await q(
    `DELETE FROM webhook_default_views WHERE org_id = $1`,
    [fixtures.orgId],
  );
  await page.reload();
  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });

  await applyBundleToToolbar(page, BUNDLE_A);
  await persistDefault(page);
  await applyBundleToToolbar(page, BUNDLE_B);
  await persistDefault(page);

  // Open Manage views, find the (single) history row, locate the
  // "Use prior" button for the URL segment.
  const openHistory1 = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await openHistory1).status()).toBe(200);

  const historyRows = page
    .getByTestId("block-default-view-history")
    .locator('[data-testid^="row-default-view-history-"]');
  await expect(historyRows).toHaveCount(1, { timeout: 10_000 });
  const firstRowTestId = (await historyRows.first().getAttribute("data-testid")) ?? "";
  const firstRowId = firstRowTestId.replace("row-default-view-history-", "");
  expect(firstRowId).toMatch(/^\d+$/);

  // The persistent dialog undo is hidden before any "Use prior"
  // patch has been applied — there's nothing to undo yet.
  await expect(
    page.getByTestId("button-undo-last-default-view-patch"),
  ).toHaveCount(0);

  const applySegment = page.getByTestId(
    `button-default-view-history-diff-segment-apply-subUrlQuery-${firstRowId}`,
  );
  await expect(applySegment).toBeVisible();

  const urlInput = page.getByTestId("input-filter-sub-url");
  await expect(urlInput).toHaveValue(BUNDLE_B.url);

  // Click "Use prior" on the URL segment. The dialog closes, the
  // patched bundle (BUNDLE_A.url + BUNDLE_B.sort) becomes the live
  // default, and the success toast carries a one-shot Undo action.
  const applyPutResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await applySegment.click();
  expect((await applyPutResp).status()).toBe(200);
  await expect(urlInput).toHaveValue(BUNDLE_A.url);

  // Dismiss the toast (simulates the admin closing it accidentally
  // or it auto-expiring) so the only remaining recovery path is the
  // dialog's persistent control.
  const toastUndo = page.getByTestId(
    "button-undo-default-view-history-diff-segment-apply-subUrlQuery",
  );
  await expect(toastUndo).toBeVisible({ timeout: 5_000 });
  // Toasts in this app render a close affordance with aria-label
  // "Close"; click whichever is on the same toast. If no close
  // button is exposed we fall back to dismissing every toast via
  // the Radix API hook (Escape on the toast viewport closes the
  // currently focused toast).
  const toastClose = page.getByRole("button", { name: /^close$/i }).first();
  if (await toastClose.count()) {
    await toastClose.click();
  } else {
    await page.keyboard.press("Escape");
  }
  await expect(toastUndo).toBeHidden({ timeout: 5_000 });

  // Capture the live default's updated_at after the patch — the
  // persistent undo must advance it again with a fresh PUT.
  const afterPatch = await q<{ updated_at: Date }>(
    `SELECT updated_at FROM webhook_default_views
     WHERE org_id = $1 AND user_id = $2`,
    [fixtures.orgId, fixtures.userId],
  );
  expect(afterPatch).toHaveLength(1);
  const afterPatchMs = new Date(afterPatch[0].updated_at).getTime();

  // Reopen Manage views — the persistent "Undo last patch" affordance
  // must now render in the history block header.
  const openHistory2 = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await openHistory2).status()).toBe(200);

  const persistentUndo = page.getByTestId(
    "button-undo-last-default-view-patch",
  );
  await expect(persistentUndo).toBeVisible({ timeout: 10_000 });
  await expect(persistentUndo).toHaveAttribute(
    "data-undo-field",
    "subUrlQuery",
  );

  // Click it. The dialog closes, a fresh PUT rolls the live default
  // back to BUNDLE_B, and the toolbar URL snaps back accordingly.
  const undoPutResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view")
      && !r.url().includes("/history")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await persistentUndo.click();
  expect((await undoPutResp).status()).toBe(200);

  await expect(page.getByTestId("button-manage-saved-views")).toBeVisible({
    timeout: 5_000,
  });
  await expect(urlInput).toHaveValue(BUNDLE_B.url);

  // The DB live default is BUNDLE_B again, and updated_at advanced
  // past the post-patch watermark (proves the dialog undo issued a
  // real PUT, not just an optimistic local rollback).
  await expect.poll(
    async () => {
      const r = await q<{
        sub_sort: string | null;
        sub_url_query: string;
        updated_at: Date;
      }>(
        `SELECT sub_sort, sub_url_query, updated_at FROM webhook_default_views
         WHERE org_id = $1 AND user_id = $2`,
        [fixtures.orgId, fixtures.userId],
      );
      return r[0] ? {
        sub_sort: r[0].sub_sort,
        sub_url_query: r[0].sub_url_query,
        advanced: new Date(r[0].updated_at).getTime() > afterPatchMs,
      } : null;
    },
    { timeout: 10_000 },
  ).toEqual({
    sub_sort: BUNDLE_B.sort,
    sub_url_query: BUNDLE_B.url,
    advanced: true,
  });

  // Reopen Manage views — the persistent control must be gone now
  // that the patch has been undone (lastPriorPatch was cleared on
  // click, and even if it weren't the live default no longer
  // matches the tracked patched bundle).
  const openHistory3 = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await openHistory3).status()).toBe(200);
  await expect(
    page.getByTestId("button-undo-last-default-view-patch"),
  ).toHaveCount(0);
});
