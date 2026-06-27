import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1406 — browser-level coverage for the "Acknowledge incident"
// admin control on the WebhookSubscriptions purger panel
// (`PurgerAlertSnoozeControl`, Task #1300).
//
// The unit/integration coverage (Task #1342) pins down the service +
// escalator + recovery, but the UI visibility + confirm-dialog gating
// had no browser-level test, so a future refactor could quietly let
// the button render for the wrong audience or fire without
// confirmation. This spec locks three contracts:
//
//   1. As an org_admin, when a purger has a currently-open incident
//      (`open_incident_at IS NOT NULL`, not yet acknowledged, not
//      snoozed) the "Acknowledge incident" button renders. Clicking it
//      opens a window.confirm dialog; dismissing fires NO POST (the
//      click is gated behind confirmation); accepting fires exactly one
//      POST to `/public-api/webhooks/purger-alerts/:key/acknowledge`
//      and the row flips to the "Acknowledged <ts>" chip.
//
//   2. For a purger with NO open incident, the button does not render
//      (the backend 409s an ack with no open incident, so the UI never
//      shows the affordance in that state).
//
//   3. For a NON-admin role (branch_admin) the entire snooze control —
//      and therefore the acknowledge button — does not render, matching
//      the org-admin gate on the `/purger-alerts` query + endpoint.
//
// Implementation notes:
//   - `purger_failure_alert_state` is keyed per-purger. We snapshot the
//     two rows we touch (`delivery_body` = the open-incident purger,
//     `filter_rescue` = the no-incident purger), overwrite them with a
//     deterministic baseline, and restore the originals in afterAll so
//     leftover state doesn't poison neighbouring suites.
//   - We run the schema bootstrap (CREATE/ALTER) ourselves so seeding is
//     safe even on a brand-new DB where the api-server hasn't lazily
//     bootstrapped the state table yet.

