import { test, expect, type BrowserContext, type Page, type Request } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the shared-view PRESENCE indicator's
// tab-crashed recovery path (Task #623 fast path). When admin A's
// tab is killed with no clean shutdown, the server's SSE close
// hook releases admin A's presence rows and admin B's "X is
// editing" badge drains within ~1s — well under the 12s TTL. The
// neighbouring reconnect-clear spec (Task #546) covers the
// orthogonal "client-fired DELETE" recovery path; this one
// asserts that NO DELETE ever leaves the wire so the SSE-close
// path is the only thing that could have cleared the badge.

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

// Drain budget for the SSE-close fast path: generous CI margin,
// must stay strictly below PRESENCE_TTL_MS (12s) so a regression
// that fell back to the sweeper would fail this test.
const FAST_PATH_DRAIN_BUDGET_MS = 6_000;
// Anything faster than ~10s implies the fast path fired (sweeper
// floor is 12s); 9s leaves a 1s margin on a clock-skewed CI box.
const FAST_PATH_DRAIN_CEILING_MS = 9_000;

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

test("admin B's chip presence indicator drains via the SSE-close fast path within a few seconds of admin A's tab being killed", async ({ browser }) => {
  test.setTimeout(90_000);

  // Independent contexts: distinct user ids prevent the client's
  // `otherEditorsFor` self-filter from silencing admin B's chip.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  // Wire-level guard: capture every DELETE /presence from admin
  // A so we can prove the badge cleared via the SSE-close path,
  // not via a stray client-fired DELETE on tab teardown.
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

    // Admin B first so its SSE is attached before admin A's
    // POST /presence — guarantees the join push lands on B.
    await openSubscriptionsPage(pageB);
    const chipB = pageB.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipB).toBeVisible({ timeout: 10_000 });
    await expect(chipB).toHaveAttribute("data-scope", "org");
    // Baseline negative state.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);
    await expect(chipB).toHaveAttribute("data-editing", "0");

    await openSubscriptionsPage(pageA);
    const chipA = pageA.getByTestId(`chip-saved-view-${VIEW_NAME}`);
    await expect(chipA).toBeVisible({ timeout: 10_000 });
    await expect(chipA).toHaveAttribute("data-scope", "org");

    // Apply the chip so `activeView.scope === 'org'` — needed
    // for the share toggle to default ON, which is what enables
    // the presence heartbeat in the Save dialog.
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

    // Wait for the first POST /presence so the appearance check
    // below isn't racing the network.
    const pingResp = pageA.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/presence")
        && r.request().method() === "POST"
        && r.status() === 200,
      { timeout: 10_000 },
    );
    await pageA.getByTestId("input-saved-view-name").fill(VIEW_NAME);
    await pingResp;

    // Anchor: admin B's chip MUST visibly light up before the
    // kill, otherwise the post-kill assertion would trivially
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

    // Kill the JS realm — no beforeunload, no useEffect cleanup,
    // no chance to fire DELETE /presence.
    const tabKilledAt = Date.now();
    await pageA.close({ runBeforeUnload: false });
    await ctxA.close();
    ctxAClosed = true;

    // Indicator must drain via the SSE-close fast path.
    await expect(
      pageB.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0, { timeout: FAST_PATH_DRAIN_BUDGET_MS });
    await expect(chipB).toHaveAttribute("data-editing", "0");
    await expect(
      pageB.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toHaveCount(0);

    // Strictly faster than the TTL floor — proves the fast path
    // fired and we didn't silently regress to sweeper-only.
    const drainedAfterMs = Date.now() - tabKilledAt;
    expect(drainedAfterMs).toBeLessThanOrEqual(FAST_PATH_DRAIN_CEILING_MS);

    expect(adminADeleteRequests).toEqual([]);
  } finally {
    if (!ctxAClosed) {
      await ctxA.close().catch(() => undefined);
    }
    await ctxB.close().catch(() => undefined);
  }
});
