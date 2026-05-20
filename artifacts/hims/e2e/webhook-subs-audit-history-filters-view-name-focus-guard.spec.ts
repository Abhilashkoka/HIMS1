import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #533 — end-to-end coverage for the view-name input's
// focus-guard branch in the audit-panel's SSE applyIncoming
// handler (Task #486). Server-side fan-out is already covered by
// `webhook-audit-history-filters-realtime.integration.test.ts`;
// the focus-guard is a tiny client-only branch in
// `WebhookSubscriptions.tsx` (the `isViewNameFocused` check inside
// applyIncoming). A regression that flipped that condition — or
// removed the ref binding the input gets compared against — would
// silently blank out the input mid-keystroke whenever a peer push
// arrives, which is exactly the UX promise Task #486 made and
// which no other spec exercises.
//
// What this proves end-to-end:
//   1. Same admin signed into two BrowserContexts ("two tabs /
//      two devices"), both attached to the same SSE channel.
//   2. Tab A focuses the view-name <Input> and types "Storage".
//   3. Tab B picks a discrete editor + action filter; the server
//      fans the change out over SSE to tab A.
//   4. Tab A's view-name input STILL reads "Storage" (the
//      focus-guard preserved the half-typed local edit), while
//      A's editor dropdown and action toggle reflect B's pick
//      (the discrete slots are intentionally NOT guarded — they
//      have no half-typed shape to lose).
//
// Why this can't be a component test:
//   * The focus check inside applyIncoming compares
//     `document.activeElement === historyViewNameInputRef.current`.
//     jsdom's `document.activeElement` is unreliable across React
//     state updates that re-mount inputs, so a unit harness can
//     trivially pass either by accident or by stubbing.
//   * The full pipeline involves: A's debounced PUT (250ms +
//     400ms), B's debounced PUT, the server's fan-out over SSE,
//     and A's applyIncoming handler. Only a real browser
//     exercises that ordering against real timers.

const TAG = `whvf${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash reused by
// every webhook spec in this directory.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
const ADMIN_FULL_NAME = `${TAG} Admin`;

// The string tab A types into the view-name input. Carries the
// per-run TAG so an assertion that the input "still reads this
// exact text" can never accidentally match leftover state from a
// prior run on the shared dev DB.
const TYPED_VIEW_NAME = `Storage-${TAG}`;
const PEER_ACTION_VALUE = "deleted";
const PEER_ACTION_LABEL = "Deleted";

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminId?: number;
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

  // Pre-create the tables the audit panel touches on mount so the
  // first SSE/REST hits don't race the route's lazy bootstrap. The
  // canonical schemas live in
  // artifacts/api-server/src/services/public-api/ — these
  // IF NOT EXISTS guards are a no-op on a DB that already carries
  // them.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_audit_history_filters (
      org_id         INTEGER NOT NULL,
      user_id        INTEGER NOT NULL,
      actor_user_id  INTEGER,
      view_name      TEXT NOT NULL DEFAULT '',
      action         TEXT NOT NULL DEFAULT 'all',
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id)
    );
  `);
  await q(`
    ALTER TABLE webhook_audit_history_filters
      ADD COLUMN IF NOT EXISTS from_date TEXT NOT NULL DEFAULT ''
  `);
  await q(`
    ALTER TABLE webhook_audit_history_filters
      ADD COLUMN IF NOT EXISTS to_date TEXT NOT NULL DEFAULT ''
  `);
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
  await q(
    `ALTER TABLE webhook_shared_view_events
       ADD COLUMN IF NOT EXISTS filters_snapshot JSONB`,
  );
  await q(
    `ALTER TABLE webhook_shared_view_events
       ADD COLUMN IF NOT EXISTS target_user_id INTEGER`,
  );

  const [{ id: adminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, ADMIN_FULL_NAME, branchId],
  );
  fixtures.adminId = adminId;

  // Seed one shared-view event so this admin appears in the
  // editor dropdown (the dropdown is populated from
  // listSharedViewEventActors, not the user list, so a brand-new
  // org has zero options). Tab B will pick this admin as a
  // discrete editor filter to fan out over SSE.
  await q(
    `INSERT INTO webhook_shared_view_events
       (org_id, actor_user_id, actor_name, view_name, action)
     VALUES ($1, $2, $3, $4, 'updated')`,
    [orgId, adminId, ADMIN_FULL_NAME, `${TAG}-seed-view`],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.adminId) {
      await q(
        `DELETE FROM webhook_audit_history_filters WHERE user_id = $1`,
        [fixtures.adminId],
      ).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_audit_history_filters WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_shared_view_events WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    if (fixtures.adminId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.adminId])
        .catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.adminId])
        .catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.adminId])
        .catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId])
        .catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId])
        .catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Open /admin/webhooks AND wait for both the mount-time GET on the
