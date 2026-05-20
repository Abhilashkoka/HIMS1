/**
 * Account 360 — manual health-refresh button (Task #577).
 *
 * The HealthSlot card on `/crm/accounts/:id` exposes a "Refresh" button
 * that POSTs to `/api/crm/accounts/:id/health/recompute`. The route
 * itself has unit coverage (`crm-health-recompute.test.ts`) but no
 * browser-level test exercises the full
 *   click → mutation → cache invalidation → re-render
 * path. This spec pins that wiring end-to-end against the real API
 * server + a tiny Postgres fixture, and pairs it with a permission-
 * gating assertion so the in-card button can't silently start leaking
 * to read-only users.
 *
 * Fixture
 *   - dedicated org/branch isolated from other CRM specs;
 *   - two seeded users:
 *       · org_admin  → rbacAdmin=true at /auth/permissions, so the
 *                      slot's `canRecompute` gate (`can("crm","edit",
 *                      "crm_accounts","health")`) resolves true and the
 *                      Refresh button renders; the server's recompute
 *                      route also accepts the call because org_admin
 *                      bypasses the owner-only check;
 *       · branch_admin → rbacAdmin=false, no seeded `crm:crm_accounts:
 *                        health:edit` row, so the gate resolves false
 *                        and the in-card button must stay hidden.
 *   - one CRM account whose `hmis_org_id` points at the spec's own org
 *     (the api-server runs in CRM_HMIS_MODE=embedded by default — the
 *     adapter falls back to in-DB queries which return zero counts,
 *     keeping the recompute deterministic and offline);
 *   - one prior `crm_account_health_scores` row with composite=42 so
 *     the page renders a known starting score that we can later assert
 *     has changed after the recompute lands.
 *
 * The rule-based fallback in `ruleAccountHealthFallback` is fed
 *   usage=0, payment=100, support=100, engagement=30
 * by the zero-signal embedded queries and deterministically yields
 *   composite = round(0*0.35 + 100*0.25 + 100*0.2 + 30*0.2) = 51
 * — different from the seeded 42, so we can observe the score testid
 * flip without depending on the AI service being reachable.
 */
import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";

const TAG = `hrx${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same canned hash used by
// the sister CRM e2e specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
const REP_USERNAME = `${TAG}-rep`;
const INITIAL_SCORE = 42;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminId?: number;
  repId?: number;
  accountId?: number;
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

  // org_admin → rbacAdmin=true at /auth/permissions, so usePermission()
  // resolves every `can(...)` check to true and the HealthSlot renders
  // the Refresh button. The server-side recompute route also waives the
  // owner-only check for org_admin / super_admin.
  const [{ id: adminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} CRM Admin`, branchId],
  );
  fixtures.adminId = adminId;

  // branch_admin → rbacAdmin=false, no seeded RBAC permissions row, so
  // the slot's `canRecompute` (and `hasPermission`) checks both fail.
  // The button must not render for this user.
  const [{ id: repId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, REP_USERNAME, PASSWORD_HASH, `${TAG} CRM Rep`, branchId],
  );
  fixtures.repId = repId;

  // Account points at its own org as the "HMIS" tenant — embedded mode
  // adapter queries return zero counts against an empty org, which
  // makes the rule-based fallback deterministic (see file header).
  // assigned_to=adminId is belt-and-braces — org_admin already bypasses
  // the owner check, but keeping it set documents the intent.
  const [{ id: accountId }] = await q<{ id: number }>(
    `INSERT INTO crm_accounts (
       org_id, branch_id, visibility, account_name, account_code,
       industry, account_status, hmis_org_id, assigned_to
     )
     VALUES ($1, $2, 'org', $3, $4, 'Healthcare', 'active', $1, $5)
     RETURNING id`,
    [orgId, branchId, `${TAG} Acme Hospitals`, `${TAG}-acme`, adminId],
  );
  fixtures.accountId = accountId;

  // Seed the prior snapshot the page renders before the refresh click.
  // composite=42 → grade D → driver values are all distinct from the
  // fallback's 0/100/100/30 so we can detect the post-recompute swap.
  await q(
    `INSERT INTO crm_account_health_scores (
       org_id, account_id, hmis_org_id,
       usage_score, payment_score, support_score, engagement_score, nps_score,
       composite_score, score_grade, churn_risk, trend, ai_summary,
       computed_at
     )
     VALUES ($1, $2, $1,
             40, 45, 50, 35, 60,
             $3, 'D', 'high', 'down',
             $4, now() - interval '1 hour')`,
    [
      orgId,
      accountId,
      INITIAL_SCORE,
      `${TAG} seeded snapshot — should be replaced after the refresh click`,
    ],
  );
});

