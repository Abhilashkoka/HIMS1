import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the shared-view audit panel's SSE-driven
// freshness flow (Task #315 / #360). Two distinct admin sessions in
// the same org open /admin/webhooks. Admin A re-saves an org-shared
// view through the toolbar Save dialog; admin B's audit panel — which
// was already open and idle — must show the new "Updated" row within
// a few seconds without a manual refresh, then clicking Apply on
// that row must drive admin B's toolbar filter inputs to admin A's
// freshly-saved values.
//
// Why this can't be a component test:
//   * The realtime invalidation runs through a real EventSource and
//     a real `shared_view_event` push from the API; component-level
//     mocks stub the SSE client and so cannot prove the wiring is
//     intact (event name, payload shape, query-key invalidation,
//     render-on-refetch, panel paint). A regression in any one of
//     those would slip past the unit suite because every layer is
//     stubbed independently.
//   * The Apply button's "refetch chips → find by name → call
//     applySavedView" sequence depends on react-query's cache being
//     populated by the live API for the second admin; the unit suite
//     short-circuits this with a mock chip list.
//
// The skip-self filter on the SSE channel (actorUserId === callerUserId)
// requires two DISTINCT admins — admin A's edit would never reach a
// second tab logged in as admin A. We seed the shared view with admin B
// as the prior author so that admin A's re-save fires the audit event
// (recordSharedViewEvent only emits when priorAuthor !== actor).

const TAG = `whsh${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;
// The view name carries the per-run TAG so the audit row is
// identifiable even if the dev DB has leftover events from prior
// runs that weren't fully cleaned up.
const VIEW_NAME = `Audit ${TAG}`;
// Seed values both admins will hydrate to. Admin A then changes them
// to the NEW_* values via the Save dialog; admin B clicks Apply and
// must end up with the NEW_* values in their toolbar inputs.
const SEED_MIN_MB = "1.0";
const SEED_MIN_ROWS = "1";
const NEW_MIN_MB = "12.5";
const NEW_MIN_ROWS = "42";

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

  // Pre-create both webhook tables before the spec runs — the API
  // server bootstraps them lazily on first hit, which would race the
  // SQL seed below if Playwright wins the boot race. Mirrors the
  // pattern used in the other webhook specs.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_saved_views (
      id           BIGSERIAL,
      org_id       INTEGER NOT NULL,
      user_id      INTEGER NOT NULL,
      name         TEXT NOT NULL,
      sub_sort     TEXT,
      min_mb       TEXT NOT NULL DEFAULT '',
      min_rows     TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      sort_order   INTEGER NOT NULL DEFAULT 0,
      scope        TEXT NOT NULL DEFAULT 'user',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_events (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL,
      actor_user_id   INTEGER NOT NULL,
      actor_name      TEXT,
      view_name       TEXT NOT NULL,
      action          TEXT NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Two org-admins in the same org/branch:
  //   * Same org → both pass the SSE tenant filter (evtOrgId === callerOrgId).
  //   * Distinct user ids → admin A's re-save fires the audit event
  //     (priorAuthor=B, actor=A → A != B → recordSharedViewEvent runs)
  //     AND the SSE skip-self filter doesn't suppress the push to B.
  const [{ id: adminAId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_A_USERNAME, PASSWORD_HASH, ADMIN_A_FULL_NAME, branchId],
  );
  fixtures.adminAId = adminAId;
  const [{ id: adminBId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_B_USERNAME, PASSWORD_HASH, ADMIN_B_FULL_NAME, branchId],
  );
  fixtures.adminBId = adminBId;

  // Seed an org-shared view authored by admin B. Admin A re-saving
  // it satisfies recordSharedViewEvent's "priorAuthor !== actor"
  // gate, which is what triggers the audit row + SSE push that
  // drives admin B's panel.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org')`,
    [orgId, adminBId, VIEW_NAME, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
  );

  // One subscription so the table renders in a non-empty state — the
  // audit flow doesn't depend on subscription rows but the page is
  // friendlier to interact with when not in the empty state.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}/hook`,
      `whsec_${TAG}`, `{patient.created}`, adminBId,
    ],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_shared_view_events WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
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
  // After a successful sign-in, Login pushes the URL away from
  // /login so the protected route tree can match a real page. Wait
  // on that navigation — it's a more honest "logged in" signal than
  // sniffing the auth response alone.
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), {
    timeout: 15_000,
  });
}

