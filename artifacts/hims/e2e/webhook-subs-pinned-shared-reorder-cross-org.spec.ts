import { test, expect, type Page } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// End-to-end coverage for per-ORG isolation of shared saved-view chips
// (Task #866).
//
// The neighbouring `webhook-subs-pinned-shared-reorder-branch-admin.spec.ts`
// (Task #348) locks in per-USER isolation: an admin's pin order vs. a
// teammate's pin order WITHIN THE SAME ORG, both writing to
// `webhook_shared_view_prefs (org_id, user_id, name)`.
//
// What that spec does NOT cover — and what this one locks in — is the
// per-ORG dimension of the same primary key:
//
//   1. A shared (scope='org') chip authored in Org A must never appear
//      in Org B's chip row. The org filter lives in `listSavedViews`'
//      `WHERE v.org_id = ${orgId}` clause — if it were ever dropped, an
//      admin in Org B would start seeing Org A's chips (and shared-org
//      icons) for chips they have no business seeing.
//
//   2. When Org A's admin reorders THEIR pinned shared chips via the
//      API (`reorderPinnedSharedViews` → `PUT .../shared-prefs-order`),
//      the write must land ONLY in Org A's `webhook_shared_view_prefs`
//      rows. Org B's prefs row for an identically-named chip must be
//      untouched, and Org B's admin must see no change to their chip
//      row on reload.
//
// To make the org dimension the actual tripwire (not just user_id), BOTH
// orgs deliberately author a shared chip with the SAME name (`Alpha …`).
// Each org's admin has their own `webhook_shared_view_prefs` row for that
// name. Only the (org_id, user_id, name) PK keeps them apart: if the
// org_id component were dropped from either query, the same-named chip
// would bleed across tenants. The unique per-org chips (`OrgAOnly …` /
// `OrgBOnly …`) make the "no foreign chips visible" assertion explicit.

