import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// End-to-end coverage for the shared-view audit panel's resilience
// to a dropped SSE connection (Task #429). The neighbouring spec
// (webhook-subs-shared-view-history.spec.ts) only proves the
// happy-path realtime flow: admin A edits, admin B's panel updates
// via SSE within seconds. This spec proves the TWO failure-mode
// guarantees baked into WebhookSubscriptions.tsx (≈ lines 1220-1335
// and 1941-1963):
//
//   1. While the EventSource is dead, the audit panel must still
//      surface peer edits via the 60s REST poll fallback
//      (`refetchInterval: 60_000` on `auditHistoryQuery`). Without
//      this, a proxy idle timeout or laptop sleep would silently
//      degrade admins to "no updates until refresh".
//
//   2. Once the network recovers, the SSE useEffect's exponential-
//      backoff reconnect must re-attach the stream, and the next
//      peer edit must reach the panel within seconds again — not
//      stuck at the 60s poll cadence.
//
// We can't reproduce the dropped-socket case at the unit-test layer
// because the SSE client and the React-Query refetch loop are both
// stubbed there; the bug surfaces only when the real EventSource,
// the real retry timer, and the real /events/stream endpoint
// interact with each other.
//
// How we forcibly drop the socket without touching the application
// code: an init script wraps `window.EventSource` so Playwright can
// (a) capture every instance the page constructs, and (b) synthesize
// an `error` event on demand. Synthesizing the error fires the app's
// `onerror` handler, which closes the socket, flips
// `sharedSseConnected` to false, and schedules the exponential-
// backoff retry. We separately install a `page.route` that aborts
// any future SSE handshake so the retry attempts can't sneak the
// connection back up while we're testing the poll fallback.

const TAG = `whrc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;
// View name carries the per-run TAG so the audit row is identifiable
// even if the dev DB has leftover events from earlier runs.
const VIEW_NAME = `Reconnect ${TAG}`;
// Seed values both admins hydrate to.
const SEED_MIN_MB = "1.0";
const SEED_MIN_ROWS = "1";
// First edit (must arrive at admin B via the REST poll fallback while
// the SSE stream is dead).
const POLL_MIN_MB = "12.5";
const POLL_MIN_ROWS = "42";
// Second edit (must arrive at admin B via the freshly re-attached
// SSE stream within ~10s, NOT the 60s poll).
const SSE_MIN_MB = "30.0";
const SSE_MIN_ROWS = "99";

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

  // Two org-admins in the same org/branch — same rationale as the
  // happy-path history spec: distinct user ids satisfy
  // recordSharedViewEvent's "priorAuthor !== actor" gate AND the
  // SSE skip-self filter, both of which are required for admin A's
  // re-save to actually push an event to admin B.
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

  // Seed the shared view authored by admin B so admin A's re-save
  // is treated as a peer edit (priorAuthor=B, actor=A) and triggers
  // the audit row + SSE push that this spec exercises.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org')`,
    [orgId, adminBId, VIEW_NAME, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
  );

  // One subscription so the page renders in a non-empty state.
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Navigate to the Webhook Subscriptions page AND wait for the SSE
// stream to be attached before returning. The waitForResponse must
// be set up BEFORE goto() so we can't miss the stream request that
// fires during the page's mount effect.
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

// Drive admin A's Save dialog to re-save the seeded shared chip with
// new minMb / minRows values. Unlike the helper in the happy-path
// history spec, this version does NOT assert the pre-fill values
// match SEED_* — between the two re-saves in this test the chip's
// hydrated values change (first re-save → POLL_*, second re-save
// reads POLL_*), so a fixed pre-fill assertion would fail on the
// second invocation.
async function reSaveSharedViewAsAdminA(
  page: Page,
  minMb: string,
  minRows: string,
): Promise<number> {
  // Apply the existing chip first so its filters become the live
  // state — without this, clicking Save with an empty filter combo
  // would short-circuit on "Set a sort or filter before saving a
  // view." inside commitSavedView.
  await page.getByTestId(`chip-saved-view-${VIEW_NAME}`).click();
  // Wait for the chip's hydrated filters to land in the toolbar
  // before overwriting them. We don't pin the value — see the
  // function-level comment above.
  await expect(page.getByTestId("input-filter-min-mb")).not.toHaveValue("");

  // Tweak both thresholds so the new save is distinguishable from
  // both the seed and the previous re-save.
  await page.getByTestId("input-filter-min-mb").fill(minMb);
  await page.getByTestId("input-filter-min-rows").fill(minRows);

  await page.getByTestId("button-save-subs-view").click();
  const nameInput = page.getByTestId("input-saved-view-name");
  await expect(nameInput).toBeVisible({ timeout: 5_000 });
  await nameInput.fill(VIEW_NAME);
  const shareCheckbox = page.getByTestId("checkbox-saved-view-share");
  await expect(shareCheckbox).toBeVisible({ timeout: 5_000 });
  if (!(await shareCheckbox.isChecked())) {
    await shareCheckbox.check();
  }
  await expect(shareCheckbox).toBeChecked();

  const upsertResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views")
      && r.request().method() === "POST"
      // Skip the wholesale-replace migration POST (carries `views`
      // array body) — we only care about the single-view upsert.
      && !/\bviews\s*:/.test(r.request().postData() ?? "")
      && /"name"/.test(r.request().postData() ?? ""),
    { timeout: 10_000 },
  );
  await page.getByTestId("button-saved-view-confirm").click();
  const resp = await upsertResp;
  return resp.status();
}

