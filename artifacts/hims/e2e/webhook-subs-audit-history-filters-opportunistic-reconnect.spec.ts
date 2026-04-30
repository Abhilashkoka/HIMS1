import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the opportunistic reconnect path on the
// `/audit-history/filters/stream` SSE channel (Task #616). The
// neighbouring spec `webhook-subs-shared-view-history-filter-sync`
// proves the steady-state cross-tab sync; this spec proves the fast
// path admins coming back from a long offline stretch take.
//
// What this spec proves end-to-end:
//   1. After the SSE drops, the opportunistic listeners for
//      `window.online` and `document.visibilitychange` short-circuit
//      the exponential-backoff timer and re-attach the stream within
//      ~5s of the dispatched signal — well under the 60s backoff
//      ceiling AND well under the next scheduled retry (≥15s away
//      by the time we dispatch).
//   2. Once reconnected, peer-driven filter PUTs flow over the
//      freshly re-attached stream as normal — session B's input
//      reflects session A's edit within seconds.
//
// The peer PUT happens AFTER the stream reconnects; the in-memory
// realtime channel does not buffer events for absent listeners.
//
// Per-admin scope: the audit-history-filters channel filters to
// (orgId, userId) so only the SAME admin's other tabs see the
// change. We use a single admin signed into TWO independent
// BrowserContexts ("same admin, two devices").

const TAG = `wafoc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";

interface ScenarioFixture {
  orgId: number;
  branchId: number;
  adminId: number;
  adminUsername: string;
  syncedViewName: string;
}

const fixtures: Record<string, ScenarioFixture> = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

const SCENARIOS: ReadonlyArray<{
  label: string;
  dispatch: (page: Page) => Promise<void>;
}> = [
  {
    label: "online",
    dispatch: async (page: Page) => {
      await page.evaluate(() => {
        window.dispatchEvent(new Event("online"));
      });
    },
  },
  {
    label: "visibilitychange",
    dispatch: async (page: Page) => {
      await page.evaluate(() => {
        const setVis = (value: "hidden" | "visible") => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => value,
          });
        };
        setVis("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        setVis("visible");
        document.dispatchEvent(new Event("visibilitychange"));
      });
    },
  },
];

test.beforeAll(async () => {
  // Pre-create tables the audit panel touches on mount so the
  // first SSE/REST hits don't race the route's lazy bootstrap.
  // The schemas mirror artifacts/api-server/src/services/public-api/
  // — if those change, the route bootstrap is authoritative and
  // this CREATE IF NOT EXISTS is a no-op.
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

  for (const scenario of SCENARIOS) {
    const tag = `${TAG}${scenario.label.slice(0, 3)}`;
    const [{ id: orgId }] = await q<{ id: number }>(
      `INSERT INTO auth_organizations (name, short_code, is_active)
       VALUES ($1, $2, true) RETURNING id`,
      [`${tag} Org`, `${tag.slice(0, 12)}o`],
    );
    const [{ id: branchId }] = await q<{ id: number }>(
      `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
       VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
      [orgId, `${tag}-br`, `${tag} branch`],
    );
    const adminUsername = `${tag}-admin`;
    const [{ id: adminId }] = await q<{ id: number }>(
      `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
       VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
      [orgId, adminUsername, PASSWORD_HASH, `${tag} Admin`, branchId],
    );
    fixtures[scenario.label] = {
      orgId, branchId, adminId, adminUsername,
      syncedViewName: `Reconnect ${tag}`,
    };
  }
});

test.afterAll(async () => {
  try {
    for (const fx of Object.values(fixtures)) {
      await q(
        `DELETE FROM webhook_audit_history_filters WHERE org_id = $1`,
        [fx.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fx.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_shared_view_events WHERE org_id = $1`,
        [fx.orgId],
      ).catch(() => undefined);
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fx.adminId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fx.adminId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fx.adminId]).catch(() => undefined);
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fx.branchId]).catch(() => undefined);
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fx.orgId]).catch(() => undefined);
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
}

// The audit-filters stream useEffect gates on `auditFiltersHydrated`,
// which only flips true after the mount-time GET on
// `/audit-history/filters` resolves. Wait for the GET first, then
// the stream attach, so the SSE state is observable.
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

