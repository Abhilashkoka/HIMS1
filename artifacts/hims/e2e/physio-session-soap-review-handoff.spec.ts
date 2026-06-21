/**
 * Physiotherapy session note → AI SOAP review handoff in-browser
 * (Task #1059).
 *
 * The "Review side-by-side" button on PhysioSessionNote hands the
 * AI-generated SOAP draft to PhysioAiSoapReview through `sessionStorage`
 * (key `physio_soap_draft_<sessionId>`) rather than a query param or a
 * server round-trip. PhysioAiSoapReview reads that key on mount, seeds
 * its editable textareas from it, and then removes the key. This is the
 * only path that carries the *unsaved* draft across the navigation, so a
 * regression (renamed key, dropped write, server-draft taking
 * precedence) would silently lose the therapist's AI draft with no
 * compile-time signal.
 *
 * Where the Vitest/RTL suites stub `physioApi` inside JSDOM, this spec
 * drives the real React build inside Chromium so it covers the actual
 * wouter navigation + the live `sessionStorage` write/read seam between
 * the two pages.
 *
 * Strategy:
 *   1. Seed a minimal org/branch/branch_admin in Postgres so the real
 *      /api/auth login emits an org-scoped JWT (Phase 2c rejects a
 *      JWT without `orgId` on writes — same pattern as the discharge
 *      gating spec).
 *   2. Stub the three physio endpoints the flow touches:
 *        - `GET  /api/physio/sessions/:id`  (getSession, hit on both
 *           pages),
 *        - `POST /api/physio/ai/generateSoapNotes` (AI draft),
 *        - `PUT  /api/physio/sessions/:id`  (confirm & save).
 *      The session is returned with a *different* `aiSoapDraft` than the
 *      AI endpoint, so asserting the review page shows the AI value
 *      proves the sessionStorage handoff wins over the server draft.
 *   3. Drive the flow end to end: generate AI SOAP → "Review
 *      side-by-side" → assert the draft surfaces on the review page →
 *      assert the sessionStorage key was consumed → edit a field →
 *      "Confirm & apply SOAP" → assert the PUT carries the edited draft
 *      and the success toast shows.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";
import { expectToast } from "./_helpers/toast";

const TAG = `phys${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const EPISODE_ID = 9_991_059;
const SESSION_ID = 9_991_060;
const PATIENT_ID = 9_991_061;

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
  // `orgId` (TOKEN_MISSING_ORG → 401). The confirm step does a PUT, so
  // we mirror the org-scoped login the rest of the app expects.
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
  // short-circuit /physio routes to "Module unavailable". See
  // `_helpers/physio-module.ts` for the full rationale; the row is
  // cleaned up in afterAll alongside the org.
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

// A draft (unsigned, attendance=present) session so the "AI SOAP"
// action button and the "Review side-by-side" handoff button both
// render. `aiSoapDraft` is deliberately set to a *server* value that
// differs from the AI endpoint response below — the review page must
// prefer the sessionStorage handoff over this, so showing the AI value
// proves the handoff wins.
const SERVER_DRAFT = {
  subjective: "SERVER fallback subjective — must NOT appear",
  objective: "SERVER fallback objective — must NOT appear",
  assessment: "SERVER fallback assessment — must NOT appear",
  plan: "SERVER fallback plan — must NOT appear",
};

const SESSION_PAYLOAD = {
  id: SESSION_ID,
  orgId: 1,
  branchId: 1,
  episodeId: EPISODE_ID,
  patientId: PATIENT_ID,
  physioId: null,
  planId: null,
  sessionNumber: 3,
  sessionDate: "2026-04-20",
  sessionTime: "10:30",
  durationMinutes: 30,
  attendanceStatus: "present" as const,
  cancellationReason: null,
  painScore: 4,
  hepCompliance: "partial" as const,
  subjectiveNotes: "Knee feels looser, less morning stiffness.",
  responseToTreatment: "Tolerated mobilisations well.",
  adverseReaction: false,
  adverseReactionDetail: null,
  assessmentNotes: null,
  progressStatus: "on_track" as const,
  planNextSession: null,
  soapSubjective: null,
  soapObjective: null,
  soapAssessment: null,
  soapPlan: null,
  aiSoapDraft: SERVER_DRAFT,
  aiSoapGenerated: true,
  aiSoapConfirmed: false,
  audioFilePath: null,
  medasrTranscript: "Patient reports reduced stiffness over the past week.",
  medasrTranscriptStatus: "ready",
  objectiveMeasurements: null,
  treatmentsAdministered: ["Manual therapy — joint mobilisation"],
  signedAt: null,
  createdAt: "2026-04-20T08:00:00.000Z",
  updatedAt: "2026-04-20T10:00:00.000Z",
};

// What the AI endpoint returns when the therapist clicks "AI SOAP".
// Distinct from SERVER_DRAFT so we can prove the handoff path.
const AI_SOAP = {
  subjective: "AI subjective: patient reports improving knee mobility.",
  objective: "AI objective: ROM 0–120°, mild effusion resolving.",
  assessment: "AI assessment: post-op ACL recovery on track.",
  plan: "AI plan: progress to closed-chain strengthening.",
};

interface ConfirmCapture {
  body: Record<string, unknown> | null;
}

async function installStubs(
  page: Page,
  capture: ConfirmCapture,
): Promise<void> {
  const json = (route: Route, body: unknown) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  // getSession — hit on both the session note page and the review page.
  // PUT (updateSession) is the confirm step; capture its body so we can
  // assert the (edited) draft is what gets persisted.
  await page.route(`**/api/physio/sessions/${SESSION_ID}`, (route) => {
    const method = route.request().method();
    if (method === "PUT") {
      try {
        capture.body = JSON.parse(route.request().postData() ?? "{}");
      } catch {
        capture.body = null;
      }
      return json(route, { ...SESSION_PAYLOAD });
    }
    return json(route, SESSION_PAYLOAD);
  });

  // AI SOAP generation.
  await page.route(
    `**/api/physio/ai/generateSoapNotes`,
    (route) =>
      json(route, {
        data: AI_SOAP,
        source: "rule_engine",
        modelUsed: "physio-rule-engine",
        latencyMs: 12,
      }),
  );
}

test("AI SOAP draft hands off to the review page via sessionStorage and saves the edited draft", async ({
  page,
}) => {
  const capture: ConfirmCapture = { body: null };
  await installStubs(page, capture);

  await login(page, { username: USERNAME, password: PASSWORD });

  // Edit-mode session note page: `/physio/episodes/:id/session/:id`.
  // (The "Review side-by-side" handoff button only renders in edit mode.)
  await page.goto(
    `/physio/episodes/${EPISODE_ID}/session/${SESSION_ID}`,
  );

  // Sanity: the session loaded. The SOAP textareas exist and the AI
  // SOAP action button is present (attendance=present, unsigned).
  await expect(page.getByTestId("textarea-soap-s")).toBeVisible();
  const aiSoapBtn = page.getByRole("button", { name: "AI SOAP", exact: true });
  await expect(aiSoapBtn).toBeVisible();

  // Generate the AI SOAP draft → the "AI SOAP Draft" section appears
  // with the per-quadrant preview and the "Review side-by-side" button.
  await aiSoapBtn.click();
  await expectToast(page, /AI SOAP draft generated/i);

  const reviewBtn = page.getByRole("button", {
    name: /Review side-by-side/i,
  });
  await expect(reviewBtn).toBeVisible();

  // The handoff: clicking writes the draft to sessionStorage and
  // navigates to the review page.
  await reviewBtn.click();
  await expect(page).toHaveURL(
    new RegExp(
      `/physio/episodes/${EPISODE_ID}/session/${SESSION_ID}/soap-review$`,
    ),
  );

  // Review page header proves the route resolved.
  await expect(
    page.getByRole("heading", { name: "AI SOAP Review" }),
  ).toBeVisible();

  // The draft surfaced from sessionStorage — and crucially it shows the
  // AI values, NOT the differing server `aiSoapDraft`, proving the
  // handoff path wins over the server draft.
  await expect(page.getByTestId("textarea-ai-soap-s")).toHaveValue(
    AI_SOAP.subjective,
  );
  await expect(page.getByTestId("textarea-ai-soap-o")).toHaveValue(
    AI_SOAP.objective,
  );
  await expect(page.getByTestId("textarea-ai-soap-a")).toHaveValue(
    AI_SOAP.assessment,
  );
  await expect(page.getByTestId("textarea-ai-soap-p")).toHaveValue(
    AI_SOAP.plan,
  );

  // The handoff key is consumed (removed) on read, so a refresh/back
  // wouldn't re-apply a stale draft.
  const leftoverDraft = await page.evaluate(
    (sid) => sessionStorage.getItem(`physio_soap_draft_${sid}`),
    SESSION_ID,
  );
  expect(leftoverDraft).toBeNull();

  // Edit the subjective field, then confirm & save.
  const editedSubjective = `${AI_SOAP.subjective} (therapist edit)`;
  const subjectiveBox = page.getByTestId("textarea-ai-soap-s");
  await subjectiveBox.fill(editedSubjective);

  await page.getByTestId("button-soap-confirm").click();
  await expectToast(page, /SOAP notes confirmed and saved/i);

  // The PUT carried the edited draft — proving the full chain
  // (sessionStorage → review state → edit → persist) is intact.
  expect(capture.body).not.toBeNull();
  expect(capture.body).toMatchObject({
    soapSubjective: editedSubjective,
    soapObjective: AI_SOAP.objective,
    soapAssessment: AI_SOAP.assessment,
    soapPlan: AI_SOAP.plan,
  });

  // Confirm navigates back to the session note page.
  await expect(page).toHaveURL(
    new RegExp(`/physio/episodes/${EPISODE_ID}/session/${SESSION_ID}$`),
  );
});
