import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

// Task #697 — end-to-end coverage for the per-row "Resend" action on the
// Filter dead-end digest history table on the admin Webhooks page. Task
// #645 wired the button to a new admin endpoint
// (`/admin/webhook-filter-rescue-digest-log/resend`) that re-runs the
// digest pipeline for one org with `force: true` and a synthesised
// `manual-resend-<iso>` periodId, but the only existing coverage was
// unit-level (zod schema, service export, and a source-level "uses
// force=true and a manual-resend periodId" assertion). What was missing
// was an end-to-end flow that:
//
//   1. Renders a recoverable row in the digest history table.
//   2. Clicks the per-row Resend button, which opens an AlertDialog
//      asking the admin to confirm the redelivery.
//   3. Confirms the dialog, which POSTs to the new admin endpoint and
//      invalidates the table query.
//   4. Asserts a NEW row with the `manual-resend-<iso>` periodId
//      lands in the table after the refetch — proving the table
//      rendering, dialog wiring, mutation invalidation, and the role
//      gate (`adminOnly`) all line up.
//
// The companion case verifies the negative side of the contract: rows
// whose status is NOT recoverable (`sent`, `skipped_no_events`,
// `skipped_already_sent`) render the em-dash placeholder instead of a
// Resend button. The recoverable statuses are explicitly the union
// `send_failed | skipped_no_recipients` (see `RECOVERABLE_STATUSES` in
// `webhook-filter-rescue-digest.ts`); covering one recoverable status
// for the happy path and three non-recoverable ones for the negative
// case pins the full eligibility table the UI is supposed to obey.
//
// Implementation notes:
//   - The digest log table is created lazily by the api-server on
//     first request, so we ensure it exists up front so the seed below
//     is safe on a brand-new DB.
//   - Each seeded row uses a TAG-prefixed periodId to keep assertions
//     unambiguous even if the dev DB already has unrelated digest
//     history rows — the table renders the most recent 20 by sent_at
//     DESC, and we set sent_at = NOW() so our four seeded rows + the
//     manual-resend row all stay at the top.
//   - The test admin user is given an *.test.invalid email so that
//     even if SMTP is configured in this environment, no real
//     mailbox is paged. Either way (SMTP unconfigured →
//     `skipped_email_disabled`, configured but the .invalid address
//     bounces → `send_failed`), the resend wrapper writes a fallback
//     row with the manual-resend periodId, so the table contract we
//     assert on holds regardless of SMTP wiring.

const TAG = `frdr${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;
const ADMIN_EMAIL = `${TAG}-admin@test.invalid`;

// Distinctive periodIds so the row lookups can pin to our seeded rows
// regardless of any unrelated digest history present in the dev DB.
const RESEND_PERIOD = `${TAG}-skipped-no-recipients`;
const SENT_PERIOD = `${TAG}-sent`;
const NO_EVENTS_PERIOD = `${TAG}-skipped-no-events`;
const ALREADY_SENT_PERIOD = `${TAG}-skipped-already-sent`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Bootstrap the digest log table — created lazily on first request
  // by the api-server, so we run the same DDL ourselves to keep the
  // seed below safe on a brand-new DB.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_filter_rescue_digest_log (
      org_id           INTEGER NOT NULL,
      period_id        TEXT NOT NULL,
      combo_count      INTEGER NOT NULL DEFAULT 0,
      deliveries_total INTEGER NOT NULL DEFAULT 0,
      subscriptions_total INTEGER NOT NULL DEFAULT 0,
      recipient_count  INTEGER NOT NULL DEFAULT 0,
      status           TEXT NOT NULL DEFAULT 'sent',
      sent_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, period_id)
    )
  `);
  // Bootstrap the events table too — `runForOrg` reads from it via
  // `collectOrgFilterRescueData`. Even if no events are seeded, the
  // existence of the table lets the lookup return zero cleanly
  // instead of failing the resend.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_filter_rescue_events (
      id              BIGSERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL,
      surface         TEXT    NOT NULL,
      action          TEXT    NOT NULL,
      filter_shape    JSONB   NOT NULL,
      filter_signature TEXT   NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Fresh org + branch + admin user. `org_admin` matches the
  // `isOrgAdmin` gate that mounts the digest history card AND the
  // `adminOnly` gate on the new resend endpoint, so the same login
  // exercises both halves of the contract.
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
    `INSERT INTO auth_users
       (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, $5, 'org_admin', $6, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, ADMIN_EMAIL, branchId],
  );
  fixtures.userId = userId;

  // Seed an event row in the last 7 days so `collectOrgFilterRescueData`
  // does not return zero — that would route the resend through the
  // `skipped_no_events` branch instead of the recipient/SMTP path we
  // want to exercise. The shape values are categorical-only, matching
  // what `recordFilterRescueEvent` enforces.
  await q(
    `INSERT INTO webhook_filter_rescue_events
       (org_id, surface, action, filter_shape, filter_signature, created_at)
     VALUES ($1, 'deliveries', 'show_all',
             $2::jsonb, $3, NOW() - INTERVAL '1 day')`,
    [orgId, JSON.stringify({ urlPresent: true }), `${TAG}-sig-1`],
  );

  // Seed the four log rows the two test cases assert against. We set
  // sent_at to slightly different values (all within the last minute)
  // so they all land in the top 20 the table renders even on a busy
  // dev DB. The recoverable row is the freshest of the four so it
  // sits at the top of the body, with the three non-recoverable rows
  // immediately below.
  await q(
    `INSERT INTO webhook_filter_rescue_digest_log
       (org_id, period_id, combo_count, deliveries_total, subscriptions_total,
        recipient_count, status, sent_at)
     VALUES
       ($1, $2, 0, 0, 0, 0, 'skipped_no_recipients', NOW()),
       ($1, $3, 1, 1, 0, 1, 'sent',                   NOW() - INTERVAL '1 second'),
       ($1, $4, 0, 0, 0, 0, 'skipped_no_events',      NOW() - INTERVAL '2 seconds'),
       ($1, $5, 0, 0, 0, 0, 'skipped_already_sent',   NOW() - INTERVAL '3 seconds')`,
    [
      orgId,
      RESEND_PERIOD,
      SENT_PERIOD,
      NO_EVENTS_PERIOD,
      ALREADY_SENT_PERIOD,
    ],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      // Wipe every row this suite wrote (the seeded four + any
      // manual-resend rows the resend wrapper inserted).
      await q(
        `DELETE FROM webhook_filter_rescue_digest_log WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_filter_rescue_events WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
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
  } finally {
    await pool.end().catch(() => undefined);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(USERNAME);
  await page.getByLabel(/password/i).fill(PASSWORD);
  const loginResp = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/auth/login") && r.request().method() === "POST",
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: /sign in/i }).click();
  const resp = await loginResp;
  expect(resp.status()).toBe(200);
  await page.waitForURL((url) => !url.pathname.endsWith("/login"), {
    timeout: 15_000,
  });
}

