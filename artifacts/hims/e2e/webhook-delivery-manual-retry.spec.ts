import { test, expect } from "@playwright/test";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";
import { pool } from "@workspace/db";

/**
 * E2E coverage for the manual webhook retry flow surfaced through the
 * delivery details drawer ("Retry now" button) on /admin/webhooks.
 *
 * What this spec proves end-to-end (UI + HTTP + DB):
 *   1. An admin can open a failed delivery's drawer, see the Retry now
 *      button, and click it.
 *   2. The success toast appears with title "Delivery re-queued" and
 *      description "New status: pending" — the description is sourced
 *      from the API response which always reflects the post-reset row
 *      state (status='pending', attempts=0).
 *   3. The drawer's status badge transitions out of /failed/i. Once the
 *      retry endpoint returns it kicks `void flushPending()` in the
 *      background; with a non-routable seed URL (TEST-NET-1 192.0.2.1)
 *      the flusher can't reach a partner but its 10s fetch attempt may
 *      complete-and-fail before the drawer refetches, so the row may
 *      legitimately land in any of 'pending' | 'sending' | 'retry'.
 *      Anything else (failed / cancelled / delivered) is a real bug.
 *   4. The Retry now button is no longer rendered (only failed/cancelled
 *      rows show it).
 *   5. Exactly one webhook_delivery_audit row was written with
 *      action='manual_retry', previous_status='failed',
 *      previous_attempts captured from the prior state, and a non-null
 *      actor_user_id — this is the durable proof the retry happened
 *      regardless of the flusher's race. (The current row state is
 *      intentionally NOT asserted; see point 3.)
 *
 * Pattern mirrors webhook-delivery-response-capture.spec.ts: provision
 * an isolated org/branch/admin so RBAC paths in the route handler
 * (org_admin, org-wide subscription) are exercised cleanly without
 * touching the shared admin user.
 */

const TAG = `whmr${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used by sibling
// e2e specs (indent-approval-flow, webhook-delivery-response-capture).
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  subscriptionId?: number;
  deliveryId?: number;
} = {};

const SEEDED_PREVIOUS_STATUS = "failed";
const SEEDED_PREVIOUS_ATTEMPTS = 7;

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Provision an isolated org + branch so the admin we create is the
  // only org_admin in this org and the seeded subscription's RBAC scope
  // is unambiguous.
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

  // The API server bootstraps the webhook tables on first request, but
  // we seed via SQL before any HTTP traffic so make sure they exist.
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
    CREATE TABLE IF NOT EXISTS webhook_delivery_audit (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL, branch_id INTEGER,
      delivery_id BIGINT NOT NULL, subscription_id BIGINT NOT NULL,
      action TEXT NOT NULL, previous_status TEXT, previous_attempts INTEGER,
      actor_user_id INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  // Subscription URL points at TEST-NET-1 (192.0.2.0/24) which is
  // reserved for documentation and never routes. active=true is
  // critical: with active=false the flusher would immediately mark
  // the re-queued delivery 'cancelled' (see flushPending in
  // services/public-api/webhooks.ts), which would mask a real
  // regression by always landing the row in 'cancelled' regardless
  // of whether the retry actually fired.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, NULL, $2, $3, $4::text[], true, $5) RETURNING id`,
    [
      orgId,
      `http://192.0.2.1:9/${TAG}/hook`,
      `whsec_${TAG}`,
      `{patient.created}`,
      userId,
    ],
  );
  fixtures.subscriptionId = subscriptionId;

  // Seed a FAILED delivery with a meaningful attempts count so we can
  // assert the audit row captured exactly that prior count.
  // next_attempt_at is parked in the future so the flusher can't pick
  // up the row before the user clicks Retry now.
  const [{ id: deliveryId }] = await q<{ id: number }>(
    `INSERT INTO webhook_deliveries
       (subscription_id, event_id, event_type, payload, status, attempts,
        response_code, last_error, next_attempt_at, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, 500,
             'HTTP 500 from partner', NOW() + INTERVAL '1 hour', NOW())
     RETURNING id`,
    [
      subscriptionId,
      `evt_${TAG}`,
      "patient.created",
      JSON.stringify({ patientId: 1, name: `${TAG} patient` }),
      SEEDED_PREVIOUS_STATUS,
      SEEDED_PREVIOUS_ATTEMPTS,
    ],
  );
  fixtures.deliveryId = deliveryId;
});

