import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// End-to-end coverage for the OPPORTUNISTIC reconnect path on the
// Webhook Subscriptions page (Task #547). The neighbouring spec
// `webhook-subs-shared-view-presence-reconnect.spec.ts` proves the
// timer-driven retry recovers the chip presence indicator after a
// dropped SSE; this spec proves the FAST path that admins coming
// back from a long offline stretch (or returning to a backgrounded
// tab) actually take.
//
// The opportunistic reconnect (WebhookSubscriptions.tsx ≈ lines
// 2028-2088) listens for `window.online` and
// `document.visibilitychange` events and short-circuits any in-flight
// exponential-backoff timer to fire a fresh SSE attempt immediately.
// Without it, an admin returning to the tab after a long outage waits
// up to 60s on the backoff ceiling before realtime pushes resume —
// exactly the UX the listener was added to prevent.
//
// A regression in either listener (the focus handler being dropped, or
// one that fires but doesn't reset the backoff counter) would silently
// degrade returning admins to a 60s wait and no test would catch it.
// This spec exercises both listeners with separate test cases so a
// single broken listener fails one test rather than hiding behind the
// other.
//
// What this spec proves end-to-end (per signal):
//   1. While admin B's SSE is dead, presence pushes from admin A do
//      NOT magically appear on admin B's chip (sanity guard — without
//      this, a passing test wouldn't actually prove the reconnect path
//      did the work; the steady-state SSE could just have leaked
//      through).
//   2. After dispatching the focus/online signal, admin B's chip
//      presence indicator for admin A must reflect admin A as an
//      active editor within ~5s — well under the 60s timer-driven
//      ceiling AND well under the next scheduled backoff retry (which
//      is ≥15s away by the time we dispatch, see "sanity wait" note
//      below). That gap is what proves the opportunistic path was the
//      one that drove the reconnect, not a timer that happened to
//      fire at the same moment.
//
// How we forcibly drop the socket without touching application code:
// an init script wraps `window.EventSource` so Playwright can (a)
// capture every instance the page constructs and (b) synthesize an
// `error` event on demand. We separately install a `page.route` that
// aborts any future SSE handshake so timer-driven retries can't sneak
// the connection back up while we're verifying the indicator stays
// dark, AND so the timer's exponential backoff actually grows past
// the 5s base delay before we dispatch our opportunistic signal —
// without that growth, a successful reconnect within a few seconds
// could plausibly be the timer rather than the opportunistic path,
// and the test would degenerate into "does ANY reconnect happen".

