/**
 * PhysioEpisodeDetail — custom snooze picker round-trip (Task #1174).
 *
 * Task #1174 added a "Custom…" snooze option (1–90 days) on the Episode
 * Progress (Reviews) tab next to the existing 3-day / 1-week presets.
 * The companion Vitest suite
 * (`src/pages/physio/__tests__/PhysioEpisodeDetailReviews.test.tsx`)
 * locks the open → validate → apply → close flow at the component
 * level with mocked physioApi. This spec closes the loop in a real
 * Chromium build against a real /api/auth login + an intercepted
 * snooze endpoint, so a ReviewsTab refactor that breaks the wiring
 * between the picker UI and the POST .../snooze call is caught even
 * when the unit test stays green.
 *
 * Strategy mirrors physio-episode-detail-tab-deep-link.spec.ts:
 *   1. Seed a throwaway org/branch/branch_admin so the real login
 *      emits an org-scoped JWT, and enable physio for that org so
 *      ModuleGate doesn't short-circuit /physio routes.
 *   2. Stub the physio API endpoints the Reviews tab touches
 *      (getEpisode, listReviews, GET snooze) and capture the POST
 *      snooze body so we can assert the typed day count reaches the
 *      server.
 *   3. Open the custom picker, prove Apply is disabled for an
 *      out-of-range value, then type a valid value and assert the POST
 *      carries it and the active-snooze state surfaces.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";

const TAG = `phycs${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const EPISODE_ID = 9_991_174;
const PATIENT_ID = 9_991_175;
const REVIEW_ID = 9_991_176;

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

  await ensurePhysioEnabledForOrg(fixtures.orgId);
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
    await q(`DELETE FROM module_toggles WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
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
  scheduledDate: "2099-06-15",
  reviewStatus: "pending" as const,
  createdAt: "2026-04-01T08:00:00.000Z",
};

const ALLOWED_DAYS = [3, 7];

async function installPhysioApiStubs(
  page: Page,
  capturedDays: { value: number | null },
): Promise<void> {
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

  // GET / POST / DELETE all live on the same .../snooze path; branch
  // on the HTTP method. The POST handler records the day count the UI
  // sent and echoes back an active snooze so the page flips to the
  // "Snoozed until …" state.
  await page.route(
    `**/api/physio/reviews/${EPISODE_ID}/snooze`,
    (route) => {
      const method = route.request().method();
      if (method === "POST") {
        const body = route.request().postDataJSON() as { days?: number };
        capturedDays.value =
          typeof body?.days === "number" ? body.days : null;
        return json(route, {
          snooze: {
            orgId: 1,
            physioId: 1,
            episodeId: EPISODE_ID,
            snoozedUntil: new Date(Date.now() + 86_400_000).toISOString(),
            reason: null,
            createdAt: new Date().toISOString(),
          },
          allowedDays: ALLOWED_DAYS,
        });
      }
      // GET (initial hydrate): no active snooze yet.
      return json(route, { snooze: null, allowedDays: ALLOWED_DAYS });
    },
  );
}

test("custom snooze picker posts the typed day count and surfaces the active snooze", async ({
  page,
}) => {
  const capturedDays: { value: number | null } = { value: null };
  await installPhysioApiStubs(page, capturedDays);

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/physio/episodes/${EPISODE_ID}?tab=reviews`);

  await expect(page.getByTestId("page-physio-episode-detail")).toBeVisible();
  await expect(
    page.getByTestId(`pending-physio-review-${REVIEW_ID}`),
  ).toBeVisible();

  // Open the inline picker. Presets remain; the numeric input appears.
  await page.getByTestId("button-physio-review-snooze-custom").click();
  const input = page.getByTestId("input-physio-review-snooze-custom-days");
  await expect(input).toBeVisible();
  const apply = page.getByTestId("button-physio-review-snooze-custom-apply");

  // Out-of-range value (91 > 90) keeps Apply disabled — the picker
  // never lets an invalid window reach the server.
  await input.fill("91");
  await expect(apply).toBeDisabled();

  // A valid in-range value re-enables Apply and posts that exact count.
  await input.fill("21");
  await expect(apply).toBeEnabled();
  await apply.click();

  // The POST carried the typed day count …
  await expect.poll(() => capturedDays.value).toBe(21);

  // … and the page collapses the picker and shows the active snooze.
  await expect(
    page.getByTestId("text-physio-review-snooze-active"),
  ).toBeVisible();
  await expect(input).toHaveCount(0);
});
