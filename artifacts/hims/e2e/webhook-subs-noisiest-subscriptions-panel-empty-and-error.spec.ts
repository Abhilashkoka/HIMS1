import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #936 — empty- and error-state coverage for the "Noisiest
// subscriptions" panel on the admin Webhooks page (Task #271).
//
// The sibling spec
// (`webhook-subs-noisiest-subscriptions-panel.spec.ts`) already
// covers the visible-with-rows path and the disappears-when-the-
// warning-clears path. The remaining two rendered branches —
//
//   • `text-retention-top-bytes-empty` — warning is tripped (so the
//     panel renders) but the org's subscriptions hold zero un-purged
//     bytes. This is reachable in the wild whenever another org is
//     pushing the *global* bytesHeld figure past the threshold while
//     our own org's deliveries are clean.
//
//   • `text-retention-top-bytes-error` — the org-scoped
//     `/public-api/webhooks/top-bytes-held` endpoint failed (500,
//     network blip, etc.). The panel must still render under the
//     warning and surface a destructive-tone message rather than a
//     silently-empty list.
//
// — only had `data-testid` hooks. A regression that swaps these
// branches (e.g. rendering empty on error or vice versa, or hiding
// the panel entirely on error) would not be caught today.
//
// Strategy
// --------
// Drive both branches purely through Playwright `page.route`
// interception so this spec touches NO global state that other
// suites (notably the sibling Noisiest-subscriptions visible-with-
// rows spec, which asserts global `bytesHeld <= threshold` after
// clearing its own seed) could race with us on:
//
//   • `/public-api/webhooks/retention-stats` — pass the real
//     response through but rewrite `bytesHeld` /
//     `bytesHeldWarnThreshold` so the warning is tripped from the
//     React app's POV. We rewrite rather than synthesise from
//     scratch so the rest of the (large, evolving) payload stays
//     truthful and we don't have to mirror unrelated fields like
//     `recentTicks` here.
//   • `/public-api/webhooks/top-bytes-held` — fulfil with the
//     specific empty / error shape under test.
//
// We DO NOT mutate `webhook_purge_settings.body_bytes_warn_override`
// or seed any `webhook_deliveries` rows — both are global / cross-
// org state. The only DB writes are an isolated org/branch/admin
// user used for login, all torn down in afterAll.