const TAG = `whoc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
// Seed values both admins hydrate to once the chip is applied.
const SEED_MIN_MB = "3.5";
const SEED_MIN_ROWS = "9";

interface ScenarioFixture {
  orgId: number;
  branchId: number;
  adminAId: number;
  adminBId: number;
  adminAUsername: string;
  adminBUsername: string;
  viewName: string;
}

const fixtures: Record<string, ScenarioFixture> = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

const SCENARIOS: ReadonlyArray<{
  label: string;
  viewName: string;
  dispatch: (page: Page) => Promise<void>;
}> = [
  {
    label: "online",
    viewName: `Opportunistic Online ${TAG}`,
    // Synthesise the browser's "network is back" signal. We dispatch
    // on `window` directly rather than using `context.setOffline` so
    // the test doesn't double up: the route abort installed earlier
    // already simulates the offline period for SSE handshakes, and a
    // real toggle of `setOffline(true)` would also tear down the
    // existing socket via a different code path than the harness
    // exercises in the sibling specs (we want the harness path here
    // for parity).
    dispatch: async (page: Page) => {
      await page.evaluate(() => {
        window.dispatchEvent(new Event("online"));
      });
    },
  },
  {
    label: "visibilitychange",
    viewName: `Opportunistic Visible ${TAG}`,
    // Emulate a full hidden → visible transition (admin backgrounded
    // the tab during the outage and just returned to it):
    //   1. Force `document.visibilityState` to "hidden" and dispatch a
    //      `visibilitychange` — the opportunistic handler MUST NOT
    //      fire reconnect here (it gates on "visible"), so this also
    //      acts as a guard against a regression that fired reconnect
    //      on every visibility tick.
    //   2. Force `document.visibilityState` back to "visible" and
    //      dispatch the second `visibilitychange` — this is the event
    //      the opportunistic handler is supposed to act on.
    // The handler reads the property directly (not the event detail)
    // so the redefinition is what makes the second dispatch satisfy
    // the `=== "visible"` guard reliably regardless of Playwright's
    // default page-visibility state.
    dispatch: async (page: Page) => {
      await page.evaluate(() => {
        const setVis = (value: "hidden" | "visible") => {
          try {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get: () => value,
            });
          } catch (_) {
            /* property may not be redefinable in this browser; we
               still dispatch the event below — the test will surface
               a regression at the indicator assertion if the handler
               can't read the simulated state. */
          }
        };
        setVis("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        setVis("visible");
        document.dispatchEvent(new Event("visibilitychange"));
      });
    },
  },
];

test.beforeAll(async () => {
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

  // One independent org/branch/admin-pair/shared-view per scenario so
  // presence state from the first run can't bleed into the second
  // (presence is keyed by org_id + view_name + user_id and lingers in
  // the server's in-memory map until its 12s TTL elapses). Cheaper
  // than waiting out the TTL between tests, and makes a flake on one
  // scenario diagnosable in isolation.
  for (const scenario of SCENARIOS) {
    const tag = `${TAG}${scenario.label.slice(0, 3)}`;
    const [{ id: orgId }] = await q<{ id: number }>(
      `INSERT INTO auth_organizations (name, short_code, is_active)
       VALUES ($1, $2, true) RETURNING id`,
      [`${tag} Org`, `${tag.slice(0, 12)}o`],
    );
    const [{ id: branchId }] = await q<{ id: number }>(
      `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
       VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
      [orgId, `${tag}-br`, `${tag} branch`],
    );
    const adminAUsername = `${tag}-admin-a`;
    const adminBUsername = `${tag}-admin-b`;
    // Two org-admins in the same org/branch:
    //   * Same org → both pass the SSE tenant filter so admin A's
    //     presence push reaches admin B's stream.
    //   * Distinct user ids → the client-side `otherEditorsFor` filter
    //     (which strips the caller's own row out of
    //     `sharedViewPresence`) doesn't suppress admin A's editor
    //     entry when admin B reads it.
    const [{ id: adminAId }] = await q<{ id: number }>(
      `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
       VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
      [orgId, adminAUsername, PASSWORD_HASH, `${tag} Admin A`, branchId],
    );
    const [{ id: adminBId }] = await q<{ id: number }>(
      `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
       VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
      [orgId, adminBUsername, PASSWORD_HASH, `${tag} Admin B`, branchId],
    );
    // Seed an org-shared view. The presence flow only engages on
    // `scope='org'` rows — see the sibling presence-reconnect spec for
    // the full reasoning.
    await q(
      `INSERT INTO webhook_saved_views
         (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'org')`,
      [orgId, adminAId, scenario.viewName, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
    );
    // One subscription so the page renders in a non-empty state — the
    // presence flow doesn't depend on subscription rows but the page
    // is friendlier to interact with when not in the empty state.
    await q(
      `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
       VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
      [
        orgId, branchId,
        `https://example.invalid/${tag}/hook`,
        `whsec_${tag}`, `{patient.created}`, adminAId,
      ],
    );
    fixtures[scenario.label] = {
      orgId, branchId, adminAId, adminBId,
      adminAUsername, adminBUsername,
      viewName: scenario.viewName,
    };
  }
});

