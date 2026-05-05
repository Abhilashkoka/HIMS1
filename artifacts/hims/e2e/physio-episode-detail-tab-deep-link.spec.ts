/**
 * PhysioEpisodeDetail — `?tab=reviews` deep-link round-trip (Task #1159).
 *
 * Companion Playwright spec to the dispatcher-level coverage in
 * `artifacts/api-server/src/__tests__/physio-notifications-dispatcher.integration.test.ts`,
 * which asserts the `physio_review_due` email body actually carries
 * the deep-link anchor. This spec closes the loop on the *receiving*
 * side of that email: when a clinician clicks the "Open in HIMS" link
 * — which lands them on `/physio/episodes/<id>?tab=reviews` — the
 * Progress tab must be the visibly-active one (not the default
 * Overview), so the click takes them straight to the overdue review
 * instead of dumping them on the episode header.
 *
 * Why a browser test (and not just a unit test on `resolveInitialTab`):
 * the bug surface here is the *controlled-Tabs* hook in
 * PhysioEpisodeDetail.tsx — `value={activeTab}` paired with
 * `onValueChange` and lazy URL parsing. Refactors that revert the
 * controlled hook (e.g. switching back to `defaultValue`) leave the
 * unit test green but break the user-visible behaviour. Exercising the
 * real React build inside Chromium catches that drift.
 *
 * Strategy:
 *   1. Seed a minimal org/branch/branch_admin so the real /api/auth
 *      login emits an org-scoped JWT (same pattern as the discharge
 *      gating spec).
 *   2. Stub the two physio API endpoints the page hits when it lands
 *      on the Reviews tab (`getEpisode` + `listReviews`) — Radix Tabs
 *      mounts only the active TabsContent, so we don't need to stub
 *      every other tab's loaders.
 *   3. Visit `/physio/episodes/:id?tab=reviews` and assert:
 *        - the Progress tab trigger is `data-state="active"`,
 *        - the Overview tab trigger is `data-state="inactive"`,
 *        - the ReviewsTab content (its "Progress reviews" heading and
 *          "New review" button) is visible — proving the controlled
 *          Tabs hook actually rendered the Reviews TabsContent and
 *          not the Overview one.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `phyt${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const EPISODE_ID = 9_991_159;
const PATIENT_ID = 9_991_160;
const REVIEW_ID = 9_991_161;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
} = {};

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Phase 2c (auth.ts) refuses any non-GET write whose JWT lacks
  // `orgId` (TOKEN_MISSING_ORG → 401). The page only does GETs here,
  // but we mirror the org-scoped login the rest of the app expects so
  // the seam matches production.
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
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [
      fixtures.orgId,
      USERNAME,
      PASSWORD_HASH,
      `${TAG} Admin`,
      fixtures.branchId,
    ],
  );
  fixtures.userId = userRows[0]!.id;

  // Physio is a strict-toggle paid addon (`defaultEnabled: false` in
  // MODULE_REGISTRY). The frontend `ModuleGate` short-circuits any
  // /physio route to a "Module unavailable" screen whenever
  // `/api/auth/permissions` reports physio as disabled, so the episode
  // detail page never renders and there'd be no Tabs to assert
  // against.
  //
  // Important quirk: `routes/rbac.ts` hardcodes `ORG_ID = 1` when it
  // resolves `disabledModulesForCaller`, so the toggle row that
  // matters here is the one keyed to org 1 — NOT to our seeded
  // throwaway org. We only insert the org-level row (branch_id IS
  // NULL), which the resolver falls back to whenever a branch has no
  // explicit override. We also leave the row in place on cleanup
  // because (a) other physio specs depend on the same shared dev DB
  // having physio enabled at org 1, and (b) it represents a one-time
  // dev-environment subscription, not a per-test resource.
  await q(
    `CREATE TABLE IF NOT EXISTS module_toggles (
       id          SERIAL PRIMARY KEY,
       org_id      INTEGER NOT NULL,
       branch_id   INTEGER,
       module_key  VARCHAR(50) NOT NULL,
       is_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
       updated_by  INTEGER,
       created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
       updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`,
  );
  await q(
    `CREATE UNIQUE INDEX IF NOT EXISTS module_toggles_org_uq
       ON module_toggles(org_id, module_key) WHERE branch_id IS NULL`,
  );
  await q(
    `INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled)
     VALUES (1, NULL, 'physio', TRUE)
     ON CONFLICT (org_id, module_key) WHERE branch_id IS NULL
     DO UPDATE SET is_enabled = TRUE`,
  );
});

test.afterAll(async () => {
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

const EPISODE_PAYLOAD = {
  id: EPISODE_ID,
  orgId: 1,
  branchId: 1,
  patientId: PATIENT_ID,
  referralId: null,
  episodeNumber: `PHY-EP-${TAG}`,
  episodeType: "outpatient",
  ipdAdmissionId: null,
  primaryPhysioId: null,
  episodeStatus: "active",
  startDate: "2026-04-01",
  dischargeDate: null,
  diagnosis: "Post-op ACL reconstruction",
  icd10Primary: null,
  bodyRegion: null,
  totalSessionsPlanned: 14,
  sessionsCompleted: 0,
  sessionsCancelled: 0,
  sessionsNoShow: 0,
  progressStatus: null,
  createdAt: "2026-04-01T08:00:00.000Z",
  updatedAt: "2026-04-25T10:00:00.000Z",
};

const PENDING_REVIEW = {
  id: REVIEW_ID,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: PATIENT_ID,
  physioId: null,
  reviewDate: "2026-04-25",
  sessionsSinceLast: null,
  painScore: null,
  romMeasurements: null,
  strengthTesting: null,
  functionalScores: null,
  goalsReview: null,
  aiTrajectory: null,
  aiTrajectoryDetail: null,
  clinicalDecision: null,
  planModificationNotes: null,
  referringDoctorNotified: false,
  scheduledDate: "2026-04-20",
  reviewStatus: "pending" as const,
  createdAt: "2026-04-01T08:00:00.000Z",
};

async function installPhysioApiStubs(page: Page): Promise<void> {
  const json = (route: Route, body: unknown) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  await page.route(`**/api/physio/episodes/${EPISODE_ID}`, (route) =>
    json(route, EPISODE_PAYLOAD),
  );
  await page.route(`**/api/physio/reviews/episode/${EPISODE_ID}`, (route) =>
    json(route, { reviews: [], pending: PENDING_REVIEW }),
  );
}

test("?tab=reviews deep-link lands on the visibly-active Progress tab", async ({
  page,
}) => {
  await installPhysioApiStubs(page);

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/physio/episodes/${EPISODE_ID}?tab=reviews`);

  // Page header proves the route resolved and the episode loaded —
  // without this, asserting tab state below would be ambiguous (a
  // missing page would also have no active tab).
  await expect(
    page.getByTestId("page-physio-episode-detail"),
  ).toBeVisible();

  // The Progress trigger (value="reviews", testid="tab-physio-progress")
  // must be the active one. Radix Tabs writes data-state="active" on
  // the selected trigger and "inactive" on the rest, so this assertion
  // is the user-visible "this tab is selected" contract.
  await expect(page.getByTestId("tab-physio-progress")).toHaveAttribute(
    "data-state",
    "active",
  );
  // Overview must NOT be active — guards against a regression where
  // both triggers end up active or the controlled hook silently
  // collapses back to the default tab.
  await expect(page.getByTestId("tab-physio-overview")).toHaveAttribute(
    "data-state",
    "inactive",
  );

  // Confirm the ReviewsTab content actually rendered (Radix only mounts
  // the active TabsContent by default). The "Progress reviews" heading
  // and "New review" button live inside the Reviews TabsContent, and
  // the pending placeholder we stubbed should surface as a row.
  await expect(
    page.getByRole("heading", { name: "Progress reviews" }),
  ).toBeVisible();
  await expect(page.getByTestId("button-physio-review-new")).toBeVisible();
  await expect(
    page.getByTestId(`pending-physio-review-${REVIEW_ID}`),
  ).toBeVisible();
});
