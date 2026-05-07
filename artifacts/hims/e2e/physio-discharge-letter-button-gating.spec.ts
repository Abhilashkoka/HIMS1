/**
 * Physiotherapy discharge letter — Print/Email button gating in-browser
 * (Task #1090).
 *
 * Companion Playwright spec to the Vitest/RTL gating tests in
 * `src/pages/physio/__tests__/PhysioDischarge.test.tsx`. Where those
 * unit tests stub `physioApi` directly inside JSDOM, this spec exercises
 * the real React build inside Chromium so the asserted behavior covers:
 *
 *   - the actual render lifecycle the user sees (hydration, effects,
 *     wouter routing, query invalidations),
 *   - the real `disabled` + `title` attribute pipeline shadcn `Button`
 *     emits, including the moment Print/Email become clickable,
 *   - and the DOM contract (testids + tooltip strings) that production
 *     CSS / pop-up handlers depend on.
 *
 * Strategy:
 *   1. Seed a minimal org/branch/branch_admin in Postgres so the real
 *      /api/auth login emits an org-scoped JWT (Phase 2c rejects the
 *      JWT used here otherwise — see indent-approval-flow.spec.ts for
 *      the same pattern).
 *   2. Stub the four `physioApi.*` HTTP endpoints the page hits on
 *      load (`getEpisode`, `getDischarge`, `listOutcomes`,
 *      `listSessions`) with Playwright route mocks so we don't need to
 *      seed the entire physio_referrals → episodes → discharges chain.
 *   3. Visit `/physio/episodes/:id/discharge` (twice, with the
 *      stubbed `getDischarge` returning `null` then a real row), and
 *      verify the Print + Email buttons:
 *        - are absent until a discharge row exists,
 *        - are `disabled` with the
 *          "Sign the assessment to enable printing/emailing" title
 *          until the sign checkbox is ticked,
 *        - become enabled once the checkbox is ticked.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";

const TAG = `phyd${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const EPISODE_ID = 9_990_011;
const DISCHARGE_ID = 9_990_022;
const PATIENT_ID = 9_990_033;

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
  // `orgId` (TOKEN_MISSING_ORG → 401). The login here only needs to
  // *succeed* (HIMS just needs a valid session token in localStorage),
  // but we mirror the indent-approval seed shape so the same pattern
  // is recognizable to anyone familiar with that spec.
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

  // Enable physio for the seeded throwaway org so ModuleGate doesn't
  // short-circuit /physio routes to "Module unavailable" — without
  // this, the discharge page would render the "Module unavailable"
  // screen and the gating assertions would have nothing to bind to.
  // Task #1178 fixed the rbac.ts ORG_ID=1 hardcoding so we can now
  // key the toggle to our actual seeded org. The row is cleaned up
  // in afterAll alongside the org.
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
  episodeType: "outpatient",
  episodeStatus: "discharged",
  startDate: "2026-04-01",
  endDate: null,
  primaryPhysioId: null,
  diagnosis: "Post-op ACL reconstruction",
  totalSessionsPlanned: 14,
  sessionsCompleted: 12,
  createdAt: "2026-04-01T08:00:00.000Z",
  updatedAt: "2026-04-25T10:00:00.000Z",
};

const COMPLETE_DISCHARGE = {
  id: DISCHARGE_ID,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: PATIENT_ID,
  physioId: null,
  dischargeDate: "2026-04-25",
  dischargeReason: "goals_met" as const,
  totalSessionsAttended: 12,
  finalPainScore: 2,
  finalRomMeasurements: null,
  finalFunctionalScores: null,
  outcomeSummary: "Returned to running pain-free.",
  percentageImprovement: null,
  goalsAchieved: ["Walk pain-free"],
  goalsPartial: [],
  goalsNotAchieved: [],
  residualLimitations: null,
  dischargeHepPrescribed: true,
  recommendations: "Continue HEP for 4 weeks.",
  returnIfNeeded: true,
  referralOnDischarge: null,
  aiDischargeSummary: null,
  dischargeLetterSent: false,
  dischargeLetterSentAt: null,
  createdAt: "2026-04-25T10:00:00.000Z",
};

interface PhysioRouteOptions {
  /** What `GET /api/physio/discharge/episode/:id` should return. */
  discharge: typeof COMPLETE_DISCHARGE | null;
}

