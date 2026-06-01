import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the per-subscription "Edit history" button +
// dialog on the Webhook Subscriptions admin page. The server-side audit
// write (updateSubscription's tx-bound INSERT into
// webhook_subscription_audit) and the GET /public-api/webhooks/:id/audit
// endpoint already have unit coverage, and webhook-subs-edit-realtime
// proves the edit pipeline + "updated" SSE frame work. What had no
// browser-level proof until this spec is the History dialog itself:
//   1. the diff renderer — that a saved edit's URL change, event-type
//      change, and active flip all surface as labelled before/after rows,
//   2. the empty-history state for a never-edited subscription,
//   3. the realtime invalidation — that an "updated" SSE frame from a
//      peer admin refreshes an already-open History dialog inline
//      (the qc.invalidateQueries on the
//      ["public-api-webhook-subscription-audit", id] key) without a
//      close/reopen.
//
// Structure mirrors webhook-subs-edit-realtime.spec.ts (two distinct
// admins in the same org/branch, raw-SQL seeding, SSE-aware page open)
// so a refactor that breaks one webhook admin path is more likely to
// break both in a directly comparable way.

const TAG = `whhist${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminAId?: number;
  adminBId?: number;
  // Never edited — drives the empty-history assertion.
  subEmptyId?: number;
  // Edited once via the UI — drives the diff renderer assertion.
  subDiffId?: number;
  // Edited by a peer while the dialog is open — drives the realtime
  // invalidation assertion.
  subRealtimeId?: number;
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

  // Pre-create the webhook table so the DB seed below doesn't race with
  // the lazy bootstrap on the first API hit. Mirrors the pattern in the
  // neighbouring webhook specs.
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
    [orgId, ADMIN_A_USERNAME, PASSWORD_HASH, `${TAG} Admin A`, branchId],
  );
  fixtures.adminAId = adminAId;

  const [{ id: adminBId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_B_USERNAME, PASSWORD_HASH, `${TAG} Admin B`, branchId],
  );
  fixtures.adminBId = adminBId;

  // Seed three subscriptions directly in SQL so the test starts in a
  // known state. All branch-pinned to the same branch as both admins so
  // listSubscriptions' branch-scope guard doesn't hide them.
  //
  // subDiff is seeded INACTIVE so the diff test can re-enable it
  // (false → true). Re-enabling never trips the "disable confirm"
  // AlertDialog (that only fires on active → inactive), so the save can
  // exercise URL + events + active changes in a single PATCH without the
  // extra confirm step.
  const [{ id: subEmptyId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions
       (org_id, branch_id, url, secret, event_types, active)
     VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
    [orgId, branchId, `https://example.com/${TAG}/empty`, `whsec_${TAG}_empty`, ["patient.created"]],
  );
  fixtures.subEmptyId = Number(subEmptyId);

  const [{ id: subDiffId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions
       (org_id, branch_id, url, secret, event_types, active)
     VALUES ($1, $2, $3, $4, $5, false) RETURNING id`,
    [orgId, branchId, `https://example.com/${TAG}/diff-before`, `whsec_${TAG}_diff`, ["patient.created"]],
  );
  fixtures.subDiffId = Number(subDiffId);

  const [{ id: subRealtimeId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions
       (org_id, branch_id, url, secret, event_types, active)
     VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
    [orgId, branchId, `https://example.com/${TAG}/realtime`, `whsec_${TAG}_realtime`, ["patient.created"]],
  );
  fixtures.subRealtimeId = Number(subRealtimeId);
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
  // The Login page doesn't necessarily redirect after a successful
  // sign-in (it flips `isAuthenticated` in context and lets the routes
  // re-render whatever URL is current), so we wait for the auth POST
  // itself rather than a URL change — same approach as the neighbouring
  // webhook specs.
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(username);
  await page.getByLabel(/password/i).fill(PASSWORD);
  const loginResp = page.waitForResponse(
    (r) => r.url().endsWith("/api/auth/login") && r.request().method() === "POST",
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: /sign in/i }).click();
  const resp = await loginResp;
  expect(resp.status()).toBe(200);
}

