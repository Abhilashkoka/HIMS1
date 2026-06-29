import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #514 — end-to-end coverage that an admin who lands on the
// Webhooks page after a purger failure sees the red error surface:
// the staleness banner escalates to `data-severity="error"`, the
// failed-tick alert renders with the failure count, and at least one
// red `data-status="error"` bar appears in the trend chart with the
// captured error inside its tooltip.
//
// Backend unit tests already cover the new `status` /
// `lastTickStatus` payload on both `/retention-stats` endpoints, but
// nothing exercises the full path through the React UI. A CSS regression
// that hides the red banner, a refactor that drops the severity attr,
// or a chart-cell colour-map drift would slip past every existing
// suite. This spec parameterises the same assertion shape against
// both sub-cards (delivery-body + shared-view-events) since they
// share the failure rendering contract.
//
// Failure injection: per the task description, we induce the failure
// by seeding the per-tick history table with a row whose
// `success=false, error=<captured message>`. The retention-stats
// reader uses the newest history row to compute `lastTickStatus`, so
// this is the same end-state a real failed prune would leave behind
// (used by the existing webhook-subs-purge-history-chart.spec.ts
// pattern). We deliberately don't poke the singleton state row — a
// freshly-errored tick leaves the previous success state untouched,
// and seeding it would mask a regression that swaps `lastTickStatus`
// back to reading `last_purge_at`.

const TAG = `whfb${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same value used in the
// neighbouring webhook admin specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ORG_ADMIN_USERNAME = `${TAG}-orgadmin`;

// Marker dropped into the `error` column on each seeded tick so the
// afterAll cleanup can DELETE only our rows without touching any
// real purger history the dev DB happens to be carrying. The captured
// failure message we assert on includes this marker so we can also
// rule out cross-test bleed when locating the row in the rendered
// tooltip / banner.
const SEED_MARKER = `${TAG}-seed`;
const FAILURE_MESSAGE = `${SEED_MARKER}: simulated downstream purger failure`;

// Markers for the recovery sub-suite (Task #1426). Kept distinct from
// the failure-banner markers above so the shared afterAll can target
// both without overlap. The success-tick flood carries REC_OK_MARKER
// in its (otherwise unused) `error` column purely as a cleanup handle
// — a row with success=true still renders as a blue/"ok" bar
// regardless of what's in `error`, so this is invisible to the UI.
const REC_FAIL_MARKER = `${TAG}-rec-fail`;
const REC_OK_MARKER = `${TAG}-rec-ok`;

// How many successful ticks the recovery step floods into the history
// table. The admin chart + the failed-tick count alert both read the
// most recent 60 ticks (`purge-history?limit=60`) and the retention
// card's sparkline reads the most recent 50 — flooding a full window
// of successes guarantees our freshly-failed tick (and any unrelated
// historical failures the dev DB happens to carry within the window)
// is pushed out, so `purgeErrorCount` returns to 0 and the alert +
// red bars clear. BIGSERIAL hands these rows the highest ids, so they
// always occupy the head of the `ORDER BY id DESC` window and the
// newest one flips `lastTickStatus` back to "ok".
const RECOVERY_FLOOD = 60;

const fixtures: {
  orgId?: number;
  branchId?: number;
  orgAdminUserId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Both per-tick history tables are bootstrapped lazily on the
  // first request to their respective endpoints. Mirror their
  // production shape (success defaults true, error nullable) so the
  // seed below can always find the columns it expects, even on a
  // fresh dev DB where neither admin endpoint has been hit yet.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_purge_runs (
      id           BIGSERIAL PRIMARY KEY,
      ran_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cleared      INTEGER NOT NULL DEFAULT 0,
      duration_ms  INTEGER NOT NULL DEFAULT 0
    );
  `);
  await q(`
    ALTER TABLE webhook_purge_runs
      ADD COLUMN IF NOT EXISTS success BOOLEAN NOT NULL DEFAULT true;
  `);
  await q(`
    ALTER TABLE webhook_purge_runs
      ADD COLUMN IF NOT EXISTS error TEXT;
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_events_purge_history (
      id           BIGSERIAL PRIMARY KEY,
      ran_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cleared      INTEGER NOT NULL DEFAULT 0,
      duration_ms  INTEGER NOT NULL DEFAULT 0
    );
  `);
  await q(`
    ALTER TABLE webhook_shared_view_events_purge_history
      ADD COLUMN IF NOT EXISTS success BOOLEAN NOT NULL DEFAULT true;
  `);
  await q(`
    ALTER TABLE webhook_shared_view_events_purge_history
      ADD COLUMN IF NOT EXISTS error TEXT;
  `);

  // Fresh org + branch + org_admin. The cards under test are gated
  // on `isOrgAdmin = hasRole("org_admin", "super_admin")` and the
  // backend `/retention-stats` + `/purge-history` routes apply the
  // same role check, so a branch_admin couldn't even exercise the
  // failure-banner code path.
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

  const [{ id: orgAdminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ORG_ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Org Admin`, branchId],
  );
  fixtures.orgAdminUserId = orgAdminId;

  // Seed each per-tick history table with a couple of successful
  // ticks followed by a freshly-failed one. The newest row drives
  // `lastTickStatus`; the chart consumes the rolling window (limit
  // 60) so the older success rows ensure there's at least one
  // non-error bar alongside the red one — confirming the colour map
  // really is per-row, not per-card.
  //
  // BIGSERIAL guarantees our seeds get the highest ids regardless of
  // dev-DB history; the API reads ORDER BY id DESC, so our failed
  // tick will always land at the head.
  await q(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '6 minutes', 120,  18, true,  $1),
            (NOW() - INTERVAL '4 minutes', 250,  22, true,  $1),
            (NOW() - INTERVAL '1 minute',   0,   55, false, $2)`,
    [SEED_MARKER, FAILURE_MESSAGE],
  );
  await q(
    `INSERT INTO webhook_shared_view_events_purge_history
       (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '6 minutes', 80,  12, true,  $1),
            (NOW() - INTERVAL '4 minutes', 95,  17, true,  $1),
            (NOW() - INTERVAL '1 minute',   0,  40, false, $2)`,
    [SEED_MARKER, FAILURE_MESSAGE],
  );
});

