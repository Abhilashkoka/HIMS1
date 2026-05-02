import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { expectToast } from "./_helpers/toast";

// End-to-end coverage for the "edit subscription" UI added in task
// #392. The PATCH /public-api/webhooks/:id endpoint and its realtime
// "updated" SSE emission already had unit coverage on the API side,
// but until this spec there was no browser-level proof that the new
// pencil button → dialog → save → realtime toast pipeline actually
// worked across two admin sessions. Mirrors the structure of
// webhook-subs-realtime-two-admins.spec.ts (create/delete) so a
// future refactor that breaks one path is more likely to break both
// in a directly comparable way.
//
// Two distinct admin users in the same org/branch are required —
// the SSE handler skip-self-filters on actorUserId so a single admin
// in two tabs would never see their own clicks reflected.

const TAG = `whrt${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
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

  // Pre-create the webhook table so the DB seed below doesn't race
  // with the lazy bootstrap on the first API hit. Mirrors the
  // pattern in webhook-subs-realtime-two-admins.spec.ts.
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

  // Seed a subscription directly in SQL so the test starts in a
  // known state regardless of any other running fixtures. Branch-
  // pinned to the same branch as both admins so listSubscriptions'
  // branch-scope guard doesn't hide it.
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

async function login(page: Page, username: string) {
  // The Login page doesn't redirect after a successful sign-in — it
  // just flips `isAuthenticated` in context and lets ProtectedRoutes
  // re-render whatever route the URL currently points at. So we
  // wait for the auth POST response itself rather than a URL change.
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(username);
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

// Navigate to the Webhook Subscriptions page AND wait for the SSE
// stream to be attached before returning. The wait matters because
// the edit in the peer tab races against the EventSource open —
// without it, a fast peer click could land on the channel before
// this tab subscribed and the realtime frame would be lost (the
// channel is fire-and-forget; there's no replay).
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

test("admin can edit a subscription from the row; peer admin sees the realtime update", async ({ browser }) => {
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await login(pageA, ADMIN_A_USERNAME);
    await login(pageB, ADMIN_B_USERNAME);
    await openSubscriptionsPage(pageA);
    await openSubscriptionsPage(pageB);

    const subId = fixtures.subscriptionId!;
    const rowA = pageA.getByTestId(`row-webhook-${subId}`);
    const rowB = pageB.getByTestId(`row-webhook-${subId}`);
    await expect(rowA).toBeVisible({ timeout: 15_000 });
    await expect(rowB).toBeVisible({ timeout: 15_000 });

    // ── Admin A opens the edit dialog from the row ─────────────────
    // The pencil button is rendered per-row alongside the existing
    // Send-test / History / Delete affordances. Clicking it seeds the
    // dialog with the row's current URL/events/active, so the inputs
    // shouldn't be empty when the dialog appears.
    await pageA.getByTestId(`button-edit-webhook-${subId}`).click();
    await expect(pageA.getByTestId("dialog-edit-subscription")).toBeVisible({
      timeout: 5_000,
    });
    await expect(pageA.getByTestId("input-edit-webhook-url")).toHaveValue(
      `https://example.com/${TAG}/seed`,
    );
    await expect(pageA.getByTestId("input-edit-webhook-events")).toHaveValue(
      "patient.created",
    );

    // ── Admin A edits URL + adds an event type, then saves ─────────
    const newUrl = `https://example.com/${TAG}/edited-${Math.random().toString(36).slice(2, 8)}`;
    await pageA.getByTestId("input-edit-webhook-url").fill(newUrl);
    await pageA
      .getByTestId("input-edit-webhook-events")
      .fill("patient.created, visit.updated");

    const patchResp = pageA.waitForResponse(
      (r) =>
        r.url().endsWith(`/public-api/webhooks/${subId}`)
        && r.request().method() === "PATCH"
        && r.status() < 400,
      { timeout: 15_000 },
    );
    await pageA.getByTestId("button-save-edit-webhook").click();
    await patchResp;

    // The dialog closes on success; admin A also sees the local
    // "Subscription updated" toast.
    await expect(pageA.getByTestId("dialog-edit-subscription")).toBeHidden({
      timeout: 5_000,
    });
    await expect(rowA).toContainText(newUrl, { timeout: 10_000 });

    // ── Admin B sees the row update + realtime toast ───────────────
    // Three independent things must hold:
    //   1. SSE `webhook_subscription_changed` (action=updated) was
    //      delivered to B,
    //   2. The handler invalidated `public-api-webhooks` and the
    //      refetch surfaced the new URL,
    //   3. The toast pipeline showed admin A's name + URL snippet.
    // Scope through expectToast (role="status") so the Radix
    // announce mirror — a hidden sr-only DOM copy of the title +
    // description — can't trip strict-mode and force `.first()`
    // workarounds. See _helpers/toast.ts for the gotcha.
    const updatedToast = await expectToast(
      pageB,
      /Subscription updated/i,
    );
    await expect(updatedToast).toContainText(new RegExp(ADMIN_A_FULL_NAME));
    await expect(rowB).toContainText(newUrl, { timeout: 10_000 });
    // The "updated" highlight is the data-recent-change attribute
    // the table reads from `recentlyChangedSubs`. Asserting it (not
    // just the row) locks in the visual cue an admin actually sees.
    await expect(rowB).toHaveAttribute("data-recent-change", "updated", {
      timeout: 5_000,
    });
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
