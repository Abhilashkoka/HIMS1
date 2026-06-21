import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";

const TAG = `whra${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminAId?: number;
  adminBId?: number;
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

  const [{ id: adminAId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_A_USERNAME, PASSWORD_HASH, ADMIN_A_FULL_NAME, branchId],
  );
  fixtures.adminAId = adminAId;

  const [{ id: adminBId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_B_USERNAME, PASSWORD_HASH, `${TAG} Admin B`, branchId],
  );
  fixtures.adminBId = adminBId;

  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions
       (org_id, branch_id, url, secret, event_types, active)
     VALUES ($1, $2, $3, $4, $5, false) RETURNING id`,
    [
      orgId,
      branchId,
      `https://example.com/${TAG}/disabled`,
      `whsec_${TAG}_disabled`,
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
    for (const userId of [fixtures.adminAId, fixtures.adminBId]) {
      if (!userId) continue;
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(() => undefined);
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
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/subscriptions/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("input-webhook-url")).toBeVisible({ timeout: 15_000 });
  await sseConnected;
}

test("admin can re-enable a disabled subscription; peer admin sees the realtime update", async ({ browser }) => {
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await login(pageA, { username: ADMIN_A_USERNAME, password: PASSWORD });
    await login(pageB, { username: ADMIN_B_USERNAME, password: PASSWORD });
    await openSubscriptionsPage(pageA);
    await openSubscriptionsPage(pageB);

    const subId = fixtures.subscriptionId!;
    const rowA = pageA.getByTestId(`row-webhook-${subId}`);
    const rowB = pageB.getByTestId(`row-webhook-${subId}`);
    await expect(rowA).toBeVisible({ timeout: 15_000 });
    await expect(rowB).toBeVisible({ timeout: 15_000 });

    await expect(rowA).toHaveAttribute("data-active", "false");
    await expect(
      pageA.getByTestId(`badge-webhook-disabled-${subId}`),
    ).toBeVisible();

    await expect(rowB).toHaveAttribute("data-active", "false");
    await expect(
      pageB.getByTestId(`badge-webhook-disabled-${subId}`),
    ).toBeVisible();

    const reactivateBtn = pageA.getByTestId(`button-reactivate-webhook-${subId}`);
    await expect(reactivateBtn).toBeVisible();

    // Task #1048 — Re-enable now DEFERS the PATCH behind an
    // UndoCountdownAction recovery window (UNDO_TOAST_DISMISS_MS ≈ 12s):
    // the request only leaves the browser once the countdown's
    // auto-dismiss fires. Allow well past that window so the wait
    // covers the full deferral plus CI jitter. The in-progress
    // "Re-enabling subscription" toast appears immediately on click;
    // the matching "Subscription re-enabled" success toast (asserted
    // below) only follows once the deferred PATCH commits.
    const patchResp = pageA.waitForResponse(
      (r) =>
        r.url().endsWith(`/public-api/webhooks/${subId}`)
        && r.request().method() === "PATCH"
        && r.status() < 400,
      { timeout: 25_000 },
    );
    await reactivateBtn.click();
    await patchResp;

    await expectToast(pageA, /re-enabled/i);

    await expect(rowA).toHaveAttribute("data-active", "true", { timeout: 10_000 });
    await expect(
      pageA.getByTestId(`badge-webhook-disabled-${subId}`),
    ).toBeHidden({ timeout: 5_000 });

    const updatedToast = await expectToast(pageB, /Subscription updated/i);
    await expect(updatedToast).toContainText(new RegExp(ADMIN_A_FULL_NAME));
    await expect(rowB).toHaveAttribute("data-active", "true", { timeout: 10_000 });
    await expect(
      pageB.getByTestId(`badge-webhook-disabled-${subId}`),
    ).toBeHidden({ timeout: 5_000 });
    await expect(rowB).toHaveAttribute("data-recent-change", "updated", {
      timeout: 5_000,
    });
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