/**
 * Stub the four physio API endpoints the discharge page calls on
 * mount. We deliberately do NOT mock the auth/login endpoints — those
 * stay real so the JWT-in-localStorage flow matches production.
 */
async function installPhysioApiStubs(
  page: Page,
  opts: PhysioRouteOptions,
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

  await page.route(
    `**/api/physio/discharge/episode/${EPISODE_ID}`,
    (route) => json(route, { discharge: opts.discharge }),
  );

  // The exact discharge id route is also hit when wouter rewrites the
  // URL after the page bookmarks the canonical /discharge/:id form.
  await page.route(
    `**/api/physio/discharge/${DISCHARGE_ID}`,
    (route) => {
      if (route.request().method() === "GET") {
        return json(route, opts.discharge ?? COMPLETE_DISCHARGE);
      }
      return route.continue();
    },
  );

  await page.route(
    `**/api/physio/sessions/episode/${EPISODE_ID}`,
    (route) => json(route, { sessions: [] }),
  );

  await page.route(
    `**/api/physio/outcomes/episode/${EPISODE_ID}`,
    (route) => json(route, { outcomes: [] }),
  );
}

test("Print/Email buttons are absent until a discharge row exists", async ({
  page,
}) => {
  await installPhysioApiStubs(page, { discharge: null });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/physio/episodes/${EPISODE_ID}/discharge`);

  // The Discharge form renders even with no row yet (that's the
  // "Discharge Episode" creation mode); the Print/Email buttons are
  // the ones that should still be hidden.
  await expect(
    page.getByTestId("select-physio-discharge-reason"),
  ).toBeVisible();
  await expect(
    page.getByTestId("button-physio-discharge-print"),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("button-physio-discharge-email"),
  ).toHaveCount(0);
  // The sign checkbox is only meaningful once a row exists, so it
  // also stays hidden in this state.
  await expect(
    page.getByTestId("checkbox-physio-discharge-sign"),
  ).toHaveCount(0);
});

test("Print/Email buttons appear disabled and become enabled once the sign checkbox is ticked", async ({
  page,
}) => {
  await installPhysioApiStubs(page, { discharge: COMPLETE_DISCHARGE });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/physio/episodes/${EPISODE_ID}/discharge`);

  const printBtn = page.getByTestId("button-physio-discharge-print");
  const emailBtn = page.getByTestId("button-physio-discharge-email");
  const signBox = page.getByTestId("checkbox-physio-discharge-sign");

  // Buttons render as soon as the discharge row hydrates.
  await expect(printBtn).toBeVisible();
  await expect(emailBtn).toBeVisible();

  // Disabled-with-tooltip until signed.
  await expect(printBtn).toBeDisabled();
  await expect(emailBtn).toBeDisabled();
  await expect(printBtn).toHaveAttribute(
    "title",
    "Sign the assessment to enable printing/emailing",
  );
  await expect(emailBtn).toHaveAttribute(
    "title",
    "Sign the assessment to enable printing/emailing",
  );

  // Tick the sign checkbox → buttons enable, tooltip clears.
  await expect(signBox).toBeVisible();
  await signBox.check();
  await expect(signBox).toBeChecked();

  await expect(printBtn).toBeEnabled();
  await expect(emailBtn).toBeEnabled();
  await expect(printBtn).not.toHaveAttribute(
    "title",
    "Sign the assessment to enable printing/emailing",
  );
  await expect(emailBtn).not.toHaveAttribute(
    "title",
    "Sign the assessment to enable printing/emailing",
  );
});
