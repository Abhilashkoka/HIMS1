import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the shared-view PRESENCE indicator's
// resilience to a dropped SSE connection (Task #496). The neighbouring
// reconnect spec (webhook-subs-shared-view-history-reconnect.spec.ts)
// only proves the AUDIT HISTORY panel survives a forced socket drop.
// The same EventSource also carries `shared_view_presence` events
// (Task #324) that drive:
//   * the "X is editing this shared view…" badge on the chip row
//     (`indicator-editing-saved-view-…`), and
//   * the matching banner inside the Save dialog.
//
// A regression in the SSE reconnect loop that silently broke presence
// (without breaking history) would mean an admin sees an "uncontested"
// chip while a teammate is actually mid-edit — exactly the
// conflict-blind UX the indicator was built to prevent. The happy-path
// presence spec (webhook-subs-shared-view-presence.spec.ts) only
// exercises the steady-state SSE path, so a dropped-then-recovered
// socket is uncovered without this test.
//
// What this spec proves end-to-end:
//   1. While admin B's SSE is dead, presence pushes from admin A do
//      NOT magically appear on admin B's chip. (Sanity guard — without
//      this, a passing test wouldn't actually prove the reconnect path
//      did the work; the steady-state SSE could just have leaked
//      through.)
//   2. Once admin B's SSE re-attaches, the chip presence indicator for
//      the shared view must reflect admin A as an active editor within
//      ~10s. The recovery is driven either by the
//      `sharedSseConnected → invalidateQueries(presenceQuery)` effect
//      (which re-pulls the GET /presence snapshot) or by admin A's 5s
//      heartbeat firing another POST /presence that the freshly
//      re-attached stream forwards as a `shared_view_presence` frame.
//      Both paths are valid — the user-visible DOM assertion covers
//      either.
//
// We can't reproduce the dropped-socket case at the unit-test layer
// because the SSE client and the React-Query refetch loop are both
// stubbed there; the bug surfaces only when the real EventSource, the
// real retry timer, the real /events/stream endpoint, and the real
// /presence ping route interact with each other.
//
// How we forcibly drop the socket without touching the application
// code: an init script wraps `window.EventSource` so Playwright can
// (a) capture every instance the page constructs, and (b) synthesize
// an `error` event on demand. Synthesizing the error fires the app's
// `onerror` handler, which closes the socket, flips
// `sharedSseConnected` to false, and schedules the exponential-
// backoff retry. We separately install a `page.route` that aborts any
// future SSE handshake so the retry attempts can't sneak the
// connection back up while we're verifying the "indicator stays dark
// while SSE is down" guard.

const TAG = `whpc${Math.random().toString(36).slice(2, 8)}`;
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
const VIEW_NAME = `Presence Reconnect ${TAG}`;
// Seed values both admins hydrate to once the chip is applied.
const SEED_MIN_MB = "3.5";
const SEED_MIN_ROWS = "9";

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
// code runs. It wraps `window.EventSource` so we can (a) keep a Set of
// every live instance the app constructs, and (b) synthesize an `error`
// event on demand to drive the app's onerror handler — the same handler
// the browser would invoke on a real socket drop. We can't simply call
// `es.close()`: the spec guarantees no more events fire after close,
// so the app's retry loop wouldn't kick in. (Lifted verbatim from
// webhook-subs-shared-view-history-reconnect.spec.ts so any future
// adjustment to the harness can be made in one place if the two specs
// are unified.)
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

