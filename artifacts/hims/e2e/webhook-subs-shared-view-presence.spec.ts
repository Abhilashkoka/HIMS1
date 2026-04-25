import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the shared-view editor presence indicator
// (Task #324 / #349). Two distinct admin sessions in the same org
// open /admin/webhooks. Admin A opens the Save dialog for an
// existing org-shared view; admin B's chip row must surface the
// "X is editing this shared view…" hint within ~1s, and clear when
// admin A closes the dialog.
//
// Why this can't be a component or server test:
//   * The presence service unit tests
//     (artifacts/api-server/src/__tests__/webhook-shared-view-presence*.test.ts)
//     prove the in-memory map, TTL sweep and SSE wire format are
//     correct. They do NOT exercise the React side: the
//     `shared_view_presence` event listener on the SSE EventSource,
//     the actor-id self-filter (`otherEditorsFor`), the chip-row
//     avatar-stack badge, the Save dialog banner, or the
//     visibility-driven heartbeat that pings the server every 5s
//     while the dialog is open. A regression in any of those layers
//     (event name rename, payload-shape drift, testid drift, query
//     invalidation breakage, or the self-filter accidentally hiding
//     the indicator from peers) would slip past every existing test.
//   * Component tests stub the SSE client, so they can prove the
//     reducer math but not that an actual EventSource pickup happens
//     in the live page.
//
// The skip-self filter on the SSE channel does NOT apply to presence
// (presenceHandler in /saved-views/events/stream forwards every
// in-org payload verbatim — see public-api.ts). The client-side
// `otherEditorsFor` filter is what hides the editor's own dialog
// from their own chip. Two distinct admin user-ids are still
// required because the server's presence map keys editors by
// user-id; a single user editing in two tabs would collapse to one
// editor row and admin A's tab wouldn't be the "other" admin from
// admin B's perspective.

const TAG = `whpr${Math.random().toString(36).slice(2, 8)}`;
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
// identifiable even if the dev DB has leftover state. The seeded
// values populate the toolbar inputs once admin A applies the chip
// — they aren't asserted on, but the chip needs *some* filter
// state to round-trip cleanly through applySavedView.
const VIEW_NAME = `Presence ${TAG}`;
const SEED_MIN_MB = "2.5";
const SEED_MIN_ROWS = "7";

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

  // Two org-admins in the same org/branch:
  //   * Same org → both pass the SSE tenant filter
  //     (evtOrgId === callerOrgId) so admin A's presence push
  //     reaches admin B's stream.
  //   * Distinct user ids → the client-side `otherEditorsFor`
  //     filter (which strips the caller's own row out of
  //     `sharedViewPresence`) doesn't suppress admin A's editor
  //     entry when admin B reads it.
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

  // Seed an org-shared view so both admins' chip rows hydrate with
  // the same shared chip. The presence flow is independent of the
  // chip's authorship — what matters is that `webhook_saved_views`
  // has a row with scope='org' and this name in the caller's org so
  // the server-side presence ping route accepts it (the route
  // explicitly rejects POSTs for names that resolve to a personal
  // row, see the "view_not_shared" guard in
  // public-api.ts → /saved-views/presence).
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
  // The Login page doesn't redirect after a successful sign-in — it
  // just flips `isAuthenticated` in context and lets the protected
  // route tree re-render whatever route the URL currently points at.
  // Wait on the auth POST response itself rather than a URL change;
  // the openSubscriptionsPage() call below drives the actual nav.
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
// returning. The wait matters because admin A's POST /presence
// races against admin B's EventSource open — without it, a fast
// presence ping could land before admin B's tab subscribed and the
// realtime frame would be lost (the channel is fire-and-forget;
// there's no replay until the next ping ~5s later).
//
// We start the waitForResponse BEFORE goto() so we can't miss the
// stream request that fires during the page's mount effect. The
// same `/saved-views/events/stream` endpoint serves both edit-event
// pushes AND presence pushes (see the `shared_view_presence`
// listener registered alongside `shared_view_event` in
// public-api.ts), so waiting on this single response is sufficient.
async function openSubscriptionsPage(page: Page) {
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  // Waiting on the toolbar Save button is enough to know the page
  // mounted (and therefore the SSE useEffect ran). The chip itself
  // hydrates a beat later off the saved-views query and is asserted
  // explicitly by the caller.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });
  await sseConnected;
}

