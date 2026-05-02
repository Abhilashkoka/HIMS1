import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #882 — end-to-end coverage for the "Noisiest subscriptions" panel
// on the admin Webhooks page (Task #271). The underlying service helper
// (`getTopBytesHeldSubscriptions`) is already unit-covered, but the
// React rendering itself — the visibility gate on
// `bytesHeld > bytesHeldWarnThreshold`, the row layout that shows the
// subscription URL + ~bytes total, and the "panel disappears once the
// warning clears" branch — only had data-testid hooks. A future
// refactor that severs the panel from the warning state (e.g. always-
// renders or always-hides) would slip past the unit suite.
//
// What this spec proves end-to-end:
//   1. Seeding a webhook subscription whose deliveries push the
//      org-wide bytesHeld figure past the configured warning threshold
//      makes `block-retention-top-bytes-held` render. The seeded
//      subscription appears in the list with its URL and a ~byte
//      total derived from `octet_length(response_body) +
//      octet_length(response_headers::text)`.
//   2. Once the seeded delivery's response_body + response_headers are
//      cleared (simulating a successful retention purge tick), the
//      org-wide bytesHeld drops back below the threshold and the
//      panel — together with the warning banner above it — disappears
//      on the next page load.
//
// Implementation notes:
//   - The bytes-warn threshold is a singleton row in
//     `webhook_purge_settings`. We snapshot the existing
//     `body_bytes_warn_override` value in beforeAll and restore it
//     in afterAll so leftover state from this suite cannot poison
//     neighbouring specs.
//   - The override resolver caches values for 30s per process. Setting
//     the override via the PATCH endpoint clears that cache server-
//     side (`bytesWarnOverrideCache = null` in
//     `setBytesHeldWarnOverride`), so by driving the configuration
//     through HTTP rather than a raw UPDATE we avoid a flaky 30s wait
//     for the next read to pick up our value.
//   - Only the seeded org's subscription should appear in the list
//     because `getTopBytesHeldSubscriptions` is org-scoped via the
//     join on `webhook_subscriptions.org_id`. We still pin the row
//     assertion by the subscription id so a noisy dev DB cannot
//     satisfy the test accidentally.

const TAG = `whnp${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — matches the neighbouring
// webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Threshold the test pins to. 1024 is the lower bound enforced by
// `setBytesHeldWarnOverride` (`MIN_BODY_BYTES_WARN_OVERRIDE`). Pinning
// to that minimum lets a relatively small seeded body (~5KB) cleanly
// exceed it without depending on whatever the dev DB already holds in
// other orgs' deliveries — those rows live in different orgs but they
// also contribute to the *global* bytesHeld figure that drives the
// banner visibility gate, so we want the threshold low enough that
// "our seeded body alone" is plenty.
const THRESHOLD_BYTES = 1024;

// Distinctive response body so the panel's URL/byte assertions
// indirectly verify the right delivery contributed the bytes. ~5 KB
// of payload + a JSON headers object is comfortably above the 1024
// threshold even on a noisy shared DB.
const RESPONSE_BODY = "X".repeat(5 * 1024);
const RESPONSE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "x-request-id": `req-${TAG}`,
};

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  subscriptionId?: number;
  deliveryId?: number;
  // Snapshot of the singleton `webhook_purge_settings` row prior to
  // this suite running. Restored verbatim in afterAll so leftover
  // state cannot poison neighbouring tests that read the same row.
  purgeSettingsExisted?: boolean;
  prevBodyBytesWarnOverride?: number | string | null;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The webhooks endpoint bootstraps these tables lazily on first
  // request, but the SQL seed below has to find them already present.
  // Mirroring the production schema keeps the seed safe to run on a
  // brand-new DB.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id BIGSERIAL PRIMARY KEY,
      subscription_id BIGINT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL, event_type TEXT NOT NULL, payload JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, response_code INTEGER,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      delivered_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      request_body TEXT, response_body TEXT, response_headers JSONB
    );
    CREATE TABLE IF NOT EXISTS webhook_purge_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      delivery_body_batch_override INTEGER,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by INTEGER,
      CONSTRAINT webhook_purge_settings_singleton CHECK (id = 1)
    );
  `);
  await q(`
    ALTER TABLE webhook_purge_settings
      ADD COLUMN IF NOT EXISTS body_bytes_warn_override BIGINT;
  `);
  await q(`
    INSERT INTO webhook_purge_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  `);

  // Snapshot the existing override so afterAll can restore it. The
  // dev DB may already have a real override written by an admin (or
  // by a previous test that crashed before cleanup) — we don't want
  // to clobber it.
  const existing = await q<{ body_bytes_warn_override: number | string | null }>(
    `SELECT body_bytes_warn_override FROM webhook_purge_settings WHERE id = 1`,
  );
  fixtures.purgeSettingsExisted = existing.length > 0;
  fixtures.prevBodyBytesWarnOverride = existing[0]?.body_bytes_warn_override ?? null;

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

  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions
       (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [
      orgId,
      branchId,
      `https://example.invalid/${TAG}/noisy-hook`,
      `whsec_${TAG}`,
      `{patient.created}`,
      userId,
    ],
  );
  fixtures.subscriptionId = subscriptionId;

  // Seed a single delivered row with a sizeable response body +
  // allow-listed headers so this subscription's bytes_held comfortably
  // exceeds the 1024-byte threshold we configure in the test. The
  // service's HAVING clause filters out subscriptions whose stored
  // body+headers sum to 0, so we explicitly populate both columns.
  const [{ id: deliveryId }] = await q<{ id: number }>(
    `INSERT INTO webhook_deliveries
       (subscription_id, event_id, event_type, payload, status, attempts,
        response_code, response_body, response_headers, delivered_at, created_at)
     VALUES ($1, $2, $3, $4::jsonb, 'delivered', 1, 200, $5, $6::jsonb, NOW(), NOW())
     RETURNING id`,
    [
      subscriptionId,
      `evt_${TAG}`,
      "patient.created",
      JSON.stringify({ patientId: 1, name: "E2E Patient" }),
      RESPONSE_BODY,
      JSON.stringify(RESPONSE_HEADERS),
    ],
  );
  fixtures.deliveryId = deliveryId;
});

