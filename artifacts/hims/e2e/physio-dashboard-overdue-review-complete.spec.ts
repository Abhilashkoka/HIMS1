/**
 * Physiotherapy dashboard — "Reviews due" (overdue) card inline actions
 * (Task #1255).
 *
 * Browser-level companion to the API integration coverage in
 * `artifacts/api-server/src/__tests__/physio-reviews-overdue-list.integration.test.ts`.
 *
 * What this spec proves — the parts only a real browser can verify
 * because they exercise wouter routing, the PhysioDashboard mount-time
 * `listOverdueReviews("me")` fetch, the `OverdueReviewsCard` inline
 * Complete / Reschedule state machine, and the parent's `onResolve`
 * row-drop + count update:
 *
 *   Case 1 (Complete): seed one overdue progress review owned by the
 *     logged-in physio, open `/physio`, confirm the row + "1 overdue
 *     review on your caseload" count render, click "Complete review",
 *     and assert the row vanishes and the count flips to "All caught
 *     up". The POST hits the REAL createReview handler which deletes
 *     the pending placeholder and inserts a completed row in one
 *     transaction (so the J4 cron stops nagging) — we assert that DB
 *     transition directly too.
 *
 *   Case 2 (Reschedule): seed a fresh overdue review, click
 *     "Reschedule", pick a future date, click "Save", and assert the
 *     row vanishes and the count drops. The PUT hits the REAL
 *     rescheduleReview handler — we assert the pending row's
 *     `scheduled_date` moved into the future (no longer overdue).
 *
 * Auth strategy: seed a real throwaway org/branch/user so
 * `/api/auth/login` emits a genuine org-scoped JWT and the dashboard's
 * data fetches hit the real api-server (no `page.route` stubs — the
 * whole point is to drive the real overdue endpoints). The user's role
 * is `org_admin` so `requireRbac` (which resolves permissions against a
 * hardcoded org 1 the CI DB never seeds) is bypassed; the overdue card
 * still scopes to this user because the selector filters on
 * `physio_care_episodes.primary_physio_id = <JWT userId>` and we seed
 * the episode's primary physio to the logged-in user.
 *
 * Dual enablement (memory: physio-feature-guard-org-settings): the
 * frontend ModuleGate needs the `module_toggles` row
 * (`ensurePhysioEnabledForOrg`) AND the API physioFeatureGuard needs
 * `org_settings.physio_module_enabled = TRUE` for the seeded org.
 */
import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";

const TAG = `phovr${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see ipd-physio-refer-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-physio`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  patientId?: number;
} = {};

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

/** YYYY-MM-DD offset from today (negative = past, positive = future). */
function ymdOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Seed one care episode (owned by the logged-in physio) plus a single
 * `pending` progress review whose `scheduled_date` is in the past, so
 * the overdue selector (`scheduled_date <= CURRENT_DATE`) returns it.
 * Returns the new ids so the spec can target the row testids and assert
 * the DB transition afterwards.
 */
async function seedOverdueReview(): Promise<{
  episodeId: number;
  reviewId: number;
}> {
  const epRows = await q<{ id: number }>(
    `INSERT INTO physio_care_episodes
       (org_id, branch_id, patient_id, episode_number, episode_type,
        episode_status, start_date, primary_physio_id)
     VALUES ($1, $2, $3, $4, 'outpatient', 'active', $5, $6)
     RETURNING id`,
    [
      fixtures.orgId,
      fixtures.branchId,
      fixtures.patientId,
      `${TAG}-EP-${Math.random().toString(36).slice(2, 6)}`,
      ymdOffset(-30),
      fixtures.userId,
    ],
  );
  const episodeId = epRows[0]!.id;

  const revRows = await q<{ id: number }>(
    `INSERT INTO physio_progress_reviews
       (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
     VALUES ($1, $2, $3, $4, $5::date, 'pending')
     RETURNING id`,
    [
      fixtures.orgId,
      episodeId,
      fixtures.patientId,
      fixtures.userId,
      ymdOffset(-10),
    ],
  );
  return { episodeId, reviewId: revRows[0]!.id };
}

test.describe.configure({ mode: "serial" });

// HIMS registers a service worker that intercepts GET /api/* with a
// network-then-cache strategy. Blocking it keeps the dashboard's
// overdue fetch hitting the live api-server on every navigation so the
// seeded state is observed deterministically.
test.use({ serviceWorkers: "block" });

test.beforeAll(async () => {
  const orgRows = await q<{ id: number }>(
    `INSERT INTO auth_organizations (name, short_code, is_active)
     VALUES ($1, $2, true) RETURNING id`,
    [`${TAG} Org`, `${TAG.slice(0, 12)}o`],
  );
  fixtures.orgId = orgRows[0]!.id;

  const branchRows = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [fixtures.orgId, `${TAG}-br`, `${TAG} branch`],
  );
  fixtures.branchId = branchRows[0]!.id;

  const userRows = await q<{ id: number }>(
    `INSERT INTO auth_users
       (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [
      fixtures.orgId,
      USERNAME,
      PASSWORD_HASH,
      `${TAG} Physio`,
      fixtures.branchId,
    ],
  );
  fixtures.userId = userRows[0]!.id;

  const patientRows = await q<{ id: number }>(
    `INSERT INTO patients
       (org_id, branch_id, mrn, first_name, last_name, date_of_birth, gender, phone)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [
      fixtures.orgId,
      fixtures.branchId,
      `${TAG}-MRN`,
      "Overdue",
      "Reviewpatient",
      "1988-04-12",
      "female",
      "+91-9990002222",
    ],
  );
  fixtures.patientId = patientRows[0]!.id;

  // Dual enablement: module_toggles (frontend ModuleGate) + org_settings
  // physio_module_enabled (API physioFeatureGuard).
  await ensurePhysioEnabledForOrg(fixtures.orgId!);
  await q(
    `INSERT INTO org_settings (org_id, physio_module_enabled, physio_enabled_at)
     VALUES ($1, TRUE, NOW())
     ON CONFLICT (org_id) DO UPDATE
       SET physio_module_enabled = TRUE, physio_enabled_at = NOW()`,
    [fixtures.orgId],
  );
});

