import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// Task #867 — lock in that PIN / REORDER of a shared chip is SILENT:
// it must never write a shared-view audit event, so the chip's
// original author never gets a heads-up in their shared-view events
// panel for a teammate merely re-arranging their own pinned-shared
// block.
//
// Why this guarantee matters and why it needs an e2e test:
//
//   * Pinning + reordering a shared chip is per-user PREFERENCE state
//     (`webhook_shared_view_prefs`). It changes nothing about the
//     underlying shared view, so the author has no reason to be
//     notified. By contrast, an EDIT or DELETE of a shared chip DOES
//     fire `recordSharedViewEvent` (see public-api.ts) because those
//     change the shared row everyone else sees.
//   * That "pin/reorder is silent" property is load-bearing for the
//     author's notifications staying quiet, but it lives implicitly in
//     the ABSENCE of a `recordSharedViewEvent` call on the
//     shared-prefs / shared-prefs-order routes. A refactor that added
//     an audit write to those routes (e.g. "log every prefs change")
//     would spam every author every time a teammate tidied their chip
//     row, and nothing today would catch it.
//
// The neighbouring `webhook-subs-pinned-shared-reorder-branch-admin`
// spec proves the branch_admin teammate CAN pin + reorder and that the
// reorder is per-user isolated. This spec layers the orthogonal
// notifications-silence guarantee on top of that same flow:
//
//   1. A branch_admin teammate pins both shared chips and reorders
//      their pinned-shared block (the exact silent flow).
//   2. DB tripwire: NO `webhook_shared_view_events` row exists for the
//      org afterward — the strongest proof that pin/reorder wrote
//      nothing.
//   3. UI tripwire: the original AUTHOR logs in and their shared-view
//      events panel shows the explicit empty state — no rows for the
//      pin/reorder actions.
//   4. Sanity tripwire (so test #3 isn't a false pass against a broken
//      panel): a peer org_admin DELETES one shared chip, and the same
//      author's panel THEN surfaces the "Deleted" row. This proves the
//      panel is wired and renders real events — pin/reorder is silent,
//      the panel is not broken.