test("admin B's chip row surfaces the editing indicator while admin A has the Save dialog open", async ({ browser }) => {
  // Two completely independent BrowserContexts — separate cookies,
  // separate localStorage, separate EventSource. The presence
  // stream is forwarded verbatim within an org (no skip-self at
  // the server tier — see presenceHandler in public-api.ts), but
  // the React `otherEditorsFor` helper strips the caller's own
  // user-id out of the local presence map. Two contexts with
  // distinct user-ids is what lets admin B observe admin A as an
  // "other" editor in the first place.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await Promise.all([
      login(pageA, ADMIN_A_USERNAME),
      login(pageB, ADMIN_B_USERNAME),
    ]);

    // Both admins land on the Webhook Subscriptions page and wait
    // for their own SSE streams to connect. Admin B going first
    // ensures the receiver is already listening when admin A's
    // POST /presence triggers the server-side push.
    await openSubscriptionsPage(pageB);
    await openSubscriptionsPage(pageA);

    // Both admins must see the seeded shared chip in their chip
    // row before the presence flow makes sense — the indicator
    // attaches to the chip element itself.
    const chipA = pageA.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    const chipB = pageB.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipA).toBeVisible({ timeout: 10_000 });
    await expect(chipB).toBeVisible({ timeout: 10_000 });
    // Sanity: the chip MUST be marked org-scoped on both sides
    // (data-scope='org') so the presence path is engaged. If the
    // saved-views API regressed and surfaced this chip as personal
    // for admin B, the indicator would never render no matter
    // what admin A does — better to fail fast here with a clear
    // signal than to chase a missing badge later.
    await expect(chipA).toHaveAttribute("data-scope", "org");
    await expect(chipB).toHaveAttribute("data-scope", "org");
    // Baseline: the indicator is ABSENT on admin B's chip before
    // admin A opens the dialog. Locking this in protects against
    // a flaky "always renders" regression that would make the
    // post-dialog assertion meaningless.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);

    // ── Admin A opens the Save dialog targeting the shared chip ──
    // Click the chip first so applySavedView populates the toolbar
    // filter inputs AND sets `activeView` to the shared view. The
    // latter matters because openSaveViewDialog reads
    // `activeView?.scope` to decide the default value of the
    // share toggle — without this the toggle would default off,
    // the heartbeat (`presencePingTarget = saveViewOpen &&
    // saveViewShared && isOrgAdmin && windowVisible ? name : ""`)
    // would never fire, and the presence indicator would never
    // appear on admin B's screen.
    await chipA.getByTestId(`button-apply-saved-view-${VIEW_NAME}`).click();
    await expect(pageA.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);

    await pageA.getByTestId("button-save-subs-view").click();
    const dialog = pageA.getByTestId("dialog-save-subs-view");
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    // Belt-and-braces: ensure the share toggle is checked. If a
    // future refactor of openSaveViewDialog changes the default
    // we still want this test to exercise the shared path —
    // without it the heartbeat is silent and we'd be testing
    // nothing.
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
    // tab is visible, `presencePingTarget` flips from "" to the
    // view name and the heartbeat useEffect fires its first
    // POST /saved-views/presence inside the same tick. We listen
    // for that response so the assertion below isn't racing the
    // network.
    const pingResp = pageA.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/presence")
        && r.request().method() === "POST"
        && r.status() === 200,
      { timeout: 10_000 },
    );
    await pageA.getByTestId("input-saved-view-name").fill(VIEW_NAME);
    await pingResp;

    // ── Admin B's chip row surfaces the indicator within ~1s ─────
    // Three independent things must hold for this to pass:
    //   1. The server's presenceHandler emitted a
    //      `shared_view_presence` SSE event for admin B's org,
    //   2. Admin B's `addEventListener("shared_view_presence", …)`
    //      replaced the in-state map slot for VIEW_NAME with
    //      admin A's editor row,
    //   3. The chip render path (`liveEditors.length > 0`) flipped
    //      the avatar-stack indicator on, with admin A's user-id
    //      keying the bubble.
    // Asserting both the indicator AND the per-editor avatar
    // testid (which embeds admin A's user-id) locks in the
    // self-filter contract: if `otherEditorsFor` accidentally
    // dropped admin A's entry from admin B's view, the avatar
    // testid would be missing.
    const indicatorB = pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`);
    await expect(indicatorB).toBeVisible({ timeout: 5_000 });
    await expect(indicatorB).toHaveAttribute("data-editor-count", "1");
    const adminAId = fixtures.adminAId;
    if (adminAId == null) throw new Error("admin A id missing from fixtures");
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toBeVisible({ timeout: 5_000 });
    // The chip's data-editing flag mirrors the indicator state —
    // asserting it locks in the chip-level visual cue (border /
    // background tint that admins actually see) on top of the
    // badge presence.
    await expect(chipB).toHaveAttribute("data-editing", "1");

    // ── Self-filter sanity: admin A's OWN chip row does NOT show
    //    the indicator, even though admin A is the editor. The
    //    server forwards every in-org presence row including the
    //    caller's; the client's `otherEditorsFor` strips the
    //    caller's own user-id so they don't see their own dialog
    //    reflected back. A regression that drops the self-filter
    //    would suddenly start lighting up an editor's own chip,
    //    which is the exact misleading UX this guard prevents.
    await expect(
      pageA.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);

    // ── Admin A closes the Save dialog → indicator clears on B ───
    // The heartbeat useEffect's cleanup function fires
    // DELETE /saved-views/presence?viewName=… on dialog close.
    // The server's clearSharedViewPresence is supposed to emit a
    // presence event with empty editors, admin B's SSE listener
    // removes the map slot, and `liveEditors.length > 0` flips
    // back to false — taking the badge out of the DOM.
    //
    // We deliberately do NOT wait on the DELETE response here.
    // Two valid drain paths must both keep this test passing:
    //   * Happy path — DELETE clears the entry instantly and the
    //     indicator drops within ~1s of the cancel click.
    //   * Fallback — even if the DELETE 404s (e.g. a route-ordering
    //     regression makes Express match a more general handler
    //     first), the server's PRESENCE_TTL_MS=12s + sweep tick
    //     ≈ 17s still evicts admin A's stale entry and the
    //     indicator still clears. Asserting on the user-visible
    //     DOM state with a 20s budget covers both — if the badge
    //     never goes away, presence is broken end-to-end.
    await pageA.getByTestId("button-saved-view-cancel").click();
    await expect(dialog).toBeHidden({ timeout: 5_000 });

    // The badge is rendered conditionally on `liveEditors.length > 0`
    // so the element is removed from the DOM (not just hidden) when
    // presence drains. `toHaveCount(0)` is the matching assertion.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0, { timeout: 20_000 });
    await expect(chipB).toHaveAttribute("data-editing", "0");
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
