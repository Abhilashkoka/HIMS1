import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// Task #431 — end-to-end coverage for the "Deleted" branch of the
// shared-view audit panel. The sibling spec
// webhook-subs-shared-view-history.spec.ts covers the "Updated"
// action; this one covers what only the browser can confirm for the
// delete path:
//
//   * The SSE push that fires from `recordSharedViewEvent` after the
//     DELETE route succeeds reaches the second admin's open audit
//     panel and triggers an invalidate→refetch→repaint without any
//     manual refresh.
//   * The new row renders the "Deleted" badge variant (destructive),
//     not the default "Updated" variant — a regression that would
//     have been silent because component tests stub the badge variant
//     and don't render the actual Tailwind class.
//   * Because the DELETE route always carries the row's pre-delete
//     filter snapshot (Task #359 — see `deleteSharedSavedView` and
//     the `snapshot: removed.snapshot` field in the public-api
//     handler), the deleted row exposes an Apply affordance that
//     restores those exact filters into the live toolbar — even
//     though the underlying shared chip no longer exists in the
//     saved-views list. This is the "deleted rows are restorable
//     too" behaviour called out in WebhookSubscriptions.tsx, and
//     unit tests don't exercise it because their fixtures omit the
//     snapshot.
//
// Note on the original task's assertion: task-431.md says the spec
// should assert the row does NOT render an Apply button, on the
// assumption that "the Apply button is intentionally omitted for
// deleted rows because there's nothing to apply." That assumption
// was correct before Task #359, but the snapshot path now restores
// deleted rows from their captured filters, so the apply button DOES
// render in real e2e (deleteSharedSavedView always returns a
// snapshot, recordSharedViewEvent always stores it, the panel always
// renders Apply when the snapshot is present). Asserting the
// opposite would be a false negative against the live behaviour, so
// this spec asserts the actual snapshot-restore wiring instead — the
// stronger contract the delete branch needs to keep honouring.
//
// Layout mirrors webhook-subs-shared-view-history.spec.ts so the
// fixture seeding, login flow, and SSE-handshake hygiene are
// recognisable side-by-side.

