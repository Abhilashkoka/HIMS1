import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the shared-view PRESENCE indicator's
// resilience to a dropped SSE connection on the CLEAR side
// (Task #546). The neighbouring appearance reconnect spec
// (webhook-subs-shared-view-presence-reconnect.spec.ts) proves the
// "X is editing" badge LIGHTS UP on a teammate's chip when the editor
// joins while the teammate's SSE was briefly down. The mirror case —
// the badge correctly CLEARS on the teammate's chip after the editor
// closes their dialog while the teammate's SSE is briefly down — is
// the regression risk this spec covers.
//
// Why this matters: a regression here would leave admins staring at a
// stale "X is editing this shared view…" badge for an editor who
// walked away minutes ago, encouraging them to wait or hesitate
// before their own save when there's actually no conflict. The happy
// drain spec (webhook-subs-shared-view-presence.spec.ts) only proves
// the steady-state SSE drain — it never exercises the path where the
// teammate's stream missed the post-close presence frame and has to
// reconcile after reconnecting.
//
// The recovery is supposed to come from one of two paths, and we
// assert on the user-visible DOM with a budget wide enough to cover
// both — that way a regression in either path still fails the test:
//   * `sharedSseConnected → invalidateQueries(presenceQuery)` on
//     reconnect, which re-pulls GET /saved-views/presence. By that
//     point the editor's tab has already POSTed a DELETE
//     /saved-views/presence (the heartbeat useEffect cleanup fires
//     synchronously when `presencePingTarget` flips back to ""), so
//     the GET returns no editors for VIEW_NAME and the snapshot
//     effect drops the slot from the local presence map.
//   * The 12s server-side TTL sweep (PRESENCE_TTL ≈ 12s, sweep tick
//     ≈ 5s, so up to ~17s end-to-end) — even if the explicit DELETE
//     never reached the server (e.g. transient 5xx) the editor's
//     heartbeat has stopped pinging, so the entry ages out and the
//     server emits an empty editor list which admin B's freshly
//     re-attached stream forwards.
//
// What this spec proves end-to-end:
//   1. While admin B's SSE is dead, the indicator they observed
//      before the drop does NOT clear on its own — the steady-state
//      SSE-driven clear path can't sneak in and trivially pass the
//      assertion below. (Sanity guard.)
//   2. Once admin B's SSE re-attaches, the chip presence indicator
//      for VIEW_NAME drains within ~20s, and the chip's
//      data-editing flag flips back to "0".
//
// We can't reproduce this at the unit-test layer because the SSE
// client and the React-Query refetch loop are both stubbed there;
// the bug surfaces only when the real EventSource, the real retry
// timer, the real /events/stream endpoint, the real /presence
// DELETE route, and the real GET /presence snapshot all interact.
//
// Harness mechanics (lifted verbatim from the appearance reconnect
// spec so any future adjustment can be made in one place if the two
// specs are unified): an init script wraps `window.EventSource` so
// Playwright can capture every instance the page constructs and
// synthesize an `error` event on demand. The synthesised error
// fires the app's `onerror` handler, which closes the socket, flips
// `sharedSseConnected` to false, and schedules the exponential-
// backoff retry. We separately install a `page.route` that aborts
// any future SSE handshake so the retry attempts can't sneak the
// connection back up while we're verifying the "indicator stays lit
// while SSE is down" guard.