const TAG = `whxorg${Math.random().toString(36).slice(2, 7)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";

const ADMIN_A_USERNAME = `${TAG}-a-admin`;
const ADMIN_B_USERNAME = `${TAG}-b-admin`;

// Shared chip name authored independently in BOTH orgs. This is the
// cross-org tripwire: each admin has their own prefs row keyed on the
// same `name` but a different `org_id`.
const VIEW_ALPHA = `Alpha ${TAG}`;
// Chips unique to a single org — used to assert that none of Org A's
// chips ever surface in Org B's chip row (and vice versa for the icon).
const VIEW_ORGA_ONLY = `OrgAOnly ${TAG}`;
const VIEW_ORGB_ONLY = `OrgBOnly ${TAG}`;

const fixtures: {
  orgAId?: number;
  orgBId?: number;
  branchAId?: number;
  branchBId?: number;
  adminAUserId?: number;
  adminBUserId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // ── Two independent orgs, each with its own branch + org_admin ────
  const [{ id: orgAId }] = await q<{ id: number }>(
    `INSERT INTO auth_organizations (name, short_code, is_active)
     VALUES ($1, $2, true) RETURNING id`,
    [`${TAG} OrgA`, `${TAG.slice(0, 11)}a`],
  );
  fixtures.orgAId = orgAId;
  const [{ id: orgBId }] = await q<{ id: number }>(
    `INSERT INTO auth_organizations (name, short_code, is_active)
     VALUES ($1, $2, true) RETURNING id`,
    [`${TAG} OrgB`, `${TAG.slice(0, 11)}b`],
  );
  fixtures.orgBId = orgBId;

  const [{ id: branchAId }] = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [orgAId, `${TAG}-ba`, `${TAG} branch A`],
  );
  fixtures.branchAId = branchAId;
  const [{ id: branchBId }] = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [orgBId, `${TAG}-bb`, `${TAG} branch B`],
  );
  fixtures.branchBId = branchBId;

  // Make sure the webhook tables exist before we seed — the API server
  // bootstraps them lazily on first hit, which would race our SQL seed
  // below if Playwright wins the boot race.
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
      id           BIGSERIAL PRIMARY KEY,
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
    CREATE TABLE IF NOT EXISTS webhook_shared_view_prefs (
      org_id          INTEGER     NOT NULL,
      user_id         INTEGER     NOT NULL,
      name            TEXT        NOT NULL,
      hidden          BOOLEAN     NOT NULL DEFAULT false,
      pinned_at       TIMESTAMPTZ,
      pin_sort_order  INTEGER,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
  `);

  const [{ id: adminAUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgAId, ADMIN_A_USERNAME, PASSWORD_HASH, `${TAG} Admin A`, branchAId],
  );
  fixtures.adminAUserId = adminAUserId;
  const [{ id: adminBUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgBId, ADMIN_B_USERNAME, PASSWORD_HASH, `${TAG} Admin B`, branchBId],
  );
  fixtures.adminBUserId = adminBUserId;

  // One subscription per org so each page renders in a non-empty state.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [orgAId, branchAId, `https://example.invalid/${TAG}/a/hook`, `whsec_${TAG}a`, `{patient.created}`, adminAUserId],
  );
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [orgBId, branchBId, `https://example.invalid/${TAG}/b/hook`, `whsec_${TAG}b`, `{patient.created}`, adminBUserId],
  );

  // ── Shared chips ─────────────────────────────────────────────────
  // Org A authors Alpha + OrgAOnly (both scope='org').
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 0)`,
    [orgAId, adminAUserId, VIEW_ALPHA, "bytes_desc", "1.0", "", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 1)`,
    [orgAId, adminAUserId, VIEW_ORGA_ONLY, "rows_desc", "", "5", ""],
  );
  // Org B authors Alpha (SAME name as Org A's) + OrgBOnly.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 0)`,
    [orgBId, adminBUserId, VIEW_ALPHA, "bytes_desc", "2.0", "", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 1)`,
    [orgBId, adminBUserId, VIEW_ORGB_ONLY, "rows_desc", "", "9", ""],
  );

  // ── Pre-seed each admin's per-user pin state ─────────────────────
  // Both admins pin their own two chips in [Alpha, *Only] order. The
  // identical (name, pin_sort_order) shape across the two prefs rows
  // for VIEW_ALPHA is intentional: only the differing (org_id, user_id)
  // keeps them apart, so a regression that widened either query's WHERE
  // clause beyond the org would cross the streams here.
  await q(
    `INSERT INTO webhook_shared_view_prefs
       (org_id, user_id, name, hidden, pinned_at, pin_sort_order, updated_at)
     VALUES
       ($1, $2, $3, false, NOW() - INTERVAL '2 minutes', 0, NOW()),
       ($1, $2, $4, false, NOW() - INTERVAL '1 minute',  1, NOW())`,
    [orgAId, adminAUserId, VIEW_ALPHA, VIEW_ORGA_ONLY],
  );
  await q(
    `INSERT INTO webhook_shared_view_prefs
       (org_id, user_id, name, hidden, pinned_at, pin_sort_order, updated_at)
     VALUES
       ($1, $2, $3, false, NOW() - INTERVAL '2 minutes', 0, NOW()),
       ($1, $2, $4, false, NOW() - INTERVAL '1 minute',  1, NOW())`,
    [orgBId, adminBUserId, VIEW_ALPHA, VIEW_ORGB_ONLY],
  );
});

test.afterAll(async () => {
  try {
    for (const orgId of [fixtures.orgAId, fixtures.orgBId]) {
      if (!orgId) continue;
      await q(`DELETE FROM webhook_shared_view_prefs WHERE org_id = $1`, [orgId]).catch(() => undefined);
      await q(`DELETE FROM webhook_saved_views WHERE org_id = $1`, [orgId]).catch(() => undefined);
      await q(`DELETE FROM webhook_subscriptions WHERE org_id = $1`, [orgId]).catch(() => undefined);
    }
    for (const userId of [fixtures.adminAUserId, fixtures.adminBUserId]) {
      if (!userId) continue;
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(() => undefined);
    }
    for (const branchId of [fixtures.branchAId, fixtures.branchBId]) {
      if (!branchId) continue;
      await q(`DELETE FROM auth_branches WHERE id = $1`, [branchId]).catch(() => undefined);
    }
    for (const orgId of [fixtures.orgAId, fixtures.orgBId]) {
      if (!orgId) continue;
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Chip names (filtered to the seeded TAG) from the chip row, in document
// order — so chips left behind by other specs in the same dev DB can't
// pollute the assertion.
async function chipRowOrder(page: Page): Promise<string[]> {
  return page.evaluate((tag: string) => {
    const out: string[] = [];
    const els = document.querySelectorAll<HTMLElement>(
      '[data-testid^="chip-saved-view-"]',
    );
    els.forEach((el) => {
      const t = el.getAttribute("data-testid") ?? "";
      const name = t.replace(/^chip-saved-view-/, "");
      if (name.includes(tag)) out.push(name);
    });
    return out;
  }, TAG);
}

// Abort the long-lived SSE streams the WebhookSubscriptions page opens
// (subscriptions/stream, saved-views/events/stream, audit-history
// filters/stream, notifications/admin-alerts/stream). Over HTTP/1.1 the
// dev/preview stack the e2e suite runs against caps concurrent
// connections per origin at ~6; the persistent SSE sockets saturate the
// pool and starve subsequent navigations (e.g. `page.reload()` hangs
// waiting for the load event). This spec asserts only on the REST
// saved-views payload, so none of the streams are needed — aborting
// them frees the pool. Call BEFORE the first `goto`.
async function blockSseStreams(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.endsWith("/stream"),
    (route) => route.abort(),
  );
}

// Reads the named admin's pinned prefs rows straight from the DB, in
// pin order — the authoritative cross-org isolation check.
async function pinnedPrefRows(orgId: number, userId: number): Promise<string[]> {
  const rows = await q<{ name: string }>(
    `SELECT name
       FROM webhook_shared_view_prefs
      WHERE org_id = $1 AND user_id = $2 AND pinned_at IS NOT NULL
      ORDER BY pin_sort_order ASC NULLS LAST`,
    [orgId, userId],
  );
  return rows.map((r) => r.name);
}

test("Org B's admin sees ONLY Org B's shared chips — none of Org A's chips or shared-org icons leak across tenants", async ({ page }) => {
  await blockSseStreams(page);
  await login(page, { username: ADMIN_B_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  // Org B's two chips are present, in Org B admin's own pin order.
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_ALPHA, VIEW_ORGB_ONLY]);

  // Exactly ONE Alpha chip — Org A authored a same-named chip, but it
  // must not surface a second element in Org B admin's row.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`)).toHaveCount(1);

  // Org A's unique chip is entirely absent — no chip, no shared icon.
  await expect(page.getByTestId(`chip-saved-view-${VIEW_ORGA_ONLY}`)).toHaveCount(0);
  await expect(page.getByTestId(`icon-shared-saved-view-${VIEW_ORGA_ONLY}`)).toHaveCount(0);

  // Org B's own chips DO carry the shared-org icon (scope='org').
  await expect(page.getByTestId(`icon-shared-saved-view-${VIEW_ALPHA}`)).toBeVisible();
  await expect(page.getByTestId(`icon-shared-saved-view-${VIEW_ORGB_ONLY}`)).toBeVisible();
});

