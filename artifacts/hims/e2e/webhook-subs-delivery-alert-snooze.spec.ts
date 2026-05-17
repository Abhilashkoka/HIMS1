import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1290 — end-to-end coverage for the per-subscription delivery-
// failure paging snooze (Task #507). The unit suite in
// `webhook-delivery-failure-alerts.test.ts` proves the evaluator's
// snooze gate skips out-of-band dispatch and that the cooldown +
// threshold maths route correctly. What was missing was a browser-
// level run that drives the row's inline snooze popover and the
// muted/unmuted toggle through the React UI:
//
//   1. Each subscription row in the WebhookSubscriptions table renders
//      a `btn-delivery-alert-snooze-{id}` trigger when the row isn't
//      disabled and the user is org_admin.
//   2. Picking a preset duration in the popover POSTs to
//      `/public-api/webhooks/{id}/delivery-alert/snooze`. On success
//      the parent invalidates the bulk delivery-alerts query, the row
//      re-renders with the muted chip + Unmute button, and the
//      `webhook_subscription_alert_state` row carries the future
//      `snoozed_until` plus the actor's `snoozed_by_user_id`.
//   3. The mute persists across a page reload — the chip + Unmute
//      button render again from the bulk hydrator without the test
//      having to re-snooze.
//   4. Unmuting via the row's Unmute button POSTs to
//      `/public-api/webhooks/{id}/delivery-alert/unsnooze`, the row
//      flips back to the Snooze trigger, and the state row's snooze
//      columns are cleared.

const TAG = `wdas${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in every
// neighbouring webhook spec for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
const SUB_URL = `https://example.invalid/${TAG}/hook`;
const EVENT_TYPE = `patient.${TAG.toLowerCase()}`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  subscriptionId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Ensure the webhook tables and the per-subscription alert state
  // table exist. The api-server bootstraps both lazily, but seeding
  // before the server has been hit means we have to materialize them
  // ourselves so the inserts below succeed on a brand-new dev DB.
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
    CREATE TABLE IF NOT EXISTS webhook_subscription_alert_state (
      subscription_id     BIGINT PRIMARY KEY
        REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
      last_alert_at       TIMESTAMPTZ,
      last_alert_streak   INTEGER NOT NULL DEFAULT 0,
      snoozed_until       TIMESTAMPTZ,
      snoozed_by_user_id  INTEGER,
      snoozed_at          TIMESTAMPTZ,
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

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

  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, SUB_URL, `whsec_${TAG}`, `{${EVENT_TYPE}}`, userId],
  );
  fixtures.subscriptionId = subscriptionId;
});

test.afterAll(async () => {
  try {
    if (fixtures.subscriptionId) {
      // ON DELETE CASCADE on webhook_subscription_alert_state clears
      // any snooze row this test wrote; deliveries (none seeded here)
      // would also cascade.
      await q(`DELETE FROM webhook_subscriptions WHERE id = $1`, [
        fixtures.subscriptionId,
      ]).catch(() => undefined);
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
    // pool.end() intentionally omitted: pool is a process-singleton
    // from @workspace/db and is shared across every spec in the same
    // Playwright worker. Closing it here would break every spec that
    // runs after this one.
  }
});

// Wait for the bulk delivery-alerts hydrator to refetch — the parent
// invalidates this query after every snooze / unsnooze mutation so
// the row re-renders against fresh state.
function waitForDeliveryAlertsRefetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/delivery-alerts") &&
      !r.url().includes("/snooze") &&
      !r.url().includes("/unsnooze") &&
      r.request().method() === "GET",
    { timeout: 15_000 },
  );
}

