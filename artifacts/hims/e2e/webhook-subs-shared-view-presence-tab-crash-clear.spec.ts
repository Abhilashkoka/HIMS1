import { test, expect, type BrowserContext, type Page, type Request } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the shared-view PRESENCE indicator's
// "tab-crashed" recovery path (Task #579). The neighbouring
// reconnect-clear spec
// (webhook-subs-shared-view-presence-reconnect-clear.spec.ts —
// Task #546) proves the badge clears on a teammate's chip even
// after a forced SSE drop, BUT it relies on the editor's explicit
// DELETE /saved-views/presence — fired from the heartbeat
// useEffect's cleanup function when the Save dialog is closed —
// to release the row. This spec exercises the orthogonal failure
// mode: the editor's tab is killed (browser crash, OS kill, user
// quit) so the React useEffect cleanup never gets a chance to fire
// the DELETE, and the only way the teammate's chip can drain is
// the server-side TTL sweep evicting the entry and emitting an
// empty-editors frame.
//
// Why this matters: a regression that broke the TTL sweeper (or
// the sweeper's emit-on-eviction path — see
// startSharedViewPresenceSweeper in
// services/public-api/saved-views.ts) would silently leave a
// stale "X is editing this shared view…" badge on every
// teammate's chip whenever an editor's tab dies, with no recovery
// short of a full page reload. The chip would falsely warn admins
// off a save that's actually safe, indefinitely. The unit test
// (webhook-shared-view-presence.test.ts → "evicts entries past
// the TTL via the sweeper and emits a presence change with
// editors=[]") proves the sweeper logic in isolation, but it
// stubs the SSE wire and the React reducer math. Only an e2e test
// can prove the empty-editors frame actually reaches a connected
// teammate's stream and drives the chip indicator off.
//
// What this spec proves end-to-end:
//   1. Admin A opens the Save dialog, admin B's chip lights up
//      via SSE (steady-state appearance — required so the drain
//      assertion below isn't trivially passing on a chip that
//      never lit up).
//   2. Admin A's tab is destroyed via context.close() with no
//      beforeunload chance — this kills the JS context outright,
//      so React's useEffect cleanup never runs and no DELETE
//      /saved-views/presence ever leaves admin A's side. (We
//      verify this with a request listener installed BEFORE the
//      page is navigated.)
//   3. Admin B's SSE stream stays attached the whole time, so the
//      ONLY recovery path available is the server's TTL sweeper
//      evicting admin A's stale presence row (PRESENCE_TTL_MS =
//      12s, PRESENCE_SWEEP_INTERVAL_MS = 5s tick → up to ~17s
//      worst-case end-to-end) and emitting a `shared_view_presence`
//      frame with editors=[] which admin B's still-attached
//      stream forwards.
//   4. Within ~25s the badge drains on admin B's chip and the
//      chip's data-editing flag flips back to "0".
//
// Harness mechanics: no EventSource wrapping is needed (admin B's
// SSE is never dropped). The only piece of harness is a
// `context.on("request", …)` listener attached to admin A's
// BrowserContext BEFORE the first navigation, capturing every
// DELETE /saved-views/presence request — used to assert that no
// DELETE leaked out the door even after admin A's tab was killed.
// The listener captures requests up to the moment the context is
// closed; once the context is destroyed the listener is detached
// but the captured array persists for the assertion.

const TAG = `whptcc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;
// View name carries the per-run TAG so the chip + presence row
// are identifiable even if the dev DB has leftover state.
const VIEW_NAME = `Presence Tab Crash ${TAG}`;
// Seed values both admins hydrate to once the chip is applied.
const SEED_MIN_MB = "3.25";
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
  // server bootstraps them lazily on first hit, which would race
  // the SQL seed below if Playwright wins the boot race. Mirrors
  // the pattern used in the other webhook specs.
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

  // Two org-admins in the same org/branch. Same reasoning as the
  // neighbouring presence specs: same org → both pass the SSE
  // tenant filter so admin A's presence push reaches admin B's
  // stream; distinct user ids → the client-side `otherEditorsFor`
  // filter doesn't suppress admin A's editor entry on admin B's
  // chip.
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
  // the "view_not_shared" guard in public-api.ts), so the chip
  // MUST be shared. Authoring it under admin A is fine: presence
  // keys by editor, not authorship.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org')`,
    [orgId, adminAId, VIEW_NAME, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
  );

  // One subscription so the page renders in a non-empty state —
  // the presence flow doesn't depend on subscription rows but the
  // page is friendlier to interact with when not in the empty
  // state.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      fixtures.orgId, fixtures.branchId,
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
// returning. The waitForResponse must be set up BEFORE goto() so
// we can't miss the stream request that fires during the page's
// mount effect. The same `/saved-views/events/stream` endpoint
// serves both edit-event pushes AND presence pushes.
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

