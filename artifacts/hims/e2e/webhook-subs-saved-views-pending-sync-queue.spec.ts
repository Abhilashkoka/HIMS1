import { test, expect, type Page, type Route } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// End-to-end coverage for the per-op saved-views retry queue on the
// webhooks admin page (Task #326). The headline regression Task #326
// closed: a later successful sync used to wipe the indicator AND the
// queued retry for an earlier still-failing op, so a reload silently
// dropped the failed op without a trace. The fix splits the queue
// into per-op entries, each with their own attempt counter, persisted
// to localStorage so they survive across reloads.
//
// This file locks that contract in by exercising every queued op
// type:
//
//   1. upsert       — the headline scenario from the task description.
//                     Save view A (POST 5xx), then save view B (200);
//                     A's chip must stay on screen, the inline
//                     indicator must stay visible with a pending count
//                     of 1, the popover details list must still carry
//                     A's row, the LS-persisted queue must still hold
//                     A's entry, the backoff timer must still fire (we
//                     observe `data-op-attempts` increment), and a
//                     full page reload must restore all of the above.
//   2. delete       — delete A (DELETE 5xx) then delete B (DELETE 200);
//                     A's chip must stay on screen (delete is non-
//                     optimistic), the queue entry must survive both
//                     B's success and a reload.
//   3. sharedPref   — pin a shared chip A (PUT 5xx) then pin a shared
//                     chip B (PUT 200); A's pin op must stay queued
//                     across B's success and a reload.
//   4. replace      — open the Manage views dialog, rename a personal
//                     chip and Save (POST {replace:true} → 5xx), then
//                     do an unrelated successful single-view upsert;
//                     the queued `replace` op must survive the cross-
//                     type success and a reload.
//
// Without this coverage a future refactor of the queue (e.g.
// collapsing per-op entries back into a single shared timer, or
// dropping the LS write-through) could quietly bring back the
// "earlier failure silently dropped" behaviour and we'd only find
// out from production noise.