// Navigate to the Webhook Subscriptions page AND wait for the SSE stream
// to attach before returning. The realtime test races a peer edit
// against this tab's EventSource open — without the wait a fast peer
// click could land on the fire-and-forget channel before this tab
// subscribed and the frame would be lost.
// The Webhook Subscriptions page (plus the global NotificationBell in the
// admin shell) opens several long-lived EventSource streams:
//   • /public-api/webhooks/subscriptions/stream        (needed here)
//   • /public-api/webhooks/saved-views/events/stream   (not needed)
//   • /public-api/webhooks/audit-history/filters/stream(not needed)
//   • /notifications/admin-alerts/stream               (not needed)
// Against the HTTP/1.1 dev server the browser caps concurrent connections
// per origin at ~6, and these persistent SSE sockets can starve an
// ordinary fetch — the per-subscription audit GET would then hang forever
// and the History dialog would sit on its loading state. We abort the
// streams this spec doesn't exercise so the audit fetch always gets a
// socket, while keeping subscriptions/stream open (the realtime test
// depends on its "updated" frame). This is a test-environment workaround
// for HTTP/1.1 head-of-line starvation, not a change to behaviour under
// test — production serves these over multiplexed HTTP/2.
async function blockNonEssentialStreams(page: Page) {
  await page.route("**/notifications/admin-alerts/stream**", (r) => r.abort());
  await page.route("**/public-api/webhooks/saved-views/events/stream**", (r) => r.abort());
  await page.route("**/public-api/webhooks/audit-history/filters/stream**", (r) => r.abort());
}

async function openSubscriptionsPage(page: Page) {
  await blockNonEssentialStreams(page);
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

test("History dialog shows the empty state for a never-edited subscription", async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await login(page, ADMIN_A_USERNAME);
    await openSubscriptionsPage(page);

    const subId = fixtures.subEmptyId!;
    await expect(page.getByTestId(`row-webhook-${subId}`)).toBeVisible({ timeout: 20_000 });

    await page.getByTestId(`button-history-webhook-${subId}`).click();

    await expect(page.getByTestId("dialog-subscription-history")).toBeVisible({ timeout: 5_000 });
    // The empty-state copy renders once the audit query resolves with no
    // rows. There must be no error state for an in-scope subscription.
    await expect(page.getByTestId("text-subscription-history-error")).toHaveCount(0);
    await expect(page.getByTestId("text-subscription-history-empty")).toBeVisible({ timeout: 15_000 });
    // No rows for a never-edited subscription.
    await expect(page.locator('[data-testid^="row-subscription-history-"]')).toHaveCount(0);

    await page.getByTestId("button-close-subscription-history").click();
    await expect(page.getByTestId("dialog-subscription-history")).toBeHidden({ timeout: 5_000 });
  } finally {
    await ctx.close();
  }
});

test("History dialog renders the URL, event-type, and active diff for a saved edit", async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await login(page, ADMIN_A_USERNAME);
    await openSubscriptionsPage(page);

    const subId = fixtures.subDiffId!;
    const beforeUrl = `https://example.com/${TAG}/diff-before`;
    const afterUrl = `https://example.com/${TAG}/diff-after-${Math.random().toString(36).slice(2, 8)}`;

    await expect(page.getByTestId(`row-webhook-${subId}`)).toBeVisible({ timeout: 15_000 });

    // ── Edit: change URL, add an event type, and re-enable (false→true).
    await page.getByTestId(`button-edit-webhook-${subId}`).click();
    await expect(page.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId("input-edit-webhook-url")).toHaveValue(beforeUrl);

    await page.getByTestId("input-edit-webhook-url").fill(afterUrl);
    await page.getByTestId("input-edit-webhook-events").fill("patient.created, visit.updated");
    // Seeded inactive → checkbox starts unchecked; check it to re-enable.
    await page.getByTestId("checkbox-edit-webhook-active").check();

    const patchResp = page.waitForResponse(
      (r) =>
        r.url().endsWith(`/public-api/webhooks/${subId}`)
        && r.request().method() === "PATCH"
        && r.status() < 400,
      { timeout: 15_000 },
    );
    await page.getByTestId("button-save-edit-webhook").click();
    await patchResp;
    await expect(page.getByTestId("dialog-edit-subscription")).toBeHidden({ timeout: 5_000 });

    // ── Open the History dialog and assert the diff renderer ──────────
    await page.getByTestId(`button-history-webhook-${subId}`).click();

    await expect(page.getByTestId("dialog-subscription-history")).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId("list-subscription-history")).toBeVisible({ timeout: 15_000 });
    // Exactly one edit was made → exactly one history row.
    const rows = page.locator('li[data-testid^="row-subscription-history-"]');
    await expect(rows).toHaveCount(1);

    // URL diff: shows the old (struck-through) and new destinations.
    const urlDiff = page.locator('[data-testid^="row-subscription-history-url-"]');
    await expect(urlDiff).toBeVisible();
    await expect(urlDiff).toContainText(beforeUrl);
    await expect(urlDiff).toContainText(afterUrl);

    // Event-type diff: shows the new "visit.updated" badge added in the edit.
    const eventsDiff = page.locator('[data-testid^="row-subscription-history-events-"]');
    await expect(eventsDiff).toBeVisible();
    await expect(eventsDiff).toContainText("patient.created");
    await expect(eventsDiff).toContainText("visit.updated");

    // Active diff: false → true flip.
    const activeDiff = page.locator('[data-testid^="row-subscription-history-active-"]');
    await expect(activeDiff).toBeVisible();
    await expect(activeDiff).toContainText("false");
    await expect(activeDiff).toContainText("true");

    await page.getByTestId("button-close-subscription-history").click();
    await expect(page.getByTestId("dialog-subscription-history")).toBeHidden({ timeout: 5_000 });
  } finally {
    await ctx.close();
  }
});