test.afterAll(async () => {
  try {
    // Targeted delete on our markers only — leaves any unrelated
    // history rows the dev DB already had alone. Covers both the
    // failure-banner seeds (SEED_MARKER / FAILURE_MESSAGE) and the
    // recovery sub-suite seeds (REC_FAIL_MARKER / REC_OK_MARKER), the
    // latter including the success-tick flood whose `error` column we
    // stamp with REC_OK_MARKER purely so this cleanup can find them.
    await q(
      `DELETE FROM webhook_purge_runs
       WHERE error = ANY($1::text[])`,
      [[SEED_MARKER, FAILURE_MESSAGE, REC_FAIL_MARKER, REC_OK_MARKER]],
    ).catch(() => undefined);
    await q(
      `DELETE FROM webhook_shared_view_events_purge_history
       WHERE error = ANY($1::text[])`,
      [[SEED_MARKER, FAILURE_MESSAGE, REC_FAIL_MARKER, REC_OK_MARKER]],
    ).catch(() => undefined);

    if (fixtures.orgAdminUserId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.orgAdminUserId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.orgAdminUserId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [
        fixtures.orgAdminUserId,
      ]).catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [
        fixtures.branchId,
      ]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [
        fixtures.orgId,
      ]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted — the pool is a process
    // singleton shared across every spec in the same Playwright
    // worker. Closing it here would break every spec that runs
    // after this one. Playwright tears the worker down at suite end.
  }
});

