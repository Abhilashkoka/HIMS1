import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #951 — end-to-end coverage for the audit panel's "From earlier"
// boundary hint (Task #445). When a row has a snapshot but its
// immediately-preceding event for the same view sits on an older
// page that hasn't been fetched yet, the panel surfaces a small
// "From earlier" pill so admins reading the bottom of the head page
// don't misread it as the very first edit for that view. Clicking
// "Load older" pulls the prior in, the diff materialises, and the
// pill retires on its own.
//
// Why this can't be a component / integration test:
//   * The hint's gates depend on the LIVE merge of multiple
//     react-query pages (head + older) together with the SQL
//     `id < ${beforeId} ORDER BY id DESC LIMIT 50` cursor walk.
//     Component tests stub `useQuery` results and so can't prove
//     that what the server actually returns produces the right
//     `prior=null + historyHasMoreOlder=true` boundary state.
//   * The "hint disappears once the prior arrives" path goes through
//     `combinedAuditEvents` re-deriving `auditPriorSnapshots` and
//     `historyHasMoreOlder` flipping when the older page returns
//     fewer than HISTORY_PAGE_SIZE rows. Mocking either side
//     short-circuits the boundary condition.
//   * The new pill renders inside the per-row summary block, which
//     itself is gated on `snapshot !== null`. A unit test can stub
//     a snapshot directly; only a real DB write proves the wire
//     shape (`filters_snapshot JSONB`) round-trips through the
//     listSharedViewEvents route into the panel as a usable object.

