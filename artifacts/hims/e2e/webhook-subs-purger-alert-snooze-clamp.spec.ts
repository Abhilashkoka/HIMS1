import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #654 — end-to-end coverage for the server-side clamp that caps
// purger-alert snoozes at 30 days (MAX_SNOOZE_HOURS in
// `services/public-api/purger-failure-alerts.ts`). A misclick or
// malicious POST that asks for a year-long snooze must NOT actually
// silence on-call paging for a year — the persisted `snoozed_until`
// has to be bounded server-side, and the UI's resulting countdown chip
// has to render the clamped time rather than the requested one.
//
// The unit suite in `webhook-purger-failure-alerts.test.ts` already
// proves `snoozePurgerAlert(hours: 24*365)` clamps the stored row.
// What was missing was an integration/e2e run that:
//   1. Posts an oversized hours value through the real HTTP route
//      (so the route handler's validation + the service's clamp are
//      both exercised in the same request the React mutation makes),
//   2. Asserts the persisted `snoozed_until` is at most 30 days from
//      "now" — i.e. the clamp held end-to-end through Express,
//      Drizzle, and Postgres, not just in the service unit test,
//   3. Reloads the admin Webhooks page and asserts the snooze chip's
//      "Muted until <ts>" label points at the *clamped* time, so a
//      regression in the clamp would be visible to anyone who opens
//      the page — not just to whoever scrapes the DB row.
//   4. Negative / zero / non-numeric hours are rejected with 400 at
//      the route level (already covered in the service unit test;
//      this re-checks them at the HTTP boundary so the route handler's
//      own `Number.isFinite(hours) || hours <= 0` guard can't silently
//      drift out of sync with the service).
//
// Implementation notes mirror the sibling
// `webhook-subs-purger-alert-snooze.spec.ts` spec:
//   - We snapshot the singleton `purger_failure_alert_state` row for
//     `filter_rescue` and restore it in afterAll so the synthetic
//     snooze we write doesn't leak into neighbouring suites.
//   - We do NOT touch `webhook_filter_rescue_purge_state` — this
//     spec is about the snooze clamp, not the warning banner, so we
//     don't need to fabricate a failure streak.
//   - The oversized POSTs go through `authFetch`-equivalent logic
//     (Authorization: Bearer …) read from `localStorage` inside
//     `page.evaluate`, so we're hitting the exact same path the React
//     mutation hits rather than bypassing auth.

const TAG = `pcla${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// 30 days in hours — has to match MAX_SNOOZE_HOURS in
// `purger-failure-alerts.ts`. Re-declared here (rather than imported)
// so a regression that raises the constant without updating this test
// surfaces as a failing assertion, not a passing-but-stale test.
const MAX_SNOOZE_HOURS = 24 * 30;
const MAX_SNOOZE_MS = MAX_SNOOZE_HOURS * 60 * 60 * 1000;
// Pick a value an order of magnitude past the cap so a partial-clamp
// regression (e.g. "clamp to 60 days" instead of 30) would still fail.
const REQUESTED_HOURS = 24 * 365; // 1 year

type AlertStateSnapshot = {
  last_alert_at: string | Date | null;
  last_alert_streak: number | string | null;
  snoozed_until: string | Date | null;
  snoozed_by_user_id: number | string | null;
  snoozed_at: string | Date | null;
};

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  alertStateExisted?: boolean;
  alertStateSnapshot?: AlertStateSnapshot;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The api-server bootstraps `purger_failure_alert_state` lazily on
  // the first webhooks request, but creating it here makes the
  // snapshot below safe on a brand-new DB.
  await q(`
    CREATE TABLE IF NOT EXISTS purger_failure_alert_state (
      purger_key             TEXT PRIMARY KEY,
      last_alert_at          TIMESTAMPTZ,
      last_alert_streak      INTEGER NOT NULL DEFAULT 0,
      snoozed_until          TIMESTAMPTZ,
      snoozed_by_user_id     INTEGER,
      snoozed_at             TIMESTAMPTZ,
      updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const existingAlertState = await q<AlertStateSnapshot>(
    `SELECT last_alert_at, last_alert_streak,
            snoozed_until, snoozed_by_user_id, snoozed_at
       FROM purger_failure_alert_state WHERE purger_key = 'filter_rescue'`,
  );
  fixtures.alertStateExisted = existingAlertState.length > 0;
  fixtures.alertStateSnapshot = existingAlertState[0];

  // Clean baseline so the assertions below pin to what THIS spec did.
  await q(
    `INSERT INTO purger_failure_alert_state
       (purger_key, last_alert_at, last_alert_streak,
        snoozed_until, snoozed_by_user_id, snoozed_at, updated_at)
     VALUES ('filter_rescue', NULL, 0, NULL, NULL, NULL, NOW())
     ON CONFLICT (purger_key) DO UPDATE SET
       last_alert_at      = NULL,
       last_alert_streak  = 0,
       snoozed_until      = NULL,
       snoozed_by_user_id = NULL,
       snoozed_at         = NULL,
       updated_at         = NOW()`,
  );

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

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.afterAll(async () => {
  try {
    if (fixtures.alertStateExisted && fixtures.alertStateSnapshot) {
      const a = fixtures.alertStateSnapshot;
      await q(
        `INSERT INTO purger_failure_alert_state
           (purger_key, last_alert_at, last_alert_streak,
            snoozed_until, snoozed_by_user_id, snoozed_at, updated_at)
         VALUES ('filter_rescue', $1, $2, $3, $4, $5, NOW())
         ON CONFLICT (purger_key) DO UPDATE SET
           last_alert_at      = EXCLUDED.last_alert_at,
           last_alert_streak  = EXCLUDED.last_alert_streak,
           snoozed_until      = EXCLUDED.snoozed_until,
           snoozed_by_user_id = EXCLUDED.snoozed_by_user_id,
           snoozed_at         = EXCLUDED.snoozed_at,
           updated_at         = NOW()`,
        [
          a.last_alert_at,
          Number(a.last_alert_streak ?? 0),
          a.snoozed_until,
          a.snoozed_by_user_id == null ? null : Number(a.snoozed_by_user_id),
          a.snoozed_at,
        ],
      ).catch(() => undefined);
    } else {
      await q(
        `DELETE FROM purger_failure_alert_state WHERE purger_key = 'filter_rescue'`,
      ).catch(() => undefined);
    }

    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]).catch(
        () => undefined,
      );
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
    // pool.end() intentionally omitted: pool is a process-singleton from
    // @workspace/db and is shared across every spec in the same Playwright
    // worker. Closing it here would break every spec that runs after this
    // one. Playwright tears the worker down when the suite ends, which
    // closes the pool implicitly.
  }
});