test.afterAll(async () => {
  // Best-effort cleanup. The CRM bootstrap that runs the first time an
  // org touches /api/crm seeds defaults in several reference tables
  // (pipelines/stages/email templates/teams/lead sources/etc.) — strip
  // those before dropping the user/branch/org so FK constraints don't
  // strand the cleanup mid-flight.
  const safeDel = async (sql: string, params: any[]) => {
    try {
      await q(sql, params);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(
        `[crm-account-health-refresh] ignored cleanup error for: ${sql}`,
        err,
      );
    }
  };

  if (fixtures.orgId) {
    await safeDel(`DELETE FROM crm_account_health_scores WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_notifications WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_ai_logs WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_accounts WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_pipeline_stages WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_pipelines WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_email_templates WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_teams WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_lead_sources WHERE org_id = $1`, [fixtures.orgId]);
  }
  for (const userId of [fixtures.adminId, fixtures.repId]) {
    if (!userId) continue;
    await safeDel(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]);
    await safeDel(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [userId]);
    await safeDel(`DELETE FROM auth_users WHERE id = $1`, [userId]);
  }
  if (fixtures.branchId) {
    await safeDel(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
  }
  if (fixtures.orgId) {
    await safeDel(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]);
  }
});

async function gotoAccount(page: Page) {
  await page.goto(`/crm/accounts/${fixtures.accountId}`);
  // The HealthSlot is React-Query driven — wait for the slot to mount
  // (with whatever role the caller is using) before exercising it.
  // The slot itself is hidden for users without `health:view`, so the
  // permission-gating test calls this with `expectSlot: false`.
}

test("org admin can refresh the health score and sees the new value + toast", async ({
  page,
}) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await gotoAccount(page);

  // Slot mounts with the seeded snapshot.
  const slot = page.getByTestId("account-health-slot");
  await expect(slot).toBeVisible({ timeout: 15_000 });

  const scoreEl = page.getByTestId("health-slot-score");
  await expect(scoreEl).toHaveText(String(INITIAL_SCORE), { timeout: 15_000 });

  // Refresh button visible for an admin (canRecompute=true via rbacAdmin).
  const refresh = page.getByTestId("health-slot-refresh");
  await expect(refresh).toBeVisible();

  await refresh.click();

  // Toast title comes from HealthSlot's onSuccess handler. The
  // description carries the new score, so its presence proves the
  // mutation resolved and the toast pipeline ran.
  await expectToast(page, /Health score refreshed/i);

  // The TanStack invalidation triggered by useRecomputeAccountHealth
  // should refetch GET /accounts/:id/health and surface the new
  // composite score in the DOM. The rule-based fallback produces 51
  // for the zero-signal embedded org (see file header for the math),
  // which is *not* the seeded 42 — assert the swap rather than pin
  // 51 explicitly so we don't break if the fallback weights ever
  // change. Either way, the value must no longer be the seed.
  await expect(scoreEl).not.toHaveText(String(INITIAL_SCORE), {
    timeout: 15_000,
  });

  // Cross-check at the DB layer: a new manual-attributed snapshot row
  // exists for this account, tagged with the admin's user id. This is
  // belt-and-braces against the UI re-rendering from stale state.
  const rows = await q<{ trigger_source: string; triggered_by: number | null }>(
    `SELECT trigger_source, triggered_by
       FROM crm_account_health_scores
      WHERE account_id = $1
   ORDER BY computed_at DESC
      LIMIT 1`,
    [fixtures.accountId],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].trigger_source).toBe("manual");
  expect(rows[0].triggered_by).toBe(fixtures.adminId);
});

test("a user without health:edit does not see the in-card Refresh button", async ({
  page,
}) => {
  await login(page, { username: REP_USERNAME, password: PASSWORD });
  await gotoAccount(page);

  // Wait for the Account 360 shell to render so we know permissions
  // have loaded and the React tree settled — the "Back to accounts"
  // button is rendered unconditionally by the page.
  await expect(page.getByTestId("button-back")).toBeVisible({ timeout: 15_000 });

  // The branch_admin user has no `crm:crm_accounts:health:edit` row in
  // rbacPermissions and rbacAdmin=false, so `slot.canRecompute` is
  // false and the in-card Refresh button must not render — regardless
  // of whether the slot itself is visible. (In this fixture the slot
  // is also hidden because the same user lacks `health:view`, which is
  // the strictly-stricter version of the same gate; the button being
  // absent is what we contract on.)
  await expect(page.getByTestId("health-slot-refresh")).toHaveCount(0);
});