const TAG = `whpb${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
const FULL_NAME = `${TAG} Admin`;

// HISTORY_PAGE_SIZE = 50 in the page (private constant). The seed
// puts the boundary view's NEWEST event at the BOTTOM of the head
// page (id-wise), with its only same-view prior strictly older —
// i.e. on the next page. That is exactly the boundary condition the
// "From earlier" hint exists to flag.
const PAGE_SIZE = 50;
const NOISE_VIEW = `${TAG}-noise`;
const BOUNDARY_VIEW = `${TAG}-boundary`;
// Seed: 1 boundary prior (oldest, deeper page) + 49 noise (head) +
// 1 boundary newest (top of head). The head page therefore returns
// exactly 50 rows (49 noise + 1 boundary newest at the bottom),
// historyHasMoreOlder stays true, and the deeper page returns the
// remaining 1 row (the boundary prior) — flipping the flag false
// and feeding `auditPriorSnapshots` the missing snapshot.
const NOISE_COUNT = 49;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  boundaryNewestId?: number;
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
  // request. Mirrors the pattern in the load-older spec: we include
  // the columns the server's bootstrap also adds (`filters_snapshot`,
  // `target_user_id`) so the SELECT in listSharedViewEvents finds
  // them — a `CREATE TABLE IF NOT EXISTS` on a stale shape would
  // otherwise be a no-op and the bootstrap would still need to ALTER
  // the table on its first hit, which races our seed.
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

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, FULL_NAME, branchId],
  );
  fixtures.userId = userId;

  // ── Seed order matters: SERIAL `id` is what the panel paginates ──
  // by, and we want the boundary newest to sit at the bottom of the
  // head page (lowest id IN HEAD) so its only same-view prior is on
  // the next page. We achieve that by inserting the boundary prior
  // FIRST (oldest id, on deeper page), then the noise rows (newer
  // ids, all in head), then the boundary newest LAST.
  //
  // Wait — that puts the boundary newest at the TOP of head (highest
  // id), not the bottom. That's actually fine for the hint: at the
  // top, scanning for older same-view rows in the loaded window
  // finds none (all 49 noise rows below have a different view name),
  // so `hasOlderInWindow` is false and `prior` is null. With
  // `historyHasMoreOlder=true`, the boundary hint fires. Putting it
  // at the top also gives us a stable visual target: the row is
  // always the first one rendered, so the test doesn't need to
  // scroll the panel to find it.

  // The boundary prior — older event for BOUNDARY_VIEW with a
  // distinct snapshot from the newest one, so when the prior arrives
  // and the diff materialises, the rendered chevron carries values
  // the test can assert on.
  await q(
    `INSERT INTO webhook_shared_view_events
       (org_id, actor_user_id, actor_name, view_name, action,
        filters_snapshot, created_at)
     VALUES ($1, $2, $3, $4, 'updated', $5::jsonb,
             NOW() - ($6 || ' minutes')::interval)`,
    [
      orgId,
      userId,
      FULL_NAME,
      BOUNDARY_VIEW,
      JSON.stringify({
        subSort: "bytes_desc",
        minMb: "5",
        minRows: "",
        subUrlQuery: "",
      }),
      String(NOISE_COUNT + 10),
    ],
  );

  // Noise events: distinct view names per row so each carries its
  // own snapshot, but they share a common stem (NOISE_VIEW) so we
  // can use a single substring filter to count them in the panel.
  // Snapshots match each other so the noise rows don't display
  // their own diff chevrons (irrelevant for this test) — the
  // boundary row is the only one whose snapshot fields change vs
  // its prior.
  for (let i = 1; i <= NOISE_COUNT; i++) {
    await q(
      `INSERT INTO webhook_shared_view_events
         (org_id, actor_user_id, actor_name, view_name, action,
          filters_snapshot, created_at)
       VALUES ($1, $2, $3, $4, 'updated', $5::jsonb,
               NOW() - ($6 || ' minutes')::interval)`,
      [
        orgId,
        userId,
        FULL_NAME,
        `${NOISE_VIEW}-${String(i).padStart(2, "0")}`,
        JSON.stringify({
          subSort: "bytes_desc",
          minMb: "1",
          minRows: "",
          subUrlQuery: "",
        }),
        String(NOISE_COUNT - i + 5),
      ],
    );
  }

  // The boundary newest — same view name as the boundary prior, so
  // the panel will eventually link the two via `auditPriorSnapshots`
  // once both pages are loaded. Different filters than the prior so
  // the diff is non-empty (minMb 5 → 25). Inserted LAST so it claims
  // the highest id and lands at the very top of the head page.
  const [{ id: boundaryNewestId }] = await q<{ id: number }>(
    `INSERT INTO webhook_shared_view_events
       (org_id, actor_user_id, actor_name, view_name, action,
        filters_snapshot, created_at)
     VALUES ($1, $2, $3, $4, 'updated', $5::jsonb, NOW())
     RETURNING id`,
    [
      orgId,
      userId,
      FULL_NAME,
      BOUNDARY_VIEW,
      JSON.stringify({
        subSort: "bytes_desc",
        minMb: "25",
        minRows: "",
        subUrlQuery: "",
      }),
    ],
  );
  fixtures.boundaryNewestId = boundaryNewestId;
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

test("'From earlier' hint flags a snapshotted row whose only same-view prior is on a deeper page, then retires after Load older brings the prior in", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Listen for the panel's first events fetch BEFORE goto() so we
  // don't miss the response on a fast machine. The initial poll
  // omits `?beforeId=` (head page).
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

  await expect(page.getByTestId("card-shared-view-history")).toBeVisible({
    timeout: 15_000,
  });

  // The boundary newest row sits at the top of head (highest id).
  // Its row testid embeds the SERIAL id we captured during seeding.
  const boundaryRowTestId = `row-shared-view-history-${fixtures.boundaryNewestId}`;
  const boundaryRow = page.getByTestId(boundaryRowTestId);
  await expect(boundaryRow).toBeVisible({ timeout: 15_000 });

  // Wait for the head page to finish hydrating (50 tagged rows
  // present) so we know `auditPriorSnapshots` has its full window
  // before we assert on the hint. We narrow by TAG so a noisy dev
  // DB can't inflate the count.
  const taggedRows = page
    .locator('[data-testid^="row-shared-view-history-"]')
    .filter({ hasText: TAG });
  await expect(taggedRows).toHaveCount(PAGE_SIZE, { timeout: 15_000 });

  // ── The boundary hint fires on the boundary newest row ──────────
  // The pill testid embeds the row id and lives INSIDE the row's
  // summary block (text-shared-view-history-summary-<id>). Locating
  // by exact testid means the assertion fails sharply if the gate
  // ever drifts (e.g. someone re-introduces the `!hasOlderInWindow`
  // requirement and the hint silently disappears).
  const boundaryHint = page.getByTestId(
    `badge-shared-view-history-prior-from-earlier-${fixtures.boundaryNewestId}`,
  );
  await expect(boundaryHint).toBeVisible({ timeout: 10_000 });
  await expect(boundaryHint).toHaveText(/from earlier/i);
  // The hint is mutually exclusive with the legacy "Pre-snapshot
  // prior" pill (Task #950) — both must never be in the DOM at the
  // same time for the same row.
  await expect(
    page.getByTestId(
      `badge-shared-view-history-prior-pre-snapshot-${fixtures.boundaryNewestId}`,
    ),
  ).toHaveCount(0);

  // No diff chevron yet — `priorSnapshot` is null while the prior
  // sits on the deeper page, so `buildSnapshotFieldEntries` renders
  // POST values without `-prior` children.
  await expect(
    page.getByTestId(
      `text-shared-view-history-field-minMb-${fixtures.boundaryNewestId}-prior`,
    ),
  ).toHaveCount(0);

  // ── Click "Load older" — the next page brings the boundary prior ─
  const loadOlderBtn = page.getByTestId("button-shared-view-history-load-older");
  await expect(loadOlderBtn).toBeVisible({ timeout: 15_000 });
  await loadOlderBtn.scrollIntoViewIfNeeded();

  const olderResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events?")
      && r.url().includes("beforeId=")
      && r.request().method() === "GET",
    { timeout: 15_000 },
  );
  await loadOlderBtn.click();
  const olderRespResolved = await olderResp;
  expect(olderRespResolved.status()).toBe(200);

  // The deeper page contains exactly 1 row (the boundary prior),
  // which is < HISTORY_PAGE_SIZE so the load-older button retires.
  // We assert detachment (count 0), not just hidden, because the
  // page renders the button via a conditional rather than a CSS
  // hide.
  await expect(loadOlderBtn).toHaveCount(0, { timeout: 10_000 });

  // The combined window now holds 51 tagged rows (50 head + 1 deeper).
  await expect(taggedRows).toHaveCount(PAGE_SIZE + 1, { timeout: 15_000 });

  // ── Hint retires; diff materialises ─────────────────────────────
  // The boundary hint must clear once `auditPriorSnapshots` finds
  // the prior (now in window). We wait on the testid being absent
  // rather than the text changing — count 0 proves the pill is
  // unmounted, not just visually hidden.
  await expect(boundaryHint).toHaveCount(0, { timeout: 10_000 });

  // The diff chevron now renders — minMb went 5 → 25. Asserting on
  // the prior child's text proves the snapshot from the deeper page
  // actually wired into the row's render (not just that the pill
  // disappeared because something else changed).
  const minMbPrior = page.getByTestId(
    `text-shared-view-history-field-minMb-${fixtures.boundaryNewestId}-prior`,
  );
  await expect(minMbPrior).toBeVisible({ timeout: 10_000 });
  // `buildSnapshotFieldEntries` formats minMb as `≥${value} MB`, so
  // the prior child reads "≥5 MB" verbatim — tight enough that a
  // regression which rendered the WRONG snapshot (e.g. the boundary
  // newest's own filters, "≥25 MB") would fail this assertion
  // sharply rather than slip through on a permissive substring.
  await expect(minMbPrior).toHaveText(/≥5\s*MB/);
});