const TAG = `whpcc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;
// View name carries the per-run TAG so the chip + presence row are
// identifiable even if the dev DB has leftover state.
const VIEW_NAME = `Presence Drain Reconnect ${TAG}`;
// Seed values both admins hydrate to once the chip is applied.
const SEED_MIN_MB = "4.5";
const SEED_MIN_ROWS = "11";

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminAId?: number;
  adminBId?: number;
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

  // Pre-create the webhook tables before the spec runs — the API
  // server bootstraps them lazily on first hit, which would race the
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
      id           BIGSERIAL,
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

  // Two org-admins in the same org/branch:
  //   * Same org → both pass the SSE tenant filter
  //     (evtOrgId === callerOrgId) so admin A's presence push reaches
  //     admin B's stream.
  //   * Distinct user ids → the client-side `otherEditorsFor` filter
  //     (which strips the caller's own row out of `sharedViewPresence`)
  //     doesn't suppress admin A's editor entry when admin B reads it.
  const [{ id: adminAId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_A_USERNAME, PASSWORD_HASH, ADMIN_A_FULL_NAME, branchId],
  );
  fixtures.adminAId = adminAId;
  const [{ id: adminBId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_B_USERNAME, PASSWORD_HASH, ADMIN_B_FULL_NAME, branchId],
  );
  fixtures.adminBId = adminBId;

  // Seed an org-shared view. The presence flow only engages on
  // `scope='org'` rows (the server's POST /saved-views/presence
  // explicitly rejects names that resolve to a personal row — see
  // the "view_not_shared" guard in public-api.ts), so the chip MUST
  // be shared. Authoring it under admin A is fine: presence keys by
  // editor, not authorship.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org')`,
    [orgId, adminAId, VIEW_NAME, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
  );

  // One subscription so the page renders in a non-empty state — the
  // presence flow doesn't depend on subscription rows but the page
  // is friendlier to interact with when not in the empty state.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}/hook`,
      `whsec_${TAG}`, `{patient.created}`, adminAId,
    ],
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
    for (const userId of [fixtures.adminAId, fixtures.adminBId]) {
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
    await pool.end().catch(() => undefined);
  }
});

async function login(page: Page, username: string) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(username);
  await page.getByLabel(/password/i).fill(PASSWORD);
  const loginResp = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/auth/login")
      && r.request().method() === "POST",
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: /sign in/i }).click();
  const resp = await loginResp;
  expect(resp.status()).toBe(200);
}

// Navigate to the Webhook Subscriptions page AND wait for the SSE
// stream that carries presence pushes to be attached before
// returning. The waitForResponse must be set up BEFORE goto() so we
// can't miss the stream request that fires during the page's mount
// effect. The same `/saved-views/events/stream` endpoint serves both
// edit-event pushes AND presence pushes.
async function openSubscriptionsPage(page: Page) {
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });
  await sseConnected;
}

// Init-script body installed on admin B's page BEFORE any application
// code runs. Wraps `window.EventSource` so we can keep a Set of every
// live instance the app constructs and synthesize an `error` event on
// demand. We can't simply call `es.close()`: the spec guarantees no
// more events fire after close, so the app's retry loop wouldn't kick
// in. (Lifted verbatim from
// webhook-subs-shared-view-presence-reconnect.spec.ts so the harness
// stays in lockstep across the two reconnect specs.)
const SSE_HARNESS = `
(() => {
  const RealES = window.EventSource;
  if (!RealES) return;
  const captured = new Set();
  window.__capturedSSE = captured;
  class WrappedES extends RealES {
    constructor(url, opts) {
      super(url, opts);
      captured.add(this);
    }
    close() {
      captured.delete(this);
      return super.close();
    }
  }
  WrappedES.CONNECTING = RealES.CONNECTING;
  WrappedES.OPEN = RealES.OPEN;
  WrappedES.CLOSED = RealES.CLOSED;
  window.EventSource = WrappedES;
  window.__forceCloseAllSSE = () => {
    let n = 0;
    for (const es of [...captured]) {
      try {
        if (typeof es.onerror === 'function') {
          es.onerror(new Event('error'));
        } else {
          es.dispatchEvent(new Event('error'));
        }
        n++;
      } catch (_) {}
    }
    captured.clear();
    return n;
  };
})();
`;

