import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

/**
 * Task #840: End-to-end check for the bills query-plan admin page.
 *
 * Task #249 added /admin/webhooks/bills-explain plus a "Bills query plan"
 * discoverability link in the WebhookSubscriptions header, and a vitest
 * suite covering the page in isolation against a stubbed fetch
 * (src/pages/admin/__tests__/BillsExplain.test.tsx). What the unit suite
 * can't catch is the real wiring: route registration, the admin-only auth
 * gate, the header link, the proxy path to /api/public-api/bills/explain,
 * and — most importantly — that a *real* Postgres EXPLAIN ANALYZE picks up
 * the `patient_bills_org_effective_date_idx` expression index so the green
 * "Uses bills date-range index" badge actually renders.
 *
 * This spec drives the whole flow in a browser: an org_admin signs in,
 * lands on /admin/webhooks, clicks the header link, overrides the date
 * window to match the seeded bills, runs the plan, and asserts the green
 * badge + the date-range index chip.
 *
 * PLANNER DETERMINISM
 * -------------------
 * On a tiny/empty `patient_bills` table Postgres legitimately prefers a
 * sequential scan, which would leave the badge red. To make the planner
 * naturally choose the expression index (no `SET enable_seqscan = off`
 * trick — that can't reach the API server's own pooled connection from
 * here), we seed a lopsided dataset for a throwaway org: ~2000 rows whose
 * effective date is far outside the query window, plus a handful inside a
 * narrow January-2026 window. After `ANALYZE`, only the handful match the
 * date predicate, so the index range scan is dramatically cheaper than a
 * seq scan and the planner picks it. This mirrors the rationale in
 * artifacts/api-server/src/__tests__/bills-date-range-index.integration.test.ts.
 */

const TAG = `bxp${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash for the shared e2e password "TestPass123!" (same fixture
// hash other webhook admin specs use).
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;

const INDEX_NAME = "patient_bills_org_effective_date_idx";
// A window that matches only the seeded in-window rows.
const FROM = "2026-01-01";
const TO = "2026-01-31";

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminId?: number;
  patientId?: number;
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

  // org-wide admin (branch_id NULL) so the page treats them as an
  // org/super admin and the explain runs org-wide (no branch filter).
  const [{ id: adminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', NULL, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Admin`],
  );
  fixtures.adminId = adminId;

  // Ensure the expression index the page is asserting on exists, even on a
  // fresh DB where the API server's boot-time bootstrap hasn't run. Mirrors
  // bootstrapPatientBillsIndexes() — idempotent.
  await q(
    `ALTER TABLE patient_bills
       ADD COLUMN IF NOT EXISTS cancelled_at timestamp with time zone`,
  );
  await q(
    `CREATE INDEX IF NOT EXISTS ${INDEX_NAME}
       ON patient_bills (org_id, (COALESCE(cancelled_at, bill_date)))`,
  );

  // patient_bills.patient_id is FK-constrained to patients(id), so seed one
  // throwaway patient for this org and point every bill at it.
  const [{ id: patientId }] = await q<{ id: number }>(
    `INSERT INTO patients
       (org_id, mrn, first_name, last_name, date_of_birth, gender, phone)
     VALUES ($1, $2, $3, 'Tester', timestamptz '1990-01-01', 'other', $4)
     RETURNING id`,
    [orgId, `${TAG}-mrn`, `${TAG}`, `${TAG.slice(0, 14)}-9000000000`.slice(-10)],
  );
  fixtures.patientId = patientId;

  // Seed a lopsided dataset (see header comment): many out-of-window rows
  // plus a few in the query window, so the planner naturally picks the
  // date-range index over a seq scan.
  await q(
    `INSERT INTO patient_bills
       (org_id, branch_id, bill_number, patient_id, bill_type, bill_date,
        net_amount, amount_paid, balance_due, payment_status, is_cancelled, items, created_at)
     SELECT $1, NULL, $2 || '-old-' || g, $3, 'opd',
            timestamptz '2020-06-01' + (g || ' minutes')::interval,
            100, 100, 0, 'paid', false, '[]'::jsonb, now()
     FROM generate_series(1, 2000) g`,
    [orgId, TAG, patientId],
  );
  await q(
    `INSERT INTO patient_bills
       (org_id, branch_id, bill_number, patient_id, bill_type, bill_date,
        net_amount, amount_paid, balance_due, payment_status, is_cancelled, items, created_at)
     SELECT $1, NULL, $2 || '-win-' || g, $3, 'opd',
            timestamptz '2026-01-10' + (g || ' hours')::interval,
            100, 100, 0, 'paid', false, '[]'::jsonb, now()
     FROM generate_series(1, 8) g`,
    [orgId, TAG, patientId],
  );
  // Refresh planner stats so the cost model sees how few rows match the
  // window — without this the planner may still favour a seq scan.
  await q(`ANALYZE patient_bills`);
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(`DELETE FROM patient_bills WHERE org_id = $1`, [fixtures.orgId]).catch(
        () => undefined,
      );
    }
    if (fixtures.patientId) {
      await q(`DELETE FROM patients WHERE id = $1`, [fixtures.patientId]).catch(
        () => undefined,
      );
    }
    if (fixtures.adminId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.adminId]).catch(
        () => undefined,
      );
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.adminId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.adminId]).catch(
        () => undefined,
      );
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]).catch(
        () => undefined,
      );
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(
        () => undefined,
      );
    }
  } catch {
    // best-effort cleanup; never fail the suite on teardown
  }
  // pool.end() intentionally omitted: pool is a process-singleton from
  // @workspace/db and is shared across every spec in the same Playwright
  // worker. Closing it here would break every spec that runs after this one
  // (this file sorts before the webhook-* specs). Playwright tears the worker
  // down when the suite ends, which closes the pool implicitly.
});

