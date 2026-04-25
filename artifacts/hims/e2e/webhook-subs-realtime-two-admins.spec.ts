import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the realtime "peer admin changed a partner
// subscription" flow added in task #323. The unit suite already
// proves the realtime channel emits the right payload and the SSE
// route enforces auth (see
// artifacts/api-server/src/__tests__/webhook-subscription-realtime.test.ts);
// what was missing was browser-level coverage that the EventSource
// wiring, query invalidation, toast and row highlight all combine
// correctly across two admin sessions. Without this, a regression in
// any one of those pieces (e.g. the SSE event name being renamed,
// the toast title changing, the row testid drifting) would slip past
// the unit tests because they stub the client.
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

  // The webhook table is bootstrapped lazily on the first API hit.
  // Pre-create it so SQL reads/cleanup below don't race the
  // bootstrap. Mirrors the pattern in the other webhook specs.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);

  // Two admins in the SAME org and SAME branch:
  //   * Same org → both pass the SSE tenant filter (evtOrgId === callerOrgId).
  //   * Same branch → if either user happened to be branch-scoped the
  //     branch-scope guard wouldn't drop the event; using org_admin on
  //     both sides keeps the test focused on the realtime wiring rather
  //     than RBAC, but we still seed the same branch as a belt-and-
  //     braces measure.
  //   * Distinct user ids → the skip-self filter (actorUserId ===
  //     callerUserId) lets each admin observe the OTHER's clicks
  //     while suppressing their own; if we used a single admin in two
  //     tabs the skip-self check would kill the whole signal we're
  //     trying to assert on.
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
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      // Hard-delete by org so the deactivate path's leftover
      // (active=false rows) is also reaped — deactivateSubscription
      // updates rather than deletes, so a plain "delete by id" wouldn't
      // be enough to keep the dev DB tidy across runs.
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
  // The subsequent goto() in `openSubscriptionsPage` then drives the
  // browser to the actual page under test.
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
// the create/delete in the peer tab races against the EventSource
// open — without it, a fast peer click could land on the channel
// before this tab subscribed and the realtime frame would be lost
// (the channel is fire-and-forget; there's no replay).
//
// We start the waitForResponse BEFORE goto() so we can't miss the
// stream request that fires during the page's mount effect.
async function openSubscriptionsPage(page: Page) {
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/subscriptions/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  // The create form is part of the initial paint; the subs query
  // hydrates a beat later. Waiting for the URL input is enough to
  // know the page mounted (and therefore the SSE useEffect ran).
  await expect(page.getByTestId("input-webhook-url")).toBeVisible({ timeout: 15_000 });
  await sseConnected;
}

test("two admin sessions see partner subscription create + delete in real time", async ({ browser }) => {
  // Two completely independent BrowserContexts — separate cookies,
  // separate localStorage, separate EventSource. This is what makes
  // the SSE wiring observable: if the contexts shared cookies the
  // skip-self filter would silence one side of the conversation.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await login(pageA, ADMIN_A_USERNAME);
    await login(pageB, ADMIN_B_USERNAME);
    await openSubscriptionsPage(pageA);
    await openSubscriptionsPage(pageB);

    // ── Admin A creates a subscription via the UI ──────────────────
    // Unique URL keeps the row identifiable even if the dev DB has
    // left-over subs from prior runs. https + a public hostname so
    // the SSRF egress validator (validateEgressUrl) lets the create
    // through outside dev-mode.
    const subUrl = `https://example.com/${TAG}/hook-${Math.random().toString(36).slice(2, 8)}`;
    const createResp = pageA.waitForResponse(
      (r) =>
        r.url().endsWith("/public-api/webhooks")
        && r.request().method() === "POST"
        && r.status() === 201,
      { timeout: 15_000 },
    );
    await pageA.getByTestId("input-webhook-url").fill(subUrl);
    await pageA.getByTestId("input-webhook-events").fill("patient.created");
    await pageA.getByTestId("button-create-webhook").click();
    const created = await createResp;
    const body = (await created.json()) as { id: number };
    const newId = Number(body.id);
    expect(newId).toBeGreaterThan(0);

    // ── Admin B sees the row appear without a manual refresh ──────
    // Three independent things must hold for this to pass:
    //   1. SSE `webhook_subscription_changed` was delivered to B,
    //   2. The handler invalidated `public-api-webhooks` and the
    //      refetch surfaced the new row,
    //   3. The toast pipeline showed admin A's name + URL snippet so
    //      the triager knows who acted (this is the affordance unit
    //      tests can't exercise — it depends on the toast component
    //      mounting in the live app).
    // We assert the toast title first because it's the cheapest signal
    // (no DB-id dependency) and gives a clearer failure message if
    // the SSE never reached B at all. The actor-name match locks in
    // that the payload shape we send hasn't drifted.
    await expect(
      pageB.getByText(/New subscription added/i).first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      pageB.getByText(new RegExp(ADMIN_A_FULL_NAME)).first(),
    ).toBeVisible({ timeout: 10_000 });

    const rowB = pageB.getByTestId(`row-webhook-${newId}`);
    await expect(rowB).toBeVisible({ timeout: 10_000 });
    // The "created" highlight is the data-recent-change attribute the
    // table reads from `recentlyChangedSubs`. The setTimeout in the
    // SSE handler clears it after ~6s so we capture it inside that
    // window. This is the visual cue an admin actually sees on the
    // page — asserting the attribute, not just the row, locks in the
    // green-tint affordance the unit tests can't observe.
    await expect(rowB).toHaveAttribute("data-recent-change", "created", {
      timeout: 5_000,
    });
    // The URL cell renders the URL admin A typed — proves the refetch
    // delivered the actual server row, not just an optimistic stub.
    await expect(rowB).toContainText(subUrl);

    // ── Admin A deletes the same subscription via the UI ──────────
    // Hits the same `remove` mutation users hit, which fires DELETE
    // /public-api/webhooks/:id → deactivateSubscription → emits the
    // 'deleted' frame on the realtime channel.
    const delResp = pageA.waitForResponse(
      (r) =>
        r.url().endsWith(`/public-api/webhooks/${newId}`)
        && r.request().method() === "DELETE"
        && r.status() < 400,
      { timeout: 15_000 },
    );
    await pageA.getByTestId(`button-delete-webhook-${newId}`).click();
    await delResp;

    // ── Admin B sees the row flip to the "deleted" highlight ──────
    // The SSE handler shows the same "Subscription removed" title
    // for peer-driven deletes that the local mutation shows on A's
    // tab — we distinguish via the description, which only appears
    // on the peer side and names the actor. The row stays in the
    // table because listSubscriptions returns inactive subs too
    // (the admin UI surfaces them so an admin can see what was
    // recently disabled); the realtime affordance is the red row
    // tint via `data-recent-change="deleted"`. Asserting the
    // attribute is what locks in the SSE→state→render path for
    // deletions in a way unit tests can't see.
    await expect(
      pageB.getByText(/Subscription removed/i).first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect(rowB).toHaveAttribute("data-recent-change", "deleted", {
      timeout: 5_000,
    });
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