test.afterAll(async () => {
  try {
    if (fixtures.deliveryId) {
      await q(`DELETE FROM webhook_delivery_audit WHERE delivery_id = $1`, [
        fixtures.deliveryId,
      ]).catch(() => undefined);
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
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

test("Retry now on a failed delivery re-queues the row, fires a toast, and writes a manual_retry audit entry", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // The deliveries list defaults to no status filter; narrow to Failed
  // so the seeded row is at the top.
  const statusFilter = page.getByTestId("select-delivery-status");
  await expect(statusFilter).toBeVisible({ timeout: 15_000 });
  await statusFilter.click();
  await page.getByRole("option", { name: /^failed$/i }).click();

  const row = page.getByTestId(`row-delivery-${fixtures.deliveryId!}`);
  await expect(row).toBeVisible({ timeout: 15_000 });

  // Open the delivery details drawer.
  await row.click();
  const dialog = page.getByTestId("dialog-delivery-detail");
  await expect(dialog).toBeVisible();

  // Status badge in the drawer should reflect the seeded "failed" state.
  const detailStatus = page.getByTestId("text-detail-status");
  await expect(detailStatus).toContainText(/failed/i);

  // Click Retry now.
  const retryBtn = page.getByTestId("button-retry-delivery-detail");
  await expect(retryBtn).toBeVisible();
  await expect(retryBtn).toBeEnabled();
  await retryBtn.click();

  // Toast appears with the canonical title + description from the
  // retry mutation handler in WebhookSubscriptions.tsx. Description
  // text comes from the API response, which always reports the
  // post-reset row state (status='pending'). Scoped via expectToast
  // so the Radix announce mirror (a separate sr-only DOM copy) can't
  // flake the description match — see _helpers/toast.ts.
  const retryToast = await expectToast(page, /^Delivery re-queued$/);
  await expect(retryToast).toContainText(/New status:\s*pending/i);

  // Drawer refetches via query invalidation; status badge must leave
  // /failed/i. The async background flusher may have already moved
  // the row to 'sending' or 'retry' by the time the refetch lands;
  // all three states (pending|sending|retry) prove the manual retry
  // worked. /failed|cancelled|delivered/i would indicate a bug.
  await expect(detailStatus).not.toContainText(/failed/i, {
    timeout: 10_000,
  });
  await expect(detailStatus).toContainText(/pending|sending|retry/i);
  await expect(detailStatus).not.toContainText(/cancelled|delivered/i);

  // The Retry now button only renders for failed/cancelled rows, so
  // after a successful re-queue it must disappear.
  await expect(retryBtn).toHaveCount(0);

  // Durable proof: a single 'manual_retry' audit row was written with
  // the prior state captured from the seeded delivery and a non-null
  // actor_user_id (the admin who clicked the button).
  const auditRows = await q<{
    action: string;
    previous_status: string | null;
    previous_attempts: number | null;
    actor_user_id: number | null;
    subscription_id: string;
    org_id: number;
  }>(
    `SELECT action, previous_status, previous_attempts, actor_user_id,
            subscription_id, org_id
       FROM webhook_delivery_audit
      WHERE delivery_id = $1 AND action = 'manual_retry'
      ORDER BY id DESC`,
    [fixtures.deliveryId!],
  );
  expect(auditRows).toHaveLength(1);
  const audit = auditRows[0];
  expect(audit.previous_status).toBe(SEEDED_PREVIOUS_STATUS);
  expect(audit.previous_attempts).toBe(SEEDED_PREVIOUS_ATTEMPTS);
  expect(audit.actor_user_id).toBe(fixtures.userId);
  expect(audit.org_id).toBe(fixtures.orgId);
  expect(String(audit.subscription_id)).toBe(String(fixtures.subscriptionId));
});
