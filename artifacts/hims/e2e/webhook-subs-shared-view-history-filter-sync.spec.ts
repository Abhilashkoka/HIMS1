import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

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
// Task #535 added a second test in this file for the third
// persisted slot — the editor (`actorUserId`) dropdown — which is
// otherwise untested at the e2e layer. The actor-id round-trip has
// its own normalization quirks (number vs null on the wire,
// dropdown population gated on a separate `events/actors` query)
// that the view-name + action coverage above can't catch on its
// own.
//
// Task #603 added a third test for the "From / To" date pickers
// (Task #481), which are now persisted in the same per-user
// server bundle as the editor / view-name / action filters.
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
  // Date-bound columns (Task #603), idempotent.
  await q(`
    ALTER TABLE webhook_audit_history_filters
      ADD COLUMN IF NOT EXISTS from_date TEXT NOT NULL DEFAULT ''
  `);
  await q(`
    ALTER TABLE webhook_audit_history_filters
      ADD COLUMN IF NOT EXISTS to_date TEXT NOT NULL DEFAULT ''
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
  // Task #535 — the actor dropdown in the audit panel is populated
  // from the org's distinct shared-view event actors (see
  // listSharedViewEventActors in services/public-api/saved-views.ts),
  // not the org's user list. A brand-new org has zero events and
  // therefore zero options — the actor dropdown would only offer
  // "All editors" and there'd be nothing for session A to pick. Seed
  // one event so the admin appears as a selectable editor; the row
  // also unblocks the dropdown's `disabled` state once the
  // mount-time `events/actors` query resolves.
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
  // The columns the API's bootstrap also adds — guarded so a table
  // that already carries them on the shared dev DB is a no-op.
  await q(
    `ALTER TABLE webhook_shared_view_events
       ADD COLUMN IF NOT EXISTS filters_snapshot JSONB`,
  );
  await q(
    `ALTER TABLE webhook_shared_view_events
       ADD COLUMN IF NOT EXISTS target_user_id INTEGER`,
  );

  const [{ id: adminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, ADMIN_FULL_NAME, branchId],
  );
  fixtures.adminId = adminId;

  // Seed exactly one shared-view event so the admin appears in the
  // actor dropdown the second test exercises. View name carries the
  // per-run TAG so a stale row from a prior failed run on the
  // shared dev DB can't accidentally surface a different actor with
  // the same id.
  await q(
    `INSERT INTO webhook_shared_view_events
       (org_id, actor_user_id, actor_name, view_name, action)
     VALUES ($1, $2, $3, $4, 'updated')`,
    [orgId, adminId, ADMIN_FULL_NAME, `${TAG}-seed-view`],
  );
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
      // Task #535 — clean up the seed event row we inserted so the
      // admin would appear in the actor dropdown.
      await q(
        `DELETE FROM webhook_shared_view_events WHERE org_id = $1`,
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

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
  fromDate: string;
  toDate: string;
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
    fromDate: string;
    toDate: string;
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
    await Promise.all([login(pageA, { username: ADMIN_USERNAME, password: PASSWORD }), login(pageB, { username: ADMIN_USERNAME, password: PASSWORD })]);

    // Both sessions land on the page with an empty server bundle
    // (the beforeAll clean-slate) so the test starts from a known
    // baseline. Asserting the GET shape directly catches a regression
    // where the route silently changed its blank shape.
    const seedA = await openSubscriptionsPageAndReadServerFilters(pageA);
    expect(seedA).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });
    const seedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(seedB).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });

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
      fromDate: "",
      toDate: "",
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
      fromDate: "",
      toDate: "",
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
      fromDate: "",
      toDate: "",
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

// Task #535 — same cross-device round-trip but for the editor
// (`actorUserId`) dropdown. Lives as its own test rather than being
// folded into the view-name + action test so a regression localised
// to the actor slot (e.g. the route silently dropping the field, or
// the client hydration effect normalising the id to null) names
// itself loudly in the report instead of hiding behind a multi-field
// failure. The previous test ends with an explicit DELETE so this
// one starts from the same blank-server baseline; both tests share
// the same admin (per beforeAll) and therefore the same per-user
// row keying.
test("session B hydrates the editor filter session A picks, and a clear on A blanks it on B too", async ({
  browser,
}) => {
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    // Self-reset before login so this test stands on its own when run
    // in isolation (`-g "editor filter"`) or after the first test
    // failed mid-flight and skipped its terminal DELETE. Wiping by
    // user_id is the same primary-key path the route's DELETE walks,
    // and it's safe even when no row exists.
    if (fixtures.adminId) {
      await q(
        `DELETE FROM webhook_audit_history_filters WHERE user_id = $1`,
        [fixtures.adminId],
      );
    }

    await Promise.all([login(pageA, { username: ADMIN_USERNAME, password: PASSWORD }), login(pageB, { username: ADMIN_USERNAME, password: PASSWORD })]);

    // Baseline: both sessions land on the page with a blank server
    // bundle (the self-reset above guarantees this regardless of
    // whether the previous test ran or cleaned up).
    const seedA = await openSubscriptionsPageAndReadServerFilters(pageA);
    expect(seedA).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });
    const seedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(seedB).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });

    // The actor dropdown is `disabled` until the events/actors query
    // resolves. Wait for it to be enabled BEFORE clicking, otherwise
    // the click would land on a disabled trigger and silently fail
    // to open the menu.
    await expect(pageA.getByTestId("select-shared-view-history-actor"))
      .toBeEnabled({ timeout: 15_000 });

    // Pin the PUT predicate before touching the dropdown. The actor
    // pick fires its PUT after the 400 ms debounce in the push
    // effect; we match on the request body containing the admin's
    // numeric id so a transient blank PUT (none expected here, but
    // future debouncing changes could introduce one) is not the
    // request we assert against.
    const expectedActorIdJson = `"actorUserId":${fixtures.adminId}`;
    const settledPut = pageA.waitForResponse(
      (r) => {
        if (!r.url().includes("/api/public-api/webhooks/audit-history/filters"))
          return false;
        if (r.request().method() !== "PUT") return false;
        const body = r.request().postData() ?? "";
        return body.includes(expectedActorIdJson);
      },
      { timeout: 20_000 },
    );

    // Open the dropdown and pick our seeded admin. Test ids are
    // stable across the dropdown — `option-shared-view-history-actor-${id}`.
    await pageA.getByTestId("select-shared-view-history-actor").click();
    await pageA
      .getByTestId(`option-shared-view-history-actor-${fixtures.adminId}`)
      .click();

    const putResp = await settledPut;
    expect(putResp.status()).toBe(200);
    // The route echoes back its normalised view of the bundle —
    // viewName / action stay at their blanks because we only touched
    // the editor dropdown. A regression where the route silently
    // coerced actorUserId back to null would still return 200 but
    // the assertion below would catch it.
    const putBody = await putResp.json();
    expect(putBody.filters).toEqual({
      actorUserId: fixtures.adminId,
      viewName: "",
      action: "all",
      fromDate: "",
      toDate: "",
    });

    // Session B reloads → mount-time GET returns A's bundle. The
    // actor id rides over the wire as a number; if a future change
    // ever serialised it as a string, the equality assertion below
    // would catch it before any UI-level breakage.
    const hydratedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(hydratedB).toEqual({
      actorUserId: fixtures.adminId,
      viewName: "",
      action: "all",
      fromDate: "",
      toDate: "",
    });
    // The dropdown trigger renders the actor's display name (the
    // `actor_name` column we seeded with ADMIN_FULL_NAME). Asserting
    // the visible label — not just the underlying id — proves the
    // hydration effect actually wrote the id into component state
    // and that the dropdown reconciled it against the actors query
    // to render the matching SelectItem.
    await expect(pageB.getByTestId("select-shared-view-history-actor"))
      .toContainText(ADMIN_FULL_NAME, { timeout: 15_000 });
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toBeVisible({ timeout: 5_000 });

    // Session A clears filters → DELETE wipes the server row.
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
    // Session A's dropdown should snap back to "All editors" right
    // away, and the Clear button should retire because nothing is
    // narrowing any more.
    await expect(pageA.getByTestId("select-shared-view-history-actor"))
      .toContainText(/All editors/i);
    await expect(
      pageA.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);

    // Session B reloads → blank everywhere again. This is the half
    // of the round-trip that catches a regression where DELETE
    // succeeded for the writer but a stale row was left behind for
    // peer devices to re-hydrate from.
    const blankedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(blankedB).toEqual({
      actorUserId: null,
      viewName: "",
      action: "all",
      fromDate: "",
      toDate: "",
    });
    await expect(pageB.getByTestId("select-shared-view-history-actor"))
      .toContainText(/All editors/i);
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

// Task #603 — cross-device round-trip for the "From / To" date
// pickers, mirroring the actor-filter test above. Forwards range
// (from < to) for the realistic admin shape.
const SYNCED_FROM_DATE = "2026-01-15";
const SYNCED_TO_DATE = "2026-04-15";

test("session B hydrates the date-range filter session A picks, and a clear on A blanks it on B too", async ({
  browser,
}) => {
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    // Self-reset so this test stands on its own when run in isolation
    // or after a previous test skipped its terminal DELETE.
    if (fixtures.adminId) {
      await q(
        `DELETE FROM webhook_audit_history_filters WHERE user_id = $1`,
        [fixtures.adminId],
      );
    }

    await Promise.all([login(pageA, { username: ADMIN_USERNAME, password: PASSWORD }), login(pageB, { username: ADMIN_USERNAME, password: PASSWORD })]);

    const seedA = await openSubscriptionsPageAndReadServerFilters(pageA);
    expect(seedA).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });
    const seedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(seedB).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });

    await expect(pageB.getByTestId("input-shared-view-history-from"))
      .toHaveValue("");
    await expect(pageB.getByTestId("input-shared-view-history-to"))
      .toHaveValue("");
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);

    // Match only the settled PUT carrying both synced dates so the
    // 400ms push debounce can collapse the from/to flurry first.
    const settledPut = pageA.waitForResponse(
      (r) => {
        if (!r.url().includes("/api/public-api/webhooks/audit-history/filters"))
          return false;
        if (r.request().method() !== "PUT") return false;
        const body = r.request().postData() ?? "";
        return (
          body.includes(`"fromDate":"${SYNCED_FROM_DATE}"`)
          && body.includes(`"toDate":"${SYNCED_TO_DATE}"`)
        );
      },
      { timeout: 20_000 },
    );

    await pageA
      .getByTestId("input-shared-view-history-from")
      .fill(SYNCED_FROM_DATE);
    await pageA
      .getByTestId("input-shared-view-history-to")
      .fill(SYNCED_TO_DATE);

    const putResp = await settledPut;
    expect(putResp.status()).toBe(200);
    const putBody = await putResp.json();
    expect(putBody.filters).toEqual({
      actorUserId: null,
      viewName: "",
      action: "all",
      fromDate: SYNCED_FROM_DATE,
      toDate: SYNCED_TO_DATE,
    });

    const hydratedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(hydratedB).toEqual({
      actorUserId: null,
      viewName: "",
      action: "all",
      fromDate: SYNCED_FROM_DATE,
      toDate: SYNCED_TO_DATE,
    });
    // Catches the pre-#603 regression where hydration reset the
    // date pickers to "" on mount.
    await expect(pageB.getByTestId("input-shared-view-history-from"))
      .toHaveValue(SYNCED_FROM_DATE);
    await expect(pageB.getByTestId("input-shared-view-history-to"))
      .toHaveValue(SYNCED_TO_DATE);
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toBeVisible({ timeout: 5_000 });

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
    await expect(pageA.getByTestId("input-shared-view-history-from"))
      .toHaveValue("");
    await expect(pageA.getByTestId("input-shared-view-history-to"))
      .toHaveValue("");
    await expect(
      pageA.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);

    const blankedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(blankedB).toEqual({
      actorUserId: null,
      viewName: "",
      action: "all",
      fromDate: "",
      toDate: "",
    });
    await expect(pageB.getByTestId("input-shared-view-history-from"))
      .toHaveValue("");
    await expect(pageB.getByTestId("input-shared-view-history-to"))
      .toHaveValue("");
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

// Task #1437 — cross-device coverage for the "Filters cleared from
// another session" chip (Task #534). The chip's state hook is unit
// tested, but the full live path — Session A clears → SSE "deleted"
// push → Session B raises the chip *without a reload* — only exists
// in production code. This case walks that path end-to-end so a
// future refactor that silently stops calling
// `auditFiltersRemoteClearChip.onIncomingApplied` inside
// `applyIncoming` (the live SSE handler) trips a browser-level
// failure instead of slipping through.
//
// Unlike the three tests above, Session B never reloads here: it has
// to receive A's edits over the live EventSource so that its local
// bundle is non-blank at the moment the "deleted" push lands. The
// chip only fires when applyIncoming sees a non-blank `prev` blanked
// to a blank `next`, so the no-reload path is the whole point — a
// reload-based assertion would exercise the hydration branch instead
// of the SSE branch the chip's `applyIncoming` wiring lives in.
const CHIP_VIEW_NAME = `${TAG}-chip`;
const CHIP_ACTION_VALUE = "deleted";
const CHIP_COPY = "Filters cleared from another session";

test("session B raises the remote-clear chip via the live SSE push when A clears, never on A, and the chip dismisses on local edit and via the dismiss button", async ({
  browser,
}) => {
  // Two browser contexts, two SSE round trips (set→clear) each driving
  // a cross-session push, plus a dismiss-button leg and a local-edit
  // auto-dismiss leg. That is inherently more than the 90s suite
  // default, so widen the budget for this test only (same pattern as
  // the opportunistic-reconnect spec).
  test.setTimeout(180_000);

  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  // The WebhookSubscriptions page opens three long-lived SSE
  // EventSources (webhook subscriptions, saved-views events, and the
  // audit-history filters channel). On HTTP/1.1 the browser caps a
  // host at ~6 concurrent connections, and this is the only test that
  // depends on *live* delivery into a parked B (the others reload B
  // and re-read over a fresh GET). When the two unrelated streams grab
  // pool slots first, B's filters EventSource can stall in "connecting"
  // and never see A's push. Block the two streams we don't assert on
  // (both pages) so the filters channel always gets a connection. The
  // page's own SSE error/backoff path treats the abort as a transient
  // blip — nothing under test relies on those two feeds.
  for (const p of [pageA, pageB]) {
    await p.route("**/webhooks/subscriptions/stream*", (route) =>
      route.abort());
    await p.route("**/saved-views/events/stream*", (route) =>
      route.abort());
  }

  // Drive A → B from a blank server baseline so B's first push moves
  // it from blank to non-blank (chip stays hidden) and A's clear is
  // the only blank-ing event B sees (chip fires). Wiping by user_id
  // is the same primary-key path the route's DELETE walks and is safe
  // even when no row exists.
  if (fixtures.adminId) {
    await q(
      `DELETE FROM webhook_audit_history_filters WHERE user_id = $1`,
      [fixtures.adminId],
    );
  }

  // Push A's current non-blank bundle to B over the live SSE channel
  // and wait until B reflects it (Clear-filters button only renders
  // when hasAnyHistoryFilter is true). Returns once B's local bundle
  // is non-blank — the precondition for the chip to fire on the next
  // blank-ing push.
  //
  // Unlike the body-matched PUT waits in the tests above, this helper
  // keys off the observable cross-device outcome (B's Clear-filters
  // button surfacing) rather than the writer's request body. That is
  // the stronger signal for *this* test — it proves A's PUT actually
  // round-tripped through the server and the live SSE channel into B's
  // state — and it sidesteps any reliance on the writer's wire shape.
  async function setFiltersOnAAndAwaitOnB(): Promise<void> {
    await pageA.getByTestId("select-shared-view-history-action").click();
    await pageA
      .getByTestId(`option-shared-view-history-action-${CHIP_ACTION_VALUE}`)
      .click();
    await pageA.getByTestId("input-shared-view-history-name").fill(CHIP_VIEW_NAME);
    // A's own UI confirms the local edit landed.
    await expect(pageA.getByTestId("input-shared-view-history-name"))
      .toHaveValue(CHIP_VIEW_NAME);
    // B picks up A's edit over the live EventSource — no reload. The
    // Clear-filters button surfacing on B is the tightest signal that
    // B's local bundle is now non-blank (so the next blank-ing push
    // will satisfy the chip's prev-non-blank precondition). The input
    // mirroring A's view name proves the SSE payload — not just a
    // toggle — was applied into B's component state.
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toBeVisible({ timeout: 20_000 });
    await expect(pageB.getByTestId("input-shared-view-history-name"))
      .toHaveValue(CHIP_VIEW_NAME, { timeout: 20_000 });
    // No chip yet: this push moved B from blank → non-blank, which is
    // explicitly NOT a remote-clear.
    await expect(
      pageB.getByTestId("chip-shared-view-history-remote-cleared"),
    ).toHaveCount(0);
  }

  // Clear filters on A and wait until B's live SSE handler has blanked
  // its bundle (Clear-filters button retires). Returns once B is back
  // at the blank baseline — i.e. the "deleted" push has been applied.
  async function clearFiltersOnAAndAwaitBlankOnB(): Promise<void> {
    const deleteResp = pageA.waitForResponse(
      (r) =>
        r.url().includes("/api/public-api/webhooks/audit-history/filters")
        && r.request().method() === "DELETE",
      { timeout: 15_000 },
    );
    await pageA.getByTestId("button-shared-view-history-clear-filters").click();
    const delResp = await deleteResp;
    expect(delResp.status()).toBe(200);
    // B's inputs blank out from the live "deleted" push (no reload).
    await expect(pageB.getByTestId("input-shared-view-history-name"))
      .toHaveValue("", { timeout: 20_000 });
    await expect(
      pageB.getByTestId("button-shared-view-history-clear-filters"),
    ).toHaveCount(0);
  }

  try {
    await Promise.all([
      login(pageA, { username: ADMIN_USERNAME, password: PASSWORD }),
      login(pageB, { username: ADMIN_USERNAME, password: PASSWORD }),
    ]);

    // Both sessions land on the page from a clean blank baseline.
    const seedA = await openSubscriptionsPageAndReadServerFilters(pageA);
    expect(seedA).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });
    const seedB = await openSubscriptionsPageAndReadServerFilters(pageB);
    expect(seedB).toEqual({
      actorUserId: null, viewName: "", action: "all",
      fromDate: "", toDate: "",
    });
    // Neither device shows the chip at rest.
    await expect(
      pageA.getByTestId("chip-shared-view-history-remote-cleared"),
    ).toHaveCount(0);
    await expect(
      pageB.getByTestId("chip-shared-view-history-remote-cleared"),
    ).toHaveCount(0);

    // ── Round 1: A clears → B raises the chip via live SSE ──────────
    await setFiltersOnAAndAwaitOnB();
    await clearFiltersOnAAndAwaitBlankOnB();

    // The chip surfaces on B with the expected copy — driven purely by
    // the live "deleted" SSE push, no reload.
    const chipB = pageB.getByTestId("chip-shared-view-history-remote-cleared");
    await expect(chipB).toBeVisible({ timeout: 20_000 });
    await expect(chipB).toHaveText(new RegExp(CHIP_COPY));

    // The same-device clear path must NEVER raise the chip: A initiated
    // the clear, so A sees no chip.
    await expect(
      pageA.getByTestId("chip-shared-view-history-remote-cleared"),
    ).toHaveCount(0);

    // ── The dismiss button hides the chip ──────────────────────────
    await pageB
      .getByTestId("button-shared-view-history-remote-cleared-dismiss")
      .click();
    await expect(
      pageB.getByTestId("chip-shared-view-history-remote-cleared"),
    ).toHaveCount(0);

    // ── Round 2: re-trigger, then a local edit auto-dismisses it ────
    await setFiltersOnAAndAwaitOnB();
    await clearFiltersOnAAndAwaitBlankOnB();
    await expect(
      pageB.getByTestId("chip-shared-view-history-remote-cleared"),
    ).toBeVisible({ timeout: 20_000 });

    // A local filter edit on B (typing in the view-name input) routes
    // through setHistoryFilters → onLocalChange, retiring the chip the
    // moment the admin is back in control of the inputs.
    await pageB
      .getByTestId("input-shared-view-history-name")
      .fill(`${TAG}-local`);
    await expect(
      pageB.getByTestId("chip-shared-view-history-remote-cleared"),
    ).toHaveCount(0);

    // Tidy the server row B's local edit just PUT so the suite's
    // afterAll teardown isn't the only thing relying on the row being
    // gone (and so a later run starts clean).
    if (fixtures.adminId) {
      await q(
        `DELETE FROM webhook_audit_history_filters WHERE user_id = $1`,
        [fixtures.adminId],
      );
    }
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
