import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// Task #487 — end-to-end coverage for the audit panel's cross-device
// filter sync (Task #417). The integration suite at
// artifacts/api-server/src/__tests__/webhook-audit-history-filters
// .integration.test.ts exercises the GET / PUT / DELETE routes and
// the per-user keying directly against the DB; this spec walks the
// full client flow that the routes exist to support:
//
//   1. Same admin opens the page in two browser contexts (= two
//      "devices" — separate cookies, separate localStorage).
//   2. Session A picks a view-name substring and an action filter;
//      the debounced PUT pushes the bundle to the server.
//   3. Session B reloads. Its mount-time GET pulls the bundle and
//      the audit panel's filter inputs hydrate to the values
//      session A set — without any local state from session A
//      being available on session B's device.
//   4. Session A clicks Clear filters; the explicit DELETE wipes
//      the server row.
//   5. Session B reloads. The mount-time GET now returns blank, so
//      the inputs hydrate to the empty defaults and the Clear
//      button retires.
//
// Why this can't be a component / API test:
//   * The hydration effect in WebhookSubscriptions.tsx (Server-wins
//     branch in the auditFiltersHydrated useEffect) only runs on a
//     real mount with a real react-query response. A unit test that
//     stubs the query short-circuits both the loading-state guard
//     and the LS-fallback branch, so a regression that flipped the
//     condition (e.g. "use LS even when server has values") would
//     pass component tests but break the cross-device promise.
//   * The debounced PUT pipeline (250 ms view-name debounce + 400
//     ms PUT debounce + the auditFiltersSkipNextPut one-shot) is
//     timing-sensitive across multiple state transitions. Only a
//     real browser exercises the real timers in the order the user
//     encounters them; a fake-timers stub would trivially hit any
//     ordering and still pass.
//   * "Different device" specifically means a different
//     localStorage namespace. Two BrowserContexts isolate storage
//     in a way that no in-process unit harness can simulate.

const TAG = `whfs${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
const ADMIN_FULL_NAME = `${TAG} Admin`;

// The view-name substring session A picks. Carries the per-run TAG
// so an asserted "session B's input has this exact text" can never
// accidentally match leftover state from a prior run on the shared
// dev DB.
const SYNCED_VIEW_NAME = `${TAG}-storage`;
const SYNCED_ACTION_VALUE = "deleted";
const SYNCED_ACTION_LABEL = "Deleted";

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminId?: number;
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

  // Bootstrap the audit-history-filters table ourselves so the very
  // first PUT from the spec doesn't race the API server's lazy
  // bootstrap (mirrors the pattern in the sibling load-older spec).
  // The schema must match the one in
  // artifacts/api-server/src/services/public-api/audit-history-filters.ts
  // — if that contract changes, the bootstrap there is authoritative
  // and this CREATE TABLE IF NOT EXISTS is a no-op anyway.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_audit_history_filters (
      org_id         INTEGER NOT NULL,
      user_id        INTEGER NOT NULL,
      actor_user_id  INTEGER,
      view_name      TEXT NOT NULL DEFAULT '',
      action         TEXT NOT NULL DEFAULT 'all',
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id)
    );
  `);
  // The audit panel's mount also fires the SSE stream which inspects
  // webhook_subscriptions; pre-create that table too so its first
  // request can't race the route's lazy bootstrap.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);

  const [{ id: adminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, ADMIN_FULL_NAME, branchId],
  );
  fixtures.adminId = adminId;
});

test.afterAll(async () => {
  try {
    if (fixtures.adminId) {
      // The PUT/DELETE endpoints write keyed by (org_id, user_id) —
      // wipe both this admin's filter row and any leftover from a
      // previous run with the same org id (defensive).
      await q(
        `DELETE FROM webhook_audit_history_filters WHERE user_id = $1`,
        [fixtures.adminId],
      ).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_audit_history_filters WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    if (fixtures.adminId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.adminId])
        .catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.adminId])
        .catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.adminId])
        .catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId])
        .catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId])
        .catch(() => undefined);
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(ADMIN_USERNAME);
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
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), {
    timeout: 15_000,
  });
}

