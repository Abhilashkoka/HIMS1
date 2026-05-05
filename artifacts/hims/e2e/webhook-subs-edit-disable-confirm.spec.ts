import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { expectToast } from "./_helpers/toast";

const TAG = `whdc${Math.random().toString(36).slice(2, 8)}`;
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

  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions
       (org_id, branch_id, url, secret, event_types, active)
     VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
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

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(ADMIN_USERNAME);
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
}

async function openSubscriptionsPage(page: Page) {
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("input-webhook-url")).toBeVisible({ timeout: 15_000 });
}

test("unchecking Active and clicking Save shows a confirmation dialog", async ({ page }) => {
  await login(page);
  await openSubscriptionsPage(page);

  const subId = fixtures.subscriptionId!;
  const row = page.getByTestId(`row-webhook-${subId}`);
  await expect(row).toBeVisible({ timeout: 15_000 });

  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  await page.getByTestId("checkbox-edit-webhook-active").click();

  await page.getByTestId("button-save-edit-webhook").click();

  await expect(page.getByTestId("dialog-confirm-disable-subscription")).toBeVisible({
    timeout: 5_000,
  });
  await expect(page.getByTestId("dialog-confirm-disable-subscription")).toContainText(
    /stop receiving events/i,
  );
});

test("cancelling the confirmation keeps the edit dialog open without saving", async ({ page }) => {
  await login(page);
  await openSubscriptionsPage(page);

  const subId = fixtures.subscriptionId!;
  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  await page.getByTestId("checkbox-edit-webhook-active").click();
  await page.getByTestId("button-save-edit-webhook").click();
  await expect(page.getByTestId("dialog-confirm-disable-subscription")).toBeVisible({
    timeout: 5_000,
  });

  await page.getByTestId("button-cancel-disable-subscription").click();
  await expect(page.getByTestId("dialog-confirm-disable-subscription")).toBeHidden({
    timeout: 5_000,
  });

  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible();
});

test("confirming the disable dialog saves and disables the subscription", async ({ page }) => {
  await login(page);
  await openSubscriptionsPage(page);

  const subId = fixtures.subscriptionId!;
  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  await page.getByTestId("checkbox-edit-webhook-active").click();

  const patchResp = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/public-api/webhooks/${subId}`)
      && r.request().method() === "PATCH"
      && r.status() < 400,
    { timeout: 15_000 },
  );
  await page.getByTestId("button-save-edit-webhook").click();
  await expect(page.getByTestId("dialog-confirm-disable-subscription")).toBeVisible({
    timeout: 5_000,
  });
  await page.getByTestId("button-confirm-disable-subscription").click();
  await patchResp;

  await expect(page.getByTestId("dialog-edit-subscription")).toBeHidden({ timeout: 5_000 });
  await expectToast(page, /Subscription updated/i);
});

test("'don't ask again' skips the confirmation on subsequent disables", async ({ page }) => {
  await login(page);
  await openSubscriptionsPage(page);

  const subId = fixtures.subscriptionId!;

  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  const isActive = await page.getByTestId("checkbox-edit-webhook-active").getAttribute("data-state");
  if (isActive !== "checked") {
    await page.getByTestId("checkbox-edit-webhook-active").click();
  }

  let patchResp = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/public-api/webhooks/${subId}`)
      && r.request().method() === "PATCH"
      && r.status() < 400,
    { timeout: 15_000 },
  );
  await page.getByTestId("button-save-edit-webhook").click();

  if (isActive !== "checked") {
    await patchResp;
    await expect(page.getByTestId("dialog-edit-subscription")).toBeHidden({ timeout: 5_000 });

    await page.getByTestId(`button-edit-webhook-${subId}`).click();
    await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });
  }

  await page.getByTestId("checkbox-edit-webhook-active").click();
  patchResp = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/public-api/webhooks/${subId}`)
      && r.request().method() === "PATCH"
      && r.status() < 400,
    { timeout: 15_000 },
  );
  await page.getByTestId("button-save-edit-webhook").click();
  await expect(page.getByTestId("dialog-confirm-disable-subscription")).toBeVisible({
    timeout: 5_000,
  });

  await page.getByTestId("checkbox-skip-disable-confirm").click();
  await page.getByTestId("button-confirm-disable-subscription").click();
  await patchResp;

  await expect(page.getByTestId("dialog-edit-subscription")).toBeHidden({ timeout: 5_000 });
  await expectToast(page, /Subscription updated/i);

  await page.getByTestId(`button-edit-webhook-${subId}`).click();
  await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });

  const currentState = await page.getByTestId("checkbox-edit-webhook-active").getAttribute("data-state");
  if (currentState === "checked") {
    await page.getByTestId("checkbox-edit-webhook-active").click();
  }

  patchResp = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/public-api/webhooks/${subId}`)
      && r.request().method() === "PATCH"
      && r.status() < 400,
    { timeout: 15_000 },
  );
  await page.getByTestId("button-save-edit-webhook").click();

  await expect(page.getByTestId("dialog-confirm-disable-subscription")).toBeHidden({
    timeout: 3_000,
  });
  await patchResp;
  await expectToast(page, /Subscription updated/i);
});