// Per-sub-card testid contract. Both sub-cards share the failure
// rendering contract (red banner + count alert + red chart bar) but
// expose it under their own testid prefixes. Parameterising the spec
// here keeps the assertions identical across both cards so a drift
// on one is caught immediately.
interface SubCard {
  name: string;
  retentionEndpoint: string;
  historyEndpoint: string;
  staleWarningTestId: string;
  errorAlertTestId: string;
  barTestIdPrefix: string;
  // Substring expected inside the red banner copy so we know we're
  // asserting against the right sub-card's message and not a sibling
  // one that happens to be on screen.
  bannerCopy: RegExp;
  // Per-tick history table backing this sub-card's `lastTickStatus` +
  // chart. The recovery sub-suite seeds directly into it to flip the
  // newest tick from failed → succeeded. Sourced from our own
  // constant list (never user input) so it's safe to inline into the
  // SQL below.
  historyTable: string;
}

const SUB_CARDS: SubCard[] = [
  {
    name: "delivery-body",
    retentionEndpoint: "/public-api/webhooks/retention-stats",
    historyEndpoint: "/public-api/webhooks/purge-history",
    staleWarningTestId: "text-retention-stale-warning",
    errorAlertTestId: "alert-purge-errors",
    barTestIdPrefix: "bar-purge-tick-",
    bannerCopy: /delivery-body purger errored/i,
    historyTable: "webhook_purge_runs",
  },
  {
    name: "shared-view-events",
    retentionEndpoint: "/public-api/webhooks/shared-view-events/retention-stats",
    historyEndpoint: "/public-api/webhooks/shared-view-events/purge-history",
    staleWarningTestId: "text-shared-view-events-stale-warning",
    errorAlertTestId: "alert-shared-view-events-purge-errors",
    barTestIdPrefix: "bar-shared-view-events-purge-tick-",
    bannerCopy: /shared-view events purger errored/i,
    historyTable: "webhook_shared_view_events_purge_history",
  },
];