// Init-script body installed on admin B's page BEFORE any
// application code runs. It wraps `window.EventSource` so we can
// (a) keep a Set of every live instance the app constructs, and
// (b) synthesize an `error` event on demand to drive the app's
// onerror handler — the same handler the browser would invoke on a
// real socket drop. We can't simply call `es.close()`: the spec
// guarantees no more events fire after close, so the app's retry
// loop wouldn't kick in.
const SSE_HARNESS = `
(() => {
  const RealES = window.EventSource;
  if (!RealES) return;
  const captured = new Set();
  window.__capturedSSE = captured;
  class WrappedES extends RealES {
    constructor(url, opts) {
      super(url, opts);
      captured.add(this);
    }
    close() {
      captured.delete(this);
      return super.close();
    }
  }
  // Preserve the static readyState constants in case anything reads
  // them off the constructor.
  WrappedES.CONNECTING = RealES.CONNECTING;
  WrappedES.OPEN = RealES.OPEN;
  WrappedES.CLOSED = RealES.CLOSED;
  window.EventSource = WrappedES;
  window.__forceCloseAllSSE = () => {
    let n = 0;
    for (const es of [...captured]) {
      try {
        // Drive the app's onerror handler — it closes the ES, flips
        // sharedSseConnected to false, and schedules an exponential-
        // backoff retry via setTimeout. We invoke .onerror directly
        // (rather than dispatchEvent) because the app sets the
        // handler as a property, which is the only listener.
        if (typeof es.onerror === 'function') {
          es.onerror(new Event('error'));
        } else {
          es.dispatchEvent(new Event('error'));
        }
        n++;
      } catch (_) {}
    }
    captured.clear();
    return n;
  };
})();
`;