// per-user filter set AND the SSE stream to attach. Without the
// SSE wait, a peer push from the other tab could arrive before
// this tab is subscribed and be silently missed (the in-memory
// fan-out does not buffer events for absent listeners).
async function openSubscriptionsPage(page: Page) {
  const filtersResp = page.waitForResponse(
    (r) =>
      r.url().includes("/api/public-api/webhooks/audit-history/filters")
      && r.request().method() === "GET"
      && r.status() === 200,
    { timeout: 20_000 },
  );
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/audit-history/filters/stream")
      && r.status() === 200,
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("card-shared-view-history")).toBeVisible({
    timeout: 15_000,
  });
  await filtersResp;
  await sseConnected;
}

test("mid-typing in tab A's view-name input survives a peer push from tab B (focus-guard preserves the half-typed local edit, discrete slots still adopt the peer's pick)", async ({
  browser,
}) => {
  test.setTimeout(90_000);

  // Self-reset before login so this spec stands on its own when
  // run in isolation or after a sibling spec failed mid-flight
  // and skipped its terminal DELETE.
  if (fixtures.adminId) {
    await q(
      `DELETE FROM webhook_audit_history_filters WHERE user_id = $1`,
      [fixtures.adminId],
    );
  }

  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await Promise.all([
      login(pageA, { username: ADMIN_USERNAME, password: PASSWORD }),
      login(pageB, { username: ADMIN_USERNAME, password: PASSWORD }),
    ]);

    await openSubscriptionsPage(pageA);
    await openSubscriptionsPage(pageB);

    const viewNameInputA = pageA.getByTestId("input-shared-view-history-name");
    const viewNameInputB = pageB.getByTestId("input-shared-view-history-name");
    await expect(viewNameInputA).toHaveValue("");
    await expect(viewNameInputB).toHaveValue("");

    // ── Tab A focuses the input and types the substring ─────────
    // pressSequentially keeps the input focused for the entire
    // duration of the keystrokes — `fill` would also leave it
    // focused but happens in a single synthetic event. We want
    // the realistic "char by char" shape so the focus state is
    // verifiably the same one the focus-guard relies on.
    await viewNameInputA.click();
    await viewNameInputA.pressSequentially(TYPED_VIEW_NAME, { delay: 25 });
    await expect(viewNameInputA).toHaveValue(TYPED_VIEW_NAME);
    await expect(viewNameInputA).toBeFocused();

    // Wait for tab A's own debounced PUT to settle before tab B
    // pushes, so the two PUTs don't race in a way that masks the
    // focus-guard branch. A's PUT echo back over SSE is dropped
    // by the clientId dedupe so it can't itself stomp A's input.
    await pageA.waitForResponse(
      (r) => {
        if (!r.url().includes("/api/public-api/webhooks/audit-history/filters"))
          return false;
        if (r.request().method() !== "PUT") return false;
        const body = r.request().postData() ?? "";
        return body.includes(`"viewName":"${TYPED_VIEW_NAME}"`);
      },
      { timeout: 15_000 },
    );
    // Re-confirm focus survived the round-trip — if some future
    // change accidentally yanked focus away (toast, modal,
    // anything that called .focus() elsewhere) the rest of the
    // assertion below would be testing the wrong code path.
    await expect(viewNameInputA).toBeFocused();

    // ── Tab B issues the peer push ───────────────────────────────
    // Pick a discrete editor AND a discrete action filter. Both
    // are slots the focus-guard intentionally does NOT preserve
    // — they're discrete picks with no half-typed shape — so the
    // post-push assertion that tab A's UI adopted them is the
    // counterpart to the "view-name was preserved" assertion.
    await expect(pageB.getByTestId("select-shared-view-history-actor"))
      .toBeEnabled({ timeout: 15_000 });
    const peerPut = pageB.waitForResponse(
      (r) => {
        if (!r.url().includes("/api/public-api/webhooks/audit-history/filters"))
          return false;
        if (r.request().method() !== "PUT") return false;
        const body = r.request().postData() ?? "";
        return (
          body.includes(`"action":"${PEER_ACTION_VALUE}"`)
          && body.includes(`"actorUserId":${fixtures.adminId}`)
        );
      },
      { timeout: 20_000 },
    );
    await pageB.getByTestId("select-shared-view-history-actor").click();
    await pageB
      .getByTestId(`option-shared-view-history-actor-${fixtures.adminId}`)
      .click();
    await pageB.getByTestId("select-shared-view-history-action").click();
    await pageB
      .getByTestId(`option-shared-view-history-action-${PEER_ACTION_VALUE}`)
      .click();
    const peerPutResp = await peerPut;
    expect(peerPutResp.status()).toBe(200);

    // ── Tab A adopts the discrete slots over SSE ────────────────
    // The action toggle reflecting "Deleted" is the single
    // tightest signal that the peer push reached tab A and the
    // applyIncoming handler ran. Wait on it before asserting the
    // view-name input — otherwise the spec could read the input
    // value before the push even arrived and falsely "pass".
    await expect(pageA.getByTestId("select-shared-view-history-action"))
      .toContainText(PEER_ACTION_LABEL, { timeout: 10_000 });
    await expect(pageA.getByTestId("select-shared-view-history-actor"))
      .toContainText(ADMIN_FULL_NAME, { timeout: 10_000 });

    // ── The whole point of the spec ──────────────────────────────
    // Tab A's view-name input STILL reads exactly what the admin
    // typed locally — the focus-guard preserved the in-progress
    // edit even though the peer bundle on the wire carried
    // viewName=""  (tab B never touched the view-name slot).
    // Focus is also still on the input — the guard relies on
    // `document.activeElement === inputRef.current`, so losing
    // focus mid-test would have flipped the guard and let the
    // empty viewName stomp the local value.
    await expect(viewNameInputA).toHaveValue(TYPED_VIEW_NAME);
    await expect(viewNameInputA).toBeFocused();

    // Sanity check: now that we've confirmed the guard fired,
    // blur tab A's input and trigger ONE MORE peer push from
    // tab B — this time the guard is OFF, so the incoming
    // viewName SHOULD overwrite tab A's local value. This proves
    // the assertion above genuinely depended on focus (i.e. the
    // input wasn't preserved by some accidental dedupe path that
    // would also have kept it preserved when blurred).
    await viewNameInputA.blur();
    await expect(viewNameInputA).not.toBeFocused();

    const peerClearPut = pageB.waitForResponse(
      (r) => {
        if (!r.url().includes("/api/public-api/webhooks/audit-history/filters"))
          return false;
        const method = r.request().method();
        // The clear-filters button fires DELETE, not PUT.
        return method === "DELETE";
      },
      { timeout: 15_000 },
    );
    await pageB
      .getByTestId("button-shared-view-history-clear-filters")
      .click();
    await peerClearPut;

    // With focus released, the next applyIncoming SHOULD blank
    // tab A's view-name input (incoming viewName="" wins). If
    // this assertion fails, the test above passed for the wrong
    // reason — something other than the focus-guard was holding
    // the value.
    await expect(viewNameInputA).toHaveValue("", { timeout: 10_000 });
    await expect(pageA.getByTestId("select-shared-view-history-action"))
      .toContainText(/All actions/i, { timeout: 10_000 });
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
