import { test, expect, type BrowserContext, type Page, type Request } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the per-user stream-count gating that
// protects multi-tab admins from being falsely evicted from the
// shared-view "X is editing" indicator when one of their tabs
// closes (Task #623).
//
// The integration sibling
// (`webhook-shared-view-presence-realtime.integration.test.ts` →
// "does NOT release presence when another live SSE stream from the
// same user remains") already pins this contract at the SSE-route
// level. This spec mirrors the neighbouring single-tab tab-crash
// fast-path spec
// (`webhook-subs-shared-view-presence-tab-crash-clear.spec.ts`) but
// drives the full UX through three real browser contexts:
//
//   - admin A tab 1 (holds the Save dialog → presence heartbeat)
//   - admin A tab 2 (no Save dialog, just an open SSE stream)
//   - admin B (teammate watching the chip's editing badge)
//
// We assert two halves of the gating contract end-to-end:
//
//   1. Killing admin A's tab 2 while tab 1 is still alive MUST
//      leave admin B's badge lit — the server's release-lease path
//      reports `wasLast=false` and skips the fast clear.
//   2. Killing the LAST surviving admin A tab (tab 1) MUST drain
//      the badge within the same fast-path budget as the single-tab
//      spec — the per-user stream count drops to 0, so the SSE
//      close path is allowed to fire `clearAllSharedViewPresence`.
//
// As with the sibling spec we additionally assert that no client-
// fired DELETE /presence ever leaves either of admin A's tabs, so
// the ONLY mechanism that could have moved the badge state is the
// server's SSE-close hook + per-user stream counter.

const TAG = `whpmtg${Math.random().toString(36).slice(2, 8)}`;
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
const VIEW_NAME = `Presence Multi Tab ${TAG}`;
// Seed values both admins hydrate to once the chip is applied.
const SEED_MIN_MB = "3.25";
const SEED_MIN_ROWS = "9";

// Drain budget for the SSE-close fast path: generous CI margin,
// must stay strictly below PRESENCE_TTL_MS (12s) so a regression
// that fell back to the sweeper would fail this test.
const FAST_PATH_DRAIN_BUDGET_MS = 6_000;
// Anything faster than ~10s implies the fast path fired (sweeper
// floor is 12s); 9s leaves a 1s margin on a clock-skewed CI box.
const FAST_PATH_DRAIN_CEILING_MS = 9_000;
// Window we hold open after killing tab 2 to prove the badge does
// NOT drain. Sized to comfortably exceed FAST_PATH_DRAIN_BUDGET_MS
// (6s) so a regression that fired the fast path on a per-user
// stream count of 1-but-still-alive cannot squeak through, while
// staying well below the 12s sweeper floor where the TTL path
// would muddy the signal.
const GATING_HOLD_OBSERVATION_MS = 6_500;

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

  // One subscription so the page renders in a non-empty state — the
  // presence flow doesn't depend on subscription rows but the page
  // is friendlier to interact with when not in the empty state.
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
// returning. The waitForResponse must be set up BEFORE goto() so we
// can't miss the stream request that fires during the page's mount
// effect. The same `/saved-views/events/stream` endpoint serves
// both edit-event pushes AND presence pushes.
async function openSubscriptionsPage(page: Page) {
  // Wait for the SSE response headers AND for the client's ready
  // gate to flip. The 200 status fires when the server flushes
  // headers, which happens BEFORE `acquireStreamLease` resolves —
  // so a test that only awaits the response could race the lease
  // acquisition and start asserting per-user stream-count gating
  // while one of the two A-tabs hadn't actually been counted yet.
  // The client only flips its `sharedSseConnected` flag (which
  // hides the "Reconnecting…" badge) on receiving the server's
  // `event: ready` payload — and the server only emits `ready`
  // AFTER the lease is held (see public-api.ts ~L1156). So the
  // badge disappearing is a strict, app-visible signal that the
  // lease is in hand and the per-user stream count has incremented.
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
  await expect(
    page.getByTestId("badge-shared-view-history-realtime-offline"),
  ).toHaveCount(0, { timeout: 10_000 });
}