const TAG = `whrq${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Same key the page uses for its LS write-through cache of the retry
// queue. Asserting against the LS payload directly (in addition to
// the popover row) is what proves the queue actually survives a
// reload — the popover assertion alone could be satisfied by a
// non-persistent queue that re-queues purely from optimistic state.
const SUB_PENDING_SYNC_KEY = "hims.webhookSubs.pendingSyncOps";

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

  // Bootstrap webhook tables before the API server has a chance to
  // race the browser. Mirrors what the saved-views-reload spec does
  // — both webhook_subscriptions and webhook_saved_views are created
  // lazily on first hit by the API, but we don't want to depend on
  // request ordering.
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
});

test.beforeEach(async () => {
  // Each test must start from an empty saved-views table so leaked
  // rows from a previous test (or from a prior run) can't change
  // which chips render on the page. We wipe both the per-user
  // personal rows AND any org-shared rows authored by anyone in our
  // org so the sharedPref test (Test 3) starts from a clean shared
  // pool too.
  if (fixtures.userId && fixtures.orgId) {
    await q(
      `DELETE FROM webhook_saved_views
         WHERE user_id = $1 OR (org_id = $2 AND scope = 'org')`,
      [fixtures.userId, fixtures.orgId],
    ).catch(() => undefined);
  }
});

test.afterAll(async () => {
  try {
    if (fixtures.userId && fixtures.orgId) {
      await q(
        `DELETE FROM webhook_saved_views
           WHERE user_id = $1 OR (org_id = $2 AND scope = 'org')`,
        [fixtures.userId, fixtures.orgId],
      ).catch(() => undefined);
    }
    // Every delete is wrapped in `.catch` so an FK constraint from
    // some unrelated audit-log table can't break the chain — a
    // single failure here leaves orphan rows in subsequent tables
    // and contaminates future runs of this spec (an org_admin from
    // a previous run can collide on TAG-derived constraints we
    // don't have here, but more importantly leaves the row count
    // on auth_users growing unboundedly).
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]).catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
});

// Wait for the saved-views toolbar to be ready to accept input. The
// "Save view" button is the canonical "page is hydrated" signal —
// it only renders once the auth + saved-views queries have settled.
async function waitToolbarReady(page: Page) {
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
}

// Read the LS-persisted retry queue. Returns null when the key is
// absent (queue is empty AND the write-through cache cleared the
// key). Used by the LS-survives-reload assertions in each test.
async function readPendingSyncOpsLS(page: Page): Promise<string | null> {
  return page.evaluate(
    (k) => window.localStorage.getItem(k),
    SUB_PENDING_SYNC_KEY,
  );
}

// Open the "Details" popover next to the inline indicator so the
// per-op rows become assertable. The popover is closed by default —
// trying to assert against `row-pending-sync-op-...` without opening
// it first would just time out.
async function openSyncOpsPopover(page: Page) {
  await page.getByTestId("button-show-pending-saved-views-sync-ops").click();
  await expect(page.getByTestId("popover-pending-saved-views-sync-ops"))
    .toBeVisible({ timeout: 5_000 });
}

// Save the current toolbar state as a personal saved view via the
// dialog. The dialog requires at least one of (sort, minMb, minRows,
// subUrlQuery) to be set — callers must arrange that themselves.
async function saveCurrentViewAs(page: Page, name: string) {
  await page.getByTestId("button-save-subs-view").click();
  const nameInput = page.getByTestId("input-saved-view-name");
  await expect(nameInput).toBeVisible({ timeout: 5_000 });
  await nameInput.fill(name);
  await page.getByTestId("button-saved-view-confirm").click();
}

test("upsert: a failed save A stays queued + visible after a successful save B, and survives a reload", async ({ page }) => {
  const VIEW_A = `A_${TAG}`;
  const VIEW_B = `B_${TAG}`;

  // Route handler: fail any single-view upsert whose body names
  // VIEW_A; let everything else continue. We deliberately NOT fail
  // wholesale-replace POSTs (the migration shape and the manage-
  // views replace shape both look like `{ ..., views: [...] }`) so
  // the saved-views GET refetch and the page's hydration can still
  // proceed unmolested.
  const failARoute = async (route: Route) => {
    const req = route.request();
    const body = req.postData() ?? "";
    if (req.method() === "POST" && /"replace"\s*:\s*true/.test(body)) {
      await route.continue();
      return;
    }
    if (
      req.method() === "POST"
      && body.includes(`"name":"${VIEW_A}"`)
      && !/"views"\s*:\s*\[/.test(body)
    ) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "boom" }),
      });
      return;
    }
    await route.continue();
  };
  await page.route(/\/api\/public-api\/webhooks\/saved-views/, failARoute);

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitToolbarReady(page);

  // commitSavedView refuses to save when no sort/filter is set —
  // set a filter so the dialog accepts the save. We use a numeric
  // filter input (always rendered in the toolbar) rather than the
  // storage-sort header (which only renders inside the table when
  // subscriptions exist) so this spec can run without seeding any
  // webhook_subscriptions rows.
  await page.getByTestId("input-filter-min-mb").fill("1");

  // ── Save view A — POST fails ───────────────────────────────────
  await saveCurrentViewAs(page, VIEW_A);

  // The optimistic insert puts A on screen immediately, the
  // mutation's onError queues an upsert retry, and the retry
  // surfaces the inline indicator with a pending count of 1.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`))
    .toBeVisible({ timeout: 10_000 });
  const indicator = page.getByTestId("status-saved-views-sync-failed");
  await expect(indicator).toBeVisible({ timeout: 10_000 });
  await expect(indicator).toHaveAttribute("data-pending-count", "1");

  // ── Save view B — POST succeeds ────────────────────────────────
  // Tweak a filter so B has a distinguishable combo from A. The
  // dialog opens fresh (cleared name field) and we save under VIEW_B.
  await page.getByTestId("input-filter-min-mb").fill("2");
  await saveCurrentViewAs(page, VIEW_B);

  // B's chip lands once its onSuccess merge resolves.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`))
    .toBeVisible({ timeout: 10_000 });

  // ── Headline assertions: A's failure was NOT dropped by B's success
  // A is still on screen (optimistic preserved by mergeSavedViews).
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`)).toBeVisible();
  // The indicator is still visible and still shows exactly one
  // pending op — only A is queued, B's onSuccess cleared its own
  // (never-queued) entry but did NOT touch A's.
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAttribute("data-pending-count", "1");

  // The popover details list carries A's row but NOT B's.
  await openSyncOpsPopover(page);
  const aRow = page.getByTestId(`row-pending-sync-op-upsert:${VIEW_A}|user`);
  await expect(aRow).toBeVisible();
  await expect(
    page.getByTestId(`row-pending-sync-op-upsert:${VIEW_B}|user`),
  ).toHaveCount(0);

  // The LS queue snapshot still holds A. This is the load-bearing
  // assertion for "survives a reload" — without LS persistence the
  // chip + indicator could re-derive purely from optimistic state
  // but the queue itself would be lost.
  const lsAfterB = await readPendingSyncOpsLS(page);
  expect(lsAfterB).not.toBeNull();
  expect(lsAfterB).toContain(`upsert:${VIEW_A}|user`);
  expect(lsAfterB).not.toContain(`upsert:${VIEW_B}|user`);

  // The backoff retry actually fires — observe `data-op-attempts`
  // tick past 0 within the first backoff window (4_000ms initial,
  // doubling). A regression that nuked the timer along with the LS
  // entry would leave attempts at 0 forever.
  await expect.poll(
    () => aRow.getAttribute("data-op-attempts"),
    {
      timeout: 15_000,
      message: "the queued retry for A should fire and bump its attempt counter",
    },
  ).not.toBe("0");

  // ── Reload — queue + indicator + chip A survive ─────────────────
  // Task #900: the mount reconciliation now re-marks saved-view rows
  // as __optimistic when their name+scope matches a pending upsert in
  // the retry queue, so chip A is restored on reload — not just the
  // indicator and popover. View B's chip is still around because B
  // exists on the server.
  await page.reload();
  await waitToolbarReady(page);

  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`))
    .toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`))
    .toBeVisible({ timeout: 10_000 });
  const indicatorAfterReload = page.getByTestId("status-saved-views-sync-failed");
  await expect(indicatorAfterReload).toBeVisible({ timeout: 10_000 });
  await expect(indicatorAfterReload).toHaveAttribute("data-pending-count", "1");
  await openSyncOpsPopover(page);
  await expect(
    page.getByTestId(`row-pending-sync-op-upsert:${VIEW_A}|user`),
  ).toBeVisible();
  const lsAfterReload = await readPendingSyncOpsLS(page);
  expect(lsAfterReload).not.toBeNull();
  expect(lsAfterReload).toContain(`upsert:${VIEW_A}|user`);
});

test("delete: a failed delete of A stays queued + visible after a successful delete of B, and survives a reload", async ({ page }) => {
  const VIEW_A = `Adel_${TAG}`;
  const VIEW_B = `Bdel_${TAG}`;

  // Pre-seed two personal saved views so the chips render server-
  // hydrated (no optimistic flag) before we exercise the delete path.
  // Without this, deleting A would have nothing to operate on.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, 'bytes_desc', '', '', '', 'user'),
            ($1, $2, $4, 'rows_desc',  '', '', '', 'user')`,
    [fixtures.orgId, fixtures.userId, VIEW_A, VIEW_B],
  );

  // Fail DELETE for A; let B's DELETE (and every other request)
  // continue. Matching by URL path keeps the handler oblivious to
  // request bodies (DELETE has none).
  const delARe = new RegExp(
    `/api/public-api/webhooks/saved-views/${VIEW_A}(?:\\?|$)`,
  );
  await page.route(/\/api\/public-api\/webhooks\/saved-views/, async (route) => {
    const req = route.request();
    if (req.method() === "DELETE" && delARe.test(req.url())) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "boom" }),
      });
      return;
    }
    await route.continue();
  });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitToolbarReady(page);

  // Both chips hydrate from the server.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`))
    .toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`)).toBeVisible();

  // ── Delete A — DELETE fails, op queues ─────────────────────────
  // The chip's X (button-delete-saved-view-<name>) calls
  // deleteSavedView which dispatches the mutation directly (no
  // window.confirm for personal chips), so we don't need to
  // intercept any browser dialog here.
  await page.getByTestId(`button-delete-saved-view-${VIEW_A}`).click();
  const indicator = page.getByTestId("status-saved-views-sync-failed");
  await expect(indicator).toBeVisible({ timeout: 10_000 });
  await expect(indicator).toHaveAttribute("data-pending-count", "1");

  // delete is non-optimistic — the chip stays on screen until the
  // retry actually lands a 200, which by design lets the admin see
  // what's still pending.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`)).toBeVisible();

  // ── Delete B — DELETE succeeds, op clears ─────────────────────
  await page.getByTestId(`button-delete-saved-view-${VIEW_B}`).click();
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`))
    .toHaveCount(0, { timeout: 10_000 });

  // ── Headline assertions: A's queued delete was NOT dropped by B
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`)).toBeVisible();
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAttribute("data-pending-count", "1");

  await openSyncOpsPopover(page);
  await expect(
    page.getByTestId(`row-pending-sync-op-delete:${VIEW_A}|user`),
  ).toBeVisible();
  await expect(
    page.getByTestId(`row-pending-sync-op-delete:${VIEW_B}|user`),
  ).toHaveCount(0);

  const lsAfterB = await readPendingSyncOpsLS(page);
  expect(lsAfterB).not.toBeNull();
  expect(lsAfterB).toContain(`delete:${VIEW_A}|user`);
  expect(lsAfterB).not.toContain(`delete:${VIEW_B}|user`);

  // ── Reload — queue + chip restore ─────────────────────────────
  await page.reload();
  await waitToolbarReady(page);
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`))
    .toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`)).toHaveCount(0);
  const indicatorAfterReload = page.getByTestId("status-saved-views-sync-failed");
  await expect(indicatorAfterReload).toBeVisible({ timeout: 10_000 });
  await expect(indicatorAfterReload).toHaveAttribute("data-pending-count", "1");
  await openSyncOpsPopover(page);
  await expect(
    page.getByTestId(`row-pending-sync-op-delete:${VIEW_A}|user`),
  ).toBeVisible();
});