const TAG = `whpne${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const AUTHOR_USERNAME = `${TAG}-author`;
const TEAMMATE_USERNAME = `${TAG}-mate`;
const PEER_USERNAME = `${TAG}-peer`;
const PEER_FULL_NAME = `${TAG} Peer`;
// Lexical Alpha < Bravo so the unpinned-shared bucket order is
// deterministic before the teammate starts pinning.
const VIEW_ALPHA = `Alpha ${TAG}`;
const VIEW_BRAVO = `Bravo ${TAG}`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  authorUserId?: number;
  teammateUserId?: number;
  peerUserId?: number;
  subscriptionId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

// Abort every long-lived SSE stream the page opens. The Webhook
// Subscriptions page subscribes to ~6 EventSource streams
// (saved-views events, subscriptions, audit-history filters, physio
// inbox ×2, admin alerts) which saturates the browser's 6-connection
// HTTP/1.1 pool per origin. Under that saturation a subsequent
// one-shot request (here: the peer's DELETE) can't get a connection
// and hangs indefinitely with no response. This spec drives every
// assertion off explicit fetches / reloads — it never needs the
// realtime push — so aborting the streams up front keeps the
// connection pool free. Must be installed BEFORE navigation.
async function blockStreams(page: Page): Promise<void> {
  await page.route(
    (u) => u.pathname.endsWith("/stream"),
    (route) => route.abort(),
  );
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

  // Pre-create the webhook tables before the spec runs — the API
  // server bootstraps them lazily on first hit, which would race our
  // SQL seed below if Playwright wins the boot race. Mirrors the
  // pattern used in the other webhook specs.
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
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_events (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL,
      actor_user_id   INTEGER NOT NULL,
      actor_name      TEXT,
      view_name       TEXT NOT NULL,
      action          TEXT NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // The AUTHOR is an org_admin (only org/super admins can AUTHOR
  // shared chips — Task #298). They own the two shared chips and are
  // the user whose notifications inbox we're asserting stays quiet.
  const [{ id: authorUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, AUTHOR_USERNAME, PASSWORD_HASH, `${TAG} Author`, branchId],
  );
  fixtures.authorUserId = authorUserId;

  // The TEAMMATE is a branch_admin — they CAN pin shared chips for
  // themselves and reorder their own pinned-shared block, but they
  // can't author/edit/delete shared chips. Pin + reorder is exactly
  // the silent flow this spec locks in.
  const [{ id: teammateUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, TEAMMATE_USERNAME, PASSWORD_HASH, `${TAG} Mate`, branchId],
  );
  fixtures.teammateUserId = teammateUserId;

  // The PEER is a second org_admin used only by the sanity tripwire:
  // they DELETE a shared chip (allowed for any org admin, Task #298),
  // which DOES fire `recordSharedViewEvent` and so must surface in the
  // author's panel — proving the panel isn't simply broken/empty.
  const [{ id: peerUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, PEER_USERNAME, PASSWORD_HASH, PEER_FULL_NAME, branchId],
  );
  fixtures.peerUserId = peerUserId;

  // One subscription so the page renders in a non-empty state — the
  // pinned-shared flow doesn't depend on it, but the page is friendlier
  // to interact with when the table isn't empty.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, `https://example.invalid/${TAG}/hook`, `whsec_${TAG}`, `{patient.created}`, authorUserId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Two SHARED chips authored by the author. Direct SQL keeps the spec
  // focused on the pin/reorder + notifications flow (the upsert path is
  // already covered by webhook-subs-saved-views-collision.spec.ts).
  // Seeding via SQL also means NO `updated` event is recorded for the
  // authoring itself, so the author's panel starts genuinely empty.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 0)`,
    [orgId, authorUserId, VIEW_ALPHA, "bytes_desc", "1.0", "", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 1)`,
    [orgId, authorUserId, VIEW_BRAVO, "rows_desc", "", "5", ""],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_shared_view_events WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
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
    for (const userId of [
      fixtures.authorUserId,
      fixtures.teammateUserId,
      fixtures.peerUserId,
    ]) {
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

// Count the shared-view audit events recorded for the seeded org. The
// org is created fresh in beforeAll and nothing seeds events, so this
// is 0 until a real edit/delete fires `recordSharedViewEvent`.
async function sharedViewEventCount(): Promise<number> {
  const [{ n }] = await q<{ n: number }>(
    `SELECT COUNT(*)::int AS n
       FROM webhook_shared_view_events
      WHERE org_id = $1`,
    [fixtures.orgId],
  );
  return n;
}

test("branch_admin teammate pinning + reordering shared chips records NO audit event and leaves the author's events panel empty", async ({ page }) => {
  await login(page, { username: TEAMMATE_USERNAME, password: PASSWORD });
  await blockStreams(page);
  await page.goto("/admin/webhooks");

  // Wait for the toolbar to render — the Active subscriptions card
  // sits below the create form so the initial paint can take a moment
  // on a cold dev server.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  // Both shared chips are visible to the teammate (scope='org') and
  // start unpinned.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`)).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO]);

  // ── Pin both chips, Alpha first then Bravo ──────────────────────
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
  await page.getByTestId("button-manage-saved-views").click();
  const dialog = page.getByTestId("dialog-manage-saved-views");
  await expect(dialog).toBeVisible({ timeout: 5_000 });

  await expect(page.getByTestId("block-pinned-shared-views")).toBeVisible({ timeout: 5_000 });
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO]);

  // Move Alpha down so the saved order actually changes.
  await page.getByTestId(`button-move-down-pinned-shared-${VIEW_ALPHA}`).click();
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_BRAVO, VIEW_ALPHA]);

  // Save — assert the reorder PUT lands successfully. Listen for the
  // response BEFORE clicking Save so we can't miss it.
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

  // ── DB tripwire: pin + reorder wrote NOTHING to the audit feed ──
  // The strongest, most direct assertion of the guarantee: neither
  // the pin PUTs (shared-prefs) nor the reorder PUT (shared-prefs-order)
  // may call `recordSharedViewEvent`. A regression that added an audit
  // write to either route would bump this count above 0 and spam the
  // author for every chip-row tidy-up.
  expect(await sharedViewEventCount()).toBe(0);

  // ── UI tripwire: the author's events panel is empty ─────────────
  // The original author logs in (fresh context) and opens their
  // shared-view events panel. With no edit/delete having happened —
  // only pin/reorder — the panel must show its explicit empty state,
  // i.e. NO row for the teammate's pin/reorder actions.
  const ctxAuthor = await page.context().browser()!.newContext();
  const authorPage = await ctxAuthor.newPage();
  try {
    await login(authorPage, { username: AUTHOR_USERNAME, password: PASSWORD });
    await blockStreams(authorPage);
    await authorPage.goto("/admin/webhooks");
    await expect(authorPage.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

    await expect(authorPage.getByTestId("card-shared-view-history")).toBeVisible({ timeout: 10_000 });
    // The empty-state node only renders once the history query has
    // resolved with zero rows (`!isLoading && length === 0 && !isError`),
    // so its visibility proves the fetch completed empty rather than
    // "not loaded yet".
    await expect(
      authorPage.getByTestId("text-shared-view-history-empty"),
    ).toBeVisible({ timeout: 10_000 });
    // And there are no audit rows at all, scoped to this run's chips.
    await expect(
      authorPage
        .locator('[data-testid^="row-shared-view-history-"]')
        .filter({ hasText: TAG }),
    ).toHaveCount(0);
  } finally {
    await ctxAuthor.close();
  }
});