test.afterAll(async () => {
  if (fixtures.orgId) {
    await q(`DELETE FROM physio_progress_reviews WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM physio_care_episodes WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM org_settings WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM module_toggles WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
  }
  if (fixtures.patientId) {
    await q(`DELETE FROM patients WHERE id = $1`, [fixtures.patientId]).catch(
      () => undefined,
    );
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
});

test("Complete: an overdue review can be closed from the dashboard, the row vanishes and the count flips to 'All caught up'", async ({
  page,
}) => {
  const { episodeId, reviewId } = await seedOverdueReview();

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/physio");

  // Dashboard + overdue card render.
  await expect(page.getByTestId("page-physio-dashboard")).toBeVisible();
  const card = page.getByTestId("card-physio-dashboard-overdue-reviews");
  await expect(card).toBeVisible();

  // The seeded review is listed and the count reflects exactly one
  // overdue review on this physio's caseload.
  const row = page.getByTestId(
    `row-physio-dashboard-overdue-review-${reviewId}`,
  );
  await expect(row).toBeVisible();
  await expect(
    page.getByTestId("text-physio-dashboard-overdue-reviews-count"),
  ).toHaveText("1 overdue review on your caseload");

  // Click Complete → real createReview POST.
  await page
    .getByTestId(`button-physio-dashboard-overdue-review-complete-${reviewId}`)
    .click();

  // Success toast.
  await expect(
    page.getByText(/Review marked complete/i).first(),
  ).toBeVisible();

  // Row drops out of the widget and the count flips to the empty state.
  await expect(row).toHaveCount(0);
  await expect(
    page.getByTestId("text-physio-dashboard-overdue-reviews-count"),
  ).toHaveText("All caught up");
  await expect(
    page.getByTestId("text-physio-dashboard-overdue-reviews-empty"),
  ).toBeVisible();

  // DB transition: the pending placeholder is gone and a completed
  // review now exists for the episode (J4 cron no longer nags).
  const pending = await q<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM physio_progress_reviews
     WHERE episode_id = $1 AND review_status = 'pending'
       AND scheduled_date <= CURRENT_DATE`,
    [episodeId],
  );
  expect(Number(pending[0]!.c)).toBe(0);

  const completed = await q<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM physio_progress_reviews
     WHERE episode_id = $1 AND review_status = 'completed'`,
    [episodeId],
  );
  expect(Number(completed[0]!.c)).toBeGreaterThanOrEqual(1);
});

test("Reschedule: picking a future date removes the row from the overdue card and pushes the review out of the overdue window", async ({
  page,
}) => {
  const { reviewId } = await seedOverdueReview();
  const futureDate = ymdOffset(14);

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/physio");

  await expect(page.getByTestId("page-physio-dashboard")).toBeVisible();
  const row = page.getByTestId(
    `row-physio-dashboard-overdue-review-${reviewId}`,
  );
  await expect(row).toBeVisible();
  await expect(
    page.getByTestId("text-physio-dashboard-overdue-reviews-count"),
  ).toHaveText("1 overdue review on your caseload");

  // Open the inline reschedule editor for this row.
  await page
    .getByTestId(
      `button-physio-dashboard-overdue-review-reschedule-${reviewId}`,
    )
    .click();
  const editor = page.getByTestId(
    `input-physio-dashboard-overdue-review-reschedule-${reviewId}`,
  );
  await expect(editor).toBeVisible();

  // Pick a future date and save → real rescheduleReview PUT.
  await editor.fill(futureDate);
  await page
    .getByTestId(
      `button-physio-dashboard-overdue-review-reschedule-save-${reviewId}`,
    )
    .click();

  // Success toast.
  await expect(page.getByText(/Review rescheduled/i).first()).toBeVisible();

  // Row drops out and the count flips to the empty state.
  await expect(row).toHaveCount(0);
  await expect(
    page.getByTestId("text-physio-dashboard-overdue-reviews-count"),
  ).toHaveText("All caught up");

  // DB: the review is still pending but its scheduled_date moved into
  // the future, so it's no longer in the overdue window.
  const updated = await q<{ review_status: string; scheduled_date: string }>(
    `SELECT review_status, scheduled_date::text AS scheduled_date
     FROM physio_progress_reviews WHERE id = $1`,
    [reviewId],
  );
  expect(updated[0]!.review_status).toBe("pending");
  expect(updated[0]!.scheduled_date).toBe(futureDate);
});