// Wire-level DELETE observer factory. We attach this to BOTH of
// admin A's contexts so we can prove the only mechanism that could
// have moved the badge state was the server's SSE-close hook +
// per-user stream-count gating — never a stray client-fired DELETE
// on tab teardown.
function captureDeleteRequests(ctx: BrowserContext, sink: string[]): void {
  ctx.on("request", (req: Request) => {
    if (
      req.method() === "DELETE"
      && req.url().includes("/public-api/webhooks/saved-views/presence")
    ) {
      sink.push(req.url());
    }
  });
}

test("admin B's badge stays lit when admin A closes one of two open tabs, then drains via the fast path when the LAST tab dies", async ({ browser }) => {
  // Three logins + three SSE attaches + two kill phases — needs
  // more head-room than the default 90s config timeout.
  test.setTimeout(180_000);

  // Two distinct contexts for admin A so the server sees two
  // independent SSE streams and the per-user stream counter sits at
  // 2 before either tab is killed. A single context with two pages
  // would share auth cookies but still produce two SSE streams; the
  // distinct contexts mirror the realistic two-window or
  // two-device case and give us cleanly separated DELETE observers.
  const ctxA1: BrowserContext = await browser.newContext();
  const ctxA2: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA1 = await ctxA1.newPage();
  const pageA2 = await ctxA2.newPage();
  const pageB = await ctxB.newPage();

  const adminA1DeleteRequests: string[] = [];
  const adminA2DeleteRequests: string[] = [];
  captureDeleteRequests(ctxA1, adminA1DeleteRequests);
  captureDeleteRequests(ctxA2, adminA2DeleteRequests);

  let ctxA1Closed = false;
  let ctxA2Closed = false;

  try {
    await Promise.all([
      login(pageA1, ADMIN_A_USERNAME),
      login(pageA2, ADMIN_A_USERNAME),
      login(pageB, ADMIN_B_USERNAME),
    ]);

    // Admin B first so its SSE is attached before admin A's POST
    // /presence — guarantees the join push lands on B.
    await openSubscriptionsPage(pageB);
    const chipB = pageB.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipB).toBeVisible({ timeout: 10_000 });
    await expect(chipB).toHaveAttribute("data-scope", "org");
    // Baseline negative state.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);
    await expect(chipB).toHaveAttribute("data-editing", "0");

    // Bring up BOTH of admin A's tabs and confirm each one's SSE
    // stream is established BEFORE we ping presence. That way the
    // server's per-user stream counter sits at 2 by the time we
    // start asserting gating behaviour — otherwise the timing of
    // tab 2's stream attach vs. tab 2's destroy could mask the
    // counter being effectively 1 the whole time.
    await openSubscriptionsPage(pageA1);
    await openSubscriptionsPage(pageA2);

    const chipA1 = pageA1.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipA1).toBeVisible({ timeout: 10_000 });
    await expect(chipA1).toHaveAttribute("data-scope", "org");

    // Apply the chip on tab 1 so `activeView.scope === 'org'` —
    // needed for the share toggle to default ON, which is what
    // enables the presence heartbeat in the Save dialog.
    await chipA1.getByTestId(`button-apply-saved-view-${VIEW_NAME}`).click();
    await expect(pageA1.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);

    await pageA1.getByTestId("button-save-subs-view").click();
    const dialog = pageA1.getByTestId("dialog-save-subs-view");
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    const shareCheckbox = pageA1.getByTestId("checkbox-saved-view-share");
    await expect(shareCheckbox).toBeVisible({ timeout: 5_000 });
    if (!(await shareCheckbox.isChecked())) {
      await shareCheckbox.check();
    }
    await expect(shareCheckbox).toBeChecked();

    // Wait for the first POST /presence so the appearance check
    // below isn't racing the network.
    const pingResp = pageA1.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/presence")
        && r.request().method() === "POST"
        && r.status() === 200,
      { timeout: 10_000 },
    );
    await pageA1.getByTestId("input-saved-view-name").fill(VIEW_NAME);
    await pingResp;

    // Anchor: admin B's chip MUST visibly light up before either
    // kill, otherwise the post-kill assertions would trivially
    // pass on a chip that never lit.
    const indicatorB = pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`);
    await expect(indicatorB).toBeVisible({ timeout: 10_000 });
    await expect(indicatorB).toHaveAttribute("data-editor-count", "1");
    const adminAId = fixtures.adminAId;
    if (adminAId == null) throw new Error("admin A id missing from fixtures");
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toBeVisible({ timeout: 5_000 });
    await expect(chipB).toHaveAttribute("data-editing", "1");

    // ── Half 1: kill tab 2, badge MUST stay lit ──────────────────
    // Tab 2 has NO Save dialog open and therefore NO presence
    // ping of its own — its only contribution is the per-user
    // stream counter. The server's release-lease path should
    // observe that admin A still has 1 live stream (tab 1) and
    // refuse to fast-clear the row.
    const tab2KilledAt = Date.now();
    await pageA2.close({ runBeforeUnload: false });
    await ctxA2.close();
    ctxA2Closed = true;

    // Hold the observation window open well past the fast-path
    // drain ceiling. If gating regressed, the badge would drain
    // within ~1s; if the sweeper is the only thing keeping the
    // row alive that's still fine here because we're well below
    // its 12s TTL floor. So a badge that's still lit throughout
    // this window can ONLY be explained by the gating contract
    // holding AND tab 1's heartbeat keeping the row alive.
    const observationDeadline = tab2KilledAt + GATING_HOLD_OBSERVATION_MS;
    while (Date.now() < observationDeadline) {
      await expect(indicatorB).toBeVisible();
      await expect(indicatorB).toHaveAttribute("data-editor-count", "1");
      await expect(
        pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
      ).toBeVisible();
      await expect(chipB).toHaveAttribute("data-editing", "1");
      await pageB.waitForTimeout(500);
    }

    // ── Half 2: kill the last surviving tab, badge MUST drain ────
    // With tab 1 also gone, the per-user stream count drops to 0,
    // so the SSE close path is allowed to fire the fast clear.
    // The drain budget here mirrors the single-tab tab-crash
    // spec — strictly faster than the 12s TTL floor.
    const tab1KilledAt = Date.now();
    await pageA1.close({ runBeforeUnload: false });
    await ctxA1.close();
    ctxA1Closed = true;

    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0, { timeout: FAST_PATH_DRAIN_BUDGET_MS });
    await expect(chipB).toHaveAttribute("data-editing", "0");
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toHaveCount(0);

    // Strictly faster than the TTL floor — proves the fast path
    // fired on the last-tab close and we didn't silently regress
    // to sweeper-only.
    const drainedAfterMs = Date.now() - tab1KilledAt;
    expect(drainedAfterMs).toBeLessThanOrEqual(FAST_PATH_DRAIN_CEILING_MS);

    // Neither admin A tab fired a client-side DELETE /presence —
    // both badge transitions (stays lit on tab-2 close, drains on
    // tab-1 close) are wholly attributable to the SSE-close hook
    // observing the per-user stream-count gate.
    expect(adminA1DeleteRequests).toEqual([]);
    expect(adminA2DeleteRequests).toEqual([]);
  } finally {
    if (!ctxA1Closed) {
      await ctxA1.close().catch(() => undefined);
    }
    if (!ctxA2Closed) {
      await ctxA2.close().catch(() => undefined);
    }
    await ctxB.close().catch(() => undefined);
  }
});