// Issue a POST through the page's fetch using the Bearer token the React
// app stashes in localStorage. This is the exact transport the snooze
// mutation in `WebhookSubscriptions.tsx` uses (via `authFetch`), so the
// route handler sees a request shaped identically to what a misclicking
// admin would generate — just with a payload no preset button exposes.
async function postSnooze(
  page: import("@playwright/test").Page,
  body: unknown,
): Promise<{ status: number; json: any }> {
  return page.evaluate(async (b) => {
    const token = window.localStorage.getItem("hims_access_token");
    const res = await fetch(
      "/public-api/webhooks/purger-alerts/filter_rescue/snooze",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(b),
      },
    );
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json };
  }, body);
}

test("server clamps oversized snooze requests to 30 days end-to-end and the chip renders the clamped time", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // We don't actually need the warning banner to be visible for this
  // test — the snooze control is mounted purely from the
  // `purger-alerts` query result. Wait for that query so the page is
  // in a consistent state before the assertions.
  const purgerAlertsResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alerts") &&
      !r.url().includes("/snooze") &&
      !r.url().includes("/unsnooze") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  await purgerAlertsResp;

  // ── 1. Sanity baseline: no snooze recorded yet ────────────────────
  const before = await q<{ snoozed_until: Date | null }>(
    `SELECT snoozed_until FROM purger_failure_alert_state
      WHERE purger_key = 'filter_rescue'`,
  );
  expect(before[0]?.snoozed_until).toBeNull();

  // ── 2. POST a year-long snooze through the real HTTP route ────────
  // Capture a "now" window straddling the request so we can verify the
  // persisted `snoozed_until` falls inside [now+MAX, now+MAX] with a
  // small slack for clock skew between this process and the DB.
  const startMs = Date.now();
  const oversized = await postSnooze(page, { hours: REQUESTED_HOURS });
  const endMs = Date.now();
  expect(oversized.status).toBe(200);
  expect(oversized.json?.state).toBeTruthy();

  // ── 3. Persisted snoozed_until is at most 30 days from now ────────
  const afterSnooze = await q<{
    snoozed_until: Date | null;
    snoozed_by_user_id: number | null;
  }>(
    `SELECT snoozed_until, snoozed_by_user_id
       FROM purger_failure_alert_state WHERE purger_key = 'filter_rescue'`,
  );
  expect(afterSnooze[0]).toBeTruthy();
  const snoozedUntil = afterSnooze[0]!.snoozed_until
    ? new Date(afterSnooze[0]!.snoozed_until)
    : null;
  expect(snoozedUntil).not.toBeNull();
  // Upper bound: snoozed_until <= endMs + MAX_SNOOZE_MS. If the clamp
  // had failed and the server stored "now + 1 year", this would fail.
  // Allow 5s slack for DB round-trip / clock skew between processes.
  const upperBound = endMs + MAX_SNOOZE_MS + 5_000;
  expect(snoozedUntil!.getTime()).toBeLessThanOrEqual(upperBound);
  // Lower bound: a request that asked for 365 days had to clamp ALL the
  // way to MAX_SNOOZE_HOURS, so snoozed_until must be at least
  // startMs + MAX_SNOOZE_MS - 5s. Catches a regression that silently
  // partial-clamps (e.g. "min(hours, 60d)" instead of 30d) — the
  // upper bound alone wouldn't see that.
  const lowerBound = startMs + MAX_SNOOZE_MS - 5_000;
  expect(snoozedUntil!.getTime()).toBeGreaterThanOrEqual(lowerBound);
  expect(afterSnooze[0]!.snoozed_by_user_id).toBe(fixtures.userId);

  // ── 4. The chip's countdown reflects the clamped time, not 1 year ─
  // Reload to force the page to re-read the alert-state row through
  // the same code path a fresh admin would hit. The chip text format
  // is `Muted until <toLocaleString()>` (see WebhookSubscriptions.tsx),
  // and we also pin the `title` attribute which carries the same
  // timestamp — parsing the locale-formatted string here is brittle,
  // so we instead verify the rendered timestamp parses back to a
  // millisecond value that's within the same [lowerBound, upperBound]
  // window we just proved the DB row holds.
  const refetch = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alerts") &&
      !r.url().includes("/snooze") &&
      !r.url().includes("/unsnooze") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.reload();
  await refetch;

  const chip = page.getByTestId("text-purger-alert-snoozed-filter_rescue");
  await expect(chip).toBeVisible({ timeout: 15_000 });
  await expect(chip).toContainText(/Muted until/i);

  const chipTitle = await chip.getAttribute("title");
  expect(chipTitle).toBeTruthy();
  // `title` is `Muted until <toLocaleString()>`. Strip the prefix and
  // parse what's left. `Date.parse` accepts the default `toLocaleString`
  // output in the locales the test browser ships with (en-US); if a
  // future change switches to an unparseable format we should know
  // about it because this assertion would start failing.
  const renderedStr = chipTitle!.replace(/^\s*Muted until\s+/i, "").trim();
  const renderedMs = Date.parse(renderedStr);
  expect(Number.isFinite(renderedMs)).toBe(true);
  // The rendered chip points at the clamped time (≤ 30 days from now),
  // never at the requested 1-year-from-now value. We allow a 60s slack
  // because `toLocaleString()` typically drops sub-second precision.
  expect(renderedMs).toBeLessThanOrEqual(upperBound + 60_000);
  expect(renderedMs).toBeGreaterThanOrEqual(lowerBound - 60_000);
  // And, explicitly: rendered timestamp is nowhere near the unclamped
  // request. A "clamp silently disabled" regression would land the
  // chip at ~now + 1 year, which this catches with a wide margin.
  const oneYearMs = 365 * 24 * 60 * 60 * 1000;
  expect(renderedMs).toBeLessThan(startMs + oneYearMs - 60 * 24 * 60 * 60 * 1000);
});

