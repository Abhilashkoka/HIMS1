/**
 * /crm/customer-health — expand-row interaction smoke (Task #622).
 *
 * Task #588 introduced the inline "why is this account moving?" expander
 * on the Customer Health page. Its pure helpers (`buildSubScores` /
 * `biggestDelta`) are unit-tested, and the API contract is covered by
 * the existing 9-test suite, but the actual browser interaction —
 *   - click the chevron → detail row appears,
 *   - the biggest-delta callout, 5 sub-score cards, and AI summary
 *     all render with the documented data-testids,
 *   - the row sets aria-expanded so assistive tech follows along,
 *   - clicking the account-name link navigates instead of toggling
 *     the row open (the e.stopPropagation guard added in #588),
 *   - a row whose account has only ever had ONE snapshot shows the
 *     "first snapshot — nothing to compare against yet" empty state
 *     in the detail panel.
 * — has had no automated coverage. This spec exercises all five points
 * end-to-end against the real API server and a tiny fixture seeded
 * directly into Postgres.
 *
 * The fixture is two real CRM accounts in a fresh org plus snapshots
 * in `crm_account_health_scores`:
 *   - "Acme" — TWO snapshots, so `previousSnapshot` is non-null and the
 *     biggest-delta callout has something to render. `paymentScore`
 *     drops 22 pts between snapshots so the callout is deterministic.
 *   - "Solo" — exactly ONE snapshot, so `previousSnapshot` is null and
 *     the detail panel shows the "first snapshot" empty-state copy.
 *
 * Auth uses the same canned bcrypt hash as the sister CRM specs and
 * an `org_admin` role so RBAC is bypassed (the page only requires
 * `crm:crm_accounts:view:health` to mount).
 */
import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";

const TAG = `chx${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same canned hash used by the
// sister CRM e2e specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  acmeId?: number;
  soloId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Provision a dedicated org / branch / admin user so the fixture is
  // fully isolated from any concurrent CRM specs.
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

  // org_admin → rbacAdmin = true on the auth/permissions endpoint, so the
  // page mounts without us having to seed RBAC rows for crm:view:health.
  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} CRM Admin`, branchId],
  );
  fixtures.userId = userId;

  // Two accounts: one with prior history (Acme), one with a single
  // snapshot (Solo). visibility=org so the branch scope predicate
  // doesn't filter them out for any sub-branch user.
  const [{ id: acmeId }] = await q<{ id: number }>(
    `INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, industry, account_status)
     VALUES ($1, $2, 'org', $3, $4, 'Healthcare', 'active') RETURNING id`,
    [orgId, branchId, `${TAG} Acme Hospitals`, `${TAG}-acme`],
  );
  fixtures.acmeId = acmeId;

  const [{ id: soloId }] = await q<{ id: number }>(
    `INSERT INTO crm_accounts (org_id, branch_id, visibility, account_name, account_code, industry, account_status)
     VALUES ($1, $2, 'org', $3, $4, 'Healthcare', 'active') RETURNING id`,
    [orgId, branchId, `${TAG} Solo Clinic`, `${TAG}-solo`],
  );
  fixtures.soloId = soloId;

  // Acme — older snapshot (the baseline previousSnapshot will compare
  // against). Yesterday so it sorts behind the latest one. We omit
  // trigger_source from the INSERT list so this spec runs against the
  // pre-#569 schema too — production fills it via the column default.
  await q(
    `INSERT INTO crm_account_health_scores (
       org_id, account_id,
       usage_score, payment_score, support_score, engagement_score, nps_score,
       composite_score, score_grade, churn_risk, trend, ai_summary,
       computed_at
     )
     VALUES ($1, $2, 80, 72, 70, 60, 75, 71, 'B', 'medium', 'up', NULL,
             now() - interval '1 day')`,
    [orgId, acmeId],
  );
  // Acme — latest snapshot. payment_score dropped 22 pts (72→50), which
  // is the largest absolute movement, so it should drive the biggest-
  // delta callout. ai_summary is set so the AI summary card renders.
  await q(
    `INSERT INTO crm_account_health_scores (
       org_id, account_id,
       usage_score, payment_score, support_score, engagement_score, nps_score,
       composite_score, score_grade, churn_risk, trend, ai_summary,
       computed_at
     )
     VALUES ($1, $2, 80, 50, 70, 60, 75, 67, 'C', 'high', 'down',
             $3, now())`,
    [
      orgId,
      acmeId,
      `${TAG} payment risk: invoices aging past 60 days, escalating to renewal call.`,
    ],
  );

  // Solo — single snapshot only, so the detail panel must show the
  // "first snapshot — nothing to compare" empty state. ai_summary
  // intentionally null so the AI summary card is hidden.
  await q(
    `INSERT INTO crm_account_health_scores (
       org_id, account_id,
       usage_score, payment_score, support_score, engagement_score, nps_score,
       composite_score, score_grade, churn_risk, trend, ai_summary,
       computed_at
     )
     VALUES ($1, $2, 90, 85, 80, 85, 80, 84, 'A', 'low', 'flat', NULL,
             now())`,
    [orgId, soloId],
  );
});

