import { test, expect, type Page } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

const TAG = `whrc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — matches indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const fixtures: {
  branchId?: number;
  userId?: number;
  subscriptionId?: number;
  deliveryId?: number;
  orgId?: number;
} = {};

// The truncation marker the flusher appends when capping a >8KB
// partner response body (keep in sync with capResponseBody in
// services/public-api/webhooks.ts).
const TRUNC_MARKER = "\n…[truncated]";
const TRUNCATED_BODY = "B".repeat(8 * 1024) + TRUNC_MARKER;

// Allow-listed headers: content-type and x-request-id are persisted by
// the flusher; set-cookie / authorization are deliberately filtered
// out before the row is written. We assert both sides of the line.
const RESPONSE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "x-request-id": "req-e2e-12345",
  "x-correlation-id": "corr-e2e-abc",
};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Webhook RBAC requires a real org_id on both the user and the
  // subscription, so we provision a dedicated organization to keep this
  // test isolated from anything else in the fixture DB.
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

  // Make sure the webhook tables exist (the API server bootstraps them
  // on first request, but seeding via SQL beforehand needs them ready).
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

  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, `https://example.invalid/${TAG}/hook`, `whsec_${TAG}`, `{patient.created}`, userId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Seed a delivered row that carries exactly the body + headers an
  // admin should see in the drawer. Body is the truncated form so the
  // assertion proves the truncation marker round-trips through to the
  // UI; headers are the allow-listed JSON.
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
      TRUNCATED_BODY,
      JSON.stringify(RESPONSE_HEADERS),
    ],
  );
  fixtures.deliveryId = deliveryId;
});

test.afterAll(async () => {
  try {
    if (fixtures.deliveryId) {
      await q(`DELETE FROM webhook_deliveries WHERE id = $1`, [fixtures.deliveryId]);
    }
    if (fixtures.subscriptionId) {
      await q(`DELETE FROM webhook_subscriptions WHERE id = $1`, [fixtures.subscriptionId]);
    }
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

test("delivery drawer renders captured response body and allow-listed headers", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // The deliveries table loads asynchronously; wait for our seeded row.
  const row = page.getByTestId(`row-delivery-${fixtures.deliveryId!}`);
  await expect(row).toBeVisible({ timeout: 15_000 });

  // Open the drawer.
  await row.click();

  // ── Response body ────────────────────────────────────────────────────
  const bodyDetails = page.getByTestId("details-response-body");
  await expect(bodyDetails).toBeVisible();
  // Summary advertises the captured length (>8KB).
  await expect(bodyDetails).toContainText(/Show response body \([\d,]+ chars\)/);
  // Expand and verify the truncation marker the flusher appends.
  await bodyDetails.locator("summary").click();
  const bodyPre = page.getByTestId("text-detail-response-body");
  await expect(bodyPre).toBeVisible();
  await expect(bodyPre).toContainText("…[truncated]");
  await expect(bodyPre).toContainText("BBBB");

  // ── Response headers ─────────────────────────────────────────────────
  const headersDetails = page.getByTestId("details-response-headers");
  await expect(headersDetails).toBeVisible();
  await expect(headersDetails).toContainText(/Show \d+ headers?/);
  await headersDetails.locator("summary").click();
  const headersPre = page.getByTestId("text-detail-response-headers");
  await expect(headersPre).toBeVisible();
  await expect(headersPre).toContainText("content-type: application/json");
  await expect(headersPre).toContainText("x-request-id: req-e2e-12345");
  await expect(headersPre).toContainText("x-correlation-id: corr-e2e-abc");
  // Anything not on the allow-list (cookies, auth tokens) must be absent.
  await expect(headersPre).not.toContainText(/set-cookie/i);
  await expect(headersPre).not.toContainText(/authorization/i);
});
