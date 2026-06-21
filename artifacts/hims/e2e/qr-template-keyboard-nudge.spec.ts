import { test, expect, type Page } from "@playwright/test";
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

async function stubTemplatesList(page: Page) {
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
}

async function openNewTemplateDesigner(page: Page) {
  await page.goto("/inventory");

  const qrTab = page.getByRole("button", { name: /QR Templates/i });
  await qrTab.scrollIntoViewIfNeeded();
  await qrTab.click();

  await page
    .getByRole("button", { name: /New Template/i })
    .first()
    .click();

  return page.locator("text=Add Elements").locator("..");
}

async function tabToTestId(
  page: Page,
  testId: string,
  maxTabs = 80,
): Promise<boolean> {
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press("Tab");
    const activeTestId = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-testid"),
    );
    if (activeTestId === testId) return true;
  }
  return false;
}

test("keyboard nudge: ArrowRight, Shift+ArrowDown, and Escape on QR canvas element", async ({
  page,
}) => {
  await stubTemplatesList(page);

  await login(page, { username: USERNAME, password: PASSWORD });

  const palette = await openNewTemplateDesigner(page);
  await palette.getByRole("button", { name: /^QR Code$/i }).click();

  const canvasElement = page
    .locator('[data-testid^="qr-canvas-element-"]')
    .first();
  await expect(canvasElement).toBeVisible();

  const liveRegion = page.getByTestId("sr-qr-template-designer-announcement");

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

test("keyboard nudge: Text Field and Divider canvas elements are Tab-focusable and nudgeable", async ({
  page,
}) => {
  await stubTemplatesList(page);

  await login(page, { username: USERNAME, password: PASSWORD });

  const palette = await openNewTemplateDesigner(page);

  const liveRegion = page.getByTestId("sr-qr-template-designer-announcement");

  // --- Text Field: wider hit area, focus must land on the wrapper, not an input ---
  await palette.getByRole("button", { name: /^Text Field$/i }).click();

  const textElement = page
    .locator('[data-testid^="qr-canvas-element-"]')
    .last();
  await expect(textElement).toBeVisible();
  const textTestId = await textElement.getAttribute("data-testid");
  expect(textTestId).toBeTruthy();

  expect(await tabToTestId(page, textTestId!)).toBe(true);
  await expect(textElement).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("ArrowRight");
  await expect(liveRegion).toHaveText(/Text field at X 28\.0mm, Y 16\.0mm/);

  await page.keyboard.press("Escape");
  await expect(liveRegion).toHaveText("");
  await expect(textElement).toHaveAttribute("aria-pressed", "false");

  // --- Divider: very thin element, Tab-focus must still reach it ---
  await palette.getByRole("button", { name: /^Divider Line$/i }).click();

  const dividerElement = page
    .locator('[data-testid^="qr-canvas-element-"]')
    .last();
  await expect(dividerElement).toBeVisible();
  const dividerTestId = await dividerElement.getAttribute("data-testid");
  expect(dividerTestId).toBeTruthy();
  expect(dividerTestId).not.toBe(textTestId);

  expect(await tabToTestId(page, dividerTestId!)).toBe(true);
  await expect(dividerElement).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("ArrowDown");
  await expect(liveRegion).toHaveText(/Divider Line at X 27\.0mm, Y 17\.0mm/);

  await page.keyboard.press("Escape");
  await expect(liveRegion).toHaveText("");
  await expect(dividerElement).toHaveAttribute("aria-pressed", "false");
});

test("keyboard nudge clamps at the canvas edges without announcing", async ({
  page,
}) => {
  // On a default 70x40mm label the QR element is added at X 27mm, Y 16mm, and
  // the nudge clamp bounds are X in [0, label_width_mm - 5] = [0, 65] and
  // Y in [0, label_height_mm - 3] = [0, 37].
  await stubTemplatesList(page);

  await login(page, { username: USERNAME, password: PASSWORD });

  const palette = await openNewTemplateDesigner(page);
  await palette.getByRole("button", { name: /^QR Code$/i }).click();

  const canvasElement = page
    .locator('[data-testid^="qr-canvas-element-"]')
    .first();
  await expect(canvasElement).toBeVisible();

  const liveRegion = page.getByTestId("sr-qr-template-designer-announcement");

  const testId = await canvasElement.getAttribute("data-testid");
  expect(testId).toBeTruthy();
  expect(await tabToTestId(page, testId!)).toBe(true);
  await expect(canvasElement).toHaveAttribute("aria-pressed", "true");

  // --- Top-left corner ---
  // Default QR element sits at X 27mm, Y 16mm. Drive it to (0, 0) with 5mm
  // Shift steps; extra presses past the edge are clamped no-ops.
  for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowLeft");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowUp");
  await expect(canvasElement).toHaveAttribute(
    "aria-label",
    /X 0\.0mm, Y 0\.0mm/,
  );

  // Clear the announcement so we can prove the clamped press makes no new one,
  // then re-focus the (now deselected) element.
  await page.keyboard.press("Escape");
  await expect(liveRegion).toHaveText("");
  await canvasElement.focus();
  await expect(canvasElement).toHaveAttribute("aria-pressed", "true");

  // At the left/top edge ArrowLeft / ArrowUp must not move or announce.
  await page.keyboard.press("ArrowLeft");
  await expect(liveRegion).toHaveText("");
  await page.keyboard.press("ArrowUp");
  await expect(liveRegion).toHaveText("");
  await expect(canvasElement).toHaveAttribute(
    "aria-label",
    /X 0\.0mm, Y 0\.0mm/,
  );

  // --- Bottom-right corner ---
  // Max X = label_width_mm - 5 = 65mm, Max Y = label_height_mm - 3 = 37mm.
  for (let i = 0; i < 16; i++) await page.keyboard.press("Shift+ArrowRight");
  for (let i = 0; i < 10; i++) await page.keyboard.press("Shift+ArrowDown");
  await expect(canvasElement).toHaveAttribute(
    "aria-label",
    /X 65\.0mm, Y 37\.0mm/,
  );

  await page.keyboard.press("Escape");
  await expect(liveRegion).toHaveText("");
  await canvasElement.focus();
  await expect(canvasElement).toHaveAttribute("aria-pressed", "true");

  // At the right/bottom edge ArrowRight / ArrowDown must not move or announce.
  await page.keyboard.press("ArrowRight");
  await expect(liveRegion).toHaveText("");
  await page.keyboard.press("ArrowDown");
  await expect(liveRegion).toHaveText("");
  await expect(canvasElement).toHaveAttribute(
    "aria-label",
    /X 65\.0mm, Y 37\.0mm/,
  );
});