test.afterAll(async () => {
  try {
    if (fixtures.deliveryId) {
      await q(`DELETE FROM webhook_deliveries WHERE id = $1`, [
        fixtures.deliveryId,
      ]).catch(() => undefined);
    }
    if (fixtures.subscriptionId) {
      await q(`DELETE FROM webhook_subscriptions WHERE id = $1`, [
        fixtures.subscriptionId,
      ]).catch(() => undefined);
    }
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

    // Restore the singleton purge-settings row to whatever was there
    // pre-test. We only ever touch `body_bytes_warn_override`, but
    // restoring via UPDATE keeps `delivery_body_batch_override` and
    // friends intact for any neighbouring suite that depends on them.
    if (fixtures.purgeSettingsExisted) {
      await q(
        `UPDATE webhook_purge_settings
            SET body_bytes_warn_override = $1,
                updated_at = NOW()
          WHERE id = 1`,
        [fixtures.prevBodyBytesWarnOverride],
      ).catch(() => undefined);
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
});

test("Noisiest subscriptions panel renders the seeded over-threshold subscription and disappears once the warning clears", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Drive the threshold via the public-api PATCH endpoint instead of a
  // raw UPDATE: the service-side setter clears the 30s
  // `bytesWarnOverrideCache` on success, so the next retention-stats
  // GET picks up our value immediately without a flaky wait. We POST
  // through the page's own fetch so the auth Bearer header is the
  // exact one the React app would send (sourced from the
  // `hims_access_token` localStorage entry that AuthContext writes).
  const patchStatus = await page.evaluate(
    async ({ override }) => {
      const token = window.localStorage.getItem("hims_access_token");
      const r = await fetch(
        "/api/public-api/webhooks/bytes-warn-threshold-setting",
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ override }),
        },
      );
      return r.status;
    },
    { override: THRESHOLD_BYTES },
  );
  expect(patchStatus, "PATCH bytes-warn-threshold-setting should succeed").toBe(
    200,
  );

  // ── 1. Panel renders with our seeded subscription ────────────────────
  // Wait for the retention-stats response so we can assert against the
  // exact payload that drives the visibility gate. The component
  // computes `bytesHeldOverThreshold` from
  // `bytesHeld > bytesHeldWarnThreshold`, so we sanity-check both
  // values came back the way the seed expects before asserting on the
  // rendered DOM — that way a future bug that rendered the panel in
  // the wrong state is reported as the panel-vs-data drift it is,
  // not as a "the seed didn't take" red herring.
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
  expect(
    retentionJson?.bytesHeldWarnThreshold,
    "PATCH override should be reflected in the retention-stats payload",
  ).toBe(THRESHOLD_BYTES);
  expect(
    retentionJson?.bytesHeld ?? 0,
    "seeded delivery body should push global bytesHeld over the configured threshold",
  ).toBeGreaterThan(THRESHOLD_BYTES);

  // The panel itself is gated on the same `bytesHeld >
  // bytesHeldWarnThreshold` check — assert it rendered.
  const panel = page.getByTestId("block-retention-top-bytes-held");
  await expect(panel).toBeVisible({ timeout: 15_000 });
  await expect(panel).toContainText(/Noisiest subscriptions/i);

  // The seeded subscription must appear as a row pinned by id, not by
  // "any row" — a noisy dev DB might surface other rows alongside ours
  // (subscriptions in different orgs are filtered out by the org-
  // scoped service query, but a previous failed test in this same org
  // could leave fixtures behind). The id-anchored testid is the
  // contract the panel exposes for exactly this reason.
  const seededRow = page.getByTestId(
    `row-retention-top-bytes-held-${fixtures.subscriptionId!}`,
  );
  await expect(seededRow).toBeVisible({ timeout: 10_000 });

  // The row's URL cell renders the literal subscription URL (so admins
  // can spot the offending integration at a glance) and the byte
  // amount cell renders a humanised "~<n> <unit>" label. The exact
  // unit / decimals come from `formatBytes` and depend on the seeded
  // payload size, so we assert on a forgiving regex (KB/MB) rather
  // than pinning to a specific string.
  await expect(
    page.getByTestId(`text-retention-top-bytes-url-${fixtures.subscriptionId!}`),
  ).toHaveText(`https://example.invalid/${TAG}/noisy-hook`);
  await expect(
    page.getByTestId(
      `text-retention-top-bytes-amount-${fixtures.subscriptionId!}`,
    ),
  ).toHaveText(/^~\d+(?:\.\d+)?\s+(?:B|KB|MB|GB|TB)$/);

  // ── 2. Clearing the bytes makes the panel disappear ─────────────────
  // Simulate a successful retention purge tick: NULL out the response
  // body + headers on our seeded delivery. The bytesHeld figure is
  // computed live from `octet_length(response_body) +
  // octet_length(response_headers::text)`, so wiping both columns
  // immediately drops our org's contribution to 0. The page polls
  // every 60s, but reloading triggers a fresh fetch which is enough
  // to anchor the assertion without depending on the polling cadence.
  await q(
    `UPDATE webhook_deliveries
        SET response_body = NULL, response_headers = NULL
      WHERE id = $1`,
    [fixtures.deliveryId],
  );

  const retentionRespAfter = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/retention-stats") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.reload();
  const retentionAfter = await retentionRespAfter;
  const retentionAfterJson = (await retentionAfter.json().catch(() => null)) as
    | { bytesHeld?: number; bytesHeldWarnThreshold?: number }
    | null;
  // Sanity: our purge took. The threshold is unchanged and the
  // global bytesHeld is now no longer above it. We only assert on
  // "<= threshold" rather than "exactly 0" because a parallel suite
  // could in principle write its own delivery rows in between, but
  // either way the visibility gate must flip false.
  expect(retentionAfterJson?.bytesHeldWarnThreshold).toBe(THRESHOLD_BYTES);
  expect(retentionAfterJson?.bytesHeld ?? 0).toBeLessThanOrEqual(
    THRESHOLD_BYTES,
  );

  // The panel — and the seeded row inside it — must be gone now that
  // the warning has cleared. `toBeHidden()` is stricter than
  // `not.toBeVisible()` because the latter also passes when the
  // selector hasn't rendered yet; here we want the assertion to fail
  // if the panel is still in the DOM.
  await expect(
    page.getByTestId("block-retention-top-bytes-held"),
  ).toBeHidden({ timeout: 15_000 });
  await expect(
    page.getByTestId(
      `row-retention-top-bytes-held-${fixtures.subscriptionId!}`,
    ),
  ).toBeHidden({ timeout: 5_000 });

  // While the warning has cleared the over-threshold panel below,
  // the in-card warning banner that *advertises* the over-threshold
  // condition (`text-retention-bytes-warning`) is the same gating
  // signal — proving it cleared too tightens the coupling between
  // "panel disappeared" and "the underlying warning resolved" rather
  // than relying solely on the panel-level testid.
  await expect(
    page.getByTestId("text-retention-bytes-warning"),
  ).toBeHidden({ timeout: 5_000 });

  // Restore the bytes-warn threshold override through the same PATCH
  // endpoint we used to set it. Routing the restore through the API
  // (instead of a raw UPDATE in afterAll) deterministically clears
  // the server-side `bytesWarnOverrideCache` so neighbouring suites
  // that read /retention-stats immediately after this one can never
  // observe a stale 1024-byte threshold from a >30s-old cache. We do
  // it inside the test (rather than in afterAll) because we still
  // have the authenticated `page` here; afterAll runs without a
  // page fixture and so cannot reuse the same Bearer token.
  const prevOverride = fixtures.prevBodyBytesWarnOverride;
  const restoreOverride: number | null =
    prevOverride == null
      ? null
      : (() => {
          const n = Number(prevOverride);
          return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
        })();
  const restoreStatus = await page.evaluate(
    async ({ override }) => {
      const token = window.localStorage.getItem("hims_access_token");
      const r = await fetch(
        "/api/public-api/webhooks/bytes-warn-threshold-setting",
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ override }),
        },
      );
      return r.status;
    },
    { override: restoreOverride },
  );
  expect(
    restoreStatus,
    "PATCH bytes-warn-threshold-setting restore should succeed",
  ).toBe(200);
});
