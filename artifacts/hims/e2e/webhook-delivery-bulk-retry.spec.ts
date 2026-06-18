import { test, expect } from "@playwright/test";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";
import { pool } from "@workspace/db";

/**
 * E2E coverage for the BULK webhook retry flow surfaced through the
 * multi-row checkbox selection on the deliveries table on
 * /admin/webhooks ("Retry selected (N)" button).
 *
 * The API-level contract (RBAC, branch scope, 200/409 confirmation
 * gate, the ids vs filters paths) is already covered exhaustively by
 * webhook-bulk-retry.test.ts. This spec deliberately focuses on the
 * UI integration the unit suite cannot reach:
 *
 *   1. An admin can tick the per-row checkboxes for several failed
 *      deliveries; the "Retry selected (N)" button reflects the live
 *      selection count and is disabled at zero selection.
 *   2. Clicking "Retry selected" with 3 rows picked (under the 25-row
 *      confirmation threshold, so no confirm dialog) re-queues exactly
 *      those rows and fires the canonical success toast
 *      "Re-queued 3 deliveries".
 *   3. Every selected row transitions OUT of 'failed' — they leave the
 *      queue via status='pending', then the background flusher (which
 *      can't reach the TEST-NET-1 seed URL) moves them on. Because the
 *      bulk path does NOT reset attempts and the seeded attempts (1) is
 *      far below MAX_ATTEMPTS (8), the flush failure lands the row in
 *      'retry' (never back to 'failed'), so 'pending'|'sending'|'retry'
 *      all prove the retry fired; 'failed'|'cancelled'|'delivered' is a
 *      real bug.
 *   4. A 4th seeded failed delivery that was deliberately LEFT
 *      UNSELECTED stays 'failed' — this is the regression guard the
 *      task calls out: a bulk retry that re-queues the wrong rows (or
 *      silently re-queues everything) would flip this control row too.
 *   5. The selection clears after a successful run (button drops back
 *      to "Retry selected (0)" and is disabled).
 *
 * Durable DB proof mirrors the row-level assertions: the 3 selected
 * delivery ids are no longer 'failed' while the control id still is.
 *
 * Pattern mirrors webhook-delivery-manual-retry.spec.ts: provision an
 * isolated org/branch/admin so RBAC paths resolve unambiguously and the
 * org-scoped deliveries list shows ONLY our seeded rows (no shared
 * fixtures leak in to muddy the selection / count assertions).
 */

const TAG = `whbr${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used by sibling
// e2e specs (webhook-delivery-manual-retry, indent-approval-flow).
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  subscriptionId?: number;
  selectedIds: number[];
  controlId?: number;
} = { selectedIds: [] };

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Isolated org + branch so our admin is the only org_admin and the
  // seeded subscription's scope is unambiguous.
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
  `);

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  // Subscription URL points at TEST-NET-1 (192.0.2.0/24), reserved for
  // documentation and never routable. active=true matters: with
  // active=false the flusher would immediately mark re-queued rows
  // 'cancelled' (see flushPending), masking whether the retry fired.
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

  // Seed 4 FAILED deliveries. next_attempt_at parked in the future so
  // the periodic flusher can't pick any up before the admin acts.
  // attempts=1 (well under MAX_ATTEMPTS=8) so the inevitable flush
  // failure on the unroutable URL lands a re-queued row in 'retry',
  // never back in 'failed'. We retry the first 3 and keep the 4th as
  // an unselected control that must stay 'failed'.
  const seededIds: number[] = [];
  for (let n = 0; n < 4; n++) {
    const [{ id }] = await q<{ id: number }>(
      `INSERT INTO webhook_deliveries
         (subscription_id, event_id, event_type, payload, status, attempts,
          response_code, last_error, next_attempt_at, created_at)
       VALUES ($1, $2, $3, $4::jsonb, 'failed', 1, 500,
               'HTTP 500 from partner', NOW() + INTERVAL '1 hour', NOW() - ($5 || ' seconds')::interval)
       RETURNING id`,
      [
        subscriptionId,
        `evt_${TAG}_${n}`,
        "patient.created",
        JSON.stringify({ patientId: n, name: `${TAG} patient ${n}` }),
        // Stagger created_at so row order in the (created_at DESC) list
        // is deterministic: index 0 newest … index 3 oldest.
        String(n),
      ],
    );
    seededIds.push(id);
  }
  fixtures.selectedIds = seededIds.slice(0, 3);
  fixtures.controlId = seededIds[3];
});