const TAG = `paack${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
const TEAMMATE_USERNAME = `${TAG}-mate`;

// The purger whose row we seed with an open incident — its acknowledge
// button must render for the admin.
const OPEN_KEY = "delivery_body";
// A second purger we force to "no open incident" — its acknowledge
// button must NOT render even though its snooze block does.
const CLEAR_KEY = "filter_rescue";

type AlertStateSnapshot = {
  purger_key: string;
  last_alert_at: string | Date | null;
  last_alert_streak: number | string | null;
  snoozed_until: string | Date | null;
  snoozed_by_user_id: number | string | null;
  snoozed_at: string | Date | null;
  open_incident_at: string | Date | null;
  acknowledged_at: string | Date | null;
  acknowledged_by_user_id: number | string | null;
};

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminUserId?: number;
  teammateUserId?: number;
  openSnapshot?: AlertStateSnapshot;
  openExisted?: boolean;
  clearSnapshot?: AlertStateSnapshot;
  clearExisted?: boolean;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

async function snapshotAlertState(
  key: string,
): Promise<AlertStateSnapshot | undefined> {
  const rows = await q<AlertStateSnapshot>(
    `SELECT purger_key, last_alert_at, last_alert_streak,
            snoozed_until, snoozed_by_user_id, snoozed_at,
            open_incident_at, acknowledged_at, acknowledged_by_user_id
       FROM purger_failure_alert_state WHERE purger_key = $1`,
    [key],
  );
  return rows[0];
}

async function restoreAlertState(
  key: string,
  existed: boolean | undefined,
  snap: AlertStateSnapshot | undefined,
): Promise<void> {
  if (existed && snap) {
    await q(
      `INSERT INTO purger_failure_alert_state
         (purger_key, last_alert_at, last_alert_streak,
          snoozed_until, snoozed_by_user_id, snoozed_at,
          open_incident_at, acknowledged_at, acknowledged_by_user_id, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (purger_key) DO UPDATE SET
         last_alert_at           = EXCLUDED.last_alert_at,
         last_alert_streak       = EXCLUDED.last_alert_streak,
         snoozed_until           = EXCLUDED.snoozed_until,
         snoozed_by_user_id      = EXCLUDED.snoozed_by_user_id,
         snoozed_at              = EXCLUDED.snoozed_at,
         open_incident_at        = EXCLUDED.open_incident_at,
         acknowledged_at         = EXCLUDED.acknowledged_at,
         acknowledged_by_user_id = EXCLUDED.acknowledged_by_user_id,
         updated_at              = NOW()`,
      [
        snap.purger_key,
        snap.last_alert_at,
        Number(snap.last_alert_streak ?? 0),
        snap.snoozed_until,
        snap.snoozed_by_user_id == null ? null : Number(snap.snoozed_by_user_id),
        snap.snoozed_at,
        snap.open_incident_at,
        snap.acknowledged_at,
        snap.acknowledged_by_user_id == null
          ? null
          : Number(snap.acknowledged_by_user_id),
      ],
    ).catch(() => undefined);
  } else {
    await q(`DELETE FROM purger_failure_alert_state WHERE purger_key = $1`, [
      key,
    ]).catch(() => undefined);
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Bootstrap the state table + the open-incident / acknowledgement
  // columns so the seed below is safe even on a brand-new DB where the
  // api-server hasn't lazily bootstrapped them on a first webhooks
  // request yet.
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
  await q(`ALTER TABLE purger_failure_alert_state
            ADD COLUMN IF NOT EXISTS open_incident_at TIMESTAMPTZ;`);
  await q(`ALTER TABLE purger_failure_alert_state
            ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;`);
  await q(`ALTER TABLE purger_failure_alert_state
            ADD COLUMN IF NOT EXISTS acknowledged_by_user_id INTEGER;`);

  // Snapshot the two per-purger rows we overwrite.
  fixtures.openSnapshot = await snapshotAlertState(OPEN_KEY);
  fixtures.openExisted = !!fixtures.openSnapshot;
  fixtures.clearSnapshot = await snapshotAlertState(CLEAR_KEY);
  fixtures.clearExisted = !!fixtures.clearSnapshot;

  // Seed the OPEN_KEY purger with a currently-open, un-acknowledged,
  // un-snoozed incident — exactly the state the acknowledge button is
  // meant to render in.
  await q(
    `INSERT INTO purger_failure_alert_state
       (purger_key, last_alert_at, last_alert_streak,
        snoozed_until, snoozed_by_user_id, snoozed_at,
        open_incident_at, acknowledged_at, acknowledged_by_user_id, updated_at)
     VALUES ($1, NOW() - INTERVAL '2 hours', 4,
             NULL, NULL, NULL,
             NOW() - INTERVAL '2 hours', NULL, NULL, NOW())
     ON CONFLICT (purger_key) DO UPDATE SET
       last_alert_at           = NOW() - INTERVAL '2 hours',
       last_alert_streak       = 4,
       snoozed_until           = NULL,
       snoozed_by_user_id      = NULL,
       snoozed_at              = NULL,
       open_incident_at        = NOW() - INTERVAL '2 hours',
       acknowledged_at         = NULL,
       acknowledged_by_user_id = NULL,
       updated_at              = NOW()`,
    [OPEN_KEY],
  );

  // Force the CLEAR_KEY purger to "no open incident" so its acknowledge
  // button must stay hidden even though its snooze block renders.
  await q(
    `INSERT INTO purger_failure_alert_state
       (purger_key, last_alert_at, last_alert_streak,
        snoozed_until, snoozed_by_user_id, snoozed_at,
        open_incident_at, acknowledged_at, acknowledged_by_user_id, updated_at)
     VALUES ($1, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NOW())
     ON CONFLICT (purger_key) DO UPDATE SET
       last_alert_at           = NULL,
       last_alert_streak       = 0,
       snoozed_until           = NULL,
       snoozed_by_user_id      = NULL,
       snoozed_at              = NULL,
       open_incident_at        = NULL,
       acknowledged_at         = NULL,
       acknowledged_by_user_id = NULL,
       updated_at              = NOW()`,
    [CLEAR_KEY],
  );

  // Fresh org + branch so the seeded users are isolated.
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

  // org_admin → isOrgAdmin true → snooze control + acknowledge button
  // render and the /purger-alerts endpoint accepts the ack POST.
  const [{ id: adminUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.adminUserId = adminUserId;

  // branch_admin → isOrgAdmin false → no snooze control mounted at all,
  // so the acknowledge button must not render for this teammate.
  const [{ id: teammateUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, TEAMMATE_USERNAME, PASSWORD_HASH, `${TAG} Teammate`, branchId],
  );
  fixtures.teammateUserId = teammateUserId;
});

test.afterAll(async () => {
  try {
    await restoreAlertState(OPEN_KEY, fixtures.openExisted, fixtures.openSnapshot);
    await restoreAlertState(
      CLEAR_KEY,
      fixtures.clearExisted,
      fixtures.clearSnapshot,
    );

    for (const userId of [fixtures.adminUserId, fixtures.teammateUserId]) {
      if (!userId) continue;
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(
        () => undefined,
      );
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(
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
    // @workspace/db shared across every spec in the same Playwright
    // worker. Closing it here would break specs that run after this one.
  }
});

// Wait for the purger-alerts list GET (the parent invalidates this query
// after the acknowledge mutation; the page also polls it). Excludes the
// snooze/unsnooze/acknowledge sub-route POSTs.
function waitForPurgerAlertsRefetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/purger-alerts") &&
      !r.url().includes("/snooze") &&
      !r.url().includes("/unsnooze") &&
      !r.url().includes("/acknowledge") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

// The webhooks admin page (+ the admin-shell NotificationBell) open
// several long-lived SSE `/stream` sockets. Over HTTP/1.1 (the dev/test
// stack) those saturate the browser's ~6-connection-per-origin pool, so a
// post-load one-shot POST (the acknowledge mutation) is *sent* but can
// never get a socket to receive its response on — `waitForResponse` then
// times out even though the request fired. None of these scenarios need
// realtime push, so abort every `/stream` before navigating to free the
// pool. (Production multiplexes over HTTP/2, so this only bites in tests.)
async function blockSseStreams(page: Page): Promise<void> {
  await page.route(
    (u) => u.pathname.endsWith("/stream"),
    (route) => route.abort(),
  );
}

// Count acknowledge POSTs for the open-incident purger on a page.
function attachAckPostCounter(page: Page): { get: () => number } {
  let n = 0;
  page.on("request", (req) => {
    if (
      req.method() === "POST" &&
      req
        .url()
        .includes(`/public-api/webhooks/purger-alerts/${OPEN_KEY}/acknowledge`)
    ) {
      n += 1;
    }
  });
  return { get: () => n };
}

// Each org_admin scenario gets its own fresh page + single-shot
// `page.once("dialog")` handler. A shared mutable confirmAction flag plus
// two clicks on one page proved flaky (the second click's confirm
// occasionally never reached the mutation), so the dismiss and accept
// paths are split into independent serial tests that each click once.
//
// Serial ordering matters: the dismiss test runs first and leaves the
// seeded delivery_body incident open; the accept test runs next and
// consumes it (flipping the row to the Acknowledged chip).

test("org_admin sees the Acknowledge button for an open incident (and not for a clear one); dismissing the confirm fires no POST", async ({
  page,
}) => {
  const ackPosts = attachAckPostCounter(page);
  let dialogMessage = "";
  page.once("dialog", async (dialog) => {
    dialogMessage = dialog.message();
    await dialog.dismiss();
  });

  await blockSseStreams(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  const alertsRespP = waitForPurgerAlertsRefetch(page);
  await page.goto("/admin/webhooks");
  await alertsRespP;

  // ── Visibility: open incident → button shows; clear → button hidden ─
  const openBlock = page.getByTestId(`block-purger-alert-snooze-${OPEN_KEY}`);
  await expect(openBlock).toBeVisible({ timeout: 15_000 });
  const ackButton = openBlock.getByTestId(
    `btn-purger-alert-acknowledge-${OPEN_KEY}`,
  );
  await expect(ackButton).toBeVisible({ timeout: 10_000 });
  await expect(ackButton).toContainText(/Acknowledge incident/i);

  // The no-open-incident purger's snooze block renders, but its
  // acknowledge button must not — the backend 409s an ack with no open
  // incident, so the UI never offers it.
  const clearBlock = page.getByTestId(`block-purger-alert-snooze-${CLEAR_KEY}`);
  await expect(clearBlock).toBeVisible({ timeout: 10_000 });
  await expect(
    clearBlock.getByTestId(`btn-purger-alert-acknowledge-${CLEAR_KEY}`),
  ).toHaveCount(0);

  // ── Confirm gate: dismissing the dialog fires NO POST ─────────────
  await ackButton.click();
  await expect
    .poll(() => dialogMessage, { timeout: 10_000 })
    .toMatch(/Acknowledge this open purger incident/i);
  // Give any (erroneous) request a chance to fire before asserting none did.
  await page.waitForTimeout(500);
  expect(ackPosts.get()).toBe(0);
  // The button is still there — dismissing was a true no-op.
  await expect(ackButton).toBeVisible();

  // The incident is still open server-side — the accept test consumes it.
  const after = await q<{ acknowledged_at: Date | null }>(
    `SELECT acknowledged_at FROM purger_failure_alert_state WHERE purger_key = $1`,
    [OPEN_KEY],
  );
  expect(after[0]?.acknowledged_at).toBeNull();
});

test("org_admin confirming the dialog fires exactly one acknowledge POST and flips the row to the Acknowledged chip", async ({
  page,
}) => {
  const ackPosts = attachAckPostCounter(page);
  let dialogMessage = "";
  page.once("dialog", async (dialog) => {
    dialogMessage = dialog.message();
    await dialog.accept();
  });

  await blockSseStreams(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  const alertsRespP = waitForPurgerAlertsRefetch(page);
  await page.goto("/admin/webhooks");
  await alertsRespP;

  const openBlock = page.getByTestId(`block-purger-alert-snooze-${OPEN_KEY}`);
  await expect(openBlock).toBeVisible({ timeout: 15_000 });
  const ackButton = openBlock.getByTestId(
    `btn-purger-alert-acknowledge-${OPEN_KEY}`,
  );
  await expect(ackButton).toBeVisible({ timeout: 10_000 });

  // ── Accept: exactly one acknowledge POST, then the Acknowledged chip ─
  const ackPostP = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(`/public-api/webhooks/purger-alerts/${OPEN_KEY}/acknowledge`) &&
      r.request().method() === "POST",
    { timeout: 15_000 },
  );
  const refetchP = waitForPurgerAlertsRefetch(page);
  await ackButton.click();
  const ackResp = await ackPostP;
  expect(ackResp.status()).toBe(200);
  await refetchP;

  await expect
    .poll(() => dialogMessage, { timeout: 10_000 })
    .toMatch(/Acknowledge this open purger incident/i);
  expect(ackPosts.get()).toBe(1);

  // The row flips to the "Acknowledged <ts>" chip and the button is gone.
  await expect(
    openBlock.getByTestId(`text-purger-alert-acknowledged-${OPEN_KEY}`),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    openBlock.getByTestId(`btn-purger-alert-acknowledge-${OPEN_KEY}`),
  ).toHaveCount(0);

  // Server-side: the ack was persisted with this admin as the actor.
  const after = await q<{
    acknowledged_at: Date | null;
    acknowledged_by_user_id: number | null;
  }>(
    `SELECT acknowledged_at, acknowledged_by_user_id
       FROM purger_failure_alert_state WHERE purger_key = $1`,
    [OPEN_KEY],
  );
  expect(after[0]?.acknowledged_at).not.toBeNull();
  expect(after[0]?.acknowledged_by_user_id).toBe(fixtures.adminUserId);
});

test("a non-admin teammate never sees the snooze control or the Acknowledge incident button", async ({
  page,
}) => {
  await blockSseStreams(page);
  await login(page, { username: TEAMMATE_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // The page itself renders for the branch_admin (the org-admin-only
  // affordances are gated inside the page, not by a route guard), so we
  // wait for a stable, role-agnostic landmark before asserting absence.
  await expect(
    page.getByRole("heading", { name: /webhook/i }).first(),
  ).toBeVisible({ timeout: 15_000 });

  // isOrgAdmin is false → the entire PurgerAlertSnoozeControl (and thus
  // the acknowledge button) is never mounted, even though the seeded
  // delivery_body incident is still open.
  await expect(
    page.getByTestId(`block-purger-alert-snooze-${OPEN_KEY}`),
  ).toHaveCount(0);
  await expect(
    page.getByTestId(`btn-purger-alert-acknowledge-${OPEN_KEY}`),
  ).toHaveCount(0);
});
