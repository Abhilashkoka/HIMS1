/**
 * PhysioInitialAssessment — pain-marker `painType` survives a save →
 * reload round-trip (Task #1274).
 *
 * Companion to the `side`-survives-reload spec (Task #1215). That spec
 * guards the marker's laterality across the save/reload round-trip; the
 * SAME wire contract (`bodyChartData: PainMarker[]`) also carries each
 * marker's `painType` (sharp/dull/burning/aching/numbness). A regression
 * that silently dropped `painType` anywhere in the round-trip — the
 * request body, the server's column mapping, the GET response, or the
 * page's hydration — would be just as clinically misleading: a "burning"
 * sciatica marker quietly re-rendering as the default "sharp" changes how
 * the printed assessment reads, and (unlike `side`) there is NO
 * coordinate-derived backfill for `painType`, so a dropped value renders
 * an empty label with no colour. This spec is the user-visible guard.
 *
 * Strategy:
 *   1. Seed a throwaway org/branch/branch_admin so the real /api/auth
 *      login emits an org-scoped JWT (same pattern as the side spec).
 *   2. Stub only the assessment endpoints the page hits — POST create,
 *      GET by id, PUT update — using a captured `savedBody` so the stub
 *      plays back exactly what the page sent. This is the seam where the
 *      regression would surface: if the page omits `painType` from the
 *      create payload, our stub captures the omission; if hydration
 *      drops it, our chip assertion fails.
 *   3. Switch the active pain type to "burning" via the pain-type chip
 *      row (the default is "sharp"), then click the front body SVG to
 *      place a marker carrying painType "burning". Asserting a NON-default
 *      type matters: a regression that drops `painType` would leave the
 *      chip blank rather than collapsing to "sharp", but choosing a
 *      distinct type keeps the assertion meaningful either way.
 *   4. Save → page navigates to the edit URL; capture confirms the POST
 *      body carried painType "burning".
 *   5. Navigate away (about:blank) and back — full document load, so the
 *      React tree, in-memory marker state, and any wouter history are
 *      discarded. Hydration must come from the GET response.
 *   6. Assert the body-chart chip still reads "Burning" with the burning
 *      colour (#f97316 → rgb(249, 115, 22)) on its border.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";

const TAG = `phyt${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const EPISODE_ID = 9_991_274;
const ASSESSMENT_ID = 9_991_275;

// burning = "#f97316" in BodyChartCanvas PAIN_COLORS; the chip border
// uses this colour inline, which the browser reports as rgb form.
const BURNING_RGB = "rgb(249, 115, 22)";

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

interface CapturedAssessment {
  bodyChartData: unknown[];
}

function makeAssessmentPayload(captured: CapturedAssessment) {
  // Mirror the shape PhysioAssessment expects on the client (only
  // the fields the page reads matter — everything else can be null).
  return {
    id: ASSESSMENT_ID,
    orgId: 1,
    branchId: 1,
    episodeId: EPISODE_ID,
    assessmentType: "initial",
    chiefComplaint: null,
    onsetDate: null,
    onsetType: null,
    durationWeeks: null,
    painScoreNrs: null,
    bodyChartData: captured.bodyChartData,
    aggravatingFactors: null,
    easingFactors: null,
    previousEpisodes: false,
    previousPhysio: false,
    previousPhysioOutcome: null,
    redFlags: [],
    yellowFlags: [],
    posturalFindings: null,
    gaitFindings: null,
    romMeasurements: [],
    strengthTesting: [],
    specialTests: [],
    functionalScores: [],
    clinicalImpression: null,
    physioDiagnosis: null,
    icd10Suggestion: null,
    precautions: null,
    contraindications: null,
    signedAt: null,
    signedBy: null,
    createdAt: "2026-05-07T08:00:00.000Z",
    updatedAt: "2026-05-07T08:00:00.000Z",
  };
}

async function installAssessmentStubs(
  page: Page,
  captured: CapturedAssessment,
): Promise<void> {
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  // Outcome-score config: page fires this on mount; failing it is
  // non-fatal (page falls back to unfiltered) but stubbing keeps the
  // network log clean and the test deterministic.
  await page.route(
    "**/api/physio/settings/outcome-score-config",
    (route) => json(route, { physioOutcomeScoreConfig: null }),
  );

  // Create — capture the bodyChartData the page sent so the GET stub
  // can replay it. THIS is the seam under test: if the page or the
  // wire contract drops `painType`, it disappears here and the
  // asserted chip will lose its label + colour.
  await page.route("**/api/physio/assessments", async (route) => {
    if (route.request().method() !== "POST") {
      return route.continue();
    }
    const raw = route.request().postData() ?? "{}";
    const body = JSON.parse(raw) as { bodyChartData?: unknown[] };
    captured.bodyChartData = Array.isArray(body.bodyChartData)
      ? body.bodyChartData
      : [];
    return json(route, makeAssessmentPayload(captured), 201);
  });

  // GET / PUT by id — both replay the captured payload so a second
  // visit (post-reload) hydrates from the same shape the server
  // would persist + return.
  await page.route(
    `**/api/physio/assessments/${ASSESSMENT_ID}`,
    async (route) => {
      const method = route.request().method();
      if (method === "GET") {
        return json(route, makeAssessmentPayload(captured));
      }
      if (method === "PUT") {
        const raw = route.request().postData() ?? "{}";
        const body = JSON.parse(raw) as { bodyChartData?: unknown[] };
        if (Array.isArray(body.bodyChartData)) {
          captured.bodyChartData = body.bodyChartData;
        }
        return json(route, makeAssessmentPayload(captured));
      }
      return route.continue();
    },
  );
}