test.afterAll(async () => {
  try {
    if (fixtures.subscriptionId) {
      // CASCADE on subscription delete removes the deliveries too, but
      // be explicit so the cleanup survives a schema without CASCADE.
      await q(
        `DELETE FROM webhook_deliveries WHERE subscription_id = $1`,
        [fixtures.subscriptionId],
      ).catch(() => undefined);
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

test("Bulk 'Retry selected' re-queues only the ticked failed rows, fires a toast, and leaves the unselected row untouched", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Keep the default "All statuses" filter so the re-queued rows stay
  // visible after they transition out of 'failed' (a Failed-only filter
  // would drop them from the table on refetch and we couldn't watch the
  // badge change). The org is isolated, so only our 4 rows show.
  const [a, b, c] = fixtures.selectedIds;
  const control = fixtures.controlId!;

  for (const id of [a, b, c, control]) {
    await expect(page.getByTestId(`row-delivery-${id}`)).toBeVisible({
      timeout: 15_000,
    });
  }

  // Button starts disabled at zero selection.
  const retrySelectedBtn = page.getByTestId("button-retry-selected");
  await expect(retrySelectedBtn).toBeVisible();
  await expect(retrySelectedBtn).toBeDisabled();
  await expect(retrySelectedBtn).toContainText("Retry selected (0)");

  // Tick the three target rows (NOT the control). Count updates live.
  await page.getByTestId(`checkbox-select-delivery-${a}`).click();
  await expect(retrySelectedBtn).toContainText("Retry selected (1)");
  await page.getByTestId(`checkbox-select-delivery-${b}`).click();
  await page.getByTestId(`checkbox-select-delivery-${c}`).click();
  await expect(retrySelectedBtn).toContainText("Retry selected (3)");
  await expect(retrySelectedBtn).toBeEnabled();

  // The control row's checkbox must remain unchecked.
  await expect(
    page.getByTestId(`checkbox-select-delivery-${control}`),
  ).not.toBeChecked();

  // Fire the bulk retry. 3 rows is under the 25-row confirmation
  // threshold, so the request returns 200 directly — no confirm dialog.
  await retrySelectedBtn.click();

  // Canonical success toast for the ids path. Copy comes from the
  // bulkRetry mutation handler in WebhookSubscriptions.tsx.
  const toast = await expectToast(page, /^Re-queued 3 deliveries$/);
  await expect(toast).toContainText(/re-attempted shortly/i);

  // The confirmation dialog must NOT have appeared (under threshold).
  await expect(
    page.getByTestId("dialog-bulk-retry-confirm"),
  ).toHaveCount(0);

  // Every selected row leaves /failed/i. The bulk path sets them to
  // 'pending'; the background flusher (unroutable URL) may already have
  // bumped them to 'sending'|'retry' by the time the list refetches.
  // None may show failed/cancelled/delivered — those would be bugs.
  for (const id of [a, b, c]) {
    const badge = page
      .getByTestId(`row-delivery-${id}`)
      .locator("td")
      .filter({ hasText: /^(failed|pending|sending|retry|delivered|cancelled)$/ })
      .first();
    await expect(badge).not.toContainText(/failed/i, { timeout: 10_000 });
    await expect(badge).toContainText(/pending|sending|retry/i);
    await expect(badge).not.toContainText(/cancelled|delivered/i);
  }

  // The unselected control row MUST still be 'failed' — proves the bulk
  // retry hit only the ticked ids, not the whole page.
  const controlBadge = page
    .getByTestId(`row-delivery-${control}`)
    .locator("td")
    .filter({ hasText: /^(failed|pending|sending|retry|delivered|cancelled)$/ })
    .first();
  await expect(controlBadge).toContainText(/failed/i);

  // Selection clears after a successful run: button back to 0/disabled.
  await expect(retrySelectedBtn).toContainText("Retry selected (0)");
  await expect(retrySelectedBtn).toBeDisabled();

  // Durable DB proof: the 3 selected ids left 'failed', the control did
  // not. Read with a short poll window so the async flusher has settled.
  await expect
    .poll(
      async () => {
        const rows = await q<{ id: string; status: string }>(
          `SELECT id, status FROM webhook_deliveries WHERE id = ANY($1::bigint[])`,
          [[a, b, c]],
        );
        return rows.filter((r) => r.status === "failed").length;
      },
      { timeout: 10_000 },
    )
    .toBe(0);

  const controlRows = await q<{ status: string }>(
    `SELECT status FROM webhook_deliveries WHERE id = $1`,
    [control],
  );
  expect(controlRows).toHaveLength(1);
  expect(controlRows[0].status).toBe("failed");
});
