import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #515 — verify that the audit panel's "Download CSV" button
// scopes the streaming export to the active filter triple
// (`actorUserId`, `viewName`, `action`). Sibling specs cover the
// on-screen first page and the cursor "Load older" path
// (#499 — webhook-subs-shared-view-history-load-older-filters.spec.ts);
// this spec closes the fourth corner of the panel: that a regression
// dropping any filter param from the export URL would silently let
// admins download rows the visible panel had filtered out — exactly
// the integrity risk #499 closed for the on-screen list.
//
// Why this can't be a component / integration test:
//   * The CSV button hand-builds its own URLSearchParams in
//     WebhookSubscriptions.tsx (separate from the JSON list path's
//     `buildHistoryQuery`), so a unit test that stubbed the network
//     would still pass if a future refactor dropped one of the three
//     filter params on the export path. The only proof the wire
//     format is correct is to inspect the actual outbound request
//     URL and the actual streamed response body in a real browser.
//   * The view-name input is debounced (250ms) and the export reads
//     `activeHistoryFilters` (the settled state). Only a real browser
//     exercises the "settled filters → click → streaming response"
//     sequence; a stub would never observe the order races between
//     filter state, debounce tick, and the click.
//   * The streaming export route writes the CSV as it iterates —
//     header row first, then per-batch row writes from
//     `streamSharedViewEvents`. Asserting the response body end-to-
//     end (and that every matching id appears exactly once with no
//     excluded ids) requires reading the actual streamed bytes the
//     server produced for the same request the panel fired.