test("sharedPref: a failed pin on shared A stays queued + visible after a successful pin on shared B, and survives a reload", async ({ page }) => {
  const VIEW_A = `Asp_${TAG}`;
  const VIEW_B = `Bsp_${TAG}`;

  // Pre-seed two ORG-SHARED views authored by us. The pin/hide
  // toggles on the chip render only for shared chips (the route
  // layer also enforces shared scope), so personal seeds wouldn't
  // exercise the sharedPrefMut code path at all.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, 'bytes_desc', '', '', '', 'org'),
            ($1, $2, $4, 'rows_desc',  '', '', '', 'org')`,
    [fixtures.orgId, fixtures.userId, VIEW_A, VIEW_B],
  );

  // Fail PUT for A's shared-prefs; let B's PUT (and everything
  // else) continue. Path-only match — sharedPrefMut PUTs to
  // /shared-prefs/<name>.
  const prefARe = new RegExp(
    `/api/public-api/webhooks/saved-views/shared-prefs/${VIEW_A}(?:\\?|$)`,
  );
  await page.route(/\/api\/public-api\/webhooks\/saved-views/, async (route) => {
    const req = route.request();
    if (req.method() === "PUT" && prefARe.test(req.url())) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "boom" }),
      });
      return;
    }
    await route.continue();
  });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitToolbarReady(page);

  // Both shared chips hydrate; their pin button renders because
  // they're scope='org'.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`))
    .toHaveAttribute("data-scope", "org", { timeout: 10_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`))
    .toHaveAttribute("data-scope", "org");

  // ── Pin A — PUT fails, op queues ──────────────────────────────
  await page.getByTestId(`button-pin-saved-view-${VIEW_A}`).click();
  const indicator = page.getByTestId("status-saved-views-sync-failed");
  await expect(indicator).toBeVisible({ timeout: 10_000 });
  await expect(indicator).toHaveAttribute("data-pending-count", "1");

  // ── Pin B — PUT succeeds, B's pin lands ───────────────────────
  await page.getByTestId(`button-pin-saved-view-${VIEW_B}`).click();
  // B's pin reflected in DOM: the chip flips data-pinned="1" and
  // the toggle button switches to the unpin variant.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`))
    .toHaveAttribute("data-pinned", "1", { timeout: 10_000 });
  await expect(
    page.getByTestId(`button-unpin-saved-view-${VIEW_B}`),
  ).toBeVisible();

  // ── Headline assertions: A's queued pin was NOT dropped by B
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`)).toBeVisible();
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAttribute("data-pending-count", "1");

  await openSyncOpsPopover(page);
  // syncOpId for sharedPref pin = `sharedPref:<name>:p` (the
  // single-letter flag indicates which field set the op carries).
  await expect(
    page.getByTestId(`row-pending-sync-op-sharedPref:${VIEW_A}:p`),
  ).toBeVisible();
  await expect(
    page.getByTestId(`row-pending-sync-op-sharedPref:${VIEW_B}:p`),
  ).toHaveCount(0);

  const lsAfterB = await readPendingSyncOpsLS(page);
  expect(lsAfterB).not.toBeNull();
  expect(lsAfterB).toContain(`sharedPref:${VIEW_A}:p`);
  expect(lsAfterB).not.toContain(`sharedPref:${VIEW_B}:p`);

  // ── Reload — queue restores ───────────────────────────────────
  await page.reload();
  await waitToolbarReady(page);
  const indicatorAfterReload = page.getByTestId("status-saved-views-sync-failed");
  await expect(indicatorAfterReload).toBeVisible({ timeout: 10_000 });
  await expect(indicatorAfterReload).toHaveAttribute("data-pending-count", "1");
  await openSyncOpsPopover(page);
  await expect(
    page.getByTestId(`row-pending-sync-op-sharedPref:${VIEW_A}:p`),
  ).toBeVisible();
});

test("replace: a failed Manage-views save stays queued + visible after a successful unrelated upsert, and survives a reload", async ({ page }) => {
  const VIEW_A = `Arep_${TAG}`;
  const VIEW_B = `Brep_${TAG}`;
  // The unrelated successful upsert that proves a DIFFERENT op type
  // succeeding doesn't drop the earlier replace failure — Task #326's
  // bug class isn't limited to same-type races.
  const VIEW_C = `Crep_${TAG}`;

  // Pre-seed two personal views so the Manage views dialog has
  // something to rename. The dialog only renders entries for chips
  // that already exist (no add path).
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, 'bytes_desc', '', '', '', 'user'),
            ($1, $2, $4, 'rows_desc',  '', '', '', 'user')`,
    [fixtures.orgId, fixtures.userId, VIEW_A, VIEW_B],
  );

  // Fail any POST whose body carries `"replace":true` — that's the
  // wholesale-replace shape the Manage views Save uses. Single-view
  // upserts (the VIEW_C save below) are passed through.
  await page.route(/\/api\/public-api\/webhooks\/saved-views/, async (route) => {
    const req = route.request();
    const body = req.postData() ?? "";
    if (req.method() === "POST" && /"replace"\s*:\s*true/.test(body)) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "boom" }),
      });
      return;
    }
    await route.continue();
  });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await waitToolbarReady(page);

  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`))
    .toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`)).toBeVisible();

  // ── Open Manage views, rename A, Save → POST fails ─────────────
  await page.getByTestId("button-manage-saved-views").click();
  const renameInput = page.getByTestId(`input-rename-view-${VIEW_A}`);
  await expect(renameInput).toBeVisible({ timeout: 5_000 });
  await renameInput.fill(`${VIEW_A}_renamed`);
  await page.getByTestId("button-manage-views-save").click();

  const indicator = page.getByTestId("status-saved-views-sync-failed");
  await expect(indicator).toBeVisible({ timeout: 10_000 });
  await expect(indicator).toHaveAttribute("data-pending-count", "1");

  // ── Save view C — single-view upsert succeeds (no replace shape)
  // Set a filter so commitSavedView accepts the save (it refuses
  // when no sort/filter is active). We use the toolbar filter input
  // rather than the storage-sort header so we don't depend on any
  // webhook_subscriptions row being present.
  await page.getByTestId("input-filter-min-mb").fill("3");
  await saveCurrentViewAs(page, VIEW_C);
  await expect(page.getByTestId(`chip-saved-view-${VIEW_C}`))
    .toBeVisible({ timeout: 10_000 });

  // ── Headline assertions: replace op survives the cross-type success
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAttribute("data-pending-count", "1");

  await openSyncOpsPopover(page);
  // syncOpId for replace is just the literal string "replace" (no
  // per-name identity — replace is wholesale).
  await expect(
    page.getByTestId("row-pending-sync-op-replace"),
  ).toBeVisible();

  const lsAfterC = await readPendingSyncOpsLS(page);
  expect(lsAfterC).not.toBeNull();
  expect(lsAfterC).toContain(`"id":"replace"`);
  expect(lsAfterC).not.toContain(`upsert:${VIEW_C}|user`);

  // ── Reload — queue restores ───────────────────────────────────
  await page.reload();
  await waitToolbarReady(page);
  const indicatorAfterReload = page.getByTestId("status-saved-views-sync-failed");
  await expect(indicatorAfterReload).toBeVisible({ timeout: 10_000 });
  await expect(indicatorAfterReload).toHaveAttribute("data-pending-count", "1");

  // Task #1031: the queued replace's renamed chip must stay visible
  // after the reload, not revert to the server-side (pre-rename) name
  // while the retry is still failing. Before this fix, the mount
  // refetch (which still carries the un-renamed VIEW_A from the server,
  // since the replace POST never landed) would clobber the optimistic
  // rename and the admin would see VIEW_A reappear.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}_renamed`))
    .toBeVisible({ timeout: 10_000 });
  // The pre-rename name must NOT reappear — the wholesale personal
  // replace renamed it away, so the stale server row is suppressed.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_A}`)).toHaveCount(0);
  // The untouched personal chips (the unrenamed B and the separately
  // upserted C) remain visible alongside the renamed one.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_B}`)).toBeVisible();
  await expect(page.getByTestId(`chip-saved-view-${VIEW_C}`)).toBeVisible();

  await openSyncOpsPopover(page);
  await expect(
    page.getByTestId("row-pending-sync-op-replace"),
  ).toBeVisible();
});
