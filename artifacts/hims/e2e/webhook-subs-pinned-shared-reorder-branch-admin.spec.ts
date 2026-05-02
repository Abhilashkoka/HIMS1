import { test, expect, type Page } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// End-to-end coverage for the per-user pinned-shared reorder flow as
// driven by a NON-org-admin teammate (Task #348).
//
// The neighbouring `webhook-subs-pinned-shared-reorder.spec.ts` covers
// the org-admin author's reorder flow and the branch-admin's
// fully-read-only view (no Share toggle, no pinned-shared block when
// the teammate hasn't pinned anything).
//
// What's NOT covered there — and what this spec locks in:
//
//   1. A branch_admin teammate CAN pin existing shared chips for
//      themselves, even though they can't AUTHOR shared chips. The
//      "Share with my org" toggle is org-admin-gated, but the pin
//      affordance on the chip row is not — pinning is per-user
//      preference state, written to `webhook_shared_view_prefs`
//      keyed on (org_id, user_id, name).
//
//   2. Once the teammate has at least one pinned shared chip, the
//      Manage views dialog DOES render the pinned-shared block for
//      them and the Move-up/Move-down arrow controls are enabled —
//      the gate is per-pin-count (`pinnedSharedDraftOrder.length > 0`),
//      not per-role. So branch_admin teammates get the same reorder
//      controls in their own block.
//
//   3. The teammate's reorder save lands ONLY in their own
//      `webhook_shared_view_prefs` row — an org-admin in the same org
//      who pinned the same chips earlier still sees their own,
//      independent pin order on reload. This is the cross-user
//      isolation guarantee the per-user PK on
//      `webhook_shared_view_prefs (org_id, user_id, name)` is supposed
//      to enforce.