test("sanity tripwire: a peer admin DELETE of a shared chip DOES surface in the author's events panel", async ({ browser }) => {
  // This guards against test #1 being a false pass — if the events
  // panel were simply broken (never rendered any row), the empty-state
  // assertion above would pass for the wrong reason. Here a real
  // delete by a peer admin (which DOES call recordSharedViewEvent)
  // must produce a visible "Deleted" row in the same author's panel.
  const ctxPeer: BrowserContext = await browser.newContext();
  const peerPage = await ctxPeer.newPage();
  const ctxAuthor: BrowserContext = await browser.newContext();
  const authorPage = await ctxAuthor.newPage();

  try {
    await Promise.all([
      login(peerPage, { username: PEER_USERNAME, password: PASSWORD }),
      login(authorPage, { username: AUTHOR_USERNAME, password: PASSWORD }),
    ]);

    await blockStreams(peerPage);
    // Peer deletes the Bravo shared chip via its chip-row X button.
    await peerPage.goto("/admin/webhooks");
    await expect(peerPage.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
    const chip = peerPage.getByTestId(`chip-saved-view-${VIEW_BRAVO}`);
    await expect(chip).toBeVisible({ timeout: 10_000 });
    const deleteButton = peerPage.getByTestId(`button-delete-saved-view-${VIEW_BRAVO}`);
    await expect(deleteButton).toBeVisible({ timeout: 5_000 });
    // Shared (org) chips open a one-step confirm dialog (Task #682)
    // before the DELETE fires — the X only opens the dialog, the
    // "Yes, remove for the org" action does the actual delete.
    await deleteButton.click();
    const confirmButton = peerPage.getByTestId("button-confirm-delete-shared-view");
    await expect(confirmButton).toBeVisible({ timeout: 5_000 });
    const deleteResp = peerPage.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/")
        && r.url().includes(encodeURIComponent(VIEW_BRAVO))
        && r.url().includes("scope=org")
        && r.request().method() === "DELETE",
      { timeout: 10_000 },
    );
    await confirmButton.click();
    const resp = await deleteResp;
    expect(resp.status()).toBe(200);

    // The delete fired exactly one broadcast audit event.
    expect(await sharedViewEventCount()).toBe(1);

    // The author opens their panel AFTER the delete and must see the
    // "Deleted" row for Bravo — confirming the panel renders real
    // events. (We reload-driven assert rather than relying on the
    // cross-context SSE timing, which the sibling history specs
    // already cover.)
    await blockStreams(authorPage);
    await authorPage.goto("/admin/webhooks");
    await expect(authorPage.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
    await expect(authorPage.getByTestId("card-shared-view-history")).toBeVisible({ timeout: 10_000 });

    const deletedRow = authorPage
      .locator('[data-testid^="row-shared-view-history-"]')
      .filter({ hasText: VIEW_BRAVO })
      .first();
    await expect(deletedRow).toBeVisible({ timeout: 10_000 });
    await expect(
      deletedRow.getByTestId(/^badge-shared-view-history-action-/),
    ).toHaveText(/Deleted/i);
    await expect(deletedRow).toContainText(PEER_FULL_NAME);

    // The empty-state copy is gone now that a real row exists.
    await expect(
      authorPage.getByTestId("text-shared-view-history-empty"),
    ).toHaveCount(0);
  } finally {
    await ctxPeer.close();
    await ctxAuthor.close();
  }
});
