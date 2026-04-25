import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// Task #430 — end-to-end coverage for the audit panel's "Load older"
// pagination. The cursor math (`?beforeId=<oldest visible id>` against
// the saved-views events endpoint) is already covered by component
// tests against a stub, but those can't prove the round-trip works
// against the real DB + route + react-query merge: that the second
// page actually contains the next-older slice (no overlap with the
// first page, no gaps), that the rows append below the first 50 in
// strict newest-first order, and that the button retires precisely
// when the server returns fewer than HISTORY_PAGE_SIZE rows.
//
// Why this can't be a component / integration test:
//   * The cursor passed to `loadOlderHistory` is read from the *live*
//     `combinedAuditEvents` array — the client picks the id of the
//     last (= oldest) row currently in the DOM after the newest-first
//     re-sort. A unit test stubs that array; only a real browser
//     proves the sort + de-dup actually feeds the right cursor into
//     the next request.
//   * The "button retires when no older rows remain" branch depends
//     on the server returning `events.length < HISTORY_PAGE_SIZE`
//     for the last page. Mocking the response short-circuits the
//     real boundary condition (the SQL `id < ${beforeId} ORDER BY
//     id DESC LIMIT 50` clause); seeding 60 rows lets us assert the
//     boundary precisely — first call returns 50, second returns 10,
//     after which the control disappears.