test("manually-chosen pain-marker painType survives save + reload", async ({
  page,
}) => {
  const captured: CapturedAssessment = { bodyChartData: [] };
  await installAssessmentStubs(page, captured);

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/physio/episodes/${EPISODE_ID}/assessment/new`);

  // Body Chart section is in the default-open set, so the SVG is
  // immediately interactive. Confirm it before clicking — if
  // ModuleGate or routing regressed, the SVG won't be present and
  // the pain-type step below would silently fail.
  const frontSvg = page.getByTestId("body-chart-svg-front");
  await expect(frontSvg).toBeVisible();

  // Switch the active pain type to "burning" BEFORE placing the
  // marker — addMarker captures activePainType at click time, so this
  // is the only mechanism by which a marker takes a non-default type.
  // The default is "sharp"; choosing "burning" keeps the asserted
  // state distinct from the default.
  await page.getByTestId("body-chart-pain-type-burning").click();

  // Click the front body SVG to drop a single marker. Exact position
  // is irrelevant to painType (it only derives `side`); centre is fine.
  const box = await frontSvg.boundingBox();
  expect(box).not.toBeNull();
  await frontSvg.click({
    position: { x: box!.width / 2, y: box!.height / 2 },
  });

  // Exactly one chip should appear. Match the chip container testid
  // (`body-chart-chip-<markerId>`) while excluding the nested side
  // button (`body-chart-chip-side-<markerId>`), which shares the prefix.
  const chipSelector =
    '[data-testid^="body-chart-chip-"]:not([data-testid^="body-chart-chip-side-"])';
  const chip = page.locator(chipSelector);
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText("Burning");
  await expect(chip).toHaveCSS("border-color", BURNING_RGB);

  // Save → page should call createAssessment and navigate to the
  // edit URL. Wait for that URL change so we know the POST landed
  // and our capture ran.
  await page.getByTestId("btn-save-assessment").click();
  await expect(page).toHaveURL(
    new RegExp(
      `/physio/episodes/${EPISODE_ID}/assessment/${ASSESSMENT_ID}$`,
    ),
  );

  // Sanity-check the captured request body. This isn't redundant
  // with the chip assertion below — without it, a regression that
  // drops `painType` *only on hydration* (e.g. server-side column
  // missing from the SELECT) would look identical to one that drops
  // it *only on create*, and we'd lose half the diagnostic value.
  expect(captured.bodyChartData).toHaveLength(1);
  expect(captured.bodyChartData[0]).toMatchObject({ painType: "burning" });

  // Navigate away (full document load) and back — discards the React
  // tree, in-memory marker state, and wouter history. The re-rendered
  // chip can only be sourced from the GET response.
  await page.goto("about:blank");
  await page.goto(
    `/physio/episodes/${EPISODE_ID}/assessment/${ASSESSMENT_ID}`,
  );

  // The chip must still read "Burning" with the burning colour. If
  // `painType` was dropped anywhere in the round-trip there is no
  // backfill (unlike `side`), so the label would be empty and the
  // border colour would not be burning — failing this assertion.
  const reloadedChip = page.locator(chipSelector);
  await expect(reloadedChip).toHaveCount(1);
  await expect(reloadedChip).toContainText("Burning");
  await expect(reloadedChip).toHaveCSS("border-color", BURNING_RGB);
});
