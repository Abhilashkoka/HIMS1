import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `e2e${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — pre-computed so this test never
// needs to spin up bcrypt at runtime.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const today = new Date();
const FY = (() => {
  const y = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
  return `${y}-${String(y + 1).slice(2)}`;
})();

const fixtures: {
  orgId?: number;
  branchId?: number;
  itemId?: number;
  deptOkId?: number;
  deptBadId?: number;
  allocationId?: number;
  userId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

// The seeded department list is long; Radix Select's popper places its
// later options below the default 720px viewport edge, which makes the
// option click fail the actionability gate. A taller viewport keeps the
// whole list inside the page viewport.
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 2400 });
});

test.beforeAll(async () => {
  // Phase 2c (auth.ts) refuses any non-GET write whose JWT lacks `orgId`
  // (TOKEN_MISSING_ORG → 401). The seeded branch + user must therefore
  // belong to a real org so login emits an org-scoped token.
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

  const [{ id: itemId }] = await q<{ id: number }>(
    `INSERT INTO inv_items (item_code, name, unit_of_measure, reorder_level, max_level, min_level, unit_cost)
     VALUES ($1, $2, 'Nos', 10, 100, 5, 25) RETURNING id`,
    [`${TAG}-it`, `${TAG} indent test item`],
  );
  fixtures.itemId = itemId;

  const [{ id: deptOkId }] = await q<{ id: number }>(
    `INSERT INTO departments (name) VALUES ($1) RETURNING id`,
    [`${TAG}-dep-ok`],
  );
  fixtures.deptOkId = deptOkId;
  const [{ id: deptBadId }] = await q<{ id: number }>(
    `INSERT INTO departments (name) VALUES ($1) RETURNING id`,
    [`${TAG}-dep-bad`],
  );
  fixtures.deptBadId = deptBadId;

  const [{ id: allocationId }] = await q<{ id: number }>(
    `INSERT INTO budget_allocations (branch_id, department_id, financial_year, budget_head, allocated_amount, is_active)
     VALUES ($1, $2, $3, $4, 1000, true) RETURNING id`,
    [branchId, deptBadId, FY, `${TAG}-head`],
  );
  fixtures.allocationId = allocationId;

  await q(
    `INSERT INTO budget_utilization (allocation_id, reference_type, reference_id, amount, description)
     VALUES ($1, 'manual', 0, 1500, $2)`,
    [allocationId, `${TAG}-overspend`],
  );

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.afterAll(async () => {
  // Best-effort cleanup. Tear down in FK order.
  try {
    await q(
      `DELETE FROM inv_indent_items WHERE indent_id IN (
         SELECT id FROM inv_indents WHERE requested_by LIKE $1)`,
      [`${TAG}-req-%`],
    );
    await q(`DELETE FROM inv_indents WHERE requested_by LIKE $1`, [
      `${TAG}-req-%`,
    ]);
    await q(`DELETE FROM budget_utilization WHERE description = $1`, [
      `${TAG}-overspend`,
    ]);
    await q(`DELETE FROM budget_allocations WHERE budget_head = $1`, [
      `${TAG}-head`,
    ]);
    await q(`DELETE FROM departments WHERE name = ANY($1)`, [
      [`${TAG}-dep-ok`, `${TAG}-dep-bad`],
    ]);
    await q(`DELETE FROM inv_items WHERE item_code = $1`, [`${TAG}-it`]);
    // Drop sessions/refresh tokens depending on this user (FKs).
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.userId]).catch(
        () => undefined,
      );
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.userId]).catch(
        () => undefined,
      );
    }
    await q(`DELETE FROM auth_users WHERE username = $1`, [USERNAME]);
    await q(`DELETE FROM auth_branches WHERE code = $1`, [`${TAG}-br`]);
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [
        fixtures.orgId,
      ]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

async function gotoIndents(page: Page) {
  await page.goto("/inventory");
  await page.getByRole("button", { name: /^Indents$/ }).click();
  await expect(page.getByRole("button", { name: /^New Indent$/ })).toBeVisible();
}

async function fillIndentForm(
  page: Page,
  opts: { requestedBy: string; departmentName: string; branchName: string },
) {
  await page.getByRole("button", { name: /^New Indent$/ }).click();
  await expect(
    page.getByRole("heading", { name: /Create Indent/i }),
  ).toBeVisible();

  await page.getByPlaceholder(/Name of requester/i).fill(opts.requestedBy);

  // Scope to the form region so the layout-level Branch/Entity switchers
  // (also `role=combobox`) don't shift the positional indices below.
  const form = page.locator("xpath=//h3[normalize-space()='Create Indent / Purchase Requisition']/../..");

  async function pickFromSelect(triggerIdx: number, optionName: string) {
    // Open the Select. The test viewport is sized tall (2400px) at the
    // call site so the popper's full list fits inside the page viewport,
    // which lets Playwright's standard click work even on options near
    // the bottom of the 60+ entry department list.
    await form.getByRole("combobox").nth(triggerIdx).click();
    await page.getByRole("option", { name: optionName }).click();
  }

  await pickFromSelect(0, opts.departmentName);
  await pickFromSelect(1, opts.branchName);

  // Add item via search dropdown.
  await page.getByPlaceholder(/Search items or scan barcode/i).fill(`${TAG}-it`);
  await page
    .locator("div.absolute.z-10")
    .getByText(`${TAG}-it`)
    .first()
    .click({ timeout: 10_000 });

  await page.getByRole("button", { name: /^Create Indent$/ }).click();
  await expect(page.getByRole("button", { name: /^New Indent$/ })).toBeVisible();
}

function rowFor(page: Page, requestedBy: string) {
  return page.locator("tr", { hasText: requestedBy }).first();
}

test("indent flow: create → submit → approve (happy path)", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await gotoIndents(page);

  const requestedBy = `${TAG}-req-A`;
  await fillIndentForm(page, {
    requestedBy,
    departmentName: `${TAG}-dep-ok`,
    branchName: `${TAG} branch`,
  });

  const row = rowFor(page, requestedBy);
  await expect(row).toContainText(/draft/i);

  await row.getByRole("button", { name: /^Submit$/ }).click();
  await expect(rowFor(page, requestedBy)).toContainText(/submitted/i);

  await rowFor(page, requestedBy).getByRole("button", { name: /^Review$/ }).click();
  await expect(page.getByRole("heading", { name: /Review Indent/i })).toBeVisible();

  // Edit Approved Qty for the only line item to 3.
  await page.locator('input[type="number"]').first().fill("3");
  await page.getByPlaceholder(/Comments for approval/i).fill("e2e ok");
  await page.getByRole("button", { name: /^Approve$/ }).click();

  // Back on the list and the row is approved.
  await expect(page.getByRole("button", { name: /^New Indent$/ })).toBeVisible();
  await expect(rowFor(page, requestedBy)).toContainText(/approved/i);

  const rows = await q<{ status: string; approved_qty: number }>(
    `SELECT i.status, ii.approved_qty
       FROM inv_indents i
       JOIN inv_indent_items ii ON ii.indent_id = i.id
      WHERE i.requested_by = $1`,
    [requestedBy],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe("approved");
  expect(Number(rows[0].approved_qty)).toBe(3);
});

test("indent flow: reject requires reason and persists it", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await gotoIndents(page);

  const requestedBy = `${TAG}-req-B`;
  await fillIndentForm(page, {
    requestedBy,
    departmentName: `${TAG}-dep-ok`,
    branchName: `${TAG} branch`,
  });

  await rowFor(page, requestedBy).getByRole("button", { name: /^Submit$/ }).click();
  await expect(rowFor(page, requestedBy)).toContainText(/submitted/i);
  await rowFor(page, requestedBy).getByRole("button", { name: /^Review$/ }).click();
  await expect(page.getByRole("heading", { name: /Review Indent/i })).toBeVisible();

  // Reject is disabled while reason is empty.
  const rejectBtn = page.getByRole("button", { name: /^Reject$/ });
  await expect(rejectBtn).toBeDisabled();

  await page
    .getByPlaceholder(/Reason for rejecting this indent/i)
    .fill("over budget for now");
  await expect(rejectBtn).toBeEnabled();
  await rejectBtn.click();

  await expect(page.getByRole("button", { name: /^New Indent$/ })).toBeVisible();
  await expect(rowFor(page, requestedBy)).toContainText(/rejected/i);

  const rows = await q<{ status: string; rejected_reason: string }>(
    `SELECT status, rejected_reason FROM inv_indents WHERE requested_by = $1`,
    [requestedBy],
  );
  expect(rows[0].status).toBe("rejected");
  expect(rows[0].rejected_reason).toBe("over budget for now");
});

test("indent flow: budget-blocked approve shows panel; org_admin can override", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await gotoIndents(page);

  const requestedBy = `${TAG}-req-C`;
  await fillIndentForm(page, {
    requestedBy,
    departmentName: `${TAG}-dep-bad`,
    branchName: `${TAG} branch`,
  });

  await rowFor(page, requestedBy).getByRole("button", { name: /^Submit$/ }).click();
  await expect(rowFor(page, requestedBy)).toContainText(/submitted/i);
  await rowFor(page, requestedBy).getByRole("button", { name: /^Review$/ }).click();
  await expect(page.getByRole("heading", { name: /Review Indent/i })).toBeVisible();

  // First approve attempt is blocked by the budget gate — no navigation.
  await page.getByRole("button", { name: /^Approve$/ }).click();
  await expect(
    page.getByText(/Budget Exceeded.*Approval Blocked/i),
  ).toBeVisible({ timeout: 10_000 });
  // The head label appears twice in the gate panel: as the budget head
  // title and again in the per-line utilisation summary. Match the title
  // exactly so the strict mode locator stays unique.
  await expect(page.getByText(`${TAG}-head`, { exact: true })).toBeVisible();

  // Override via the destructive Org Admin button.
  await page.getByRole("button", { name: /Override \(Org Admin\)/i }).click();

  await expect(page.getByRole("button", { name: /^New Indent$/ })).toBeVisible();
  await expect(rowFor(page, requestedBy)).toContainText(/approved/i);

  const rows = await q<{ status: string; approval_comments: string | null }>(
    `SELECT status, approval_comments FROM inv_indents WHERE requested_by = $1`,
    [requestedBy],
  );
  expect(rows[0].status).toBe("approved");
  expect(rows[0].approval_comments ?? "").toMatch(/Budget Override/i);
});