const TAG = `whnpe${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — matches the neighbouring
// webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Synthetic warning values stamped onto the rewritten retention-
// stats payload. The exact numbers are arbitrary — the React app
// only cares that bytesHeldWarnThreshold > 0 and
// bytesHeld > bytesHeldWarnThreshold (see `bytesHeldOverThreshold`
// in WebhookSubscriptions.tsx).
const SYNTHETIC_BYTES_HELD = 10 * 1024 * 1024;
const SYNTHETIC_BYTES_HELD_WARN_THRESHOLD = 1024;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

// Run the empty- and error-state tests serially so they share the
// single seeded admin user. The branches under test are independent,
// but per-test login + user creation churn would dominate runtime
// without buying any extra coverage.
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

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.afterAll(async () => {
  try {
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]).catch(
        () => undefined,
      );
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [
        fixtures.branchId,
      ]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [
        fixtures.orgId,
      ]).catch(() => undefined);
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
});

// Shared matchers, hoisted to module scope so the same reference
// can be passed to both `page.route` and `page.unroute`. Playwright
// matches handlers by reference identity for non-string matchers,
// so a fresh inline regex per test would silently leak the route
// into the next one and the `route.fallback()` chain in the
// retention-stats handler would short-circuit on stale state.
const TOP_BYTES_HELD_URL = /\/public-api\/webhooks\/top-bytes-held(?:\?|$)/;
const RETENTION_STATS_URL =
  /\/public-api\/webhooks\/retention-stats(?:\?|$)/;

// Pass the real /retention-stats response through but rewrite the
// two fields the panel's visibility gate keys off, so the React
// app sees the warning tripped without us having to maintain a
// hand-rolled mock of the (large, frequently-evolving) retention-
// stats payload. If the upstream call fails or returns something
// unparseable, we fall back to a minimal synthesised payload so
// the test still drives the panel into the warning state — the
// branches under test are about how the inner list renders, not
// about every field on the parent card.
async function installRetentionStatsTripOverride(
  page: import("@playwright/test").Page,
): Promise<void> {
  await page.route(RETENTION_STATS_URL, async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    const upstream = await route.fetch().catch(() => null);
    let body: Record<string, unknown> = {};
    if (upstream) {
      const json = await upstream.json().catch(() => null);
      if (json && typeof json === "object") {
        body = { ...(json as Record<string, unknown>) };
      }
    }
    body.bytesHeld = SYNTHETIC_BYTES_HELD;
    body.bytesHeldWarnThreshold = SYNTHETIC_BYTES_HELD_WARN_THRESHOLD;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
}

test("Noisiest subscriptions panel renders the empty state when the warning is tripped but our org holds no bytes", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Trip the warning purely via response rewriting — no DB writes
  // to webhook_purge_settings or webhook_deliveries, so this spec
  // can never race with a sibling spec that asserts on the real
  // global bytesHeld figure.
  await installRetentionStatsTripOverride(page);

  // Empty branch: warning is tripped but the org-scoped
  // /top-bytes-held returns no rows. Reachable in production
  // whenever another org's deliveries push the global figure over
  // the threshold while our org's are clean. Pinned to GET because
  // the path could in theory serve other verbs in future and we
  // only want to override the read.
  await page.route(TOP_BYTES_HELD_URL, async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ limit: 5, rows: [] }),
    });
  });

  // Wait for the rewritten retention-stats response so we know the
  // visibility gate flipped before asserting on the panel — same
  // defence as the sibling spec against "the seed didn't take" red
  // herrings.
  const retentionResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/retention-stats") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  const retention = await retentionResp;
  const retentionJson = (await retention.json().catch(() => null)) as
    | { bytesHeld?: number; bytesHeldWarnThreshold?: number }
    | null;
  expect(retentionJson?.bytesHeldWarnThreshold).toBe(
    SYNTHETIC_BYTES_HELD_WARN_THRESHOLD,
  );
  expect(retentionJson?.bytesHeld ?? 0).toBeGreaterThan(
    SYNTHETIC_BYTES_HELD_WARN_THRESHOLD,
  );

  const panel = page.getByTestId("block-retention-top-bytes-held");
  await expect(panel).toBeVisible({ timeout: 15_000 });

  // Empty branch: the muted-tone empty message renders, and the
  // rows list / error message branches do not. Asserting on the
  // negatives too pins down which branch was taken — a future
  // refactor that rendered both empty and a stale row list at the
  // same time would otherwise pass the positive-only assertion.
  await expect(
    page.getByTestId("text-retention-top-bytes-empty"),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByTestId("text-retention-top-bytes-empty"),
  ).toContainText(/no subscriptions/i);
  await expect(
    page.getByTestId("list-retention-top-bytes-held"),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("text-retention-top-bytes-error"),
  ).toHaveCount(0);

  await page.unroute(TOP_BYTES_HELD_URL);
  await page.unroute(RETENTION_STATS_URL);
});

test("Noisiest subscriptions panel renders the error state when /top-bytes-held fails", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  await installRetentionStatsTripOverride(page);

  // Intercept GET /top-bytes-held with a 500 to force the
  // useQuery into `isError`. The panel itself must still mount
  // (gated on retention-stats, not on the noisiest query), and
  // the destructive-tone error message must replace the rows
  // list.
  await page.route(TOP_BYTES_HELD_URL, async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "synthetic top-bytes-held failure" }),
    });
  });

  const retentionResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/retention-stats") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  const retention = await retentionResp;
  const retentionJson = (await retention.json().catch(() => null)) as
    | { bytesHeld?: number; bytesHeldWarnThreshold?: number }
    | null;
  expect(retentionJson?.bytesHeldWarnThreshold).toBe(
    SYNTHETIC_BYTES_HELD_WARN_THRESHOLD,
  );
  expect(retentionJson?.bytesHeld ?? 0).toBeGreaterThan(
    SYNTHETIC_BYTES_HELD_WARN_THRESHOLD,
  );

  const panel = page.getByTestId("block-retention-top-bytes-held");
  await expect(panel).toBeVisible({ timeout: 15_000 });

  // Error branch: the destructive-tone "Failed to load…" message
  // renders, and neither the rows list nor the empty-state message
  // do. The rows-list / empty-state negatives matter because a
  // regression that swapped the error/empty branches would still
  // pass a positive-only `text-retention-top-bytes-error` check
  // if the empty branch quietly rendered alongside it.
  await expect(
    page.getByTestId("text-retention-top-bytes-error"),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByTestId("text-retention-top-bytes-error"),
  ).toContainText(/failed to load/i);
  await expect(
    page.getByTestId("list-retention-top-bytes-held"),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("text-retention-top-bytes-empty"),
  ).toHaveCount(0);

  await page.unroute(TOP_BYTES_HELD_URL);
  await page.unroute(RETENTION_STATS_URL);
});
