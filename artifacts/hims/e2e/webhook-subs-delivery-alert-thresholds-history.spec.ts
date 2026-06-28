import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1415 — browser-level coverage for the threshold-change history
// lists that hang under both the org-level delivery-alert thresholds
// card and the per-subscription override popover (Task #1324).
//
// The integration suite
// (`delivery-alert-thresholds-routes.integration.test.ts`) proves the
// audit endpoints persist + page rows and enforce the cross-tenant 404.
// What it cannot catch is a UI regression that silently re-introduces
// the original "saves overwrite silently" problem: a refactor that
// drops the `<ThresholdAuditHistory>` render, never wires the eager org
// fetch, or breaks the per-row LAZY fetch on expand would slip through
// every existing suite. This spec drives both lists through the real
// React UI.
//
// Two end-to-end behaviours:
//
//   1. Org-level — sign in as org_admin, edit the org thresholds TWICE
//      (so two distinct audit rows land), expand the collapsed history
//      under `delivery-alert-thresholds-org-history` and assert both
//      old → new diffs render with the acting admin's id.
//
//   2. Per-subscription — open a subscription row's override popover,
//      save an override (one audit row), then assert the popover's
//      `delivery-alert-thresholds-sub-<id>-history` does NOT fetch on
//      mount and only fires its audits GET + renders the row after the
//      admin expands it (lazy load, so 50 subscriptions don't fire 50
//      requests).

const TAG = `wsdath${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used across every
// neighbouring webhook admin spec for parity.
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
  // The api-server lazily bootstraps these tables on first request;
  // create them defensively so seeding before the server has been hit
  // succeeds on a brand-new dev DB.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `).catch(() => undefined);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_delivery_alert_threshold_audits (
      id BIGSERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL,
      subscription_id BIGINT,
      scope TEXT NOT NULL,
      changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      changed_by_user_id INTEGER,
      prev_consec_failures INTEGER,
      prev_failure_hours INTEGER,
      prev_cooldown_hours INTEGER,
      next_consec_failures INTEGER,
      next_failure_hours INTEGER,
      next_cooldown_hours INTEGER
    );
  `).catch(() => undefined);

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
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_delivery_alert_threshold_audits WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_delivery_alert_thresholds WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_org_delivery_alert_thresholds WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    if (fixtures.subscriptionId) {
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
    // pool.end() intentionally omitted — pool is a process-singleton
    // from @workspace/db shared across every spec in the same worker.
  }
});

function waitForOrgThresholds(page: Page, method: "GET" | "PUT") {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/delivery-alert-thresholds") &&
      !r.url().includes("/audits") &&
      r.request().method() === method,
    { timeout: 20_000 },
  );
}

function waitForOrgAudits(page: Page) {
  return page.waitForResponse(
    (r) =>
      r
        .url()
        .includes("/public-api/webhooks/delivery-alert-thresholds/audits") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
}

test("org-level threshold change history shows both old → new diffs with the acting admin", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  const initialGet = waitForOrgThresholds(page, "GET");
  await page.goto("/admin/webhooks");
  await initialGet;

  const card = page.getByTestId("delivery-alert-thresholds-card");
  await expect(card).toBeVisible({ timeout: 15_000 });

  const consec = page.getByTestId("input-delivery-alert-threshold-consec");
  const hours = page.getByTestId("input-delivery-alert-threshold-hours");
  const cooldown = page.getByTestId("input-delivery-alert-threshold-cooldown");
  const save = page.getByTestId("button-save-delivery-alert-thresholds");

  // ── Edit #1: inherit → 7 / 12 / 6 ─────────────────────────────────
  await consec.fill("7");
  await hours.fill("12");
  await cooldown.fill("6");
  {
    const put = waitForOrgThresholds(page, "PUT");
    const refetch = waitForOrgThresholds(page, "GET");
    await expect(save).toBeEnabled();
    await save.click();
    expect((await put).status()).toBe(200);
    await refetch;
  }
  await expect(consec).toHaveValue("7");

  // ── Edit #2: 7 → 9 (consec only) ──────────────────────────────────
  await consec.fill("9");
  {
    const put = waitForOrgThresholds(page, "PUT");
    const refetch = waitForOrgThresholds(page, "GET");
    // The audits query is invalidated on save success; wait on its
    // refetch so the expanded list below reflects both rows.
    const audits = waitForOrgAudits(page);
    await expect(save).toBeEnabled();
    await save.click();
    expect((await put).status()).toBe(200);
    await refetch;
    await audits;
  }
  await expect(consec).toHaveValue("9");

  // ── Expand the collapsed history and assert both diffs render ──────
  const toggle = page.getByTestId(
    "delivery-alert-thresholds-org-history-toggle",
  );
  await expect(toggle).toBeVisible();
  await toggle.click();

  const list = page.getByTestId("delivery-alert-thresholds-org-history-list");
  await expect(list).toBeVisible({ timeout: 10_000 });

  const rows = list.getByTestId(/delivery-alert-thresholds-org-history-row-/);
  await expect(rows).toHaveCount(2);

  // Rows are newest-first. The top row is edit #2 (failures 7 → 9), the
  // bottom row is edit #1 (everything inherit → its first value).
  const newest = rows.first();
  await expect(newest).toContainText(`user #${fixtures.userId}`);
  await expect(newest).toContainText("failures: 7 → 9");

  const oldest = rows.last();
  await expect(oldest).toContainText(`user #${fixtures.userId}`);
  await expect(oldest).toContainText("failures: inherit → 7");
  await expect(oldest).toContainText("window(h): inherit → 12");
  await expect(oldest).toContainText("cooldown(h): inherit → 6");
});