// Wait for the next GET that loads the digest history. The query is
// invalidated by the resend mutation, so anchoring on this round-trip
// avoids racing the React Query refetch.
function waitForDigestLogRefetch(page: Page) {
  return page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-filter-rescue-digest-log") &&
      !r.url().includes("/resend") &&
      r.request().method() === "GET",
    { timeout: 15_000 },
  );
}

// Resolve the row index (rendered as `row-filter-rescue-digest-log-${idx}`)
// for a given periodId by walking the visible period cells. The table
// is sorted by sent_at DESC and other tests / live cron writes can
// shift indices around, so we never hard-code an index.
async function findRowIndexByPeriod(
  page: Page,
  periodId: string,
): Promise<number> {
  const periodCells = page.locator(
    '[data-testid^="text-filter-rescue-digest-log-period-"]',
  );
  const count = await periodCells.count();
  for (let i = 0; i < count; i++) {
    const cell = periodCells.nth(i);
    const text = (await cell.textContent())?.trim();
    if (text === periodId) {
      const id = await cell.getAttribute("data-testid");
      const m = id?.match(/-(\d+)$/);
      if (m) return Number(m[1]);
    }
  }
  return -1;
}

test("admin Webhooks page resends a recoverable digest row, the AlertDialog confirm hits the admin endpoint, and the manual-resend row lands in the table after the refetch", async ({
  page,
}) => {
  await login(page);

  // Navigate and wait for the first digest log fetch so we don't
  // assert on a half-rendered table.
  const initialFetch = waitForDigestLogRefetch(page);
  await page.goto("/admin/webhooks");
  await initialFetch;

  // ── 1. The digest history card + table render for org_admin ───────
  await expect(
    page.getByTestId("card-webhook-filter-rescue-digest-log"),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByTestId("table-filter-rescue-digest-log"),
  ).toBeVisible();

  // ── 2. The recoverable row renders with a Resend button ───────────
  const recoverableIdx = await findRowIndexByPeriod(page, RESEND_PERIOD);
  expect(recoverableIdx).toBeGreaterThanOrEqual(0);
  await expect(
    page.getByTestId(
      `badge-filter-rescue-digest-log-status-${recoverableIdx}`,
    ),
  ).toContainText("skipped_no_recipients");
  const resendButton = page.getByTestId(
    `button-filter-rescue-digest-log-resend-${recoverableIdx}`,
  );
  await expect(resendButton).toBeVisible();
  // No em-dash placeholder on a recoverable row.
  await expect(
    page.getByTestId(
      `text-filter-rescue-digest-log-resend-na-${recoverableIdx}`,
    ),
  ).toHaveCount(0);

  // Sanity: no manual-resend row exists yet for our org.
  const beforeManual = await q<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM webhook_filter_rescue_digest_log
      WHERE org_id = $1 AND period_id LIKE 'manual-resend-%'`,
    [fixtures.orgId!],
  );
  expect(Number(beforeManual[0]!.count)).toBe(0);

  // ── 3. Click Resend → confirm dialog opens ────────────────────────
  await resendButton.click();
  const confirmDialog = page.getByTestId(
    "dialog-confirm-filter-rescue-digest-resend",
  );
  await expect(confirmDialog).toBeVisible({ timeout: 5_000 });
  await expect(confirmDialog).toContainText(
    new RegExp(`org #${fixtures.orgId}`),
  );
  await expect(confirmDialog).toContainText(RESEND_PERIOD);
  await expect(confirmDialog).toContainText("skipped_no_recipients");

  // ── 4. Confirm the dialog → POST → refetch ────────────────────────
  const resendPost = page.waitForResponse(
    (r) =>
      r
        .url()
        .includes("/admin/webhook-filter-rescue-digest-log/resend") &&
      r.request().method() === "POST",
    { timeout: 15_000 },
  );
  const refetchAfterResend = waitForDigestLogRefetch(page);
  await page
    .getByTestId("button-confirm-filter-rescue-digest-resend")
    .click();
  const postResp = await resendPost;
  expect(postResp.status()).toBe(200);
  await refetchAfterResend;

  // The dialog auto-closes on success (the mutation's onSuccess
  // calls `setResendConfirm(null)`).
  await expect(confirmDialog).toHaveCount(0, { timeout: 5_000 });

  // ── 5. A manual-resend row landed server-side ─────────────────────
  // Asserted on the DB row so the contract holds regardless of which
  // exact end status the resend produced (`sent` / `send_failed` /
  // `skipped_email_disabled` / `skipped_no_recipients` are all
  // possible depending on which dispatchers happen to be wired in
  // this environment — the wrapper is responsible for ensuring a row
  // with the manual-resend periodId is persisted in every case).
  const afterManual = await q<{ period_id: string; status: string }>(
    `SELECT period_id, status FROM webhook_filter_rescue_digest_log
      WHERE org_id = $1 AND period_id LIKE 'manual-resend-%'
      ORDER BY sent_at DESC`,
    [fixtures.orgId!],
  );
  expect(afterManual.length).toBeGreaterThanOrEqual(1);
  const manualPeriodId = afterManual[0]!.period_id;
  expect(manualPeriodId).toMatch(/^manual-resend-/);

  // ── 6. The new manual-resend row lands in the table ──────────────
  // The mutation invalidates the digest-log query, so by the time
  // refetchAfterResend resolved the table should already be re-rendered
  // with the new row. Look it up by the exact periodId we read out
  // of the DB so the assertion is unambiguous.
  await expect
    .poll(
      async () => await findRowIndexByPeriod(page, manualPeriodId),
      { timeout: 10_000 },
    )
    .toBeGreaterThanOrEqual(0);
  const manualIdx = await findRowIndexByPeriod(page, manualPeriodId);
  await expect(
    page.getByTestId(`text-filter-rescue-digest-log-org-${manualIdx}`),
  ).toContainText(`#${fixtures.orgId}`);
  await expect(
    page.getByTestId(`text-filter-rescue-digest-log-period-${manualIdx}`),
  ).toHaveText(manualPeriodId);
});