const TAG = `whcsv${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// sibling shared-view-history specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;

// Two distinct view names. The matching slice all share VIEW_KEEP;
// the excluded-by-viewName slice uses VIEW_SKIP. We filter on the
// literal "keep" substring (not the TAG) so the API's case-insensitive
// ILIKE finds the matching rows while VIEW_SKIP — which never carries
// "keep" — is excluded. Both names share the per-run TAG so a stale
// row from a previous run can't masquerade as one of ours.
const VIEW_KEEP = `${TAG}-keep-view`;
const VIEW_SKIP = `${TAG}-skip-view`;
const VIEW_NAME_NEEDLE = "keep";

// Counts are deliberately non-trivial so a regression that dropped
// any single filter param would visibly inflate the row count past
// MATCHING_COUNT and surface excluded-row ids in the assertions
// below. Each excluded set isolates exactly one filter param:
//   * EXCLUDED_BY_ACTOR_COUNT rows would appear if `actorUserId`
//     were dropped from the export URL.
//   * EXCLUDED_BY_ACTION_COUNT rows would appear if `action` were
//     dropped.
//   * EXCLUDED_BY_VIEWNAME_COUNT rows would appear if `viewName`
//     were dropped.
//
// Use a count larger than the panel's first page (HISTORY_PAGE_SIZE
// is 50) so the export is provably a strict superset of the visible
// page — i.e. the file genuinely covers EVERY matching row, not
// merely the on-screen slice the admin can already see.
const MATCHING_COUNT = 73;
const EXCLUDED_BY_ACTOR_COUNT = 18;
const EXCLUDED_BY_ACTION_COUNT = 11;
const EXCLUDED_BY_VIEWNAME_COUNT = 14;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminAId?: number;
  adminBId?: number;
  matchingIds?: Set<number>;
  excludedIds?: Set<number>;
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

  // We capture the SERIAL id of every inserted row so the assertions
  // below can verify the exact set of ids in the CSV is the matching
  // slice — not "approximately the right count" (which a regression
  // that swapped one matching row for one excluded row would still
  // satisfy). The matching set drives the must-appear assertion;
  // the excluded set drives the must-not-appear assertion.
  //
  // `target_user_id` defaults to NULL (broadcast row) — the audit
  // panel filters out targeted rows with `target_user_id IS NULL` by
  // default, so a non-null target would silently exclude the row
  // from both the panel AND the export and shrink the slice under
  // test.
  const matchingIds = new Set<number>();
  const excludedIds = new Set<number>();
  const insertEvent = async (
    actorId: number,
    actorName: string,
    viewName: string,
    action: "updated" | "deleted",
    minutesAgo: number,
    bucket: "matching" | "excluded",
  ) => {
    const [{ id }] = await q<{ id: number }>(
      `INSERT INTO webhook_shared_view_events
         (org_id, actor_user_id, actor_name, view_name, action, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW() - ($6 || ' minutes')::interval)
       RETURNING id`,
      [orgId, actorId, actorName, viewName, action, String(minutesAgo)],
    );
    (bucket === "matching" ? matchingIds : excludedIds).add(id);
  };

  // Excluded by ACTOR — Admin B updated VIEW_KEEP. Same view name,
  // same action as the matching slice; only the actor differs.
  for (let i = 0; i < EXCLUDED_BY_ACTOR_COUNT; i++) {
    await insertEvent(
      adminBId, ADMIN_B_FULL_NAME, VIEW_KEEP, "updated", 1500 - i, "excluded",
    );
  }
  // Excluded by ACTION — Admin A deleted VIEW_KEEP. Same actor,
  // same view name as the matching slice; only the action differs.
  for (let i = 0; i < EXCLUDED_BY_ACTION_COUNT; i++) {
    await insertEvent(
      adminAId, ADMIN_A_FULL_NAME, VIEW_KEEP, "deleted", 1300 - i, "excluded",
    );
  }
  // Excluded by VIEWNAME — Admin A updated VIEW_SKIP. Same actor,
  // same action as the matching slice; only the view name differs.
  for (let i = 0; i < EXCLUDED_BY_VIEWNAME_COUNT; i++) {
    await insertEvent(
      adminAId, ADMIN_A_FULL_NAME, VIEW_SKIP, "updated", 1100 - i, "excluded",
    );
  }
  // Matching slice — Admin A updated VIEW_KEEP. The export must
  // return EVERY one of these (and no others) when the panel is
  // filtered to (actor=Admin A, viewName~"keep", action=updated).
  for (let i = 0; i < MATCHING_COUNT; i++) {
    await insertEvent(
      adminAId, ADMIN_A_FULL_NAME, VIEW_KEEP, "updated",
      MATCHING_COUNT - i, "matching",
    );
  }

  fixtures.matchingIds = matchingIds;
  fixtures.excludedIds = excludedIds;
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Minimal RFC 4180 CSV row parser sufficient for the export's column
// shape (id, timestamp, editor_id, editor_name, view_name, action).
// Handles double-quote-wrapped fields with embedded commas / quotes,
// which the route's `csvEscape` produces. We only need to read back
// the bytes the route wrote, not parse arbitrary user CSV — but we
// still respect quoting because actor_name / view_name CAN contain
// commas in principle.
function parseCsvRow(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else { inQuotes = false; }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

test("'Download CSV' streams every row matching the active filter set and nothing else", async ({
  page,
}) => {
  await login(page, { username: ADMIN_A_USERNAME, password: PASSWORD });

  // Wait for the FIRST (unfiltered) audit-panel fetch so the panel
  // is mounted and hydrated before we touch any filter input. Pin
  // the predicate before goto() so a fast machine can't resolve the
  // response before we registered.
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
  // Setting all three is deliberate: it forces the export URL to
  // carry every param the button knows about. Setting only one
  // would leave the other two paths untested — a future refactor
  // that dropped, say, the `viewName` plumbing on the export path
  // would still pass.
  //
  // Pin the "settled filters" first-page panel response BEFORE
  // touching any control. The view-name input is debounced (250ms),
  // so the matching panel fetch could fire before we registered
  // the predicate if we deferred it. The predicate matches only
  // the request that has ALL THREE params set in their final
  // values, so intermediate fetches (actor alone; actor+action;
  // actor+action+stale debounced viewName) simply don't satisfy
  // it and we fall through to the settled one — guaranteeing the
  // panel's `activeHistoryFilters` has reached its final state by
  // the time we click Download.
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

  await expect(page.getByTestId("select-shared-view-history-actor"))
    .toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("select-shared-view-history-actor").click();
  await page
    .getByTestId(`option-shared-view-history-actor-${fixtures.adminAId}`)
    .click();

  await page.getByTestId("select-shared-view-history-action").click();
  await page.getByTestId("option-shared-view-history-action-updated").click();

  // `fill` enters the value in one go (not per-keystroke), so the
  // 250ms debounce fires once and the settled value reaches
  // `activeHistoryFilters` cleanly.
  await page.getByTestId("input-shared-view-history-name").fill(VIEW_NAME_NEEDLE);

  const filteredFirstRespResolved = await filteredFirstResp;
  expect(filteredFirstRespResolved.status()).toBe(200);

  // ── Click Download CSV and intercept BOTH url and response body ─
  // THE central invariant of this spec. A regression that lost any
  // of the three filter params would still return 200 from the
  // route but with a re-broadened slice — silently letting admins
  // export rows the visible panel had filtered out.
  const downloadBtn = page.getByTestId("button-shared-view-history-download-csv");
  await expect(downloadBtn).toBeVisible({ timeout: 15_000 });
  await expect(downloadBtn).toBeEnabled({ timeout: 15_000 });

  const csvRespPromise = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events.csv?")
      && r.request().method() === "GET",
    { timeout: 30_000 },
  );
  await downloadBtn.click();
  const csvResp = await csvRespPromise;
  expect(csvResp.status()).toBe(200);

  // ── Wire format — every filter param round-trips onto the URL ──
  // Asserted individually so a regression that drops a single param
  // surfaces a sharp, named failure rather than an ambiguous "row
  // count off" downstream assertion.
  const csvUrl = new URL(csvResp.url());
  expect(csvUrl.searchParams.get("includeSelf")).toBe("1");
  expect(csvUrl.searchParams.get("actorUserId"))
    .toBe(String(fixtures.adminAId));
  expect(csvUrl.searchParams.get("action")).toBe("updated");
  expect(csvUrl.searchParams.get("viewName")).toBe(VIEW_NAME_NEEDLE);
  // Cursor / paging params MUST NOT appear on the export URL — the
  // route is documented as a "snapshot of EVERY matching row, not a
  // page of the panel feed" (see the route comment), and a stray
  // `beforeId` / `sinceId` / `limit` would silently cap the file.
  expect(csvUrl.searchParams.has("beforeId")).toBe(false);
  expect(csvUrl.searchParams.has("sinceId")).toBe(false);
  expect(csvUrl.searchParams.has("limit")).toBe(false);

  // Content-Type must be text/csv so browsers / Excel handle it as
  // a download rather than rendering it inline; a regression that
  // returned JSON would parse downstream but break the user flow.
  const contentType = (csvResp.headers()["content-type"] ?? "").toLowerCase();
  expect(contentType).toContain("text/csv");

  // ── Response body — every matching id appears exactly once and
  //    no excluded id appears at all ─────────────────────────────
  // Read the streamed bytes the server wrote for THIS request (not
  // a re-issued fetch), strip the UTF-8 BOM the route prepends for
  // Excel compatibility (#482), split on newlines, drop the header,
  // and parse each remaining row with a real RFC 4180 reader.
  const rawBody = await csvResp.text();
  const body = rawBody.replace(/^\uFEFF/, "");
  const lines = body.split("\n").filter((l) => l.length > 0);
  expect(lines.length).toBeGreaterThan(0);

  // Header row matches the route's documented columns. Asserted
  // first so a regression that re-orders columns surfaces here
  // rather than as a downstream "wrong id column" failure.
  const header = parseCsvRow(lines[0]!);
  expect(header).toEqual([
    "id", "timestamp", "editor_id", "editor_name", "view_name", "action",
  ]);

  const dataRows = lines.slice(1).map(parseCsvRow);
  // Exactly MATCHING_COUNT rows — no more (a leak would inflate),
  // no fewer (a regression that over-narrowed would shrink). Other
  // tests in the suite seed events under their own TAGs, so the
  // org-scoped filter guarantees no foreign rows can sneak in.
  expect(dataRows.length).toBe(MATCHING_COUNT);

  const ids = dataRows.map((cols) => Number(cols[0]));
  for (const id of ids) {
    expect(Number.isFinite(id)).toBe(true);
  }

  // Every id MUST be from the matching set and MUST NOT be from any
  // excluded set. Per-row column shape is also checked so a leak
  // that sneaked, say, "deleted" rows into the file under the
  // matching ids would still fail loudly.
  const matching = fixtures.matchingIds!;
  const excluded = fixtures.excludedIds!;
  for (const cols of dataRows) {
    const id = Number(cols[0]);
    expect(matching.has(id)).toBe(true);
    expect(excluded.has(id)).toBe(false);
    expect(cols[2]).toBe(String(fixtures.adminAId)); // editor_id
    expect(cols[3]).toBe(ADMIN_A_FULL_NAME);          // editor_name
    expect(cols[4]).toBe(VIEW_KEEP);                  // view_name (no VIEW_SKIP)
    expect(cols[5]).toBe("updated");                  // action  (no "deleted")
  }

  // No id appears twice — a stream-batching bug that double-yielded
  // a boundary row would surface here even if the totals matched.
  const idSet = new Set(ids);
  expect(idSet.size).toBe(ids.length);

  // Every matching id was emitted — proves the export is the full
  // snapshot, not just the first page the panel rendered. This is
  // the "EVERY matching row" half of the route contract; the
  // excluded-set assertion above is the "and nothing else" half.
  for (const id of matching) {
    expect(idSet.has(id)).toBe(true);
  }
});