// Open /admin/webhooks AND wait for the audit panel's mount-time
// GET on the per-user filter set to resolve. Pinning the predicate
// BEFORE goto() means we can't miss the response on a fast machine.
// Returning the parsed body lets the caller assert the server shape
// directly (rather than re-deriving it from the DOM, which would
// only prove "what the panel chose to render" rather than "what the
// server returned").
async function openSubscriptionsPageAndReadServerFilters(
  page: Page,
): Promise<{
  actorUserId: number | null;
  viewName: string;
  action: string;
}> {
  const filtersResp = page.waitForResponse(
    (r) =>
      r.url().includes("/api/public-api/webhooks/audit-history/filters")
      && r.request().method() === "GET"
      && r.status() === 200,
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  const resp = await filtersResp;
  await expect(page.getByTestId("card-shared-view-history")).toBeVisible({
    timeout: 15_000,
  });
  const body = await resp.json();
  return body.filters as {
    actorUserId: number | null;
    viewName: string;
    action: string;
  };
}

test("session B hydrates the audit-panel filters session A set, and clearing on A blanks them on B too", async ({
  browser,
}) => {
  // Two BrowserContexts = two independent localStorages and cookie
  // jars = two "devices". Logging the same admin into both is what
  // exercises the per-user keying path the task spec promises.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await Promise.all([login(pageA), login(pageB)]);

    // Both sessions land on the page with an empty server bundle
    // (the beforeAll clean-slate) so the test starts from a known
    // baseline. Asserting the GET shape directly catches a regression
    // where the route silently changed its blank shape.
    const seedA = await openSubscriptionsPageAndReadServerFilters(pageA);
    expect(seedA).toEqual({ actorUserId: null, viewName: "", action: "all" });
    const seedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(seedB).toEqual({ actorUserId: null, viewName: "", action: "all" });

    // Session B's UI starts blank too (no Clear-filters button visible
    // because hasAnyHistoryFilter is false). This is the precondition
    // for the "session B's filters changed after a reload" assertion
    // below — without it, we couldn't tell hydration apart from a
    // pre-existing leftover.
    await expect(pageB.getByTestId("input-shared-view-history-name"))
      .toHaveValue("");
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);

    // ── Session A picks filters ─────────────────────────────────────
    // Pin the PUT predicate BEFORE touching either control. The
    // viewName input has a 250 ms keystroke debounce and the PUT
    // effect adds 400 ms of its own; intermediate state changes
    // (action-only, then action+viewName) can fire their own PUTs.
    // We match only the request whose body has BOTH the synced view
    // name AND the synced action so we know we're looking at the
    // settled push, not a transient one.
    const settledPut = pageA.waitForResponse(
      (r) => {
        if (!r.url().includes("/api/public-api/webhooks/audit-history/filters"))
          return false;
        if (r.request().method() !== "PUT") return false;
        const body = r.request().postData() ?? "";
        return (
          body.includes(`"viewName":"${SYNCED_VIEW_NAME}"`)
          && body.includes(`"action":"${SYNCED_ACTION_VALUE}"`)
        );
      },
      { timeout: 20_000 },
    );

    // Action picks immediately; viewName is debounced. We set both
    // so the assertion at the end covers two distinct fields rather
    // than one (proves the whole bundle round-trips, not just one
    // field).
    await pageA.getByTestId("select-shared-view-history-action").click();
    await pageA
      .getByTestId(`option-shared-view-history-action-${SYNCED_ACTION_VALUE}`)
      .click();
    await pageA
      .getByTestId("input-shared-view-history-name")
      .fill(SYNCED_VIEW_NAME);

    const putResp = await settledPut;
    expect(putResp.status()).toBe(200);
    // The route echoes back its normalised view of the bundle —
    // assert it directly rather than only inferring from the next
    // GET. A regression that ignored the request body and persisted
    // a different shape would still return 200.
    const putBody = await putResp.json();
    expect(putBody.filters).toEqual({
      actorUserId: null,
      viewName: SYNCED_VIEW_NAME,
      action: SYNCED_ACTION_VALUE,
    });

    // ── Session B reloads → mount-time GET returns A's bundle ──────
    // The reload is the whole point: it forces session B to start
    // from a fresh module load with no in-memory state from before.
    // Any hydration regression (missed effect, stale-cache bug,
    // wrong query key, debounce eating the only change) would leave
    // session B's inputs blank here even though A's PUT succeeded.
    const hydratedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(hydratedB).toEqual({
      actorUserId: null,
      viewName: SYNCED_VIEW_NAME,
      action: SYNCED_ACTION_VALUE,
    });
    // The inputs reflect those values on the page itself — proving
    // the hydration effect actually wrote them into component state,
    // not just that the GET resolved with the right body.
    await expect(pageB.getByTestId("input-shared-view-history-name"))
      .toHaveValue(SYNCED_VIEW_NAME);
    await expect(pageB.getByTestId("select-shared-view-history-action"))
      .toContainText(SYNCED_ACTION_LABEL);
    // The Clear-filters button is rendered only when at least one
    // filter is active — its appearance after a reload is the
    // single tightest cross-device-sync signal in the panel UI.
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toBeVisible({ timeout: 5_000 });

    // ── Session A clears filters → DELETE wipes the server row ────
    const deleteResp = pageA.waitForResponse(
      (r) =>
        r.url().includes("/api/public-api/webhooks/audit-history/filters")
        && r.request().method() === "DELETE",
      { timeout: 15_000 },
    );
    await pageA
      .getByTestId("button-shared-view-history-clear-filters")
      .click();
    const delResp = await deleteResp;
    expect(delResp.status()).toBe(200);
    expect(await delResp.json()).toEqual({ ok: true });
    // Session A's UI should snap back to blank immediately.
    await expect(pageA.getByTestId("input-shared-view-history-name"))
      .toHaveValue("");
    await expect(
      pageA.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);

    // ── Session B reloads → blank everywhere again ────────────────
    // This is the second half of the spec's "Done looks like" — a
    // Clear on A propagates to B after a reload. A regression that
    // only tracked PUTs (and silently kept stale rows around on
    // DELETE) would surface here as session B still showing the
    // pre-clear filters after a fresh mount.
    const blankedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(blankedB).toEqual({
      actorUserId: null,
      viewName: "",
      action: "all",
    });
    await expect(pageB.getByTestId("input-shared-view-history-name"))
      .toHaveValue("");
    await expect(pageB.getByTestId("select-shared-view-history-action"))
      .toContainText(/All actions/i);
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