test("Org A's admin reordering their pins via the API leaves Org B's chip row and prefs row untouched", async ({ browser }) => {
  // Baseline: confirm each org's pre-seeded prefs are in [Alpha, *Only]
  // order before Org A reshuffles.
  expect(await pinnedPrefRows(fixtures.orgAId!, fixtures.adminAUserId!)).toEqual([
    VIEW_ALPHA,
    VIEW_ORGA_ONLY,
  ]);
  expect(await pinnedPrefRows(fixtures.orgBId!, fixtures.adminBUserId!)).toEqual([
    VIEW_ALPHA,
    VIEW_ORGB_ONLY,
  ]);

  // ── Org A admin reorders THEIR pins via the real HTTP API ─────────
  // Reverse to [OrgAOnly, Alpha]. The PUT touches Org A admin's prefs
  // rows for both names — crucially including VIEW_ALPHA, which Org B
  // admin also has a prefs row for.
  const ctxA = await browser.newContext();
  const pageA = await ctxA.newPage();
  try {
    await blockSseStreams(pageA);
    await login(pageA, { username: ADMIN_A_USERNAME, password: PASSWORD });
    await pageA.goto("/admin/webhooks");
    await expect(pageA.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

    const tokenA = await pageA.evaluate(() =>
      window.localStorage.getItem("hims_access_token"),
    );
    expect(tokenA).toBeTruthy();

    const resp = await pageA.request.put(
      "/api/public-api/webhooks/saved-views/shared-prefs-order",
      {
        headers: {
          Authorization: `Bearer ${tokenA}`,
          "Content-Type": "application/json",
        },
        data: { names: [VIEW_ORGA_ONLY, VIEW_ALPHA] },
      },
    );
    expect(resp.status()).toBe(200);
  } finally {
    await ctxA.close();
  }

  // ── Org A's reorder landed ONLY in Org A's prefs ──────────────────
  expect(await pinnedPrefRows(fixtures.orgAId!, fixtures.adminAUserId!)).toEqual([
    VIEW_ORGA_ONLY,
    VIEW_ALPHA,
  ]);
  // …and Org B's prefs row for the identically-named chip is untouched.
  // This is the tripwire for a regression where reorderPinnedSharedViews
  // (or listSavedViews) widened its WHERE clause beyond (org_id, user_id).
  expect(await pinnedPrefRows(fixtures.orgBId!, fixtures.adminBUserId!)).toEqual([
    VIEW_ALPHA,
    VIEW_ORGB_ONLY,
  ]);

  // ── Org B's admin reloads — chip row is unchanged ─────────────────
  const ctxB = await browser.newContext();
  const pageB = await ctxB.newPage();
  try {
    await blockSseStreams(pageB);
    await login(pageB, { username: ADMIN_B_USERNAME, password: PASSWORD });
    await pageB.goto("/admin/webhooks");
    await expect(pageB.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

    // Clear the saved-views localStorage write-through cache so the chip
    // row can ONLY reflect the server's view, not a stale snapshot.
    await pageB.evaluate(() => {
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith("hims.webhookSubs.")) {
          window.localStorage.removeItem(k);
        }
      }
    });
    await pageB.reload();
    await expect(pageB.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

    await expect
      .poll(() => chipRowOrder(pageB), { timeout: 10_000 })
      .toEqual([VIEW_ALPHA, VIEW_ORGB_ONLY]);
    await expect(pageB.getByTestId(`chip-saved-view-${VIEW_ORGA_ONLY}`)).toHaveCount(0);
  } finally {
    await ctxB.close();
  }
});