test("org_admin can open the bills query plan from the webhooks header and see the green date-range index badge", async ({
  page,
}: {
  page: Page;
}) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  // The webhooks admin shell + NotificationBell open several long-lived SSE
  // streams (subscriptions/stream, saved-views/events/stream, audit-history
  // filters stream, notifications/admin-alerts/stream). Over the HTTP/1.1
  // dev server the browser caps ~6 connections per origin, so those persistent
  // sockets starve the pool and the lazy BillsExplain chunk request (and the
  // navigation itself) hang forever. This test needs none of the streams, so
  // abort them up front to keep the connection pool free.
  await page.route(/\/stream(\?|$)/, (route) => route.abort());

  // Land on the webhooks admin page and reach the new page via its header
  // link — exercises the route + link wiring, not just a deep link.
  await page.goto("/admin/webhooks");
  const billsExplainLink = page.getByTestId("link-bills-explain");
  await expect(billsExplainLink).toBeVisible({ timeout: 15_000 });
  await billsExplainLink.click();

  await expect(page).toHaveURL(/\/admin\/webhooks\/bills-explain$/, {
    timeout: 15_000,
  });

  await expect(page.getByTestId("button-run-explain")).toBeVisible({
    timeout: 15_000,
  });

  // Override the default "last 30 days" window so it matches the seeded
  // January-2026 bills (the run date is well past then).
  await page.getByTestId("input-from").fill(FROM);
  await page.getByTestId("input-to").fill(TO);

  // Run the plan and wait for the real EXPLAIN response to come back 200.
  const explainResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/bills/explain") && r.status() === 200,
    { timeout: 30_000 },
  );
  await page.getByTestId("button-run-explain").click();
  await explainResp;

  // The summary card should render against the real plan.
  await expect(page.getByTestId("card-explain-summary")).toBeVisible({
    timeout: 15_000,
  });

  // Green badge: the planner picked up the date-range index. The plan-body
  // test ids are rendered with a "current-" prefix (the live run; a "pinned-"
  // copy exists for a saved baseline), so assert the prefixed ids exactly.
  const badge = page.getByTestId("current-badge-uses-date-range-index");
  await expect(badge).toBeVisible({ timeout: 15_000 });
  await expect(badge).toContainText(/uses bills date-range index/i);
  await expect(badge).toHaveClass(/emerald/);

  // And the index chip is listed among the indexes used.
  await expect(
    page.getByTestId(`current-chip-index-${INDEX_NAME}`),
  ).toBeVisible({ timeout: 15_000 });
});
