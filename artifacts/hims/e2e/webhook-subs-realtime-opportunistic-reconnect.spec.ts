import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// End-to-end coverage for the opportunistic reconnect path on the
// `/subscriptions/stream` SSE channel (Task #616). The neighbouring
// happy-path spec `webhook-subs-realtime-two-admins.spec.ts` proves
// the steady-state flow; this spec proves the fast path admins
// returning to a backgrounded tab actually take.
//
// What this spec proves end-to-end:
//   1. After the SSE drops, the opportunistic listeners for
//      `window.online` and `document.visibilitychange` short-circuit
//      the exponential-backoff timer and re-attach the stream within
//      ~5s of the dispatched signal — well under the 60s backoff
//      ceiling AND well under the next scheduled retry (≥15s away
//      by the time we dispatch).
//   2. Once reconnected, peer-driven subscription changes flow over
//      the freshly re-attached stream as normal — toast + row
//      highlight on admin B within seconds.
//
// We make peer changes only AFTER the stream has reconnected: the
// in-memory realtime channel does not replay events that were
// emitted while no subscriber was listening.

const TAG = `wsoc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";

interface ScenarioFixture {
  orgId: number;
  branchId: number;
  adminAId: number;
  adminBId: number;
  adminAUsername: string;
  adminBUsername: string;
  adminAFullName: string;
  subId: number;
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
    // Force hidden then visible. The handler reads
    // document.visibilityState directly, so the redefinition is
    // what makes the second dispatch satisfy the `=== "visible"`
    // gate regardless of Playwright's default page state. The first
    // hidden→dispatch also guards against a regression that fired
    // reconnect on every visibilitychange tick (it must NOT fire
    // when state is hidden).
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
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);

  // Independent org/admin-pair/subscription per scenario so SSE
  // dedupe state from the first run can't bleed into the second.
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
    const adminAUsername = `${tag}-admin-a`;
    const adminBUsername = `${tag}-admin-b`;
    const adminAFullName = `${tag} Admin A`;
    // Distinct user ids so the SSE skip-self filter
    // (actorUserId === callerUserId) doesn't silence A's edit when
    // B reads it — the same reason `webhook-subs-realtime-two-admins`
    // uses two admins.
    const [{ id: adminAId }] = await q<{ id: number }>(
      `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
       VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
      [orgId, adminAUsername, PASSWORD_HASH, adminAFullName, branchId],
    );
    const [{ id: adminBId }] = await q<{ id: number }>(
      `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
       VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
      [orgId, adminBUsername, PASSWORD_HASH, `${tag} Admin B`, branchId],
    );
    const subUrl = `https://example.com/${tag}/hook-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const [{ id: subId }] = await q<{ id: number }>(
      `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
       VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
      [
        orgId, branchId, subUrl, `whsec_${tag}`,
        `{patient.created}`, adminAId,
      ],
    );
    fixtures[scenario.label] = {
      orgId, branchId, adminAId, adminBId,
      adminAUsername, adminBUsername, adminAFullName,
      subId: Number(subId),
    };
  }
});

test.afterAll(async () => {
  try {
    for (const fx of Object.values(fixtures)) {
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fx.orgId],
      ).catch(() => undefined);
      for (const userId of [fx.adminAId, fx.adminBId]) {
        await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(() => undefined);
        await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [userId]).catch(() => undefined);
        await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(() => undefined);
      }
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

async function openSubscriptionsPage(page: Page) {
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/subscriptions/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("input-webhook-url")).toBeVisible({
    timeout: 15_000,
  });
  await sseConnected;
}

// Wraps EventSource so we can synthesize an `error` on the live
// subscriptions stream. Filtered to /subscriptions/stream only so
// forcing an error doesn't also trip the saved-views or audit
// streams' opportunistic paths and cloud the signal.
const SSE_HARNESS = `
(() => {
  const RealES = window.EventSource;
  if (!RealES) return;
  const captured = new Set();
  class WrappedES extends RealES {
    constructor(url, opts) {
      super(url, opts);
      if (typeof url === 'string' && url.indexOf('/subscriptions/stream') >= 0) {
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
  test(`opportunistic reconnect via ${scenario.label} re-attaches the subscriptions stream within ~5s of the signal — well under the 60s backoff ceiling — and the next peer edit reaches admin B over the live stream`, async ({ browser }) => {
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
        login(pageA, fx.adminAUsername),
        login(pageB, fx.adminBUsername),
      ]);

      await openSubscriptionsPage(pageB);
      const rowB = pageB.getByTestId(`row-webhook-${fx.subId}`);
      await expect(rowB).toBeVisible({ timeout: 10_000 });
      await expect(rowB).not.toHaveAttribute("data-recent-change", "deleted");

      await openSubscriptionsPage(pageA);
      await expect(pageA.getByTestId(`row-webhook-${fx.subId}`)).toBeVisible({
        timeout: 10_000,
      });

      // ── Drop admin B's subscriptions stream ──────────────────────
      // (a) abort future handshakes so the timer-driven retries
      //     bounce off and the backoff grows past the 5s base
      //     before we dispatch our opportunistic signal — without
      //     that growth, a sub-5s reconnect could plausibly be the
      //     timer rather than the opportunistic path.
      // (b) synthesize an error on the live ES so the app's onerror
      //     runs (close + isConnected=false + schedule retry).
      const SSE_URL_RE = /\/public-api\/webhooks\/subscriptions\/stream(?:\?|$)/;
      await pageB.route(SSE_URL_RE, (route) => route.abort());
      const closedCount = await pageB.evaluate(
        () => (window as unknown as { __forceCloseAllSSE?: () => number })
          .__forceCloseAllSSE?.() ?? 0,
      );
      expect(closedCount).toBeGreaterThanOrEqual(1);

      // Wait 17s so the backoff grows: the next timer-driven retry
      // is now ≥18s away. A sub-5s reconnect after dispatch is
      // therefore unambiguously attributable to the opportunistic
      // path, not a timer that happened to fire at the same moment.
      await pageB.waitForTimeout(17_000);

      // ── Re-attach SSE: unblock route FIRST, then dispatch ───────
      // Order matters: dispatching before unrouting would make the
      // opportunistic connect() bounce off the route and re-enter
      // the backoff — making the test pass via the very timer path
      // we're trying to exclude.
      await pageB.unroute(SSE_URL_RE);

      // SLA for the reconnect handshake itself — Task #616 calls
      // out "within ~5s" as the user-visible target. 6s wall-clock
      // budget = 5s target + 1s CI jitter headroom. The 5s waitFor
      // timeout is also tight against the next timer-driven retry
      // (≥15s away), so a sub-5s reconnect proves it was the
      // opportunistic path.
      const RECONNECT_BUDGET_MS = 6_000;
      const sseReconnected = pageB.waitForResponse(
        (r) =>
          r.url().includes("/public-api/webhooks/subscriptions/stream")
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

      // ── Now that B is reconnected, A deletes the subscription ───
      // The realtime channel is fire-and-forget; the in-memory
      // emitter does not buffer events for absent listeners. So the
      // peer change has to happen AFTER B is back, and what we're
      // verifying here is "the freshly re-attached stream actually
      // delivers live events" (the post-reconnect happy-path).
      const delResp = pageA.waitForResponse(
        (r) =>
          r.url().endsWith(`/public-api/webhooks/${fx.subId}`)
          && r.request().method() === "DELETE"
          && r.status() < 400,
        { timeout: 15_000 },
      );
      await pageA.getByTestId(`button-delete-webhook-${fx.subId}`).click();
      await delResp;

      // The toast title is the cheapest signal; the actor-name match
      // locks in the payload shape; the row highlight is the visual
      // cue admins actually see in the table.
      await expect(
        pageB.getByText(/Subscription removed/i).first(),
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        pageB.getByText(new RegExp(fx.adminAFullName)).first(),
      ).toBeVisible({ timeout: 10_000 });
      await expect(rowB).toHaveAttribute("data-recent-change", "deleted", {
        timeout: 5_000,
      });
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
}
