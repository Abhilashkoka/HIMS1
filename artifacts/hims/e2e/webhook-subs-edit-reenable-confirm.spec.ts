import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { expectToast } from "./_helpers/toast";
import { login } from "./_helpers/auth";

const TAG = `whrc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminId?: number;
  subscriptionId?: number;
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

  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);

  const [{ id: adminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.adminId = adminId;

  // Seed a *disabled* subscription so the re-enable path is exercised.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions
       (org_id, branch_id, url, secret, event_types, active)
     VALUES ($1, $2, $3, $4, $5, false) RETURNING id`,
    [
      orgId,
      branchId,
      `https://example.com/${TAG}/seed`,
      `whsec_${TAG}_seed`,
      ["patient.created"],
    ],
  );
  fixtures.subscriptionId = Number(subscriptionId);
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(`DELETE FROM webhook_subscription_audit WHERE org_id = $1`, [fixtures.orgId])
        .catch(() => undefined);
      await q(`DELETE FROM webhook_subscriptions WHERE org_id = $1`, [fixtures.orgId])
        .catch(() => undefined);
    }
    if (fixtures.adminId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.adminId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.adminId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.adminId]).catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
});

async function openSubscriptionsPage(page: Page) {
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("input-webhook-url")).toBeVisible({ timeout: 15_000 });
}

// Ensure the edit dialog's Active checkbox is in the desired state.
async function setActiveCheckbox(page: Page, checked: boolean) {
  const state = await page
    .getByTestId("checkbox-edit-webhook-active")
    .getAttribute("data-state");
  const isChecked = state === "checked";
  if (isChecked !== checked) {
    await page.getByTestId("checkbox-edit-webhook-active").click();
  }
}

test("checking Active on a disabled subscription and saving shows a re-enable confirmation", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await openSubscriptionsPage(page);

  const subId = fixtures.subscriptionId!;
  const row = page.getByTestId(`row-webhook-${subId}`);
  await expect(row).toBeVisible({ timeout: 15_000 });

  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  await setActiveCheckbox(page, true);

  await page.getByTestId("button-save-edit-webhook").click();

  await expect(page.getByTestId("dialog-confirm-reenable-subscription")).toBeVisible({
    timeout: 5_000,
  });
  await expect(page.getByTestId("dialog-confirm-reenable-subscription")).toContainText(
    /start receiving events again/i,
  );
});

test("cancelling the re-enable confirmation keeps the edit dialog open without saving", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await openSubscriptionsPage(page);

  const subId = fixtures.subscriptionId!;
  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  await setActiveCheckbox(page, true);
  await page.getByTestId("button-save-edit-webhook").click();
  await expect(page.getByTestId("dialog-confirm-reenable-subscription")).toBeVisible({
    timeout: 5_000,
  });

  await page.getByTestId("button-cancel-reenable-subscription").click();
  await expect(page.getByTestId("dialog-confirm-reenable-subscription")).toBeHidden({
    timeout: 5_000,
  });

  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible();
});

test("confirming the re-enable dialog saves and re-enables the subscription", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await openSubscriptionsPage(page);

  const subId = fixtures.subscriptionId!;
  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  await setActiveCheckbox(page, true);

  const patchResp = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/public-api/webhooks/${subId}`)
      && r.request().method() === "PATCH"
      && r.status() < 400,
    { timeout: 15_000 },
  );
  await page.getByTestId("button-save-edit-webhook").click();
  await expect(page.getByTestId("dialog-confirm-reenable-subscription")).toBeVisible({
    timeout: 5_000,
  });
  await page.getByTestId("button-confirm-reenable-subscription").click();
  await patchResp;

  await expect(page.getByTestId("dialog-edit-subscription")).toBeHidden({ timeout: 5_000 });
  await expectToast(page, /Subscription updated/i);

  const [{ active }] = await q<{ active: boolean }>(
    `SELECT active FROM webhook_subscriptions WHERE id = $1`,
    [subId],
  );
  expect(active).toBe(true);
});

test("'don't ask again' skips the re-enable confirmation on subsequent re-enables", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await openSubscriptionsPage(page);

  const subId = fixtures.subscriptionId!;

  // Make sure the subscription is disabled so the next re-enable triggers
  // the confirmation. The previous test leaves it active; flip it off
  // here directly so this test is self-contained regardless of order.
  await q(`UPDATE webhook_subscriptions SET active = false WHERE id = $1`, [subId]);
  await page.reload();
  await expect(page.getByTestId("input-webhook-url")).toBeVisible({ timeout: 15_000 });

  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  await setActiveCheckbox(page, true);

  let patchResp = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/public-api/webhooks/${subId}`)
      && r.request().method() === "PATCH"
      && r.status() < 400,
    { timeout: 15_000 },
  );
  await page.getByTestId("button-save-edit-webhook").click();
  await expect(page.getByTestId("dialog-confirm-reenable-subscription")).toBeVisible({
    timeout: 5_000,
  });

  await page.getByTestId("checkbox-skip-reenable-confirm").click();
  await page.getByTestId("button-confirm-reenable-subscription").click();
  await patchResp;

  await expect(page.getByTestId("dialog-edit-subscription")).toBeHidden({ timeout: 5_000 });
  await expectToast(page, /Subscription updated/i);

  // Disable again via the API-backed flow, then re-enable: the confirm
  // dialog should NOT appear this time because of the session opt-out.
  await q(`UPDATE webhook_subscriptions SET active = false WHERE id = $1`, [subId]);
  await page.reload();
  await expect(page.getByTestId("input-webhook-url")).toBeVisible({ timeout: 15_000 });

  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  await setActiveCheckbox(page, true);

  patchResp = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/public-api/webhooks/${subId}`)
      && r.request().method() === "PATCH"
      && r.status() < 400,
    { timeout: 15_000 },
  );
  await page.getByTestId("button-save-edit-webhook").click();

  await expect(page.getByTestId("dialog-confirm-reenable-subscription")).toBeHidden({
    timeout: 3_000,
  });
  await patchResp;
  await expectToast(page, /Subscription updated/i);
});