// Navigate to the Webhook Subscriptions page AND wait for the SSE
// stream that drives the shared-view audit panel to be attached
// before returning. The wait matters because admin A's re-save
// races against this connection — without it, a fast peer Save
// could land before admin B's tab subscribed and the realtime
// frame would be lost (the channel is fire-and-forget; there's no
// replay).
//
// We start the waitForResponse BEFORE goto() so we can't miss the
// stream request that fires during the page's mount effect.
async function openSubscriptionsPage(page: Page) {
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  // The toolbar Save button is part of the initial paint; waiting on
  // it is enough to know the page mounted (and therefore the SSE
  // useEffect ran). The audit history panel hydrates a beat later
  // and is asserted explicitly by the caller.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });
  await sseConnected;
}

// Drive admin A's Save dialog to re-save the seeded shared chip with
// new minMb / minRows values. Returns the response status so the
// caller can assert success precisely. We listen for the network
// response BEFORE clicking Confirm so we can't miss it (the success
// path also fires invalidate→re-fetch which would otherwise be the
// last response we observe).
async function reSaveSharedViewAsAdminA(
  page: Page,
  minMb: string,
  minRows: string,
): Promise<number> {
  // Apply the existing chip first so its filters become the live
  // state — without this, clicking Save with an empty filter combo
  // would short-circuit on "Set a sort or filter before saving a
  // view." inside commitSavedView. Applying the chip also flips
  // saveViewShared on by default (openSaveViewDialog reads
  // activeView.scope), so the toggle stays in the shared state when
  // we open the dialog below.
  await page.getByTestId(`chip-saved-view-${VIEW_NAME}`).click();
  await expect(page.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);
  await expect(page.getByTestId("input-filter-min-rows")).toHaveValue(SEED_MIN_ROWS);

  // Tweak both thresholds so the assertion at the end of the test
  // ("admin B's inputs match A's saved values") covers two distinct
  // fields rather than one — proves Apply pushes the whole row, not
  // just a single field.
  await page.getByTestId("input-filter-min-mb").fill(minMb);
  await page.getByTestId("input-filter-min-rows").fill(minRows);

  // Open the Save dialog. The view-name input pre-fills empty (the
  // dialog clears it on each open), so we type the seeded view name
  // explicitly. The share toggle defaults off here because tweaking
  // the filters above made `activeView` resolve to null
  // (openSaveViewDialog reads activeView.scope, which is now
  // undefined). We explicitly enable shared below so the upsert
  // routes through the org-scope path that fires
  // recordSharedViewEvent — that's the whole point of this test.
  await page.getByTestId("button-save-subs-view").click();
  const nameInput = page.getByTestId("input-saved-view-name");
  await expect(nameInput).toBeVisible({ timeout: 5_000 });
  await nameInput.fill(VIEW_NAME);
  const shareCheckbox = page.getByTestId("checkbox-saved-view-share");
  await expect(shareCheckbox).toBeVisible({ timeout: 5_000 });
  if (!(await shareCheckbox.isChecked())) {
    // The label wraps the checkbox via Radix-style markup; click the
    // input directly so we don't accidentally hit a <label> that
    // toggles a different control.
    await shareCheckbox.check();
  }
  await expect(shareCheckbox).toBeChecked();

  const upsertResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views")
      && r.request().method() === "POST"
      // Skip the wholesale-replace migration POST (carries `views`
      // array body) — we only care about the single-view upsert
      // that the dialog Confirm triggers.
      && !/\bviews\s*:/.test(r.request().postData() ?? "")
      && /"name"/.test(r.request().postData() ?? ""),
    { timeout: 10_000 },
  );
  await page.getByTestId("button-saved-view-confirm").click();
  const resp = await upsertResp;
  return resp.status();
}