test.afterAll(async () => {
  try {
    for (const fx of Object.values(fixtures)) {
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
        [fx.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fx.orgId],
      ).catch(() => undefined);
      for (const userId of [fx.adminAId, fx.adminBId]) {
        await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(() => undefined);
        await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [userId]).catch(() => undefined);
        await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(() => undefined);
      }
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fx.branchId]).catch(() => undefined);
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fx.orgId]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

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
// every live instance the app constructs, and (b) synthesize an
// `error` event on demand to drive the app's onerror handler — the
// same handler the browser would invoke on a real socket drop. We
// can't simply call `es.close()`: the spec guarantees no more events
// fire after close, so the app's retry loop (and crucially, the
// `setSharedSseConnected(false)` flip the opportunistic-reconnect
// gate depends on) wouldn't kick in. (Lifted from the sibling
// presence-reconnect specs so any future adjustment to the harness
// can be made in one place if the specs are unified.)
// See the matching harness in
// webhook-subs-realtime-opportunistic-reconnect.spec.ts for the full
// rationale on why we sabotage in JS instead of routing in Playwright
// (Playwright's page.route does not intercept EventSource handshake
// requests, so a route-based abort lets the browser silently
// re-establish the SSE during the sanity wait — which leaves the
// app's `sharedSseConnected = true` and the opportunistic reconnect
// correctly short-circuits, masking the path the test is exercising).
//
// NOTE: this harness is unfiltered (captures every EventSource the
// page constructs) — that's intentional and matches the original
// behaviour of this spec, which needs to drop the saved-views/events
// stream that the indicator-presence flow rides on. The audit /
// subscriptions sibling specs filter to one path only because they
// run alongside the saved-views stream and forcing an error on it
// would cloud their signal; here, the saved-views stream IS the
// signal.
const SSE_HARNESS = `
(() => {
  const RealES = window.EventSource;
  if (!RealES) return;
  const captured = new Set();
  let blocked = false;
  window.__capturedSSE = captured;
  class WrappedES extends RealES {
    constructor(url, opts) {
      super(url, opts);
      captured.add(this);
      if (blocked) {
        queueMicrotask(() => {
          try { super.close(); } catch (_) {}
          captured.delete(this);
          try {
            if (typeof this.onerror === 'function') {
              this.onerror(new Event('error'));
            } else {
              this.dispatchEvent(new Event('error'));
            }
          } catch (_) {}
        });
      }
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
  window.__blockSSE = () => { blocked = true; };
  window.__unblockSSE = () => { blocked = false; };
})();
`;