test("per-subscription override history lazily fetches and renders only after the admin expands it", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  const subId = fixtures.subscriptionId!;

  // Count audits GETs for THIS subscription so we can prove the fetch
  // is lazy: nothing before the admin expands the history.
  let subAuditsRequests = 0;
  page.on("request", (req) => {
    if (
      req.method() === "GET" &&
      req
        .url()
        .includes(
          `/public-api/webhooks/${subId}/delivery-alert/thresholds/audits`,
        )
    ) {
      subAuditsRequests += 1;
    }
  });

  const initialAlerts = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/delivery-alerts") &&
      !r.url().includes("/snooze") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  await initialAlerts;

  const row = page.getByTestId(`row-webhook-${subId}`);
  await expect(row).toBeVisible({ timeout: 15_000 });

  // Open the override popover.
  await page.getByTestId(`btn-delivery-alert-snooze-${subId}`).click();
  const overridesBlock = page.getByTestId(
    `block-delivery-alert-overrides-${subId}`,
  );
  await expect(overridesBlock).toBeVisible({ timeout: 10_000 });

  // The history fetch must NOT have fired yet — it is gated on expand.
  expect(subAuditsRequests).toBe(0);

  // ── Save an override so there's exactly one audit row to read ──────
  await page
    .getByTestId(`input-delivery-alert-override-consec-${subId}`)
    .fill("33");
  {
    const put = page.waitForResponse(
      (r) =>
        r
          .url()
          .includes(`/public-api/webhooks/${subId}/delivery-alert/thresholds`) &&
        r.request().method() === "PUT",
      { timeout: 15_000 },
    );
    await page.getByTestId(`btn-delivery-alert-override-save-${subId}`).click();
    expect((await put).status()).toBe(200);
  }

  // Still lazy: saving an override does not itself fetch the history.
  expect(subAuditsRequests).toBe(0);

  // ── Expand the per-row history → lazy fetch fires and renders ──────
  const audits = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes(
          `/public-api/webhooks/${subId}/delivery-alert/thresholds/audits`,
        ) && r.request().method() === "GET",
    { timeout: 15_000 },
  );
  await page
    .getByTestId(`delivery-alert-thresholds-sub-${subId}-history-toggle`)
    .click();
  expect((await audits).status()).toBe(200);
  expect(subAuditsRequests).toBeGreaterThan(0);

  const list = page.getByTestId(
    `delivery-alert-thresholds-sub-${subId}-history-list`,
  );
  await expect(list).toBeVisible({ timeout: 10_000 });
  const subRows = list.getByTestId(
    new RegExp(`delivery-alert-thresholds-sub-${subId}-history-row-`),
  );
  await expect(subRows).toHaveCount(1);
  await expect(subRows.first()).toContainText(`user #${fixtures.userId}`);
  await expect(subRows.first()).toContainText("failures: inherit → 33");
});