test("rows whose status is not recoverable (sent / skipped_no_events / skipped_already_sent) render the em-dash placeholder instead of a Resend button", async ({
  page,
}) => {
  await login(page);

  const initialFetch = waitForDigestLogRefetch(page);
  await page.goto("/admin/webhooks");
  await initialFetch;

  await expect(
    page.getByTestId("table-filter-rescue-digest-log"),
  ).toBeVisible({ timeout: 15_000 });

  for (const { period, status } of [
    { period: SENT_PERIOD, status: "sent" },
    { period: NO_EVENTS_PERIOD, status: "skipped_no_events" },
    { period: ALREADY_SENT_PERIOD, status: "skipped_already_sent" },
  ]) {
    const idx = await findRowIndexByPeriod(page, period);
    expect(
      idx,
      `expected to find a rendered row for periodId=${period}`,
    ).toBeGreaterThanOrEqual(0);

    // Status badge confirms we matched the right row.
    await expect(
      page.getByTestId(`badge-filter-rescue-digest-log-status-${idx}`),
    ).toContainText(status);

    // Em-dash placeholder is present and the Resend button is NOT.
    const naCell = page.getByTestId(
      `text-filter-rescue-digest-log-resend-na-${idx}`,
    );
    await expect(naCell).toBeVisible();
    await expect(naCell).toHaveText("—");
    await expect(
      page.getByTestId(`button-filter-rescue-digest-log-resend-${idx}`),
    ).toHaveCount(0);
  }
});