test("admin B's audit panel surfaces admin A's shared-view edit in real time and Apply syncs the toolbar", async ({ browser }) => {
  // Two completely independent BrowserContexts — separate cookies,
  // separate localStorage, separate EventSource. Required so the
  // SSE skip-self filter (actorUserId === callerUserId) doesn't
  // silence the conversation: admin A's audit event must flow to
  // admin B's open SSE connection.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await Promise.all([
      login(pageA, ADMIN_A_USERNAME),
      login(pageB, ADMIN_B_USERNAME),
    ]);

    // Admin B opens the page first and waits for the audit panel to
    // hydrate to its empty baseline. Doing this BEFORE admin A's
    // Save means the panel is already idle and observing the SSE
    // stream when the event arrives — which is the race the
    // component-level tests can't reproduce.
    await openSubscriptionsPage(pageB);
    await expect(pageB.getByTestId("card-shared-view-history")).toBeVisible({
      timeout: 10_000,
    });
    // The seeded shared view never generated a history row (no
    // recordSharedViewEvent was called for the SQL seed), so admin B
    // should see the explicit empty-state copy. Asserting this locks
    // in the precondition for the freshness test below — if the
    // panel were already showing a row, "the new row appeared" would
    // be ambiguous.
    await expect(pageB.getByTestId("text-shared-view-history-empty")).toBeVisible({
      timeout: 10_000,
    });

    // Admin A opens the page in their own context and re-saves the
    // shared chip. The 200 response confirms the upsert took; the
    // SSE push from recordSharedViewEvent should reach admin B's
    // open connection within seconds.
    await openSubscriptionsPage(pageA);
    const status = await reSaveSharedViewAsAdminA(pageA, NEW_MIN_MB, NEW_MIN_ROWS);
    expect(status).toBe(200);

    // ── Admin B sees the new audit row WITHOUT a manual refresh ────
    // The SSE handler invalidates the
    // `public-api-webhooks-shared-view-events-history` query, which
    // triggers a refetch and a re-render. We DO NOT call any
    // refresh button or reload — the row must appear purely from
    // the realtime push. The locator filters by both the row's
    // testid prefix AND the view name so we can't accidentally
    // match a leftover row from a prior run.
    const newAuditRow = pageB
      .locator('[data-testid^="row-shared-view-history-"]')
      .filter({ hasText: VIEW_NAME })
      .first();
    await expect(newAuditRow).toBeVisible({ timeout: 10_000 });
    // The badge proves the SSE payload's `action` round-tripped
    // through the events feed correctly; the actor name proves the
    // payload's `actorName` was populated from auth_users.full_name
    // (recordSharedViewEvent looks it up server-side) — both signals
    // unit-stubbed paths can't observe.
    await expect(
      newAuditRow.getByTestId(/^badge-shared-view-history-action-/),
    ).toHaveText(/Updated/i);
    await expect(newAuditRow).toContainText(ADMIN_A_FULL_NAME);

    // ── Click Apply on the new row → toolbar inputs reflect A's save
    // The Apply button's id carries the dynamic event id; we locate
    // it by the testid prefix scoped within the matched row. The
    // disabled variant (button-shared-view-history-apply-${id}-disabled)
    // is intentionally NOT matched here — if the panel rendered the
    // disabled fallback (e.g. because the shared chip didn't hydrate
    // for admin B) this locator would simply not resolve, failing
    // the test with a meaningful timeout.
    const applyButton = newAuditRow.locator(
      '[data-testid^="button-shared-view-history-apply-"]:not([data-testid$="-disabled"])',
    );
    await expect(applyButton).toBeVisible({ timeout: 5_000 });
    await applyButton.click();

    // The toolbar inputs should now hold admin A's freshly-saved
    // values, NOT the seed. Polling rather than a single assert
    // because the Apply handler refetches the chip list before
    // calling applySavedView — there's a small window between
    // click and state update.
    await expect
      .poll(
        async () => await pageB.getByTestId("input-filter-min-mb").inputValue(),
        { timeout: 10_000 },
      )
      .toBe(NEW_MIN_MB);
    await expect
      .poll(
        async () => await pageB.getByTestId("input-filter-min-rows").inputValue(),
        { timeout: 10_000 },
      )
      .toBe(NEW_MIN_ROWS);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