// Wait for the React Query fetches both sub-cards depend on. We
// register the listeners BEFORE navigating so we don't race the
// initial requests that fire on mount.
function waitForRetentionFetch(page: Page, card: SubCard) {
  return page.waitForResponse(
    (r) =>
      r.url().includes(card.retentionEndpoint) &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

function waitForHistoryFetch(page: Page, card: SubCard) {
  return page.waitForResponse(
    (r) =>
      r.url().includes(card.historyEndpoint) &&
      // Sibling endpoints share the prefix; exclude the CSV export
      // and the count companion so we only wait on the JSON
      // chart-data fetch.
      !r.url().includes("/purge-history.csv") &&
      !r.url().includes("/purge-history.count") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

for (const card of SUB_CARDS) {
  test(`admin Webhooks page shows the red staleness banner + failure alert + red chart bar after a failed ${card.name} purger tick`, async ({
    page,
  }) => {
    await login(page, { username: ORG_ADMIN_USERNAME, password: PASSWORD });

    const retentionResp = waitForRetentionFetch(page, card);
    const historyResp = waitForHistoryFetch(page, card);
    await page.goto("/admin/webhooks");
    const retention = await retentionResp;
    expect(retention.status()).toBe(200);
    const history = await historyResp;
    expect(history.status()).toBe(200);

    // ── 1. Escalated staleness banner: red severity, alert role ──
    // `purgeStaleness` (and its shared-view sibling) short-circuit
    // to `severity: "error"` whenever `lastTickStatus === "error"`,
    // which surfaces as `data-severity="error"` + the red colour
    // classes + `role="alert"` (vs `role="status"` for the amber
    // warning tone). Asserting the data-severity attr is the
    // strictest signal that the escalation path fired — not a stale
    // amber warning that happens to be on screen for an unrelated
    // reason.
    const banner = page.getByTestId(card.staleWarningTestId);
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toHaveAttribute("data-severity", "error");
    await expect(banner).toHaveAttribute("role", "alert");
    await expect(banner).toContainText(card.bannerCopy);
    // The captured failure message must be inlined into the banner
    // copy so admins can act without diving into server logs. We
    // assert on our SEED_MARKER substring so we know the rendered
    // text really came from the row we seeded and not an unrelated
    // failure already present in the dev DB.
    await expect(banner).toContainText(SEED_MARKER);

    // ── 2. Failed-tick count alert ──
    // The `alert-purge-errors` / `alert-shared-view-events-purge-errors`
    // banner is gated on `purgeErrorCount > 0`. We seeded exactly
    // one failed tick at the head of the rolling window, but the
    // dev DB may already carry historical failures within the limit
    // 60 window, so we assert `>= 1` rather than `=== 1`. The exact
    // failure-count branch (singular vs plural copy) is covered by
    // the unit tests; this spec just needs to prove the alert
    // surface rendered.
    const errorAlert = page.getByTestId(card.errorAlertTestId);
    await expect(errorAlert).toBeVisible({ timeout: 15_000 });
    await expect(errorAlert).toContainText(/failed/i);

    // ── 3. At least one red bar in the chart ──
    // Each `<Cell>` carries `data-testid="bar-…-purge-tick-${idx}"`
    // and `data-status="ok" | "error"`. Our seeded failed tick must
    // surface as a Cell whose `data-status="error"` — the same
    // selector pattern the task acceptance criteria call out. We
    // also tighten the colour assertion (`fill="#ef4444"` red) so a
    // regression that drops the per-row colour map without
    // touching the status attr is still caught.
    const redBar = page
      .locator(`[data-testid^="${card.barTestIdPrefix}"][data-status="error"]`)
      .first();
    await expect(redBar).toBeVisible({ timeout: 15_000 });
    await expect(redBar).toHaveAttribute("fill", "#ef4444");

    // ── 4. Tooltip on the red bar exposes the captured error ──
    // Recharts mounts the tooltip on hover. The Cell renders inside
    // an SVG, so we hover the rect with `force: true` (Playwright's
    // visibility heuristics struggle with Recharts cells which are
    // drawn over each other). The tooltip surface is the only place
    // the captured error message shows up adjacent to the bar — the
    // banner above shows it once for the LATEST tick, but the
    // tooltip is what makes prior failed ticks readable. Asserting
    // the SEED_MARKER inside the tooltip proves the per-row `error`
    // value is wired through Recharts' `payload[0].payload` and
    // into the custom `content` renderer, which is the regression
    // most likely to slip a colour-only refactor.
    await redBar.hover({ force: true });
    // The tooltip is appended at the document level by Recharts —
    // not inside the bar — so we look for the captured marker
    // anywhere on the page once it appears.
    await expect(
      page.locator("text=" + SEED_MARKER).first(),
    ).toBeVisible({ timeout: 10_000 });
  });
}

// Task #1426 — recovery coverage. The failure-banner tests above only
// prove the red surface appears when the latest tick failed. This
// sub-suite proves it actually clears once a subsequent successful
// tick lands: a regression that pins `lastTickStatus` to "error"
// after a recovery (e.g. reading the captured-error off the singleton
// state row instead of the newest history row, or caching the failed
// status) would slip past every existing suite.
//
// Each test seeds a freshly-failed tick, asserts the red surface is
// up, then floods a full rolling-window of successful ticks (see
// RECOVERY_FLOOD) and refetches. After recovery we assert the
// error-severity banner, the failed-tick count alert, and every red
// (error) chart bar are all gone. We deliberately seed the failed
// tick inside the test body (rather than leaning on the suite-level
// beforeAll seed) so the error→ok transition this test exercises is
// fully self-contained and order-independent.
//
// Parameterised over both sub-cards since they share the recovery
// contract (newest history row drives `lastTickStatus`; the chart +
// alert read the rolling window).
for (const card of SUB_CARDS) {
  test(`admin Webhooks page clears the red banner + failure alert + red chart bar after a successful ${card.name} purger tick lands`, async ({
    page,
  }) => {
    // ── Arrange: a freshly-failed tick at the head of the window ──
    // One older success keeps the chart non-empty; the failed tick is
    // newest (highest id), so `lastTickStatus` resolves to "error".
    await q(
      `INSERT INTO ${card.historyTable} (ran_at, cleared, duration_ms, success, error)
       VALUES (NOW() - INTERVAL '2 minutes', 90, 14, true,  $1),
              (NOW() - INTERVAL '1 minute',   0, 48, false, $2)`,
      [REC_OK_MARKER, REC_FAIL_MARKER],
    );

    await login(page, { username: ORG_ADMIN_USERNAME, password: PASSWORD });

    let retentionResp = waitForRetentionFetch(page, card);
    let historyResp = waitForHistoryFetch(page, card);
    await page.goto("/admin/webhooks");
    expect((await retentionResp).status()).toBe(200);
    expect((await historyResp).status()).toBe(200);

    // ── Pre-condition: the red surface is up before we recover ──
    // Asserting this first means the test genuinely exercises the
    // error→ok transition rather than passing against an already-clean
    // page. We assert specifically on `data-severity="error"` so a
    // stale amber warning can't satisfy it.
    const banner = page.getByTestId(card.staleWarningTestId);
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toHaveAttribute("data-severity", "error");
    await expect(page.getByTestId(card.errorAlertTestId)).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page
        .locator(`[data-testid^="${card.barTestIdPrefix}"][data-status="error"]`)
        .first(),
    ).toBeVisible({ timeout: 15_000 });

    // ── Act: a full window of successful ticks lands ──
    // generate_series(N..1) inserts oldest→newest, so the final row
    // (g=1, ran_at = NOW()-1s) gets the highest id and becomes the
    // newest tick. Every row is success=true, so the head of the
    // rolling window is now a recovered tick and the failed one is
    // pushed past the limit-60 horizon.
    await q(
      `INSERT INTO ${card.historyTable} (ran_at, cleared, duration_ms, success, error)
       SELECT NOW() - (g || ' seconds')::interval, 12, 6, true, $1
       FROM generate_series($2::int, 1, -1) AS g`,
      [REC_OK_MARKER, RECOVERY_FLOOD],
    );

    // Refetch by reloading: both retention-stats and purge-history
    // fire again on mount, picking up the recovered head row + the
    // now error-free rolling window.
    retentionResp = waitForRetentionFetch(page, card);
    historyResp = waitForHistoryFetch(page, card);
    await page.reload();
    expect((await retentionResp).status()).toBe(200);
    expect((await historyResp).status()).toBe(200);

    // ── Assert: the red surface is gone ──
    // 1. No error-severity staleness banner. We assert on the error
    //    variant having count 0 (rather than the banner being absent
    //    outright) so an unrelated amber stall warning — which the
    //    task explicitly allows — doesn't fail the test, while a
    //    banner pinned to data-severity="error" still would.
    await expect(
      page.locator(
        `[data-testid="${card.staleWarningTestId}"][data-severity="error"]`,
      ),
    ).toHaveCount(0, { timeout: 15_000 });

    // 2. The failed-tick count alert is gone (purgeErrorCount === 0).
    await expect(page.getByTestId(card.errorAlertTestId)).toHaveCount(0, {
      timeout: 15_000,
    });

    // 3. No red (error) bars remain anywhere in the rolling-window
    //    chart (nor the retention-card sparkline, which shares the
    //    testid prefix + data-status contract).
    await expect(
      page.locator(
        `[data-testid^="${card.barTestIdPrefix}"][data-status="error"]`,
      ),
    ).toHaveCount(0, { timeout: 15_000 });
  });
}