test("admin B's chip presence indicator drains via the server's TTL sweep within ~25s of admin A's tab being killed", async ({ browser }) => {
  // Total budget: ~10s setup + ~5s SSE attach (×2) + ~5s admin A
  // dialog open + heartbeat ping + ~5s indicator appears + ~1s
  // tab-kill + up to ~25s for TTL+sweep+SSE drain ≈ 60s. Pad to
  // 120s to absorb CI variance (the existing reconnect specs use
  // 180s, but that budget covers the SSE retry backoff which we
  // don't exercise here).
  test.setTimeout(120_000);

  // Two completely independent BrowserContexts — separate
  // cookies, separate localStorage, separate EventSource.
  // Required so the client-side `otherEditorsFor` filter (which
  // strips the caller's own user-id from the local presence map)
  // doesn't silence the indicator on admin B's chip when admin A
  // becomes the editor.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  // Capture every DELETE /saved-views/presence emitted by admin
  // A's context. Attached BEFORE any navigation so the listener
  // is in place by the time the React app mounts and the
  // heartbeat useEffect could potentially fire its cleanup. Used
  // at the end of the spec to assert that admin A's tab being
  // destroyed mid-edit DID NOT race a DELETE through the wire —
  // the whole point of this test is the TTL-sweep recovery path,
  // and a stray DELETE would silently turn this into a duplicate
  // of the reconnect-clear spec (Task #546).
  const adminADeleteRequests: string[] = [];
  ctxA.on("request", (req: Request) => {
    if (
      req.method() === "DELETE"
      && req.url().includes("/public-api/webhooks/saved-views/presence")
    ) {
      adminADeleteRequests.push(req.url());
    }
  });

  let ctxAClosed = false;

  try {
    await Promise.all([
      login(pageA, ADMIN_A_USERNAME),
      login(pageB, ADMIN_B_USERNAME),
    ]);

    // Both admins land on the page; admin B going first ensures
    // the SSE stream is attached before admin A's POST /presence
    // fires, so admin B will receive the steady-state ping push.
    await openSubscriptionsPage(pageB);
    const chipB = pageB.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipB).toBeVisible({ timeout: 10_000 });
    // Sanity: the chip MUST be marked org-scoped so the presence
    // path is engaged. If the saved-views API regressed and
    // surfaced this chip as personal for admin B, no presence
    // push would ever apply and we'd chase a missing badge later.
    await expect(chipB).toHaveAttribute("data-scope", "org");
    // Baseline: no editing indicator before admin A takes any
    // action. Locks in the negative state so the post-appearance
    // assertion below isn't trivially passing on a chip that
    // always renders the badge.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);
    await expect(chipB).toHaveAttribute("data-editing", "0");

    await openSubscriptionsPage(pageA);
    const chipA = pageA.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipA).toBeVisible({ timeout: 10_000 });
    await expect(chipA).toHaveAttribute("data-scope", "org");

    // ── Admin A applies the chip + opens the Save dialog ─────
    // Apply the chip first so applySavedView populates the
    // toolbar filter inputs AND sets `activeView` to the shared
    // view. The latter matters because openSaveViewDialog reads
    // `activeView?.scope` to decide the default value of the
    // share toggle — without this the toggle would default off,
    // the heartbeat (`presencePingTarget`) would never fire, and
    // there'd be no presence event for admin B to receive.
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
    // non-empty the heartbeat fires its first POST
    // /saved-views/presence inside the same tick — we listen for
    // that response so the appearance assertion below isn't
    // racing the network. We also capture the wall-clock instant
    // of the ping so the post-kill drain assertion has a known
    // reference for the TTL math (PRESENCE_TTL_MS = 12s from
    // last ping → eviction).
    const pingResp = pageA.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/presence")
        && r.request().method() === "POST"
        && r.status() === 200,
      { timeout: 10_000 },
    );
    await pageA.getByTestId("input-saved-view-name").fill(VIEW_NAME);
    await pingResp;

    // ── Indicator appears on admin B via steady-state SSE ────
    // We need a known-good "lit" state on admin B's chip BEFORE
    // we kill admin A's tab. Without this anchor, the post-kill
    // drain assertion could pass simply because the indicator
    // never lit up in the first place (e.g. a regression in
    // presencePingTarget wiring), making the test trivially
    // green.
    const indicatorB = pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`);
    await expect(indicatorB).toBeVisible({ timeout: 10_000 });
    await expect(indicatorB).toHaveAttribute("data-editor-count", "1");
    const adminAId = fixtures.adminAId;
    if (adminAId == null) throw new Error("admin A id missing from fixtures");
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toBeVisible({ timeout: 5_000 });
    await expect(chipB).toHaveAttribute("data-editing", "1");

    // ── KILL admin A's tab (no clean shutdown) ───────────────
    // We close the entire BrowserContext (rather than just the
    // page) so there's no chance any leftover navigation, retry
    // timer, or service worker on the context could quietly
    // finish a DELETE on the way out. `runBeforeUnload: false`
    // is the Playwright default but we set it explicitly to
    // document intent: no beforeunload handler runs, no
    // navigation cleanup runs, the JS context is destroyed
    // outright. Crucially, React's useEffect cleanup is NOT a
    // beforeunload handler — it only runs when a component
    // unmounts within a live React tree, which doesn't happen
    // when the JS realm is torn down. So the heartbeat
    // useEffect's cleanup that would normally fire DELETE
    // /saved-views/presence (see the cleanup body in
    // WebhookSubscriptions.tsx → presencePingTarget effect)
    // never executes. We capture the instant of the kill so the
    // worst-case drain budget below is anchored to it.
    //
    // Note on Playwright versions: `BrowserContext.close()`
    // doesn't accept a `runBeforeUnload` option (it's a Page
    // option). Closing the page first with explicit
    // `runBeforeUnload: false` covers both interpretations of
    // "tab killed" — beforeunload-style and abrupt-context-
    // teardown — and matches the failure-mode wording in the
    // task description. Closing the context immediately
    // afterwards prevents any retry/visibility timer from
    // catching a final tick.
    const tabKilledAt = Date.now();
    await pageA.close({ runBeforeUnload: false });
    await ctxA.close();
    ctxAClosed = true;

    // ── Sanity: indicator is still lit right after the kill ──
    // The heartbeat ping just before the kill bumped admin A's
    // lastSeenAt, so PRESENCE_TTL_MS = 12s hasn't elapsed yet.
    // If a regression removed the TTL window entirely (e.g. the
    // sweeper started evicting on every tick regardless of age)
    // the badge would clear instantly here — and a 25s "drain
    // by then" assertion below would still trivially pass. This
    // short window guards against that, while staying well
    // under the 12s TTL so we can't fight against a legitimate
    // sweep at the boundary.
    await pageB.waitForTimeout(2_000);
    await expect(indicatorB).toBeVisible();
    await expect(indicatorB).toHaveAttribute("data-editor-count", "1");
    await expect(chipB).toHaveAttribute("data-editing", "1");

    // ── Indicator must drain on admin B via TTL sweep ────────
    // PRESENCE_TTL_MS = 12s, PRESENCE_SWEEP_INTERVAL_MS = 5s →
    // worst-case 12s + 5s tick + a beat for the SSE frame to
    // travel and the React reducer to apply ≈ 18s. Budget 25s
    // to absorb CI scheduling jitter. If this drain budget ever
    // needs widening past ~30s the failure is almost certainly
    // a real regression in the TTL sweeper or its emit-on-
    // eviction path — that's the whole regression class this
    // spec exists to catch, so a wider budget would defeat its
    // purpose.
    //
    // The badge is rendered conditionally on
    // `liveEditors.length > 0` so the element is removed from
    // the DOM (not just hidden) when presence drains.
    // `toHaveCount(0)` is the matching assertion.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0, { timeout: 25_000 });
    // The chip-level visual cue (border / background tint
    // admins actually see) mirrors the indicator state — a
    // regression that broke the chip prop wiring but kept the
    // badge in sync (or vice versa) would still surface here.
    await expect(chipB).toHaveAttribute("data-editing", "0");
    // And admin A's avatar is gone from the chip-row — locks
    // in that the drain didn't just hide the badge wrapper
    // while leaving the editor entry stale in the local map.
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toHaveCount(0);

    // Sanity check on the timing: the badge couldn't have
    // possibly drained before PRESENCE_TTL_MS (12s) elapsed
    // from the last heartbeat ping. The kill happened right
    // after a ping (we awaited `pingResp` before opening the
    // dialog title) so `tabKilledAt` is a reasonable proxy for
    // the last-ping wall clock. If the drain landed in less
    // than ~10s, something other than the TTL sweep cleared
    // the badge — most likely a stray DELETE leaked out
    // somehow, which the assertion immediately below would
    // also catch, but the timing check fails closer to the
    // root cause.
    const drainedAfterMs = Date.now() - tabKilledAt;
    expect(drainedAfterMs).toBeGreaterThanOrEqual(10_000);

    // ── Wire-level guard: NO DELETE went out from admin A ────
    // The whole point of this spec is the TTL-sweep recovery
    // path. If a DELETE somehow leaked through (e.g. a future
    // refactor moves the cleanup onto a beforeunload handler,
    // or the page acquires a service worker that flushes
    // pending requests on tab close) then this spec would
    // silently turn into a duplicate of the reconnect-clear
    // spec — passing for the wrong reason and leaving the
    // TTL-sweep path uncovered again.
    expect(adminADeleteRequests).toEqual([]);
  } finally {
    if (!ctxAClosed) {
      await ctxA.close().catch(() => undefined);
    }
    await ctxB.close().catch(() => undefined);
  }
});