test("admin B's audit panel survives an SSE drop and recovers via poll fallback then SSE re-attach", async ({ browser }) => {
  // Total budget: ~10s setup + ~5s SSE attach + ~5s drop + edit +
  // up to 75s poll-fallback wait + up to 20s SSE reconnect wait +
  // edit + ~10s SSE refresh ≈ 130s. Pad to 150s.
  //
  // The SSE reconnect budget was 75s historically because the page
  // sat on the 60s exponential-backoff ceiling after a drop. Task
  // #498 added opportunistic reconnect on browser online/focus
  // events, so the stream now re-attaches within seconds of the
  // network returning — 20s is comfortably enough headroom.
  test.setTimeout(150_000);

  // Two completely independent BrowserContexts — separate cookies,
  // separate localStorage, separate EventSource. Required so the
  // SSE skip-self filter (actorUserId === callerUserId) doesn't
  // silence the conversation: admin A's audit event must flow to
  // admin B's open SSE connection.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  // Install the EventSource harness on admin B's page BEFORE the
  // first navigation — addInitScript runs ahead of any other
  // script in every new document, so the wrapper is in place by
  // the time React mounts WebhookSubscriptions.
  await pageB.addInitScript({ content: SSE_HARNESS });

  try {
    await Promise.all([
      login(pageA, { username: ADMIN_A_USERNAME, password: PASSWORD }),
      login(pageB, { username: ADMIN_B_USERNAME, password: PASSWORD }),
    ]);

    // Admin B opens the page first and waits for the audit panel
    // to hydrate to its empty baseline. Doing this BEFORE admin A's
    // edit means the SSE socket is already attached and the panel
    // is observing it when we drop the connection.
    await openSubscriptionsPage(pageB);
    await expect(pageB.getByTestId("card-shared-view-history")).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      pageB.getByTestId("text-shared-view-history-empty"),
    ).toBeVisible({ timeout: 10_000 });

    // Admin A opens the page in their own context.
    await openSubscriptionsPage(pageA);

    // ── Drop admin B's SSE connection ───────────────────────────
    // Step 1: route any future SSE handshake to abort. This guards
    // against the retry loop sneaking the connection back up while
    // the poll fallback assertion is still pending — without it,
    // the next retry (5s after the first failure) would silently
    // restore SSE and the test would no longer prove the poll
    // fallback path.
    const SSE_URL_RE = /\/public-api\/webhooks\/saved-views\/events\/stream(?:\?|$)/;
    await pageB.route(SSE_URL_RE, (route) => route.abort());

    // Step 2: synthesize an `error` on the live EventSource so the
    // app's onerror handler runs (close + sharedSseConnected=false
    // + schedule retry). The retries that fire afterwards bounce
    // off the route we just installed.
    const closedCount = await pageB.evaluate(
      () => (window as unknown as { __forceCloseAllSSE?: () => number })
        .__forceCloseAllSSE?.() ?? 0,
    );
    expect(closedCount).toBeGreaterThanOrEqual(1);

    // ── First edit: must reach admin B via the 60s REST poll ────
    const status1 = await reSaveSharedViewAsAdminA(
      pageA,
      POLL_MIN_MB,
      POLL_MIN_ROWS,
    );
    expect(status1).toBe(200);

    // The history query's refetchInterval is 60s and the next tick
    // can be up to 60s away from admin A's edit. Allow ~75s before
    // failing — enough headroom for one full poll cycle plus paint.
    const firstAuditRow = pageB
      .locator('[data-testid^="row-shared-view-history-"]')
      .filter({ hasText: VIEW_NAME })
      .first();
    await expect(firstAuditRow).toBeVisible({ timeout: 75_000 });
    await expect(
      firstAuditRow.getByTestId(/^badge-shared-view-history-action-/),
    ).toHaveText(/Updated/i);
    await expect(firstAuditRow).toContainText(ADMIN_A_FULL_NAME);

    // Capture the first row's testid (which encodes the audit event
    // id). We use this to assert the SECOND edit produces a DIFFERENT
    // row, not just a re-render of the first one — proves the panel
    // truly received a fresh event, not a stale cache.
    const firstRowTestId = await firstAuditRow.getAttribute("data-testid");
    expect(firstRowTestId).toMatch(/^row-shared-view-history-/);

    // ── Re-attach SSE: unblock the URL and wait for reconnect ───
    // Set up the response wait BEFORE unrouting so we can't miss
    // the next retry attempt. Historically this had to absorb the
    // 60s exponential-backoff ceiling, but Task #498 added an
    // opportunistic reconnect that re-attaches the stream as soon
    // as the browser fires online/focus — so the next attempt
    // lands within a few seconds of unrouting. 20s is comfortable
    // headroom on CI.
    const sseReconnected = pageB.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/events/stream")
        && r.status() === 200,
      { timeout: 20_000 },
    );
    await pageB.unroute(SSE_URL_RE);
    await sseReconnected;

    // ── Second edit: must reach admin B within ~10s via SSE ─────
    const status2 = await reSaveSharedViewAsAdminA(
      pageA,
      SSE_MIN_MB,
      SSE_MIN_ROWS,
    );
    expect(status2).toBe(200);

    // The post-reconnect edit must produce a NEW audit row within
    // 10s — proving the realtime path is live again, not stuck on
    // the 60s poll cadence. The history list renders newest-first,
    // so the second-edit row (higher event id) appears at the top.
    await expect
      .poll(
        async () =>
          await pageB
            .locator('[data-testid^="row-shared-view-history-"]')
            .filter({ hasText: VIEW_NAME })
            .count(),
        { timeout: 10_000 },
      )
      .toBeGreaterThanOrEqual(2);

    const newestRowTestId = await pageB
      .locator('[data-testid^="row-shared-view-history-"]')
      .filter({ hasText: VIEW_NAME })
      .first()
      .getAttribute("data-testid");
    // A different testid proves the panel received a brand-new
    // audit event, not a re-render of the first one.
    expect(newestRowTestId).not.toBe(firstRowTestId);
    expect(newestRowTestId).toMatch(/^row-shared-view-history-/);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