test("admin can snooze and unmute the per-subscription on-call paging from the WebhookSubscriptions row", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  const subId = fixtures.subscriptionId!;

  // Wait for the bulk delivery-alerts hydrator on initial load so the
  // row's snooze control has had a chance to render with state.
  const initialAlerts = waitForDeliveryAlertsRefetch(page);
  await page.goto("/admin/webhooks");
  await initialAlerts;

  // ── 1. The row + snooze trigger render ────────────────────────────
  const row = page.getByTestId(`row-webhook-${subId}`);
  await expect(row).toBeVisible({ timeout: 15_000 });

  const snoozeBtn = page.getByTestId(`btn-delivery-alert-snooze-${subId}`);
  await expect(snoozeBtn).toBeVisible();
  // Sanity: the muted chip + Unmute button aren't around yet.
  await expect(
    page.getByTestId(`text-delivery-alert-snoozed-${subId}`),
  ).toHaveCount(0);
  await expect(
    page.getByTestId(`btn-delivery-alert-unsnooze-${subId}`),
  ).toHaveCount(0);

  const before = await q<{
    snoozed_until: Date | null;
    snoozed_by_user_id: number | null;
  }>(
    `SELECT snoozed_until, snoozed_by_user_id
       FROM webhook_subscription_alert_state WHERE subscription_id = $1`,
    [subId],
  );
  expect(before.length === 0 || before[0]!.snoozed_until === null).toBe(true);

  // ── 2. Open the popover and pick the 1-hour preset ────────────────
  const snoozePost = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(`/public-api/webhooks/${subId}/delivery-alert/snooze`) &&
      r.request().method() === "POST",
    { timeout: 15_000 },
  );
  const refetchAfterSnooze = waitForDeliveryAlertsRefetch(page);

  await snoozeBtn.click();
  // Popover content is portalled out of the trigger; look it up off
  // the page root rather than scoping under `row`.
  await page
    .getByTestId(`btn-delivery-alert-snooze-${subId}-1h`)
    .click();

  const snoozeResp = await snoozePost;
  expect(snoozeResp.status()).toBe(200);
  await refetchAfterSnooze;

  // ── 3. Row re-renders into the muted state ────────────────────────
  const mutedChip = page.getByTestId(`text-delivery-alert-snoozed-${subId}`);
  await expect(mutedChip).toBeVisible({ timeout: 10_000 });
  await expect(mutedChip).toContainText(/Muted/i);
  await expect(
    page.getByTestId(`btn-delivery-alert-unsnooze-${subId}`),
  ).toBeVisible();
  // Snooze trigger is now hidden — the popover anchor is gone.
  await expect(
    page.getByTestId(`btn-delivery-alert-snooze-${subId}`),
  ).toHaveCount(0);

  // Server-side: snooze fields populated by the actor.
  const afterSnooze = await q<{
    snoozed_until: Date | null;
    snoozed_by_user_id: number | null;
  }>(
    `SELECT snoozed_until, snoozed_by_user_id
       FROM webhook_subscription_alert_state WHERE subscription_id = $1`,
    [subId],
  );
  expect(afterSnooze[0]).toBeTruthy();
  const snoozedUntil = afterSnooze[0]!.snoozed_until
    ? new Date(afterSnooze[0]!.snoozed_until)
    : null;
  expect(snoozedUntil).not.toBeNull();
  expect(snoozedUntil!.getTime()).toBeGreaterThan(Date.now());
  expect(afterSnooze[0]!.snoozed_by_user_id).toBe(fixtures.userId);

  // ── 4. Mute persists across a reload ──────────────────────────────
  const refetchAfterReload = waitForDeliveryAlertsRefetch(page);
  await page.reload();
  await refetchAfterReload;
  await expect(
    page.getByTestId(`text-delivery-alert-snoozed-${subId}`),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByTestId(`btn-delivery-alert-unsnooze-${subId}`),
  ).toBeVisible();

  // ── 5. Unmute via the row's Unmute button ─────────────────────────
  const unsnoozePost = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(`/public-api/webhooks/${subId}/delivery-alert/unsnooze`) &&
      r.request().method() === "POST",
    { timeout: 15_000 },
  );
  const refetchAfterUnsnooze = waitForDeliveryAlertsRefetch(page);
  await page.getByTestId(`btn-delivery-alert-unsnooze-${subId}`).click();
  const unsnoozeResp = await unsnoozePost;
  expect(unsnoozeResp.status()).toBe(200);
  await refetchAfterUnsnooze;

  await expect(
    page.getByTestId(`text-delivery-alert-snoozed-${subId}`),
  ).toHaveCount(0);
  await expect(
    page.getByTestId(`btn-delivery-alert-unsnooze-${subId}`),
  ).toHaveCount(0);
  await expect(
    page.getByTestId(`btn-delivery-alert-snooze-${subId}`),
  ).toBeVisible();

  // Server-side: snooze cleared.
  const afterUnsnooze = await q<{
    snoozed_until: Date | null;
    snoozed_by_user_id: number | null;
  }>(
    `SELECT snoozed_until, snoozed_by_user_id
       FROM webhook_subscription_alert_state WHERE subscription_id = $1`,
    [subId],
  );
  expect(afterUnsnooze[0]?.snoozed_until).toBeNull();
  expect(afterUnsnooze[0]?.snoozed_by_user_id).toBeNull();
});