test.afterAll(async () => {
  // Best-effort cleanup. Each statement is wrapped individually so that a
  // single FK failure (e.g. an unrelated table holding a reference) doesn't
  // strand the rest. The CRM bootstrap that runs the first time an org is
  // touched seeds default rows in `crm_pipelines`, `crm_pipeline_stages`,
  // `crm_email_templates`, `crm_teams`, `crm_lead_sources` etc — those all
  // FK back to the org/user we just created and must be removed before we
  // can drop the user/branch/org.
  const safeDel = async (sql: string, params: any[]) => {
    try {
      await q(sql, params);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(`[customer-health-expand-row] ignored cleanup error for: ${sql}`, err);
    }
  };

  if (fixtures.orgId) {
    await safeDel(`DELETE FROM crm_account_health_scores WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_accounts WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_pipeline_stages WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_pipelines WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_email_templates WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_teams WHERE org_id = $1`, [fixtures.orgId]);
    await safeDel(`DELETE FROM crm_lead_sources WHERE org_id = $1`, [fixtures.orgId]);
  }
  if (fixtures.userId) {
    await safeDel(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.userId]);
    await safeDel(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.userId]);
    await safeDel(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]);
  }
  if (fixtures.branchId) {
    await safeDel(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
  }
  if (fixtures.orgId) {
    await safeDel(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(USERNAME);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

async function gotoCustomerHealth(page: Page) {
  await page.goto("/crm/customer-health");
  // The card mounts immediately, but the rows are React-Query driven —
  // wait for the seeded rows to appear before exercising the row.
  await expect(page.getByTestId("customer-health-card")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId(`health-row-${fixtures.acmeId}`)).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId(`health-row-${fixtures.soloId}`)).toBeVisible({
    timeout: 15_000,
  });
}

test("expanding an account with prior history renders the biggest-delta callout, 5 sub-score cards and the AI summary", async ({
  page,
}) => {
  await login(page);
  await gotoCustomerHealth(page);

  const acmeId = fixtures.acmeId!;
  const row = page.getByTestId(`health-row-${acmeId}`);
  // Sanity-check the row starts collapsed and exposes aria-expanded for
  // assistive tech (the design contract from #588).
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId(`health-detail-${acmeId}`)).toHaveCount(0);

  // Toggle via the dedicated chevron button so we cover the keyboard
  // affordance (it's the focusable element, not the row itself).
  await page.getByTestId(`health-toggle-${acmeId}`).click();

  // The detail row should now exist and aria-expanded should flip.
  await expect(page.getByTestId(`health-detail-${acmeId}`)).toBeVisible();
  await expect(row).toHaveAttribute("aria-expanded", "true");

  // Biggest-delta callout: payment dropped 22 pts (72 → 50). The testid
  // is global to the open detail panel — the page only allows one open
  // expander at a time, so it's unambiguous here.
  const callout = page.getByTestId("health-biggest-delta");
  await expect(callout).toBeVisible();
  await expect(callout).toContainText(/payments?\s+dropped\s+22\s+pts/i);
  await expect(callout).toContainText("(72 → 50)");

  // Sub-score grid: container + all five cards (usage / payment /
  // support / engagement / nps), each carrying the documented testid.
  await expect(page.getByTestId(`health-subscores-${acmeId}`)).toBeVisible();
  for (const key of ["usage", "payment", "support", "engagement", "nps"]) {
    await expect(
      page.getByTestId(`health-subscore-${acmeId}-${key}`),
    ).toBeVisible();
  }
  // Spot-check the payment card carries the latest score so we know
  // the row data — not stale state — drives the panel.
  await expect(
    page.getByTestId(`health-subscore-${acmeId}-payment`),
  ).toContainText("50");

  // AI summary card: rendered only when the row has a non-empty
  // aiSummary, so its presence here proves the panel binds to the row
  // payload rather than rendering an empty shell.
  const summary = page.getByTestId(`health-summary-${acmeId}`);
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("payment risk");

  // Collapsing flips both the detail row and aria-expanded back.
  await page.getByTestId(`health-toggle-${acmeId}`).click();
  await expect(page.getByTestId(`health-detail-${acmeId}`)).toHaveCount(0);
  await expect(row).toHaveAttribute("aria-expanded", "false");

  // Keyboard affordance: focus the toggle and press Enter — the panel
  // must open exactly the same way it does for a mouse click. This
  // pins the contract that the chevron stays a real <button> rather
  // than regressing to a <div role="button"> that would lose the
  // platform's keyboard handling.
  const toggle = page.getByTestId(`health-toggle-${acmeId}`);
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId(`health-detail-${acmeId}`)).toBeVisible();
  await expect(row).toHaveAttribute("aria-expanded", "true");
});