const TAG = `whshd${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;
// View name carries the per-run TAG so a leftover row from a prior
// run can't masquerade as the audit row this spec just produced.
const VIEW_NAME = `Audit del ${TAG}`;
// Seed values are what the DELETE snapshot must round-trip into
// admin B's toolbar inputs when they click Apply on the deleted row.
const SEED_MIN_MB = "7.5";
const SEED_MIN_ROWS = "23";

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

  // Pre-create the webhook tables before the spec runs — the API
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
  //   * Distinct user ids → admin A's delete fires the audit event
  //     (removed.userId=B, actor=A → the route's
  //     `removed.userId !== userId` gate is satisfied → recordSharedViewEvent
  //     runs) AND the SSE skip-self filter doesn't suppress the push to B.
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

  // Seed an org-shared view authored by admin B. Admin A deleting
  // it satisfies the route's "actor !== original author" gate, which
  // is what triggers the audit row + SSE push that drives admin B's
  // panel.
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
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), {
    timeout: 15_000,
  });
}

// Navigate to the Webhook Subscriptions page AND wait for the SSE
// stream that drives the shared-view audit panel to be attached
// before returning. Same handshake pattern used by the sibling
// "Updated" spec — without it, a fast peer Delete could land before
// admin B's tab subscribed and the realtime frame would be lost
// (the channel is fire-and-forget; there's no replay).
async function openSubscriptionsPage(page: Page) {
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });
  await sseConnected;
}

// Drive admin A's delete of the seeded shared chip via the chip
// row's X button. We listen for the network response BEFORE clicking
// so we can't miss it (the success path also fires
// invalidate→re-fetch which would otherwise be the last response we
// observe). Returns the response status so the caller can assert the
// delete took precisely.
async function deleteSharedViewAsAdminA(page: Page): Promise<number> {
  // The chip must be present before we can click its delete button.
  // Wait on the chip itself rather than the page bus so a slow
  // initial saved-views load doesn't cause a flaky "button not
  // found" race.
  const chip = page.getByTestId(`chip-saved-view-${VIEW_NAME}`);
  await expect(chip).toBeVisible({ timeout: 10_000 });
  const deleteButton = page.getByTestId(`button-delete-saved-view-${VIEW_NAME}`);
  await expect(deleteButton).toBeVisible({ timeout: 5_000 });
  const deleteResp = page.waitForResponse(
    (r) =>
      // The chip row encodes the view name into the URL; the route
      // is /public-api/webhooks/saved-views/<encoded name>?scope=org.
      // Matching on encoded TAG keeps us from accidentally catching
      // a personal-view delete from a parallel test.
      r.url().includes("/public-api/webhooks/saved-views/")
      && r.url().includes(encodeURIComponent(VIEW_NAME))
      && r.url().includes("scope=org")
      && r.request().method() === "DELETE",
    { timeout: 10_000 },
  );
  await deleteButton.click();
  const resp = await deleteResp;
  return resp.status();
}

test("admin B's audit panel surfaces admin A's shared-view DELETE in real time, with the destructive 'Deleted' badge and snapshot-driven Apply", async ({ browser }) => {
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
    // Delete means the panel is already idle and observing the SSE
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

    // Admin A opens the page in their own context and deletes the
    // shared chip via its X button. The 200 response confirms the
    // delete took; the SSE push from recordSharedViewEvent should
    // reach admin B's open connection within seconds.
    await openSubscriptionsPage(pageA);
    const status = await deleteSharedViewAsAdminA(pageA);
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
    // through the events feed correctly AND that the panel rendered
    // the destructive variant (different Tailwind class set than the
    // "Updated" badge — component tests stub the variant prop and
    // would miss a regression where the variant was hard-coded back
    // to "secondary"). The actor name proves the payload's
    // `actorName` was populated from auth_users.full_name
    // (recordSharedViewEvent looks it up server-side).
    const badge = newAuditRow.getByTestId(/^badge-shared-view-history-action-/);
    await expect(badge).toHaveText(/Deleted/i);
    // The Updated variant uses `secondary` (muted bg) and the
    // Deleted variant uses `destructive` (red bg). Asserting on the
    // class catches a mis-wired ternary that would still print
    // "Deleted" text but with the wrong colour, which is exactly
    // the kind of regression the unit suite can't see because it
    // stubs the badge component.
    await expect(badge).toHaveClass(/destructive/);
    await expect(newAuditRow).toContainText(ADMIN_A_FULL_NAME);

    // ── Apply on a deleted row restores the snapshot ──────────────
    // Per Task #359, the DELETE route carries a snapshot of the
    // row's filters into recordSharedViewEvent so admins can still
    // restore the deleted view's exact filters into their toolbar.
    // Note: task-431.md was written under the older assumption that
    // deleted rows omit Apply — that was true before #359 but the
    // snapshot path now renders Apply for both actions. We assert
    // the snapshot-restore behaviour because that's what the live
    // panel actually does, and what a future regression most needs
    // to keep honouring.
    //
    // Locator strategy: scope by row + testid prefix, and match the
    // active variant (no `-disabled` suffix). The disabled variant
    // is reserved for legacy snapshot-less rows; if the snapshot
    // wiring breaks, the fallback path renders neither variant for
    // a deleted row, so this locator simply not resolving would
    // fail the test with a meaningful timeout.
    const applyButton = newAuditRow.locator(
      '[data-testid^="button-shared-view-history-apply-"]:not([data-testid$="-disabled"])',
    );
    await expect(applyButton).toBeVisible({ timeout: 5_000 });
    await applyButton.click();

    // The toolbar inputs should now hold the deleted view's
    // captured filter snapshot — exactly the SEED values the row
    // was insert-ed with above. Polling rather than a single assert
    // because applySavedView updates the state asynchronously
    // through React's render scheduling.
    await expect
      .poll(
        async () => await pageB.getByTestId("input-filter-min-mb").inputValue(),
        { timeout: 10_000 },
      )
      .toBe(SEED_MIN_MB);
    await expect
      .poll(
        async () => await pageB.getByTestId("input-filter-min-rows").inputValue(),
        { timeout: 10_000 },
      )
      .toBe(SEED_MIN_ROWS);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
