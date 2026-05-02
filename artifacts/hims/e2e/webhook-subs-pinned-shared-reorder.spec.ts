import { test, expect, type Page } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// End-to-end coverage for the per-user pinned-shared reorder controls
// in the Manage views dialog (Task #319). The reorder API is already
// exercised by the integration suite — this spec locks in the
// browser-visible flow that admins actually drive:
//
//   1. An org admin creates two shared chips, pins both, opens
//      Manage views, and uses the Move-up/Move-down arrows to
//      reorder pinned shared chips. Saving persists the new order
//      and the chip row reflects it both immediately and after a
//      full reload (proves the round-trip lands on the server, not
//      just in optimistic local state).
//
//   2. A non-org-admin teammate (branch_admin) signing in to the
//      same org sees the shared chips as read-only — they show up
//      in the chip row with the shared-org icon, the "Share with my
//      org" toggle is hidden in the Save view dialog, and the
//      admin's per-user pin order does NOT bleed into their row
//      (pinning is per-user; the teammate's chips render in the
//      unpinned-shared bucket in author-set sort_order, with no
//      pinned-shared block in their Manage views dialog).

const TAG = `whps${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
const TEAMMATE_USERNAME = `${TAG}-mate`;
// View names carry the per-run TAG so they're unambiguous if a
// previous run leaked rows (the afterAll cleanup deletes them, but
// defensive). The lexical order Alpha < Bravo matters for the
// teammate's read-only assertion below — we want the natural
// "unpinned shared" order to be deterministic.
const VIEW_ALPHA = `Alpha ${TAG}`;
const VIEW_BRAVO = `Bravo ${TAG}`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminUserId?: number;
  teammateUserId?: number;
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

  // Make sure the webhook tables exist before we seed — the API
  // server bootstraps them lazily on first hit, which would race our
  // SQL seed below if Playwright wins the boot race.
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
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_prefs (
      org_id          INTEGER     NOT NULL,
      user_id         INTEGER     NOT NULL,
      name            TEXT        NOT NULL,
      hidden          BOOLEAN     NOT NULL DEFAULT false,
      pinned_at       TIMESTAMPTZ,
      pin_sort_order  INTEGER,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
  `);

  const [{ id: adminUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.adminUserId = adminUserId;

  // Branch-admin teammate so test 2 can assert the read-only side of
  // the flow: branch_admin can use shared chips but isn't permitted
  // to share their own (no isOrgAdmin → no "Share with my org"
  // toggle) and has no pinned-shared block in Manage views since
  // pinning is per-user.
  const [{ id: teammateUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, TEAMMATE_USERNAME, PASSWORD_HASH, `${TAG} Mate`, branchId],
  );
  fixtures.teammateUserId = teammateUserId;

  // One subscription so the table renders in a non-empty state — the
  // pinned-shared flow doesn't depend on it, but the page is
  // friendlier to interact with when not in the empty state.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, `https://example.invalid/${TAG}/hook`, `whsec_${TAG}`, `{patient.created}`, adminUserId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Seed two SHARED chips authored by the admin. Doing this directly
  // in SQL — rather than driving the Save-view dialog twice — keeps
  // the spec focused on the reorder flow (the upsert path is already
  // covered by webhook-subs-saved-views-collision.spec.ts). Ordering
  // by created_at-then-name guarantees ALPHA renders before BRAVO in
  // the unpinned-shared bucket the teammate sees in test 2.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 0)`,
    [orgId, adminUserId, VIEW_ALPHA, "bytes_desc", "1.0", "", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 1)`,
    [orgId, adminUserId, VIEW_BRAVO, "rows_desc", "", "5", ""],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_shared_view_prefs WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    for (const userId of [fixtures.adminUserId, fixtures.teammateUserId]) {
      if (!userId) continue;
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Returns the chip names (`Alpha …`, `Bravo …`) from the chip row, in
// document order. Filters to the seeded TAG so unrelated chips left
// behind by other tests in the same dev DB can't pollute the
// assertion. The chip row uses `data-testid="chip-saved-view-<name>"`
// per the page implementation.
async function chipRowOrder(page: Page): Promise<string[]> {
  return page.evaluate((tag: string) => {
    const out: string[] = [];
    const els = document.querySelectorAll<HTMLElement>(
      '[data-testid^="chip-saved-view-"]',
    );
    els.forEach((el) => {
      const t = el.getAttribute("data-testid") ?? "";
      const name = t.replace(/^chip-saved-view-/, "");
      if (name.includes(tag)) out.push(name);
    });
    return out;
  }, TAG);
}

// Same idea but for the Manage views dialog's pinned-shared block —
// the rows there carry their own `row-pinned-shared-view-<name>`
// testid (see WebhookSubscriptions.tsx around line 4721).
async function pinnedSharedDialogOrder(page: Page): Promise<string[]> {
  return page.evaluate((tag: string) => {
    const out: string[] = [];
    const els = document.querySelectorAll<HTMLElement>(
      '[data-testid^="row-pinned-shared-view-"]',
    );
    els.forEach((el) => {
      const t = el.getAttribute("data-testid") ?? "";
      const name = t.replace(/^row-pinned-shared-view-/, "");
      if (name.includes(tag)) out.push(name);
    });
    return out;
  }, TAG);
}

test("org admin reorders pinned shared chips and the chip row reflects the new order after reload", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the toolbar to render — the Active subscriptions card
  // sits below the create form so the initial paint can take a moment
  // on a cold dev server.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  // Both seeded shared chips should be visible with the shared icon
  // before we start manipulating them.
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByTestId(`icon-shared-saved-view-${VIEW_ALPHA}`),
  ).toBeVisible();
  await expect(
    page.getByTestId(`icon-shared-saved-view-${VIEW_BRAVO}`),
  ).toBeVisible();

  // ── Pin both chips, Alpha first then Bravo ──────────────────────
  // Pin the chips one-by-one and wait for the optimistic update to
  // expose `data-pinned="1"` before pinning the next one. That
  // sequencing matters: the server assigns pin_sort_order = max+1 on
  // each pin, so pinning Alpha first then Bravo gives the natural
  // [Alpha, Bravo] start state we then reorder away from.
  await page.getByTestId(`button-pin-saved-view-${VIEW_ALPHA}`).click();
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`),
  ).toHaveAttribute("data-pinned", "1", { timeout: 10_000 });

  await page.getByTestId(`button-pin-saved-view-${VIEW_BRAVO}`).click();
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`),
  ).toHaveAttribute("data-pinned", "1", { timeout: 10_000 });

  // Confirm the chip row reflects the pin order [Alpha, Bravo] before
  // we start reordering — otherwise an unexpected "already reordered"
  // baseline would let the test pass for the wrong reason.
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO]);

  // ── Open Manage views and reorder pinned shared chips ───────────
  await page.getByTestId("button-manage-saved-views").click();
  const dialog = page.getByTestId("dialog-manage-saved-views");
  await expect(dialog).toBeVisible({ timeout: 5_000 });

  // The pinned-shared block only renders when the caller has at
  // least one pinned shared chip (Task #319). Both pins above mean
  // both chips should be listed here.
  await expect(
    page.getByTestId("block-pinned-shared-views"),
  ).toBeVisible({ timeout: 5_000 });
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO]);

  // Move Alpha down — the simpler arrow control rather than drag, since
  // Playwright's HTML5 drag-and-drop is brittle in headless mode and
  // the move-down handler shares the same `reorderPinnedSharedDraft`
  // path as the drag handle. The keyboard-drag path is already covered
  // by the component-level tests; this spec is about the end-to-end
  // network round-trip.
  await page.getByTestId(`button-move-down-pinned-shared-${VIEW_ALPHA}`).click();
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_BRAVO, VIEW_ALPHA]);

  // ── Save changes — assert the reorder PUT lands successfully ────
  // Listen for the network response BEFORE clicking Save so we can't
  // miss it. The dialog also fires the wholesale-replace POST for any
  // personal renames/reorders, but here only the pinned-shared order
  // changed so the PUT is the one that matters.
  const reorderResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/shared-prefs-order")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-views-save").click();
  const resp = await reorderResp;
  expect(resp.status()).toBe(200);

  // The dialog closes on save → savedViews refetches → chip row
  // re-renders with the new pin order. Poll because the close/save/
  // refetch sequence is async.
  await expect(dialog).toBeHidden({ timeout: 5_000 });
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_BRAVO, VIEW_ALPHA]);

  // ── DB confirms the per-user pin_sort_order persisted ───────────
  // The integration tests already cover the SQL math; we re-check
  // here only as a tripwire — if the wire format ever drifts (e.g.
  // the client posts the wrong key), the chip row could still look
  // right because of optimistic state, but the DB would be stale.
  const prefRows = await q<{ name: string; pin_sort_order: number | null }>(
    `SELECT name, pin_sort_order
       FROM webhook_shared_view_prefs
      WHERE org_id = $1 AND user_id = $2 AND pinned_at IS NOT NULL
      ORDER BY pin_sort_order ASC NULLS LAST`,
    [fixtures.orgId, fixtures.adminUserId],
  );
  expect(prefRows.map((r) => r.name)).toEqual([VIEW_BRAVO, VIEW_ALPHA]);

  // ── Full reload — chip row still in [Bravo, Alpha] order ────────
  // Clear the saved-views localStorage write-through cache so the
  // post-reload chip row can ONLY come from the server, not from a
  // stale optimistic snapshot. Otherwise the assertion would pass
  // even if the API call had been a no-op.
  await page.evaluate(() => {
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith("hims.webhookSubs.")) {
        window.localStorage.removeItem(k);
      }
    }
  });
  await page.reload();
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_BRAVO, VIEW_ALPHA]);
});

test("non-org-admin teammate sees the shared chips read-only — no share toggle, no pinned-shared block", async ({ page }) => {
  await login(page, { username: TEAMMATE_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  // Both shared chips are visible to the teammate — they're scoped
  // 'org' so every admin in the same org sees them. The shared
  // (Users) icon distinguishes them from personal chips.
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByTestId(`icon-shared-saved-view-${VIEW_ALPHA}`),
  ).toBeVisible();
  await expect(
    page.getByTestId(`icon-shared-saved-view-${VIEW_BRAVO}`),
  ).toBeVisible();

  // Pinning is per-user, so the admin's reorder above does NOT bleed
  // into the teammate's row. Their chip row falls back to the
  // unpinned-shared bucket, which orders by author-set
  // sort_order/created_at/name — i.e. the natural [Alpha, Bravo]
  // sequence the admin published in. Neither chip should carry the
  // pinned marker for this user.
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO]);
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`),
  ).toHaveAttribute("data-pinned", "0");
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`),
  ).toHaveAttribute("data-pinned", "0");

  // ── Save view dialog: no "Share with my org" toggle for non-orgadmin ─
  // Set a sort first so the Save button doesn't bail out on the empty-
  // filter guard inside commitSavedView.
  await page.getByTestId("button-sort-webhook-storage").click();
  await page.getByTestId("button-save-subs-view").click();
  await expect(page.getByTestId("input-saved-view-name")).toBeVisible({ timeout: 5_000 });
  // The share toggle is gated on `isOrgAdmin` (org_admin/super_admin
  // only). A branch_admin should never see it — sharing IS read-only
  // for them. Use locator + count rather than expect-not-visible so
  // the assertion is unambiguous about absence vs hidden-but-present.
  await expect(page.getByTestId("checkbox-saved-view-share")).toHaveCount(0);
  await expect(page.getByTestId("label-saved-view-share")).toHaveCount(0);
  await page.getByTestId("button-saved-view-cancel").click();

  // ── Manage views: no pinned-shared reorder block for the teammate ─
  // The teammate hasn't pinned anything, so the dialog should not
  // render the pinned-shared block at all. (The block is gated on
  // pinnedSharedDraftOrder.length > 0 — see WebhookSubscriptions.tsx
  // around line 4692.) That's the read-only side of the flow: only
  // the chips you've personally pinned can be reordered.
  //
  // Skip if the teammate has no saved views — the Manage views
  // button is hidden in that case (savedViews.length > 0 gate
  // around line 3432). The teammate has no personal views yet, but
  // the saved-views array also includes shared chips, so the
  // button SHOULD render. Asserting visibility first is the
  // tripwire — if the gate ever changes the rest of the test still
  // fails fast with a clear message.
  await expect(
    page.getByTestId("button-manage-saved-views"),
  ).toBeVisible({ timeout: 5_000 });
  await page.getByTestId("button-manage-saved-views").click();
  await expect(page.getByTestId("dialog-manage-saved-views")).toBeVisible({ timeout: 5_000 });
  await expect(
    page.getByTestId("block-pinned-shared-views"),
  ).toHaveCount(0);
});