test("clicking the account-name link navigates to the account detail page and does NOT toggle the row open", async ({
  page,
}) => {
  await login(page);
  await gotoCustomerHealth(page);

  const acmeId = fixtures.acmeId!;
  const row = page.getByTestId(`health-row-${acmeId}`);
  await expect(row).toHaveAttribute("aria-expanded", "false");

  // Block the wouter pushState navigation by preventing the click's
  // default *before* React's synthetic handlers run. This lets us
  // observe the row's expanded state without the page unmounting.
  // If the Link's onClick forgot to call e.stopPropagation, the
  // TableRow's onClick would still fire and toggle the row — that's
  // the regression we want to catch.
  await page.evaluate((id: number) => {
    const link = document.querySelector(`[data-testid="health-link-${id}"]`);
    if (link) {
      link.addEventListener(
        "click",
        (e) => {
          e.preventDefault();
        },
        { capture: true },
      );
    }
  }, acmeId);

  await page.getByTestId(`health-link-${acmeId}`).click();

  // The detail row must not appear and aria-expanded must stay "false".
  // Give React a tick to flush any state updates before asserting.
  await page.waitForTimeout(150);
  await expect(page.getByTestId(`health-detail-${acmeId}`)).toHaveCount(0);
  await expect(row).toHaveAttribute("aria-expanded", "false");

  // And separately — without the navigation block — the link must
  // actually take the CSM to the account detail page. Re-visit the
  // page and click the link normally this time.
  await gotoCustomerHealth(page);
  await page.getByTestId(`health-link-${acmeId}`).click();
  await expect(page).toHaveURL(new RegExp(`/crm/accounts/${acmeId}(?:$|\\?|#)`), {
    timeout: 10_000,
  });
});

test("a row whose account has no previous snapshot renders the 'first snapshot' empty-state copy in the detail panel", async ({
  page,
}) => {
  await login(page);
  await gotoCustomerHealth(page);

  const soloId = fixtures.soloId!;
  await page.getByTestId(`health-toggle-${soloId}`).click();

  await expect(page.getByTestId(`health-detail-${soloId}`)).toBeVisible();
  // The biggest-delta callout must be replaced by the empty-state
  // hint (testid is per-row to disambiguate from the open Acme panel
  // in other tests).
  await expect(page.getByTestId("health-biggest-delta")).toHaveCount(0);
  const empty = page.getByTestId(`health-delta-empty-${soloId}`);
  await expect(empty).toBeVisible();
  await expect(empty).toContainText(/first snapshot/i);
  await expect(empty).toContainText(/nothing to compare/i);

  // Sub-score cards should still render — Solo has the latest snapshot,
  // it just has no baseline to delta against.
  for (const key of ["usage", "payment", "support", "engagement", "nps"]) {
    await expect(
      page.getByTestId(`health-subscore-${soloId}-${key}`),
    ).toBeVisible();
  }

  // No AI summary on this account → the summary card is omitted.
  await expect(page.getByTestId(`health-summary-${soloId}`)).toHaveCount(0);
});