const TAG = `whlo${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
const FULL_NAME = `${TAG} Admin`;

// HISTORY_PAGE_SIZE is 50 in the page (private constant). Seed 60 so
// the first page fills exactly to the cap and the second page returns
// the remaining 10 — proving both branches of the load-older flow.
const PAGE_SIZE = 50;
const SEED_COUNT = 60;

// Deterministic per-row view name. Padded to 2 digits so substring
// matchers in the assertions can isolate exactly one row (`view-01`
// won't accidentally match `view-10` … `view-19`).
const viewName = (i: number): string =>
  `${TAG}-view-${String(i).padStart(2, "0")}`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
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
  // request. We include the columns the server's bootstrap migration
  // adds (`filters_snapshot`, `target_user_id`) so the SELECT in
  // listSharedViewEvents finds them — a `CREATE TABLE IF NOT EXISTS`
  // on a stale shape would otherwise be a no-op and the bootstrap
  // would still need to ALTER… ADD COLUMN, which races our seed.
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
  // Add the columns the API's bootstrap also adds — guarded so a
  // table that already carries them on this DB is a no-op. This
  // guarantees our seed INSERTs and the API's SELECT agree on shape
  // regardless of which side wins the boot race.
  await q(
    `ALTER TABLE webhook_shared_view_events
       ADD COLUMN IF NOT EXISTS filters_snapshot JSONB`,
  );
  await q(
    `ALTER TABLE webhook_shared_view_events
       ADD COLUMN IF NOT EXISTS target_user_id INTEGER`,
  );

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, FULL_NAME, branchId],
  );
  fixtures.userId = userId;

  // Seed SEED_COUNT shared-view events for our org. Each row gets a
  // unique view name (so duplicate detection in the assertions below
  // can spot any accidental row repetition) and a `created_at`
  // staggered backwards from now so the timestamps the panel renders
  // are in a sane chronological order even though the panel sorts
  // by id, not time. We INSERT one row per call rather than a single
  // multi-row VALUES list because the SERIAL `id` is what the panel
  // paginates by and asserting that ids increase monotonically with
  // index `i` is much simpler when each row is its own statement.
  //
  // `target_user_id` defaults to NULL (broadcast row) because the
  // history endpoint filters out targeted rows with `target_user_id
  // IS NULL` by default; a non-null target would silently exclude the
  // row from the panel and shrink the list under test.
  for (let i = 1; i <= SEED_COUNT; i++) {
    await q(
      `INSERT INTO webhook_shared_view_events
         (org_id, actor_user_id, actor_name, view_name, action, created_at)
       VALUES ($1, $2, $3, $4, 'updated', NOW() - ($5 || ' minutes')::interval)`,
      [orgId, userId, FULL_NAME, viewName(i), String(SEED_COUNT - i)],
    );
  }
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_shared_view_events WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.userId])
        .catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.userId])
        .catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId])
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
  await page.getByLabel(/username/i).fill(USERNAME);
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
// `row-shared-view-history-<id>` testid attribute on every row inside
// the panel. The panel renders newest-first, so the returned array
// should be strictly descending across the seeded slice.
async function readVisibleRowIds(page: Page): Promise<number[]> {
  const ids = await page
    .locator(
      `[data-testid^="row-shared-view-history-"]`,
    )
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

test("'Load older' pages backwards through real history without gaps or duplicates, then retires", async ({
  page,
}) => {
  await login(page);

  // Wait for the audit-panel slice of the page to mount. The panel's
  // initial `useQuery` fires as soon as the page resolves the active
  // admin id; we listen for the events response BEFORE goto() so we
  // don't miss it on a fast machine.
  const firstPageResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events?")
      && !r.url().includes("beforeId=")
      && r.request().method() === "GET"
      && r.status() === 200,
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  await firstPageResp;

  // Card visible + the seeded rows hydrate. Wait on the testid of one
  // of the SEEDED rows (the newest one — id is unknown to the test
  // because SERIAL is auto-assigned, but we can match by view name
  // which is deterministic) so we know the panel finished its first
  // paint before we count rows.
  await expect(page.getByTestId("card-shared-view-history")).toBeVisible({
    timeout: 15_000,
  });
  const newestRowByName = page
    .locator('[data-testid^="row-shared-view-history-"]')
    .filter({ hasText: viewName(SEED_COUNT) });
  await expect(newestRowByName).toHaveCount(1, { timeout: 15_000 });

  // ── Page 1 — the panel renders the newest HISTORY_PAGE_SIZE rows ──
  // The first page request omits `?beforeId=` and asks for `limit=50`
  // (HISTORY_PAGE_SIZE). Count the rendered rows by their testid
  // prefix. We narrow to rows whose name carries our TAG so a noisy
  // shared dev DB (rows from other tests) can't inflate the count
  // even though our org id should already exclude them at the API.
  const taggedRows = page
    .locator('[data-testid^="row-shared-view-history-"]')
    .filter({ hasText: TAG });
  await expect(taggedRows).toHaveCount(PAGE_SIZE, { timeout: 15_000 });

  // The newest tagged view (`${TAG}-view-60`) MUST appear; the
  // 50th-newest (`${TAG}-view-11`) MUST appear; the 51st-newest
  // (`${TAG}-view-10`) MUST NOT appear yet — that's exactly the
  // boundary "Load older" is supposed to cross on click. Picking the
  // boundary names explicitly catches off-by-one regressions in the
  // server's `LIMIT` math more sharply than just asserting the count.
  await expect(
    page.locator('[data-testid^="row-shared-view-history-"]').filter({
      hasText: viewName(SEED_COUNT),
    }),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-testid^="row-shared-view-history-"]').filter({
      hasText: viewName(SEED_COUNT - PAGE_SIZE + 1),
    }),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-testid^="row-shared-view-history-"]').filter({
      hasText: viewName(SEED_COUNT - PAGE_SIZE),
    }),
  ).toHaveCount(0);

  // Rows render newest-first. Read the row ids in DOM order and
  // confirm they decrease strictly monotonically — a dup would break
  // strict descent (==), a gap-fill from the wrong cursor would too
  // (out-of-order id). This tests the *combined* sort+merge in
  // `combinedAuditEvents`, not just the raw server response.
  const idsPage1 = await readVisibleRowIds(page);
  expect(idsPage1.length).toBe(PAGE_SIZE);
  for (let i = 1; i < idsPage1.length; i++) {
    expect(idsPage1[i]).toBeLessThan(idsPage1[i - 1]!);
  }
  const oldestVisibleAfterPage1 = idsPage1[idsPage1.length - 1]!;

  // ── Click "Load older" ────────────────────────────────────────────
  // Scroll the button into view first — the panel sits below the
  // subscriptions table on tall pages and `click()` would otherwise
  // fall back to its own auto-scroll, which can race the click
  // detector on slower CI runners. We also pin the request
  // expectation BEFORE the click so we can't miss the network frame.
  const loadOlderBtn = page.getByTestId("button-shared-view-history-load-older");
  await expect(loadOlderBtn).toBeVisible({ timeout: 15_000 });
  await loadOlderBtn.scrollIntoViewIfNeeded();
  // Assert the button uses the cursor we expect — the request URL
  // must carry `beforeId=<oldest currently visible id>`. This is the
  // single most important regression to catch: a future refactor
  // that picked the WRONG element for the cursor (e.g. the newest
  // visible row, or the server's `oldestId` from a stale page) would
  // pull the wrong slice and the test would still see "60 rows" if
  // the SQL happened to overlap. Asserting the cursor on the wire
  // makes the invariant explicit.
  const olderResp = page.waitForResponse(
    (r) => {
      if (!r.url().includes("/public-api/webhooks/saved-views/events?")) return false;
      if (r.request().method() !== "GET") return false;
      const u = new URL(r.url());
      return u.searchParams.get("beforeId") === String(oldestVisibleAfterPage1);
    },
    { timeout: 15_000 },
  );
  await loadOlderBtn.click();
  const olderRespResolved = await olderResp;
  expect(olderRespResolved.status()).toBe(200);

  // ── Page 2 — older rows append, no duplicates, button retires ────
  // The combined list should now hold every seeded row (SEED_COUNT
  // rows). Wait for the count to stabilise at the full seed before
  // re-reading ids — the merge runs inside a memo so React schedules
  // the re-render asynchronously after the fetch resolves.
  await expect(taggedRows).toHaveCount(SEED_COUNT, { timeout: 15_000 });

  const idsAll = await readVisibleRowIds(page);
  expect(idsAll.length).toBe(SEED_COUNT);
  // Strict descending across the whole combined list — proves the
  // older slice merged BELOW the head (older than the previously
  // oldest visible id) AND that no row appears twice (a dup would
  // collapse two adjacent ids to equal).
  for (let i = 1; i < idsAll.length; i++) {
    expect(idsAll[i]).toBeLessThan(idsAll[i - 1]!);
  }
  // Stronger no-dup assertion: every id we saw on page 1 is still
  // present (the head wasn't replaced) AND the new tail consists of
  // ids strictly smaller than the previously oldest visible id (the
  // older slice didn't overlap).
  const setAll = new Set(idsAll);
  for (const id of idsPage1) {
    expect(setAll.has(id)).toBe(true);
  }
  expect(setAll.size).toBe(idsAll.length);
  const newTail = idsAll.slice(PAGE_SIZE);
  expect(newTail.length).toBe(SEED_COUNT - PAGE_SIZE);
  for (const id of newTail) {
    expect(id).toBeLessThan(oldestVisibleAfterPage1);
  }

  // The 51st-newest seeded view (the very first of the appended
  // slice) MUST now be present — the row that was deliberately
  // absent before the click. Asserting by view name (rather than
  // id) gives a high-signal failure message if the cursor picked
  // the wrong slice and we got back an unrelated set of older rows.
  await expect(
    page.locator('[data-testid^="row-shared-view-history-"]').filter({
      hasText: viewName(SEED_COUNT - PAGE_SIZE),
    }),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-testid^="row-shared-view-history-"]').filter({
      hasText: viewName(1),
    }),
  ).toHaveCount(1);

  // The "Load older" control retires once the server returned fewer
  // than HISTORY_PAGE_SIZE rows. That branch is what the page uses
  // to decide nothing older remains; if it stayed visible the next
  // click would fire a wasted request returning an empty page. We
  // assert detachment (not just hidden) because the page renders the
  // button via a conditional rather than a CSS hide.
  await expect(loadOlderBtn).toHaveCount(0, { timeout: 10_000 });
});
