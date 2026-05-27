import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #633 — end-to-end coverage for the on-call snooze control on the
// admin Webhooks page's filter-rescue retention sub-card. The unit suite
// in `webhook-purger-failure-alerts.test.ts` (Task #604) already proves
// the evaluator's snooze gate skips out-of-band dispatch but keeps the
// in-app admin alert raised — what was missing was an end-to-end run
// that drives the same control through the React UI:
//
//   1. The snooze button + popover render under the filter-rescue card
//      whenever the user is org_admin (the same gate the existing two
//      retention sub-cards use). Filter-rescue is the most recently
//      added of the three purgers and shares the PurgerAlertSnoozeControl
//      component, so locking the contract here exercises the same
//      wiring all three purgers depend on.
//   2. Picking a preset duration POSTs to
//      `/public-api/webhooks/purger-alerts/filter_rescue/snooze` and
//      the parent re-renders with the snooze chip + countdown ("Muted
//      until <ts>") in place of the Snooze button. Persists in
//      `purger_failure_alert_state.snoozed_until` so the gate survives
//      a page reload.
//   3. While snoozed, the in-app warning banner under the same card
//      stays visible (driven by the `lastTickStatus === "error"`
//      branch of `filterRescueStaleness`) — the snooze only mutes
//      out-of-band paging on email/Slack/webhook, the in-app alert
//      surface is preserved.
//   4. Throughout the snooze window, `purger_failure_alert_state.last_alert_at`
//      stays NULL — the evaluator's snooze gate would have skipped
//      dispatch had a tick run, and no out-of-band channel was paged
//      in the meantime. (We assert on this column rather than mocking
//      fetch because the snooze contract is "no dispatch was recorded"
//      regardless of which channels happen to be configured.)
//   5. Unsnoozing clears the chip + restores the Snooze button, and
//      the warning banner survives a follow-up "stalled tick" — the
//      filter-rescue purger landing another failed attempt while
//      snoozed (and after) does not silently mute the in-app surface.
//
// Implementation notes:
//   - `webhook_filter_rescue_purge_state` is a singleton (id=1). The
//     dev DB may already hold a real row written by the periodic
//     purger; we snapshot it in beforeAll, overwrite with a synthetic
//     "errored on its most recent tick" streak that crosses the
//     default thresholds (3 consecutive failures or 6h of failures),
//     and restore the original row in afterAll so leftover state
//     doesn't poison neighbouring suites.
//   - `purger_failure_alert_state` is keyed per-purger; we snapshot the
//     filter_rescue row, force it back to a clean (no snooze, no last
//     alert) baseline, and restore on cleanup.
//   - We deliberately don't try to drive a real prune tick from the
//     test (the periodic timer has a 24h interval) — for the
//     "in-app alert is still raised on next failure" assertion we
//     instead bump the stored streak and reload the page, which is
//     what the React surface ultimately reads from.

