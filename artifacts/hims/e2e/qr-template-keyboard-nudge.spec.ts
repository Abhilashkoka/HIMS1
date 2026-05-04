import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `qrkb${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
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

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.afterAll(async () => {
  if (fixtures.userId) {
    await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.userId]).catch(() => undefined);
    await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.userId]).catch(() => undefined);
    await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]).catch(() => undefined);
  }
  if (fixtures.branchId)
    await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]).catch(() => undefined);
  if (fixtures.orgId)
    await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
});

test("keyboard nudge: ArrowRight, Shift+ArrowDown, and Escape on QR canvas element", async ({
  page,
}) => {
  await page.route("**/api/inventory/qr-templates*", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "[]",
      });
    }
    return route.continue();
  });

  await login(page, { username: USERNAME, password: PASSWORD });

  await page.goto("/inventory");

  const qrTab = page.getByRole("button", { name: /QR Templates/i });
  await qrTab.scrollIntoViewIfNeeded();
  await qrTab.click();

  await page
    .getByRole("button", { name: /New Template/i })
    .first()
    .click();

  const palette = page.locator("text=Add Elements").locator("..");
  await palette.getByRole("button", { name: /^QR Code$/i }).click();

  const canvasElement = page
    .locator('[data-testid^="qr-canvas-element-"]')
    .first();
  await expect(canvasElement).toBeVisible();

  const liveRegion = page.getByTestId(
    "sr-qr-template-designer-announcement",
  );

  const MAX_TABS = 60;
  let focused = false;
  for (let i = 0; i < MAX_TABS; i++) {
    await page.keyboard.press("Tab");
    const activeTestId = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-testid"),
    );
    if (activeTestId?.startsWith("qr-canvas-element-")) {
      focused = true;
      break;
    }
  }
  expect(focused).toBe(true);

  await expect(canvasElement).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("ArrowRight");
  await expect(liveRegion).toHaveText(/QR Code at X 28\.0mm, Y 16\.0mm/);

  await page.keyboard.press("Shift+ArrowDown");
  await expect(liveRegion).toHaveText(/QR Code at X 28\.0mm, Y 21\.0mm/);

  await page.keyboard.press("Escape");
  await expect(liveRegion).toHaveText("");
  await expect(canvasElement).toHaveAttribute("aria-pressed", "false");
});