test("an open History dialog refreshes inline when a peer admin's edit lands over SSE", async ({ browser }) => {
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await login(pageA, ADMIN_A_USERNAME);
    await login(pageB, ADMIN_B_USERNAME);
    await openSubscriptionsPage(pageA);
    await openSubscriptionsPage(pageB);

    const subId = fixtures.subRealtimeId!;
    await expect(pageA.getByTestId(`row-webhook-${subId}`)).toBeVisible({ timeout: 15_000 });
    await expect(pageB.getByTestId(`row-webhook-${subId}`)).toBeVisible({ timeout: 15_000 });

    // ── Admin B opens the History dialog (initially empty) ───────────
    await pageB.getByTestId(`button-history-webhook-${subId}`).click();
    await expect(pageB.getByTestId("dialog-subscription-history")).toBeVisible({ timeout: 5_000 });
    await expect(pageB.getByTestId("text-subscription-history-empty")).toBeVisible({ timeout: 15_000 });

    // ── Admin A edits the same subscription (URL only; stays active so
    //    no disable-confirm step). This emits an "updated" SSE frame. ──
    const afterUrl = `https://example.com/${TAG}/rt-${Math.random().toString(36).slice(2, 8)}`;
    await pageA.getByTestId(`button-edit-webhook-${subId}`).click();
    await expect(pageA.getByTestId("dialog-edit-subscription")).toBeVisible({ timeout: 5_000 });
    await pageA.getByTestId("input-edit-webhook-url").fill(afterUrl);

    const patchResp = pageA.waitForResponse(
      (r) =>
        r.url().endsWith(`/public-api/webhooks/${subId}`)
        && r.request().method() === "PATCH"
        && r.status() < 400,
      { timeout: 15_000 },
    );
    await pageA.getByTestId("button-save-edit-webhook").click();
    await patchResp;

    // ── Admin B's dialog refreshes inline: empty state gone, the new
    //    edit row appears with the new URL — no close/reopen. The
    //    "updated" SSE frame invalidates the audit query, so this happens
    //    without B touching the dialog. ──────────────────────────────────
    await expect(pageB.getByTestId("text-subscription-history-empty")).toBeHidden({ timeout: 10_000 });
    await expect(pageB.getByTestId("list-subscription-history")).toBeVisible({ timeout: 10_000 });
    const bRows = pageB.locator('li[data-testid^="row-subscription-history-"]');
    await expect(bRows).toHaveCount(1, { timeout: 10_000 });
    const bUrlDiff = pageB.locator('[data-testid^="row-subscription-history-url-"]');
    await expect(bUrlDiff).toBeVisible({ timeout: 10_000 });
    await expect(bUrlDiff).toContainText(afterUrl);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