test("HTTP route rejects negative, zero, and non-numeric snooze hours with 400", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Land on a real page so `page.evaluate` has a document context with
  // the same-origin `/public-api/...` proxy in scope.
  await page.goto("/admin/webhooks");
  await page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alerts") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );

  for (const body of [{ hours: 0 }, { hours: -5 }, { hours: "not-a-number" }, {}]) {
    const resp = await postSnooze(page, body);
    expect(
      resp.status,
      `expected 400 for body=${JSON.stringify(body)}, got ${resp.status}`,
    ).toBe(400);
    expect(resp.json?.error).toBeTruthy();
  }

  // And: none of those rejected requests left a snooze behind. The
  // baseline came in clean from beforeAll; after these calls the row
  // must still hold whatever the previous test wrote (or NULL if this
  // test runs in isolation) — but it must NOT have been overwritten
  // with a snooze derived from the bad input.
  const after = await q<{ snoozed_until: Date | null }>(
    `SELECT snoozed_until FROM purger_failure_alert_state
      WHERE purger_key = 'filter_rescue'`,
  );
  // If a snooze IS present, it must be from the previous (clamped)
  // test in this serial file — i.e. ≤ 30 days from now, not a value
  // we let slip from a 400-rejected payload.
  const su = after[0]?.snoozed_until
    ? new Date(after[0]!.snoozed_until).getTime()
    : null;
  if (su !== null) {
    expect(su).toBeLessThanOrEqual(Date.now() + MAX_SNOOZE_MS + 5_000);
  }
});