test("admin B's chip presence indicator drains within ~20s of the SSE re-attaching after admin A closes the dialog mid-drop", async ({ browser }) => {
  // Total budget: ~10s setup + ~5s SSE attach (×2) + ~5s admin A
  // dialog open + heartbeat ping + ~5s indicator appears + ~5s drop
  // + ~5s admin A dialog close + up to 75s for the SSE retry to
  // land + ~20s for the indicator to drain after reconnect ≈ 130s.
  // Pad to 180s to match the appearance reconnect spec.
  test.setTimeout(180_000);

  // Two completely independent BrowserContexts — separate cookies,
  // separate localStorage, separate EventSource. Required so the
  // client-side `otherEditorsFor` filter (which strips the caller's
  // own user-id from the local presence map) doesn't silence the
  // indicator on admin B's chip when admin A becomes the editor.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  // Install the EventSource harness on admin B's page BEFORE the
  // first navigation — addInitScript runs ahead of any other script
  // in every new document, so the wrapper is in place by the time
  // React mounts WebhookSubscriptions and the SSE useEffect fires.
  await pageB.addInitScript({ content: SSE_HARNESS });

  try {
    await Promise.all([
      login(pageA, ADMIN_A_USERNAME),
      login(pageB, ADMIN_B_USERNAME),
    ]);

    // Both admins land on the page; admin B going first ensures the
    // SSE stream is attached and the wrapped EventSource captured
    // before admin A's POST /presence fires.
    await openSubscriptionsPage(pageB);
    const chipB = pageB.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipB).toBeVisible({ timeout: 10_000 });
    // Sanity: the chip MUST be marked org-scoped so the presence path
    // is engaged. If the saved-views API regressed and surfaced this
    // chip as personal for admin B, no presence push would ever apply
    // and we'd chase a missing badge later.
    await expect(chipB).toHaveAttribute("data-scope", "org");
    // Baseline: no editing indicator before admin A takes any action.
    // Locks in the negative state so the post-appearance assertion
    // below isn't trivially passing on a chip that always renders
    // the badge.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);
    await expect(chipB).toHaveAttribute("data-editing", "0");

    await openSubscriptionsPage(pageA);
    const chipA = pageA.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipA).toBeVisible({ timeout: 10_000 });
    await expect(chipA).toHaveAttribute("data-scope", "org");

    // ── Admin A applies the chip + opens the Save dialog ─────────
    // Apply the chip first so applySavedView populates the toolbar
    // filter inputs AND sets `activeView` to the shared view. The
    // latter matters because openSaveViewDialog reads
    // `activeView?.scope` to decide the default value of the share
    // toggle — without this the toggle would default off, the
    // heartbeat (`presencePingTarget`) would never fire, and there'd
    // be no presence event for admin B to receive.
    await chipA.getByTestId(`button-apply-saved-view-${VIEW_NAME}`).click();
    await expect(pageA.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);

    await pageA.getByTestId("button-save-subs-view").click();
    const dialog = pageA.getByTestId("dialog-save-subs-view");
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    const shareCheckbox = pageA.getByTestId("checkbox-saved-view-share");
    await expect(shareCheckbox).toBeVisible({ timeout: 5_000 });
    if (!(await shareCheckbox.isChecked())) {
      await shareCheckbox.check();
    }
    await expect(shareCheckbox).toBeChecked();

    // Type the shared view's name. Once `presencePingTarget` is
    // non-empty the heartbeat fires its first POST /saved-views/presence
    // inside the same tick — we listen for that response so the
    // appearance assertion below isn't racing the network.
    const pingResp = pageA.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/presence")
        && r.request().method() === "POST"
        && r.status() === 200,
      { timeout: 10_000 },
    );
    await pageA.getByTestId("input-saved-view-name").fill(VIEW_NAME);
    await pingResp;

    // ── Indicator appears on admin B via steady-state SSE ────────
    // We need a known-good "lit" state on admin B's chip BEFORE we
    // drop the SSE. Without this anchor, the post-reconnect drain
    // assertion could pass simply because the indicator never lit
    // up in the first place (e.g. a regression in presencePingTarget
    // wiring), making the test trivially green.
    const indicatorB = pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`);
    await expect(indicatorB).toBeVisible({ timeout: 10_000 });
    await expect(indicatorB).toHaveAttribute("data-editor-count", "1");
    const adminAId = fixtures.adminAId;
    if (adminAId == null) throw new Error("admin A id missing from fixtures");
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toBeVisible({ timeout: 5_000 });
    await expect(chipB).toHaveAttribute("data-editing", "1");

    // ── Drop admin B's SSE connection ────────────────────────────
    // Step 1: route any future SSE handshake to abort. This guards
    // against the retry loop sneaking the connection back up while
    // the "indicator stays lit while SSE is down" assertion is
    // still pending — without it, the next retry (5s after the first
    // failure) would silently restore SSE before we proved the drop
    // actually held.
    const SSE_URL_RE = /\/public-api\/webhooks\/saved-views\/events\/stream(?:\?|$)/;
    await pageB.route(SSE_URL_RE, (route) => route.abort());

    // Step 2: synthesize an `error` on the live EventSource so the
    // app's onerror handler runs (close + sharedSseConnected=false +
    // schedule retry). Retries that fire afterwards bounce off the
    // route we just installed.
    const closedCount = await pageB.evaluate(
      () => (window as unknown as { __forceCloseAllSSE?: () => number })
        .__forceCloseAllSSE?.() ?? 0,
    );
    expect(closedCount).toBeGreaterThanOrEqual(1);

    // ── Admin A closes the Save dialog → DELETE /presence fires ──
    // The heartbeat useEffect's cleanup function runs synchronously
    // when `presencePingTarget` flips back to "" on dialog close.
    // It cancels the 5s heartbeat and fires
    // DELETE /saved-views/presence?viewName=…, which the server
    // routes through clearSharedViewPresence → in-memory map delete
    // + SHARED_VIEW_PRESENCE_CHANNEL emit with empty editors.
    //
    // Admin A's stream is still alive so it receives that empty
    // event (and admin A's own indicator was already self-filtered
    // out by `otherEditorsFor`, so there's nothing user-visible to
    // assert there). What matters is that admin B's stream is dead:
    // the empty-editors push goes nowhere on B's side.
    //
    // We listen for the DELETE response so we KNOW the server has
    // released admin A's row before proceeding — without this, the
    // reconnect could in theory race the DELETE and the GET
    // /presence snapshot might still observe the editor.
    const deleteResp = pageA.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/presence")
        && r.request().method() === "DELETE"
        && r.status() === 200,
      { timeout: 10_000 },
    );
    await pageA.getByTestId("button-saved-view-cancel").click();
    await expect(dialog).toBeHidden({ timeout: 5_000 });
    await deleteResp;

    // ── Sanity: indicator stays LIT while admin B's SSE is dead ──
    // Without this, the post-reconnect drain assertion could pass
    // simply because the steady-state SSE never actually went down
    // and admin B already received the empty-editors frame through
    // its still-attached stream. We use a short polling window
    // (≈3s) — the presence query's REST poll fallback runs every
    // 60s, well outside this window, so we won't accidentally
    // observe a poll-driven drain landing here. The EventSource
    // route is aborted so no SSE push can sneak through.
    await pageB.waitForTimeout(3_000);
    await expect(indicatorB).toBeVisible();
    await expect(indicatorB).toHaveAttribute("data-editor-count", "1");
    await expect(chipB).toHaveAttribute("data-editing", "1");

    // ── Re-attach SSE: unblock the URL and wait for reconnect ────
    // Set up the response wait BEFORE unrouting so we can't miss
    // the next retry attempt. The retry backoff at this point can
    // be 5s, 10s, 20s, 40s, capped at 60s — wait up to ~75s for
    // the next attempt to land. (The `online`/`visibilitychange`
    // opportunistic reconnect path could fire sooner, but
    // Playwright doesn't synthesise those signals here, so we rely
    // on the timer.)
    const sseReconnected = pageB.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/events/stream")
        && r.status() === 200,
      { timeout: 75_000 },
    );
    await pageB.unroute(SSE_URL_RE);
    await sseReconnected;

    // ── Indicator must drain on admin B within ~20s of reconnect ─
    // Two valid recovery paths must both keep this test passing:
    //   * REST-snapshot path (primary) — admin B's
    //     `sharedSseConnected → invalidateQueries(presenceQuery)`
    //     effect re-pulls GET /saved-views/presence on reconnect,
    //     which by now returns no editors for VIEW_NAME (admin A's
    //     DELETE landed before reconnect). The presenceQuery
    //     snapshot effect replaces the local map wholesale, so the
    //     stale entry drops out and `liveEditors.length > 0` flips
    //     back to false.
    //   * TTL-sweep fallback — even if the explicit DELETE never
    //     reached the server (e.g. transient 5xx on the way out)
    //     the editor's heartbeat has stopped pinging, so
    //     PRESENCE_TTL ≈ 12s + sweep tick ≈ 5s ≈ 17s after dialog
    //     close the server emits a `shared_view_presence` frame
    //     with empty editors which admin B's freshly re-attached
    //     stream forwards. The 20s budget covers this fallback too.
    //
    // The badge is rendered conditionally on `liveEditors.length > 0`
    // so the element is removed from the DOM (not just hidden) when
    // presence drains. `toHaveCount(0)` is the matching assertion.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0, { timeout: 20_000 });
    // The chip-level visual cue (border / background tint admins
    // actually see) mirrors the indicator state — a regression that
    // broke the chip prop wiring but kept the badge in sync (or vice
    // versa) would still surface here.
    await expect(chipB).toHaveAttribute("data-editing", "0");
    // And admin A's avatar is gone from the chip-row — locks in that
    // the drain didn't just hide the badge wrapper while leaving the
    // editor entry stale in the local map.
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toHaveCount(0);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