test("admin B's chip presence indicator surfaces admin A within ~10s of the SSE re-attaching after a forced drop", async ({ browser }) => {
  // Total budget: ~10s setup + ~5s SSE attach (×2) + ~5s drop +
  // ~5s admin A dialog open + heartbeat ping + up to 75s for the SSE
  // retry to land + ~10s for the indicator to appear after reconnect
  // ≈ 130s. Pad to 180s.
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

    // Admin B opens the page first and waits for the chip to hydrate.
    // Doing this BEFORE admin A's edit means admin B's SSE socket is
    // already attached and observed when we drop the connection.
    await openSubscriptionsPage(pageB);
    const chipB = pageB.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipB).toBeVisible({ timeout: 10_000 });
    // Sanity: the chip MUST be marked org-scoped so the presence path
    // is engaged. If the saved-views API regressed and surfaced this
    // chip as personal for admin B, no presence push would ever apply
    // and we'd chase a missing badge later.
    await expect(chipB).toHaveAttribute("data-scope", "org");
    // Baseline: no editing indicator before admin A takes any action.
    // Locks in the negative state so the post-reconnect positive
    // assertion isn't trivially passing on a chip that always renders
    // the badge.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);
    await expect(chipB).toHaveAttribute("data-editing", "0");

    // Admin A opens the page in their own context and waits for the
    // chip to hydrate so the click + Save dialog flow below has a
    // valid target.
    await openSubscriptionsPage(pageA);
    const chipA = pageA.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipA).toBeVisible({ timeout: 10_000 });
    await expect(chipA).toHaveAttribute("data-scope", "org");

    // ── Drop admin B's SSE connection ────────────────────────────
    // Step 1: route any future SSE handshake to abort. This guards
    // against the retry loop sneaking the connection back up while
    // the "indicator stays dark while SSE is down" assertion is
    // still pending — without it, the next retry (5s after the first
    // failure) would silently restore SSE before we proved the drop
    // actually held.
    const SSE_URL_RE = /\/public-api\/webhooks\/saved-views\/events\/stream(?:\?|$)/;
    await pageB.route(SSE_URL_RE, (route) => route.abort());

    // Step 2: synthesize an `error` on the live EventSource so the
    // app's onerror handler runs (close + sharedSseConnected=false +
    // schedule retry). The retries that fire afterwards bounce off
    // the route we just installed.
    const closedCount = await pageB.evaluate(
      () => (window as unknown as { __forceCloseAllSSE?: () => number })
        .__forceCloseAllSSE?.() ?? 0,
    );
    expect(closedCount).toBeGreaterThanOrEqual(1);

    // ── Admin A opens the Save dialog targeting the shared chip ──
    // Apply the chip first so applySavedView sets `activeView` to
    // the shared view AND populates the toolbar filter inputs. The
    // former matters because openSaveViewDialog reads
    // `activeView?.scope` to default the share toggle on — without
    // this the toggle would default off, the heartbeat
    // (`presencePingTarget`) would never fire, and there'd be no
    // presence event for admin B to receive after reconnect.
    await chipA.getByTestId(`button-apply-saved-view-${VIEW_NAME}`).click();
    await expect(pageA.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);

    await pageA.getByTestId("button-save-subs-view").click();
    const dialog = pageA.getByTestId("dialog-save-subs-view");
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    // Belt-and-braces: ensure the share toggle is checked. If a
    // future refactor of openSaveViewDialog changes the default we
    // still want this test to exercise the shared path — without it
    // the heartbeat is silent and there'd be nothing to push to
    // admin B after reconnect.
    const shareCheckbox = pageA.getByTestId("checkbox-saved-view-share");
    await expect(shareCheckbox).toBeVisible({ timeout: 5_000 });
    if (!(await shareCheckbox.isChecked())) {
      await shareCheckbox.check();
    }
    await expect(shareCheckbox).toBeChecked();

    // The dialog clears `saveViewName` on each open
    // (openSaveViewDialog → setSaveViewName("")), so we type the
    // shared view's name explicitly. Once the trimmed name is
    // non-empty AND saveViewShared is true AND isOrgAdmin AND the
    // tab is visible, `presencePingTarget` flips from "" to the view
    // name and the heartbeat useEffect fires its first
    // POST /saved-views/presence inside the same tick. We listen for
    // that response so we KNOW the server has admin A registered as
    // an editor before we proceed — eliminating a flaky window where
    // the reconnect could fire before any presence row exists.
    const pingResp = pageA.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/presence")
        && r.request().method() === "POST"
        && r.status() === 200,
      { timeout: 10_000 },
    );
    await pageA.getByTestId("input-saved-view-name").fill(VIEW_NAME);
    await pingResp;

    // ── Sanity: indicator stays dark while admin B's SSE is dead ──
    // Without this, the post-reconnect assertion could pass simply
    // because the steady-state SSE never actually went down. We use
    // a short polling window (≈3s) — the presence query's REST poll
    // fallback runs every 60s, well outside this window, so we won't
    // accidentally observe a poll-driven indicator landing here. The
    // EventSource route is aborted so no SSE push can sneak through.
    await pageB.waitForTimeout(3_000);
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);
    await expect(chipB).toHaveAttribute("data-editing", "0");

    // ── Re-attach SSE: unblock the URL and wait for reconnect ────
    // Set up the response wait BEFORE unrouting so we can't miss the
    // next retry attempt. The retry backoff at this point can be 5s,
    // 10s, 20s, 40s, capped at 60s — wait up to ~75s for the next
    // attempt to land. (The `online`/`visibilitychange` opportunistic
    // reconnect path could fire sooner, but Playwright doesn't
    // synthesise those signals here, so we rely on the timer.)
    const sseReconnected = pageB.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/events/stream")
        && r.status() === 200,
      { timeout: 75_000 },
    );
    await pageB.unroute(SSE_URL_RE);
    await sseReconnected;

    // ── Indicator must light up on admin B within ~10s of reconnect ─
    // Two valid recovery paths must both keep this test passing:
    //   * SSE-push path — admin A's heartbeat (5s cadence) fires
    //     another POST /presence after admin B's stream is back up;
    //     the server forwards it as a `shared_view_presence` frame
    //     and admin B's `setSharedViewPresence` writes the editor
    //     entry into the local map.
    //   * REST-snapshot path — admin B's
    //     `sharedSseConnected → invalidateQueries(presenceQuery)`
    //     effect re-pulls GET /saved-views/presence on reconnect,
    //     which seeds the local map with whichever editors the
    //     server currently knows about (admin A among them).
    // Either path lands the indicator within seconds; we assert on
    // the user-visible DOM with a 10s budget to cover both.
    const indicatorB = pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`);
    await expect(indicatorB).toBeVisible({ timeout: 10_000 });
    await expect(indicatorB).toHaveAttribute("data-editor-count", "1");

    // The avatar testid embeds admin A's user-id. Asserting it locks
    // in the contract that the post-reconnect presence row carries
    // admin A as the editor (not, say, an empty editors[] that still
    // somehow rendered the indicator) AND that admin B's
    // `otherEditorsFor` filter didn't accidentally drop A's entry.
    const adminAId = fixtures.adminAId;
    if (adminAId == null) throw new Error("admin A id missing from fixtures");
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toBeVisible({ timeout: 5_000 });
    // Mirror chip-level visual cue (border / background tint admins
    // actually see) on top of the badge — a regression that broke the
    // chip prop wiring would still surface here.
    await expect(chipB).toHaveAttribute("data-editing", "1");
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