// Filtered to /audit-history/filters/stream only so forcing an
// error doesn't also trip the saved-views or subscriptions streams'
// opportunistic paths and cloud the signal.
const SSE_HARNESS = `
(() => {
  const RealES = window.EventSource;
  if (!RealES) return;
  const captured = new Set();
  class WrappedES extends RealES {
    constructor(url, opts) {
      super(url, opts);
      if (typeof url === 'string'
          && url.indexOf('/audit-history/filters/stream') >= 0) {
        captured.add(this);
      }
    }
    close() {
      captured.delete(this);
      return super.close();
    }
  }
  WrappedES.CONNECTING = RealES.CONNECTING;
  WrappedES.OPEN = RealES.OPEN;
  WrappedES.CLOSED = RealES.CLOSED;
  window.EventSource = WrappedES;
  window.__forceCloseAllSSE = () => {
    let n = 0;
    for (const es of [...captured]) {
      try {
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

for (const scenario of SCENARIOS) {
  test(`opportunistic reconnect via ${scenario.label} re-attaches the audit-filters stream within ~5s of the signal — well under the 60s backoff ceiling — and the next peer PUT reaches session B over the live stream`, async ({ browser }) => {
    test.setTimeout(120_000);

    const fx = fixtures[scenario.label];
    expect(fx).toBeTruthy();

    const ctxA: BrowserContext = await browser.newContext();
    const ctxB: BrowserContext = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await pageB.addInitScript({ content: SSE_HARNESS });

    try {
      await Promise.all([
        login(pageA, fx.adminUsername),
        login(pageB, fx.adminUsername),
      ]);

      await openSubscriptionsPage(pageB);
      const viewNameInputB = pageB.getByTestId("input-shared-view-history-name");
      await expect(viewNameInputB).toBeVisible({ timeout: 10_000 });
      await expect(viewNameInputB).toHaveValue("");

      await openSubscriptionsPage(pageA);
      await expect(pageA.getByTestId("input-shared-view-history-name"))
        .toHaveValue("");

      // ── Drop session B's audit-filters stream ───────────────────
      // (a) abort future handshakes so timer-driven retries bounce
      //     off and the backoff grows past the 5s base before we
      //     dispatch our opportunistic signal.
      // (b) synthesize an error on the live ES so the app's onerror
      //     runs (close + isConnected=false + schedule retry).
      const SSE_URL_RE = /\/public-api\/webhooks\/audit-history\/filters\/stream(?:\?|$)/;
      await pageB.route(SSE_URL_RE, (route) => route.abort());
      const closedCount = await pageB.evaluate(
        () => (window as unknown as { __forceCloseAllSSE?: () => number })
          .__forceCloseAllSSE?.() ?? 0,
      );
      expect(closedCount).toBeGreaterThanOrEqual(1);

      // Wait 17s so the next timer-driven retry is ≥18s away. A
      // sub-5s reconnect after dispatch is therefore unambiguously
      // attributable to the opportunistic path.
      await pageB.waitForTimeout(17_000);

      // ── Re-attach SSE: unblock route FIRST, then dispatch ───────
      await pageB.unroute(SSE_URL_RE);

      const RECONNECT_BUDGET_MS = 6_000;
      const sseReconnected = pageB.waitForResponse(
        (r) =>
          r.url().includes("/public-api/webhooks/audit-history/filters/stream")
          && r.status() === 200,
        { timeout: 5_000 },
      );
      const dispatchStartedAt = Date.now();
      await scenario.dispatch(pageB);
      await sseReconnected;
      const reconnectMs = Date.now() - dispatchStartedAt;
      expect(
        reconnectMs,
        `dispatch → SSE reconnect should be ≤ ${RECONNECT_BUDGET_MS}ms (target ~5s); was ${reconnectMs}ms`,
      ).toBeLessThanOrEqual(RECONNECT_BUDGET_MS);

      // ── Now that B is reconnected, A types a filter ─────────────
      // The realtime channel is fire-and-forget; the in-memory
      // emitter does not buffer events for absent listeners. So the
      // peer PUT has to happen AFTER B is back, and what we're
      // verifying is "the freshly re-attached stream actually
      // delivers live events" (the post-reconnect happy-path).
      const settledPut = pageA.waitForResponse(
        (r) => {
          if (!r.url().includes("/api/public-api/webhooks/audit-history/filters"))
            return false;
          if (r.request().method() !== "PUT") return false;
          const body = r.request().postData() ?? "";
          return body.includes(`"viewName":"${fx.syncedViewName}"`);
        },
        { timeout: 15_000 },
      );
      await pageA
        .getByTestId("input-shared-view-history-name")
        .fill(fx.syncedViewName);
      const putResp = await settledPut;
      expect(putResp.status()).toBe(200);

      await expect(viewNameInputB).toHaveValue(fx.syncedViewName, {
        timeout: 5_000,
      });
      await expect(
        pageB.getByTestId("button-shared-view-history-clear-filters"),
      ).toBeVisible({ timeout: 5_000 });
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
}
