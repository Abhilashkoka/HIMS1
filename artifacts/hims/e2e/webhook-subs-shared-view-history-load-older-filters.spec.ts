import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// Task #499 — verify that the audit panel's "Load older" cursor
// request preserves the active filter set (editor, view-name
// substring, action). Sibling specs cover unfiltered paging
// (#430 — webhook-subs-shared-view-history-load-older.spec.ts) and
// the SSE freshness path (#360); this spec closes the third corner
// of the panel: that pagination doesn't silently re-broaden the
// filtered slice once an admin has narrowed it.
//
// Why this can't be a component / integration test:
//   * `buildHistoryQuery` in WebhookSubscriptions.tsx is the only
//     place the page wires `activeHistoryFilters` onto the cursor
//     URL. A unit test that stubs the network layer would still
//     pass if a future refactor dropped one of the three filter
//     params on the second-page path — the only proof the wire
//     format is correct is to inspect the actual outbound URL on
//     a real second-page fetch.
//   * The active filter set is debounced (view-name input has a
//     250ms tail before activeHistoryFilters updates) and the
//     query refetches on every change. Only a real browser
//     exercises the "settled filters → cursor request" sequence;
//     a stub would never observe the order races between filter
//     state, debounce tick, queryKey change, and the click.

const TAG = `whlf${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;

// The two distinct view names called out in the task spec. The
// matching slice all share VIEW_KEEP; the excluded-by-viewName slice
// uses VIEW_SKIP. We filter on the literal "keep" substring (not the
// TAG) so the API's case-insensitive ILIKE finds the matching rows
// while VIEW_SKIP — which never carries "keep" — is excluded. Both
// names share the per-run TAG so a stale row from a previous run
// can't masquerade as one of ours.
const VIEW_KEEP = `${TAG}-keep-view`;
const VIEW_SKIP = `${TAG}-skip-view`;
const VIEW_NAME_NEEDLE = "keep";

// HISTORY_PAGE_SIZE is 50 (private constant in the page). Seed 55
// matching rows so the first page fills exactly to the cap and
// "Load older" returns the remaining 5 — exercising both the
// "page is full" and "page short of cap → button retires" branches
// while a filter is active.
const PAGE_SIZE = 50;
const MATCHING_COUNT = 55;
// Excluded sets are deliberately non-trivial so a regression that
// dropped any single filter param would visibly inflate the result
// count past 55 (and would surface excluded rows by name in the
// assertions below). Each excluded set isolates exactly one of the
// three filter params:
//   * EXCLUDED_BY_ACTOR_COUNT rows would appear if `actorUserId`
//     were dropped from the cursor URL.
//   * EXCLUDED_BY_ACTION_COUNT rows would appear if `action` were
//     dropped.
//   * EXCLUDED_BY_VIEWNAME_COUNT rows would appear if `viewName`
//     were dropped.
const EXCLUDED_BY_ACTOR_COUNT = 25;
const EXCLUDED_BY_ACTION_COUNT = 12;
const EXCLUDED_BY_VIEWNAME_COUNT = 12;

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

  // Bootstrap the webhook tables ourselves so the SQL seed below
  // doesn't race the API server's lazy bootstrap on the very first
  // request. Mirrors the sibling load-older spec's CREATE TABLE +
  // ALTER TABLE … ADD COLUMN IF NOT EXISTS dance so our INSERTs and
  // the API's SELECT agree on the table shape regardless of which
  // side wins the boot race.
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
  await q(
    `ALTER TABLE webhook_shared_view_events
       ADD COLUMN IF NOT EXISTS filters_snapshot JSONB`,
  );
  await q(
    `ALTER TABLE webhook_shared_view_events
       ADD COLUMN IF NOT EXISTS target_user_id INTEGER`,
  );

  const [{ id: adminAId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_A_USERNAME, PASSWORD_HASH, ADMIN_A_FULL_NAME, branchId],
  );
  fixtures.adminAId = adminAId;

  // Admin B exists only as a second `actor_user_id` value so the
  // editor-filter dropdown has more than one entry and the actor
  // filter has something concrete to exclude. They never log in.
  const [{ id: adminBId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_B_USERNAME, PASSWORD_HASH, ADMIN_B_FULL_NAME, branchId],
  );
  fixtures.adminBId = adminBId;

  // Insertion order matters: the SERIAL `id` is what the panel
  // paginates by (newest-first). We insert every EXCLUDED row first
  // so they land on the smallest ids, then insert the matching slice
  // last so its ids are strictly greater than every excluded row's.
  // This makes "the older slice on page 2 came from inside the
  // matching block" provable by id rather than by chronology — a
  // regression that dropped a filter param would surface excluded
  // ids on page 2 even though their `created_at` is older.
  //
  // `target_user_id` defaults to NULL (broadcast row) — the audit
  // panel filters out targeted rows with `target_user_id IS NULL`
  // by default, so a non-null target would silently exclude the row
  // from the panel and shrink the slice under test.
  const insertEvent = async (
    actorId: number,
    actorName: string,
    viewName: string,
    action: "updated" | "deleted",
    minutesAgo: number,
  ) => {
    await q(
      `INSERT INTO webhook_shared_view_events
         (org_id, actor_user_id, actor_name, view_name, action, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW() - ($6 || ' minutes')::interval)`,
      [orgId, actorId, actorName, viewName, action, String(minutesAgo)],
    );
  };

  // Excluded by ACTOR — Admin B updated VIEW_KEEP. Same view name,
  // same action as the matching slice; only the actor differs.
  for (let i = 0; i < EXCLUDED_BY_ACTOR_COUNT; i++) {
    await insertEvent(
      adminBId, ADMIN_B_FULL_NAME, VIEW_KEEP, "updated", 1500 - i,
    );
  }
  // Excluded by ACTION — Admin A deleted VIEW_KEEP. Same actor,
  // same view name as the matching slice; only the action differs.
  for (let i = 0; i < EXCLUDED_BY_ACTION_COUNT; i++) {
    await insertEvent(
      adminAId, ADMIN_A_FULL_NAME, VIEW_KEEP, "deleted", 1300 - i,
    );
  }
  // Excluded by VIEWNAME — Admin A updated VIEW_SKIP. Same actor,
  // same action as the matching slice; only the view name differs.
  for (let i = 0; i < EXCLUDED_BY_VIEWNAME_COUNT; i++) {
    await insertEvent(
      adminAId, ADMIN_A_FULL_NAME, VIEW_SKIP, "updated", 1100 - i,
    );
  }
  // Matching slice — Admin A updated VIEW_KEEP. Inserted last so
  // these get the highest ids and dominate the newest-first head
  // even before the API-level filter runs.
  for (let i = 0; i < MATCHING_COUNT; i++) {
    await insertEvent(
      adminAId, ADMIN_A_FULL_NAME, VIEW_KEEP, "updated",
      MATCHING_COUNT - i,
    );
  }
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(`DELETE FROM webhook_shared_view_events WHERE org_id = $1`, [fixtures.orgId])
        .catch(() => undefined);
      await q(`DELETE FROM webhook_saved_views WHERE org_id = $1`, [fixtures.orgId])
        .catch(() => undefined);
      await q(`DELETE FROM webhook_subscriptions WHERE org_id = $1`, [fixtures.orgId])
        .catch(() => undefined);
    }
    for (const id of [fixtures.adminAId, fixtures.adminBId]) {
      if (id) {
        await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [id])
          .catch(() => undefined);
        await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [id])
          .catch(() => undefined);
        await q(`DELETE FROM auth_users WHERE id = $1`, [id])
          .catch(() => undefined);
      }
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
  await page.getByLabel(/username/i).fill(ADMIN_A_USERNAME);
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

// Read the visible audit-row ids (in DOM order) by parsing the
// `row-shared-view-history-<id>` testid on every row. The panel
// renders newest-first, so the returned array is strictly
// descending across the visible slice.
async function readVisibleRowIds(page: Page): Promise<number[]> {
  const ids = await page
    .locator(`[data-testid^="row-shared-view-history-"]`)
    .evaluateAll((nodes) =>
      nodes
        .map((n) => {
          const t = n.getAttribute("data-testid") ?? "";
          const m = /^row-shared-view-history-(\d+)$/.exec(t);
          return m ? Number(m[1]) : NaN;
        })
        .filter((n) => Number.isFinite(n)),
    );
  return ids as number[];
}

test("'Load older' re-passes the active filter set on the cursor request", async ({
  page,
}) => {
  await login(page);

  // Wait for the FIRST (unfiltered) audit-panel fetch so the panel
  // is mounted and hydrated before we touch any filter input. The
  // query refires on every filter change; missing the initial
  // response would race hydration against our first interaction.
  // We pin the predicate before goto() so a fast machine can't
  // resolve the response before we registered.
  const initialResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events?")
      && r.url().includes("includeSelf=1")
      && !r.url().includes("beforeId=")
      && r.request().method() === "GET"
      && r.status() === 200,
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  await initialResp;

  await expect(page.getByTestId("card-shared-view-history")).toBeVisible({
    timeout: 15_000,
  });

  // ── Apply all three filters ─────────────────────────────────────
  // Setting all three is deliberate: it forces the second-page URL
  // to carry every param `buildHistoryQuery` knows about. Setting
  // only one filter would leave the other two paths untested — a
  // future refactor that dropped, say, the `viewName` plumbing on
  // the cursor path would still pass.
  //
  // Pin the "filtered first-page response" promise BEFORE touching
  // any control. The view-name input is debounced (250ms), so the
  // matching fetch could fire before we got around to registering
  // the predicate if we deferred it. The predicate matches only the
  // request that has ALL THREE params set in their final values, so
  // intermediate fetches that fired between filter changes (actor
  // alone; actor+action; actor+action+stale debounced viewName)
  // simply don't satisfy it and we fall through to the settled one.
  const filteredFirstResp = page.waitForResponse(
    (r) => {
      if (!r.url().includes("/public-api/webhooks/saved-views/events?")) return false;
      if (r.request().method() !== "GET") return false;
      const u = new URL(r.url());
      if (u.searchParams.has("beforeId")) return false;
      return (
        u.searchParams.get("includeSelf") === "1"
        && u.searchParams.get("actorUserId") === String(fixtures.adminAId)
        && u.searchParams.get("action") === "updated"
        && u.searchParams.get("viewName") === VIEW_NAME_NEEDLE
      );
    },
    { timeout: 20_000 },
  );

  // Editor → Admin A. The select is `disabled` until the actors
  // dropdown query resolves, so the click auto-waits for it via
  // Playwright's actionability checks.
  await expect(page.getByTestId("select-shared-view-history-actor"))
    .toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("select-shared-view-history-actor").click();
  await page
    .getByTestId(`option-shared-view-history-actor-${fixtures.adminAId}`)
    .click();

  // Action → Updated.
  await page.getByTestId("select-shared-view-history-action").click();
  await page.getByTestId("option-shared-view-history-action-updated").click();

  // View name contains → "keep". `fill` enters the value in one go
  // (not per-keystroke), so the 250ms debounce fires once and the
  // settled value reaches `activeHistoryFilters` cleanly.
  await page.getByTestId("input-shared-view-history-name").fill(VIEW_NAME_NEEDLE);

  const filteredFirstRespResolved = await filteredFirstResp;
  expect(filteredFirstRespResolved.status()).toBe(200);

  // ── Page 1 — only matching rows render ──────────────────────────
  // The matching slice has 55 rows; the panel caps at HISTORY_PAGE_SIZE
  // (50) so the first page renders exactly 50. None of the EXCLUDED
  // rows (45 in total) should be present even though they live in
  // the same org.
  //
  // Exclude the filters row container — its testid is also
  // `row-shared-view-history-filters`, which a naive `^=` prefix
  // selector would incorrectly count alongside the per-event rows.
  const allRows = page.locator(
    '[data-testid^="row-shared-view-history-"]:not([data-testid="row-shared-view-history-filters"])',
  );
  await expect(allRows).toHaveCount(PAGE_SIZE, { timeout: 15_000 });

  // Excluded-by-viewName rows MUST NOT appear: their VIEW_SKIP name
  // is uniquely absent from the matching slice. A regression that
  // dropped the `viewName` param on the first-page fetch would let
  // some of these rows leak in here.
  await expect(allRows.filter({ hasText: VIEW_SKIP })).toHaveCount(0);
  // Excluded-by-actor rows MUST NOT appear: only Admin B's name
  // would surface them. (Admin A's name appears on every matching
  // row, so its presence isn't a useful counter-assertion.)
  await expect(allRows.filter({ hasText: ADMIN_B_FULL_NAME })).toHaveCount(0);
  // Excluded-by-action rows MUST NOT appear: the destructive
  // "Deleted" badge variant is only rendered on `action === 'deleted'`
  // rows. Filtering the per-row badge by its visible label catches
  // any leak from the action-filter path.
  await expect(
    page.locator('[data-testid^="badge-shared-view-history-action-"]')
      .filter({ hasText: /^Deleted$/ }),
  ).toHaveCount(0);

  // Capture the OLDEST visible id — that's the cursor "Load older"
  // will send (`beforeId=<oldest visible id>`). Asserting the cursor
  // on the wire below makes the invariant explicit.
  const idsPage1 = await readVisibleRowIds(page);
  expect(idsPage1.length).toBe(PAGE_SIZE);
  for (let i = 1; i < idsPage1.length; i++) {
    expect(idsPage1[i]).toBeLessThan(idsPage1[i - 1]!);
  }
  const oldestVisibleAfterPage1 = idsPage1[idsPage1.length - 1]!;

  // ── Click "Load older" and assert the wire format ──────────────
  // THE central invariant of this spec: the second-page request
  // must carry the same filter triple AND the cursor. A regression
  // that lost any of the three filter params would still return
  // 200 from the API but with a re-broadened slice — the symptom
  // the task spec calls out as "silently re-broaden the older
  // slice and surface rows the admin had filtered out".
  const loadOlderBtn = page.getByTestId("button-shared-view-history-load-older");
  await expect(loadOlderBtn).toBeVisible({ timeout: 15_000 });
  await loadOlderBtn.scrollIntoViewIfNeeded();

  const olderRespPromise = page.waitForResponse(
    (r) => {
      if (!r.url().includes("/public-api/webhooks/saved-views/events?")) return false;
      if (r.request().method() !== "GET") return false;
      const u = new URL(r.url());
      return u.searchParams.get("beforeId") === String(oldestVisibleAfterPage1);
    },
    { timeout: 15_000 },
  );
  await loadOlderBtn.click();
  const olderResp = await olderRespPromise;
  expect(olderResp.status()).toBe(200);

  // Inspect the actual cursor URL — every filter param the panel
  // had active when the user clicked must round-trip onto the wire.
  // We assert each one individually so a regression that drops a
  // single param surfaces a sharp, named failure rather than an
  // ambiguous "row count off" downstream assertion.
  const olderUrl = new URL(olderResp.url());
  expect(olderUrl.searchParams.get("includeSelf")).toBe("1");
  expect(olderUrl.searchParams.get("actorUserId"))
    .toBe(String(fixtures.adminAId));
  expect(olderUrl.searchParams.get("action")).toBe("updated");
  expect(olderUrl.searchParams.get("viewName")).toBe(VIEW_NAME_NEEDLE);
  expect(olderUrl.searchParams.get("beforeId"))
    .toBe(String(oldestVisibleAfterPage1));

  // ── Page 2 — only matching older rows append ───────────────────
  // The matching slice is exactly MATCHING_COUNT rows, so after
  // Load older the panel should hold all of them — and none of the
  // 45 excluded rows. The same exclusion invariants we asserted on
  // page 1 must continue to hold for the appended tail.
  await expect(allRows).toHaveCount(MATCHING_COUNT, { timeout: 15_000 });
  await expect(allRows.filter({ hasText: VIEW_SKIP })).toHaveCount(0);
  await expect(allRows.filter({ hasText: ADMIN_B_FULL_NAME })).toHaveCount(0);
  await expect(
    page.locator('[data-testid^="badge-shared-view-history-action-"]')
      .filter({ hasText: /^Deleted$/ }),
  ).toHaveCount(0);

  // Strict descending across the whole combined list — proves the
  // older slice merged BELOW the head and that no row appears
  // twice. We seeded the matching slice last, so the appended tail
  // ids are still greater than every excluded row's id; comparing
  // strictly less than `oldestVisibleAfterPage1` catches any leak
  // where the cursor pulled rows from outside the matching block.
  const idsAll = await readVisibleRowIds(page);
  expect(idsAll.length).toBe(MATCHING_COUNT);
  for (let i = 1; i < idsAll.length; i++) {
    expect(idsAll[i]).toBeLessThan(idsAll[i - 1]!);
  }
  const appendedTail = idsAll.slice(PAGE_SIZE);
  expect(appendedTail.length).toBe(MATCHING_COUNT - PAGE_SIZE);
  for (const id of appendedTail) {
    expect(id).toBeLessThan(oldestVisibleAfterPage1);
  }
  // No id from page 1 was lost (the head wasn't replaced) and no
  // id appears twice in the combined list (no overlap between the
  // head and the appended tail).
  const setAll = new Set(idsAll);
  for (const id of idsPage1) {
    expect(setAll.has(id)).toBe(true);
  }
  expect(setAll.size).toBe(idsAll.length);

  // The "Load older" control retires once the server returned fewer
  // than HISTORY_PAGE_SIZE rows — exactly the boundary the matching
  // slice was sized to land on (5 < 50 on the appended tail). This
  // also doubles as a sanity check that the cursor request didn't
  // re-broaden: an unfiltered second page would return 50 rows and
  // the button would stay visible.
  await expect(loadOlderBtn).toHaveCount(0, { timeout: 10_000 });
});