const TAG = `whpsba${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
const TEAMMATE_USERNAME = `${TAG}-mate`;
// Lexical Alpha < Bravo so the unpinned-shared bucket order is
// deterministic before either user starts pinning.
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

  // Org admin authors the shared chips — branch_admin can't author
  // shared views (Task #298), so we still need an org_admin in the
  // org to provide the chips the teammate will pin.
  const [{ id: adminUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.adminUserId = adminUserId;

  const [{ id: teammateUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, TEAMMATE_USERNAME, PASSWORD_HASH, `${TAG} Mate`, branchId],
  );
  fixtures.teammateUserId = teammateUserId;

  // One subscription so the page renders in a non-empty state — the
  // pinned-shared flow doesn't depend on it, but the page is friendlier
  // to interact with when the table isn't empty.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, `https://example.invalid/${TAG}/hook`, `whsec_${TAG}`, `{patient.created}`, adminUserId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Two SHARED chips authored by the admin. Direct SQL keeps the spec
  // focused on the reorder flow (the upsert path is already covered
  // by webhook-subs-saved-views-collision.spec.ts).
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

  // Pre-seed the ADMIN's per-user pin state directly in
  // webhook_shared_view_prefs as if they had pinned Alpha then Bravo
  // in the chip row. We assert later that this state is untouched
  // when the teammate reorders their own pinned-shared block — proving
  // the per-user PK isolates writes between teammates.
  //
  // Distinct pinned_at timestamps so any tiebreaker fall-through still
  // yields the [Alpha, Bravo] order we expect.
  await q(
    `INSERT INTO webhook_shared_view_prefs
       (org_id, user_id, name, hidden, pinned_at, pin_sort_order, updated_at)
     VALUES
       ($1, $2, $3, false, NOW() - INTERVAL '2 minutes', 0, NOW()),
       ($1, $2, $4, false, NOW() - INTERVAL '1 minute',  1, NOW())`,
    [orgId, adminUserId, VIEW_ALPHA, VIEW_BRAVO],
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
// assertion.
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

// Same idea but for the Manage views dialog's pinned-shared block.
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

test("branch_admin teammate pins both shared chips, reorders their pinned-shared block, and the chip row reflects the new order after reload", async ({ page }) => {
  await login(page, { username: TEAMMATE_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the toolbar to render — the Active subscriptions card
  // sits below the create form so the initial paint can take a moment
  // on a cold dev server.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  // Both shared chips are visible to the teammate (scope='org' so
  // every admin in the org sees them) with the shared-org icon.
  // Neither carries the pinned marker yet — the admin's pre-seeded
  // pin state is per-user and does NOT bleed into the teammate's row.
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
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`),
  ).toHaveAttribute("data-pinned", "0");
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`),
  ).toHaveAttribute("data-pinned", "0");

  // Baseline chip row before the teammate pins anything: unpinned
  // shared bucket in author-set sort_order — i.e. [Alpha, Bravo].
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO]);

  // ── Pin both chips, Alpha first then Bravo ──────────────────────
  // Sequenced so the server's "pin_sort_order = max+1" assignment
  // gives the teammate the natural [Alpha, Bravo] start state — the
  // baseline we then reorder away from.
  await page.getByTestId(`button-pin-saved-view-${VIEW_ALPHA}`).click();
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`),
  ).toHaveAttribute("data-pinned", "1", { timeout: 10_000 });

  await page.getByTestId(`button-pin-saved-view-${VIEW_BRAVO}`).click();
  await expect(
    page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`),
  ).toHaveAttribute("data-pinned", "1", { timeout: 10_000 });

  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO]);

  // ── Open Manage views and reorder the pinned-shared block ───────
  // The pinned-shared block is gated on
  // `pinnedSharedDraftOrder.length > 0`, NOT on role — so a
  // branch_admin who has pinned at least one shared chip should see
  // the same reorder controls as an org_admin.
  await page.getByTestId("button-manage-saved-views").click();
  const dialog = page.getByTestId("dialog-manage-saved-views");
  await expect(dialog).toBeVisible({ timeout: 5_000 });

  await expect(
    page.getByTestId("block-pinned-shared-views"),
  ).toBeVisible({ timeout: 5_000 });
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO]);

  // Move Alpha down — same arrow-control path the org-admin spec
  // exercises. The keyboard-drag path is covered by component tests;
  // this spec is about the cross-user network round-trip.
  await page.getByTestId(`button-move-down-pinned-shared-${VIEW_ALPHA}`).click();
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_BRAVO, VIEW_ALPHA]);

  // ── Save — assert the reorder PUT lands successfully ────────────
  // Listen for the response BEFORE clicking Save so we can't miss it.
  const reorderResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/shared-prefs-order")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-views-save").click();
  const resp = await reorderResp;
  expect(resp.status()).toBe(200);

  await expect(dialog).toBeHidden({ timeout: 5_000 });
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_BRAVO, VIEW_ALPHA]);

  // ── DB confirms per-user isolation ──────────────────────────────
  // The teammate's prefs row reflects the reorder…
  const teammateRows = await q<{ name: string; pin_sort_order: number | null }>(
    `SELECT name, pin_sort_order
       FROM webhook_shared_view_prefs
      WHERE org_id = $1 AND user_id = $2 AND pinned_at IS NOT NULL
      ORDER BY pin_sort_order ASC NULLS LAST`,
    [fixtures.orgId, fixtures.teammateUserId],
  );
  expect(teammateRows.map((r) => r.name)).toEqual([VIEW_BRAVO, VIEW_ALPHA]);

  // …while the admin's pre-seeded prefs row is unchanged. This is
  // the tripwire for a regression where reorderPinnedSharedViews
  // accidentally widens its WHERE clause beyond (org_id, user_id).
  const adminRows = await q<{ name: string; pin_sort_order: number | null }>(
    `SELECT name, pin_sort_order
       FROM webhook_shared_view_prefs
      WHERE org_id = $1 AND user_id = $2 AND pinned_at IS NOT NULL
      ORDER BY pin_sort_order ASC NULLS LAST`,
    [fixtures.orgId, fixtures.adminUserId],
  );
  expect(adminRows.map((r) => r.name)).toEqual([VIEW_ALPHA, VIEW_BRAVO]);

  // ── Full reload — chip row stays in [Bravo, Alpha] order ────────
  // Clear the saved-views localStorage write-through cache so the
  // post-reload chip row can ONLY come from the server, not from a
  // stale optimistic snapshot.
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

test("org admin in the same org still sees their own untouched pin order after the teammate reorders", async ({ browser }) => {
  // Use a fresh browser context so the org admin's session doesn't
  // collide with the teammate's session from the previous test.
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
    await page.goto("/admin/webhooks");

    await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

    // Both chips are pinned for the admin (pre-seeded in beforeAll),
    // and the chip row reflects the admin's OWN pin order
    // [Alpha, Bravo] — completely independent of the teammate's
    // post-save order [Bravo, Alpha] above.
    await expect(
      page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`),
    ).toHaveAttribute("data-pinned", "1", { timeout: 10_000 });
    await expect(
      page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`),
    ).toHaveAttribute("data-pinned", "1", { timeout: 10_000 });
    await expect
      .poll(() => chipRowOrder(page), { timeout: 10_000 })
      .toEqual([VIEW_ALPHA, VIEW_BRAVO]);

    // Manage views also shows the admin's own [Alpha, Bravo] order
    // in the pinned-shared block — proves the listSavedViews
    // per-user filter on `webhook_shared_view_prefs` doesn't bleed
    // the teammate's reorder into the admin's draft state.
    await page.getByTestId("button-manage-saved-views").click();
    await expect(
      page.getByTestId("dialog-manage-saved-views"),
    ).toBeVisible({ timeout: 5_000 });
    await expect(
      page.getByTestId("block-pinned-shared-views"),
    ).toBeVisible({ timeout: 5_000 });
    await expect
      .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
      .toEqual([VIEW_ALPHA, VIEW_BRAVO]);
  } finally {
    await context.close();
  }
});