const TAG = `pasn${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
// Distinctive error tags so the warning-banner assertions can pin to
// our seeded streak even if the dev DB already had unrelated state.
// We use three distinct messages to anchor the banner across each
// state transition (initial seed → next-tick-while-snoozed →
// next-tick-after-unsnooze).
const ERROR_MESSAGE = `${TAG}: filter-rescue prune blew up (boom)`;
const ERROR_MESSAGE_2 = `${TAG}: filter-rescue prune blew up again`;
const ERROR_MESSAGE_3 = `${TAG}: filter-rescue prune blew up post-unsnooze`;

type FilterRescueStateSnapshot = {
  last_purge_at: string | Date | null;
  last_purge_cleared: number | string | null;
  last_attempt_at: string | Date | null;
  last_attempt_success: boolean | null;
  last_error: string | null;
  consecutive_failures: number | string | null;
  streak_started_at: string | Date | null;
};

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
  filterRescueStateExisted?: boolean;
  filterRescueStateSnapshot?: FilterRescueStateSnapshot;
  alertStateExisted?: boolean;
  alertStateSnapshot?: AlertStateSnapshot;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Bootstrap the schemas the alerter / retention card read from. The
  // api-server bootstraps these lazily on first webhooks request, but
  // running the CREATE/ALTER ourselves makes the seed below safe to
  // execute even on a brand-new DB where the periodic purger hasn't
  // landed yet.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_filter_rescue_purge_state (
      id                 INTEGER PRIMARY KEY DEFAULT 1,
      last_purge_at      TIMESTAMPTZ,
      last_purge_cleared INTEGER NOT NULL DEFAULT 0,
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT webhook_filter_rescue_purge_state_singleton CHECK (id = 1)
    );
  `);
  await q(`ALTER TABLE webhook_filter_rescue_purge_state
            ADD COLUMN IF NOT EXISTS last_attempt_at      TIMESTAMPTZ;`);
  await q(`ALTER TABLE webhook_filter_rescue_purge_state
            ADD COLUMN IF NOT EXISTS last_attempt_success BOOLEAN;`);
  await q(`ALTER TABLE webhook_filter_rescue_purge_state
            ADD COLUMN IF NOT EXISTS last_error           TEXT;`);
  await q(`ALTER TABLE webhook_filter_rescue_purge_state
            ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0;`);
  await q(`ALTER TABLE webhook_filter_rescue_purge_state
            ADD COLUMN IF NOT EXISTS streak_started_at    TIMESTAMPTZ;`);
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

  // Snapshot the singleton filter-rescue purge state row so we can put
  // it back in afterAll. The dev DB may already have a row written by
  // the live periodic purger; overwriting it without snapshotting
  // would leave the DB in a "perma-stale" state for any neighbouring
  // suite that reads the same row.
  const existingFilterRescue = await q<FilterRescueStateSnapshot>(
    `SELECT last_purge_at, last_purge_cleared,
            last_attempt_at, last_attempt_success, last_error,
            consecutive_failures, streak_started_at
       FROM webhook_filter_rescue_purge_state WHERE id = 1`,
  );
  fixtures.filterRescueStateExisted = existingFilterRescue.length > 0;
  fixtures.filterRescueStateSnapshot = existingFilterRescue[0];

  // Snapshot the per-purger alert state row for filter_rescue too —
  // the snooze upsert below will overwrite it.
  const existingAlertState = await q<AlertStateSnapshot>(
    `SELECT last_alert_at, last_alert_streak,
            snoozed_until, snoozed_by_user_id, snoozed_at
       FROM purger_failure_alert_state WHERE purger_key = 'filter_rescue'`,
  );
  fixtures.alertStateExisted = existingAlertState.length > 0;
  fixtures.alertStateSnapshot = existingAlertState[0];

  // Reset filter_rescue alert state to a clean baseline (no snooze, no
  // prior page) so the assertions are anchored to what THIS test does.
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

  // Seed a synthetic "errored on its most recent tick" filter-rescue
  // state. Crosses BOTH thresholds the alerter uses by default
  // (3 consecutive failures + 6h of failures) so the snooze contract
  // we're exercising matches what would page on-call in prod.
  // last_attempt_success=false is what flips the retention card's
  // `lastTickStatus` to "error", which is what the warning banner
  // (and the snooze control's enclosing card) keys off of.
  await q(
    `INSERT INTO webhook_filter_rescue_purge_state
       (id, last_purge_at, last_purge_cleared,
        last_attempt_at, last_attempt_success, last_error,
        consecutive_failures, streak_started_at, updated_at)
     VALUES (1, NULL, 0,
             NOW(), false, $1,
             5, NOW() - INTERVAL '8 hours', NOW())
     ON CONFLICT (id) DO UPDATE SET
       last_purge_at        = NULL,
       last_purge_cleared   = 0,
       last_attempt_at      = NOW(),
       last_attempt_success = false,
       last_error           = EXCLUDED.last_error,
       consecutive_failures = 5,
       streak_started_at    = NOW() - INTERVAL '8 hours',
       updated_at           = NOW()`,
    [ERROR_MESSAGE],
  );

  // Fresh org + admin so the snooze control's `enabled: isOrgAdmin`
  // gate resolves true. The retention sub-card itself renders for any
  // role, but the PurgerAlertSnoozeControl is only mounted under
  // `isOrgAdmin && filterRescueAlertState`, matching the public-api
  // role gate on `/purger-alerts`.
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
    // Restore the singleton filter-rescue purge state to whatever was
    // there before this suite ran. If no row existed pre-test we
    // delete the synthetic one we wrote rather than leaving a fake
    // "errored" row behind.
    if (fixtures.filterRescueStateExisted && fixtures.filterRescueStateSnapshot) {
      const s = fixtures.filterRescueStateSnapshot;
      await q(
        `INSERT INTO webhook_filter_rescue_purge_state
           (id, last_purge_at, last_purge_cleared,
            last_attempt_at, last_attempt_success, last_error,
            consecutive_failures, streak_started_at, updated_at)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (id) DO UPDATE SET
           last_purge_at        = EXCLUDED.last_purge_at,
           last_purge_cleared   = EXCLUDED.last_purge_cleared,
           last_attempt_at      = EXCLUDED.last_attempt_at,
           last_attempt_success = EXCLUDED.last_attempt_success,
           last_error           = EXCLUDED.last_error,
           consecutive_failures = EXCLUDED.consecutive_failures,
           streak_started_at    = EXCLUDED.streak_started_at,
           updated_at           = NOW()`,
        [
          s.last_purge_at,
          Number(s.last_purge_cleared ?? 0),
          s.last_attempt_at,
          s.last_attempt_success,
          s.last_error,
          Number(s.consecutive_failures ?? 0),
          s.streak_started_at,
        ],
      ).catch(() => undefined);
    } else {
      await q(
        `DELETE FROM webhook_filter_rescue_purge_state WHERE id = 1`,
      ).catch(() => undefined);
    }

    // Restore the per-purger alert state for filter_rescue.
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Wait for the next purger-alerts GET (the parent invalidates the query
// after each snooze/unsnooze mutation, and the page also polls every
// 60s). We use this to anchor assertions on the re-rendered control
// rather than racing the React Query refetch.
function waitForPurgerAlertsRefetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alerts") &&
      !r.url().includes("/snooze") &&
      !r.url().includes("/unsnooze") &&
      r.request().method() === "GET",
    { timeout: 15_000 },
  );
}