for (const scenario of SCENARIOS) {
  test(`opportunistic reconnect via ${scenario.label} surfaces admin A on admin B's chip within ~5s of the signal — well under the 60s backoff ceiling`, async ({ browser }) => {
    // Total budget per test: ~10s setup + ~5s SSE attach (×2) + ~5s
    // drop + admin A dialog + heartbeat + ~17s sanity wait (lets the
    // backoff timer grow to ≥20s away — see note below) + ~5s for the
    // opportunistic reconnect to land + ~5s for the indicator to appear
    // ≈ 50-60s. Pad to 120s.
    test.setTimeout(120_000);

    const fx = fixtures[scenario.label];
    expect(fx, `fixture for "${scenario.label}" scenario must be seeded`).toBeTruthy();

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
        login(pageA, { username: fx.adminAUsername, password: PASSWORD }),
        login(pageB, { username: fx.adminBUsername, password: PASSWORD }),
      ]);

      // Admin B opens the page first and waits for the chip to hydrate.
      // Doing this BEFORE admin A's edit means admin B's SSE socket is
      // already attached and observed when we drop the connection.
      await openSubscriptionsPage(pageB);
      const chipB = pageB.getByTestId(`chip-saved-view-${fx.viewName}`);
      await expect(chipB).toBeVisible({ timeout: 10_000 });
      // Sanity: the chip MUST be marked org-scoped so the presence
      // path is engaged. If the saved-views API regressed and surfaced
      // this chip as personal for admin B, no presence push would ever
      // apply and we'd chase a missing badge later.
      await expect(chipB).toHaveAttribute("data-scope", "org");
      // Baseline: no editing indicator before admin A takes any action.
      // Locks in the negative state so the post-reconnect positive
      // assertion isn't trivially passing on a chip that always
      // renders the badge.
      await expect(
        pageB.getByTestId(`indicator-editing-saved-view-${fx.viewName}`),
      ).toHaveCount(0);
      await expect(chipB).toHaveAttribute("data-editing", "0");

      // Admin A opens the page in their own context and waits for the
      // chip to hydrate so the click + Save dialog flow below has a
      // valid target.
      await openSubscriptionsPage(pageA);
      const chipA = pageA.getByTestId(`chip-saved-view-${fx.viewName}`);
      await expect(chipA).toBeVisible({ timeout: 10_000 });
      await expect(chipA).toHaveAttribute("data-scope", "org");

      // ── Drop admin B's SSE connection ────────────────────────────
      // Step 1: block any future SSE handshake via the in-page
      // harness. This serves two purposes:
      //   (a) holds the socket DOWN while we verify the indicator
      //       stays dark, and
      //   (b) lets the timer-driven retries fire-and-fail repeatedly
      //       so the exponential backoff actually grows past the
      //       5s base delay before we dispatch our opportunistic
      //       signal. Without (b), a successful reconnect within
      //       5s of the signal could plausibly be the timer rather
      //       than the opportunistic path.
      // We sabotage in JS rather than via page.route because
      // Playwright's network interception does not catch
      // EventSource handshake requests — a route-based abort would
      // let the browser silently re-establish the SSE during the
      // sanity wait, leaving the app `sharedSseConnected = true` so
      // opportunistic reconnect would correctly short-circuit and
      // the test would never see the indicator change it asserts on.
      await pageB.evaluate(() =>
        (window as unknown as { __blockSSE?: () => void }).__blockSSE?.(),
      );

      // Step 2: synthesize an `error` on the live EventSource so the
      // app's onerror handler runs (close + sharedSseConnected=false +
      // schedule retry). The retries that fire afterwards run into
      // the harness sabotage installed in step 1 and grow the
      // backoff each time:
      //   t=0   first error → retries=1, next attempt at t=5
      //   t=5   sabotaged   → retries=2, next attempt at t=15
      //   t=15  sabotaged   → retries=3, next attempt at t=35
      //   …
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
      await chipA.getByTestId(`button-apply-saved-view-${fx.viewName}`).click();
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
      await pageA.getByTestId("input-saved-view-name").fill(fx.viewName);
      await pingResp;

      // ── Sanity wait: indicator stays dark while admin B's SSE is dead ──
      // We deliberately wait 17s (NOT 3s like the sibling
      // presence-reconnect spec) for two reasons:
      //   1. To prove the SSE genuinely stays down for a non-trivial
      //      stretch — this is the "long offline" stretch the
      //      opportunistic listener was added to recover from.
      //   2. To let the exponential backoff grow. By t=17 (counting
      //      from the forceCloseAllSSE call) two timer-driven retries
      //      have fired and aborted, leaving retries=3 and the next
      //      attempt scheduled ~20s into the future (at t=35). That
      //      ≥18s gap is what makes a sub-5s reconnect after our
      //      dispatch unambiguously attributable to the opportunistic
      //      path: a timer that "happened to fire at the same moment"
      //      simply isn't on the runway.
      // Admin A's heartbeat (5s cadence) keeps the server-side
      // presence row alive throughout this wait — the row's TTL is
      // 12s, comfortably above the 5s ping interval — so the row will
      // still be there for admin B to read when the SSE comes back.
      await pageB.waitForTimeout(17_000);
      await expect(
        pageB.getByTestId(`indicator-editing-saved-view-${fx.viewName}`),
      ).toHaveCount(0);
      await expect(chipB).toHaveAttribute("data-editing", "0");

      // ── Re-attach SSE: unblock the harness FIRST, then dispatch ──
      // Order matters: if we dispatch before unblocking, the
      // opportunistic connect() call would itself bounce off the
      // harness sabotage, trip onerror, and re-enter the backoff —
      // which would make the test pass via the very timer path we're
      // trying to exclude.
      await pageB.evaluate(() =>
        (window as unknown as { __unblockSSE?: () => void }).__unblockSSE?.(),
      );

      // SLA enforcement — Task #547 spec calls out "within ~3s" as
      // the user-visible budget the opportunistic path is supposed to
      // deliver. We split that into two halves:
      //   * a 4s budget on the SSE handshake response
      //   * a 4s budget on the indicator becoming visible
      // and ALSO assert a measured wall-clock total of ≤4500ms from
      // dispatch → indicator-lit at the end. Either timeout failing
      // OR the elapsed budget overshooting fails the test, so a
      // regression that pushes recovery toward (e.g.) the 60s backoff
      // ceiling can't sneak through by passing the per-step timeouts
      // serially. The 500ms of headroom over the ~3s task target
      // accommodates CI jitter without losing meaningful signal — a
      // genuine opportunistic reconnect lands well under 2s end-to-end
      // under healthy conditions, leaving plenty of slack.
      //
      // The 4s per-step budget is also tight relative to the next
      // timer-driven retry (≥15s away from this moment per the
      // sanity-wait note above), so a sub-4s reconnect proves it was
      // opportunistic, not the timer.
      const SIGNAL_TO_INDICATOR_BUDGET_MS = 4_500;
      const sseReconnected = pageB.waitForResponse(
        (r) =>
          r.url().includes("/public-api/webhooks/saved-views/events/stream")
          && r.status() === 200,
        { timeout: 4_000 },
      );
      const dispatchStartedAt = Date.now();
      await scenario.dispatch(pageB);
      await sseReconnected;

      // ── Indicator must light up on admin B within the budget ────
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
      // the user-visible DOM.
      const indicatorB = pageB.getByTestId(`indicator-editing-saved-view-${fx.viewName}`);
      await expect(indicatorB).toBeVisible({ timeout: 4_000 });
      await expect(indicatorB).toHaveAttribute("data-editor-count", "1");

      // Measured wall-clock SLA check — the per-step timeouts above
      // could in theory burn ~8s combined; this assertion enforces the
      // actual end-to-end UX target the task asked for (~3s, with
      // 500ms CI-jitter headroom).
      const elapsedMs = Date.now() - dispatchStartedAt;
      expect(
        elapsedMs,
        `dispatch → indicator-lit should be ≤ ${SIGNAL_TO_INDICATOR_BUDGET_MS}ms (target ~3s); was ${elapsedMs}ms`,
      ).toBeLessThanOrEqual(SIGNAL_TO_INDICATOR_BUDGET_MS);

      // The avatar testid embeds admin A's user-id. Asserting it locks
      // in the contract that the post-reconnect presence row carries
      // admin A as the editor (not, say, an empty editors[] that still
      // somehow rendered the indicator) AND that admin B's
      // `otherEditorsFor` filter didn't accidentally drop A's entry.
      // Outside the SLA budget on purpose — by the time the indicator
      // is visible the avatar is already in the DOM tree, so this is
      // a structural assertion not a timing one.
      await expect(
        pageB.getByTestId(`avatar-editing-saved-view-${fx.viewName}-${fx.adminAId}`),
      ).toBeVisible({ timeout: 5_000 });
      // Mirror chip-level visual cue (border / background tint admins
      // actually see) on top of the badge — a regression that broke
      // the chip prop wiring would still surface here.
      await expect(chipB).toHaveAttribute("data-editing", "1");
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
}