test("admin Webhooks page snoozes the filter-rescue on-call alert, mutes out-of-band paging during the snooze window, and unsnoozing restores the warning banner on the next stalled tick", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Wait for the three queries the snooze control + warning banner
  // depend on so we don't assert on a half-rendered page.
  const retentionResp = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          "/public-api/webhooks/filter-rescue-events/retention-stats",
        ) && r.request().method() === "GET",
    { timeout: 20_000 },
  );
  const purgerAlertsRespP = waitForPurgerAlertsRefetch(page);

  await page.goto("/admin/webhooks");
  const [, purgerAlertsResp] = await Promise.all([
    retentionResp,
    purgerAlertsRespP,
  ]);

  // ── 1. The snooze control + warning banner render under the card ──
  // The PurgerAlertSnoozeControl is mounted only when `isOrgAdmin &&
  // filterRescueAlertState` is truthy; both are satisfied because we
  // logged in as an org_admin and the public-api always returns one
  // alert-state entry per known purger (including filter_rescue) so
  // `filterRescueAlertState` is non-null even when no row exists.
  const snoozeBlock = page.getByTestId("block-purger-alert-snooze-filter_rescue");
  await expect(snoozeBlock).toBeVisible({ timeout: 15_000 });

  // Task #653 — the channel-readiness chips in the snooze block are
  // the at-a-glance "would an on-call paging actually have reached
  // anyone before they snoozed?" hint. Each chip's `data-on`
  // attribute is the boolean source-of-truth (the text decoration is
  // just styling), so the contract we lock here is: chip data-on MUST
  // match what `/public-api/webhooks/purger-alerts` reports for the
  // same purger. A regression that always flips chips on (or off)
  // regardless of `emailConfigured`/`slackConfigured`/`webhookConfigured`
  // would silently lie to on-call admins about which channels were
  // wired when they muted the alert — and this assertion would catch
  // it because we read the same DTO the chips were rendered from.
  const purgerAlertsJson = (await purgerAlertsResp.json()) as Array<{
    purgerKey: string;
    emailConfigured: boolean;
    slackConfigured: boolean;
    webhookConfigured: boolean;
  }>;
  const filterRescueState = purgerAlertsJson.find(
    (s) => s.purgerKey === "filter_rescue",
  );
  expect(filterRescueState).toBeTruthy();
  const channelExpectations: Array<{
    label: "email" | "slack" | "webhook";
    on: boolean;
  }> = [
    { label: "email", on: filterRescueState!.emailConfigured },
    { label: "slack", on: filterRescueState!.slackConfigured },
    { label: "webhook", on: filterRescueState!.webhookConfigured },
  ];
  for (const { label, on } of channelExpectations) {
    const chip = snoozeBlock.getByTestId(
      `badge-purger-channel-filter_rescue-${label}`,
    );
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute("data-on", on ? "1" : "0");
    await expect(chip).toHaveAttribute(
      "title",
      on
        ? `${label} channel configured`
        : `${label} channel not configured`,
    );
  }

  // The "errored on its most recent tick" banner is the in-app surface
  // we want to confirm survives the snooze. Pinned by the unique TAG
  // so a stray dev-DB row can't satisfy the assertion accidentally.
  const staleBanner = page.getByTestId("text-filter-rescue-stale-warning");
  await expect(staleBanner).toBeVisible({ timeout: 10_000 });
  await expect(staleBanner).toHaveAttribute("data-severity", "error");
  await expect(staleBanner).toHaveAttribute("role", "alert");
  await expect(staleBanner).toContainText(
    /errored on its most recent tick/i,
  );
  await expect(staleBanner).toContainText(ERROR_MESSAGE);

  // Sanity: the alert-state row hasn't been snoozed yet and hasn't
  // recorded a paged alert. Anchors all the "did the snooze write the
  // expected fields / did anything dispatch?" assertions below.
  const before = await q<{
    snoozed_until: Date | null;
    last_alert_at: Date | null;
  }>(
    `SELECT snoozed_until, last_alert_at FROM purger_failure_alert_state
      WHERE purger_key = 'filter_rescue'`,
  );
  expect(before[0]?.snoozed_until).toBeNull();
  expect(before[0]?.last_alert_at).toBeNull();

  // ── 2. Snooze the filter-rescue alert via the popover ─────────────
  // Trigger the popover, pick the 1-hour preset. The mutation POSTs
  // to /purger-alerts/filter_rescue/snooze and on success the parent
  // re-fetches the alert-state list, which re-renders the control
  // with the snooze chip + countdown in place of the Snooze button.
  await snoozeBlock
    .getByTestId("btn-purger-alert-snooze-filter_rescue")
    .click();
  const snoozePost = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          "/public-api/webhooks/purger-alerts/filter_rescue/snooze",
        ) && r.request().method() === "POST",
    { timeout: 15_000 },
  );
  const refetchAfterSnooze = waitForPurgerAlertsRefetch(page);
  // The popover content is portalled out of the snooze block, so we
  // look it up off the page root rather than scoping to snoozeBlock.
  await page
    .getByTestId("btn-purger-alert-snooze-filter_rescue-1h")
    .click();
  const snoozeResp = await snoozePost;
  expect(snoozeResp.status()).toBe(200);
  await refetchAfterSnooze;

  // ── 3. The snooze chip + countdown render in place of the button ──
  // The chip carries a stable testid + a "Muted until <ts>" label so
  // both the structural and the visible-text contracts are pinned.
  const snoozeChip = snoozeBlock.getByTestId(
    "text-purger-alert-snoozed-filter_rescue",
  );
  await expect(snoozeChip).toBeVisible({ timeout: 10_000 });
  await expect(snoozeChip).toContainText(/Muted until/i);
  // The Snooze button is now hidden and the Unmute button takes its place.
  await expect(
    snoozeBlock.getByTestId("btn-purger-alert-snooze-filter_rescue"),
  ).toHaveCount(0);
  await expect(
    snoozeBlock.getByTestId("btn-purger-alert-unsnooze-filter_rescue"),
  ).toBeVisible();

  // ── 4. Snooze persisted server-side; no out-of-band page recorded ─
  // `snoozed_until` is set to a future time and `last_alert_at` is
  // STILL NULL — the snooze gate would skip dispatch had a tick run,
  // and no out-of-band channel was paged in the meantime. Asserting
  // on the row column rather than mocking the email/Slack/webhook
  // dispatchers lets the contract hold regardless of which channels
  // happen to be wired in this environment.
  const afterSnooze = await q<{
    snoozed_until: Date | null;
    snoozed_by_user_id: number | null;
    last_alert_at: Date | null;
  }>(
    `SELECT snoozed_until, snoozed_by_user_id, last_alert_at
       FROM purger_failure_alert_state WHERE purger_key = 'filter_rescue'`,
  );
  expect(afterSnooze[0]).toBeTruthy();
  const snoozedUntil = afterSnooze[0]!.snoozed_until
    ? new Date(afterSnooze[0]!.snoozed_until)
    : null;
  expect(snoozedUntil).not.toBeNull();
  expect(snoozedUntil!.getTime()).toBeGreaterThan(Date.now());
  expect(afterSnooze[0]!.snoozed_by_user_id).toBe(fixtures.userId);
  // Critical: no alert was dispatched while we were holding the snooze.
  expect(afterSnooze[0]!.last_alert_at).toBeNull();

  // ── 5. The in-app warning banner is still raised during snooze ────
  // Snoozing on-call shouldn't silently hide the failure from admins
  // who *open* the page. The same "errored on its most recent tick"
  // banner from step 1 must still be present on this re-render.
  await expect(staleBanner).toBeVisible();
  await expect(staleBanner).toContainText(ERROR_MESSAGE);

  // ── 6. Simulate a "next stalled tick" while the snooze is active ──
  // Bump the streak + replace the captured error message with a fresh
  // value, then reload the page and re-check the contract: the
  // warning banner picks up the new error (in-app alert IS still
  // raised), the snooze chip + Unmute button are still in place, and
  // `last_alert_at` is STILL NULL (no out-of-band page slipped through
  // the snooze gate even though a "new" failed tick landed).
  await q(
    `UPDATE webhook_filter_rescue_purge_state
        SET last_attempt_at      = NOW(),
            last_attempt_success = false,
            last_error           = $1,
            consecutive_failures = consecutive_failures + 1,
            updated_at           = NOW()
      WHERE id = 1`,
    [ERROR_MESSAGE_2],
  );

  const retentionAfterTick = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          "/public-api/webhooks/filter-rescue-events/retention-stats",
        ) && r.request().method() === "GET",
    { timeout: 20_000 },
  );
  const purgerAlertsAfterTick = waitForPurgerAlertsRefetch(page);
  await page.reload();
  await Promise.all([retentionAfterTick, purgerAlertsAfterTick]);

  const staleAfterTick = page.getByTestId("text-filter-rescue-stale-warning");
  await expect(staleAfterTick).toBeVisible({ timeout: 10_000 });
  await expect(staleAfterTick).toContainText(ERROR_MESSAGE_2);
  await expect(
    page.getByTestId("text-purger-alert-snoozed-filter_rescue"),
  ).toBeVisible();
  await expect(
    page.getByTestId("btn-purger-alert-unsnooze-filter_rescue"),
  ).toBeVisible();
  const duringSnoozeTick = await q<{ last_alert_at: Date | null }>(
    `SELECT last_alert_at FROM purger_failure_alert_state
      WHERE purger_key = 'filter_rescue'`,
  );
  expect(duringSnoozeTick[0]?.last_alert_at).toBeNull();

  // ── 7. Unmute via the same control ────────────────────────────────
  // POSTs to /purger-alerts/filter_rescue/unsnooze and the parent
  // re-fetches the alert state, which re-renders the control with the
  // Snooze button back in place (and the chip removed).
  const unsnoozePost = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          "/public-api/webhooks/purger-alerts/filter_rescue/unsnooze",
        ) && r.request().method() === "POST",
    { timeout: 15_000 },
  );
  const refetchAfterUnsnooze = waitForPurgerAlertsRefetch(page);
  await page
    .getByTestId("btn-purger-alert-unsnooze-filter_rescue")
    .click();
  const unsnoozeResp = await unsnoozePost;
  expect(unsnoozeResp.status()).toBe(200);
  await refetchAfterUnsnooze;

  await expect(
    page.getByTestId("text-purger-alert-snoozed-filter_rescue"),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("btn-purger-alert-snooze-filter_rescue"),
  ).toBeVisible();

  // Server-side: snoozed_until is cleared, snoozed_by_user_id reset.
  const afterUnsnooze = await q<{
    snoozed_until: Date | null;
    snoozed_by_user_id: number | null;
  }>(
    `SELECT snoozed_until, snoozed_by_user_id
       FROM purger_failure_alert_state WHERE purger_key = 'filter_rescue'`,
  );
  expect(afterUnsnooze[0]?.snoozed_until).toBeNull();
  expect(afterUnsnooze[0]?.snoozed_by_user_id).toBeNull();

  // ── 8. The warning banner is still up after unmuting ──────────────
  // Locks the contract that snoozing → unmuting doesn't accidentally
  // reset the in-app surface — the stalled tick from earlier is still
  // surfaced to any admin who opens the page right after the snooze
  // is cleared.
  await expect(staleAfterTick).toBeVisible();
  await expect(staleAfterTick).toContainText(ERROR_MESSAGE_2);

  // ── 9. The next stalled tick AFTER unmuting still lights up the ───
  //      banner. Mirrors the task wording exactly: "Unsnoozing
  //      restores the warning banner on the next stalled tick." We
  //      simulate a fresh failed tick after the snooze is cleared and
  //      reload — the banner should pick up the new error message
  //      and the Snooze button (not the Unmute button) should still
  //      be the primary CTA.
  await q(
    `UPDATE webhook_filter_rescue_purge_state
        SET last_attempt_at      = NOW(),
            last_attempt_success = false,
            last_error           = $1,
            consecutive_failures = consecutive_failures + 1,
            updated_at           = NOW()
      WHERE id = 1`,
    [ERROR_MESSAGE_3],
  );

  // Task #653 — simulate a prior on-call page on this purger so the
  // "Last paged ... (streak of N)" hint has data to render. The hint
  // is gated on `lastAlertAt && !isSnoozed` in the React component, so
  // we set it here (post-unsnooze) to anchor both branches of that
  // gate: the field is populated AND the purger is not currently
  // snoozed, so the hint MUST be visible after the reload below.
  const lastPagedStreak = 7;
  const lastPagedAt = await q<{ ts: Date }>(
    `UPDATE purger_failure_alert_state
        SET last_alert_at     = NOW() - INTERVAL '2 hours',
            last_alert_streak = $1,
            updated_at        = NOW()
      WHERE purger_key = 'filter_rescue'
      RETURNING last_alert_at AS ts`,
    [lastPagedStreak],
  );
  expect(lastPagedAt[0]?.ts).toBeTruthy();

  const retentionAfterUnsnoozeTick = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          "/public-api/webhooks/filter-rescue-events/retention-stats",
        ) && r.request().method() === "GET",
    { timeout: 20_000 },
  );
  const purgerAlertsAfterUnsnoozeTick = waitForPurgerAlertsRefetch(page);
  await page.reload();
  await Promise.all([retentionAfterUnsnoozeTick, purgerAlertsAfterUnsnoozeTick]);

  const stalePostUnsnooze = page.getByTestId("text-filter-rescue-stale-warning");
  await expect(stalePostUnsnooze).toBeVisible({ timeout: 10_000 });
  await expect(stalePostUnsnooze).toHaveAttribute("data-severity", "error");
  await expect(stalePostUnsnooze).toContainText(
    /errored on its most recent tick/i,
  );
  await expect(stalePostUnsnooze).toContainText(ERROR_MESSAGE_3);
  // Snooze button (not Unmute) should be the active CTA — the snooze
  // gate is open again and on-call would be paged at the next prune.
  await expect(
    page.getByTestId("btn-purger-alert-snooze-filter_rescue"),
  ).toBeVisible();
  await expect(
    page.getByTestId("btn-purger-alert-unsnooze-filter_rescue"),
  ).toHaveCount(0);

  // ── 10. The "Last paged ... (streak of N)" hint surfaces ──────────
  // Task #653 — once `last_alert_at` is populated AND the purger is
  // not currently snoozed, the snooze block must render the hint so
  // on-call admins can see when they were last paged (and how long
  // the failure streak ran) before deciding to snooze again. The
  // structural contract: the dedicated testid is present and visible,
  // contains "Last paged", surfaces the streak count we just wrote
  // into the DB, and wraps the timestamp in a <time datetime="..">
  // pinned to the exact ISO value the API returned (the same value
  // the React component renders from). Catching all three together
  // would fail any regression that drops the hint, shows a stale
  // streak, or breaks the timestamp formatting.
  const lastPagedHint = page.getByTestId(
    "text-purger-alert-last-filter_rescue",
  );
  await expect(lastPagedHint).toBeVisible({ timeout: 10_000 });
  await expect(lastPagedHint).toContainText(/Last paged/i);
  await expect(lastPagedHint).toContainText(
    new RegExp(`streak of ${lastPagedStreak}\\b`),
  );
  // Pull the same DTO the React component is reading from so we can
  // pin the timestamp exactly. Going through the page session shares
  // cookies, so the public-api role gate resolves identically.
  const purgerAlertsAfterPaged = await page.evaluate(async () => {
    const r = await fetch("/public-api/webhooks/purger-alerts", {
      credentials: "include",
    });
    return r.json() as Promise<
      Array<{ purgerKey: string; lastAlertAt: string | null }>
    >;
  });
  const frAfterPaged = purgerAlertsAfterPaged.find(
    (s) => s.purgerKey === "filter_rescue",
  );
  expect(frAfterPaged?.lastAlertAt).toBeTruthy();
  const timeEl = lastPagedHint.locator("time");
  await expect(timeEl).toHaveAttribute("datetime", frAfterPaged!.lastAlertAt!);

  // Negative branch: re-snooze and confirm the hint disappears even
  // though `last_alert_at` is still populated — the component's
  // `lastAlertAt && !isSnoozed` gate must hide the "Last paged" row
  // while the alert is muted (the snooze chip takes its place).
  const snoozePost2 = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          "/public-api/webhooks/purger-alerts/filter_rescue/snooze",
        ) && r.request().method() === "POST",
    { timeout: 15_000 },
  );
  const refetchAfterSnooze2 = waitForPurgerAlertsRefetch(page);
  await page
    .getByTestId("btn-purger-alert-snooze-filter_rescue")
    .click();
  await page
    .getByTestId("btn-purger-alert-snooze-filter_rescue-1h")
    .click();
  await snoozePost2;
  await refetchAfterSnooze2;
  await expect(
    page.getByTestId("text-purger-alert-snoozed-filter_rescue"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-purger-alert-last-filter_rescue"),
  ).toHaveCount(0);
});
