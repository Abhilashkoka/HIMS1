/**
 * Physiotherapy outcome-instrument dropdown honours the org's
 * outcome-score config end-to-end (Task #1098).
 *
 * The "Add outcome tool" dropdown on PhysioInitialAssessment and the
 * "Record outcome score" Score dropdown on PhysioOutcomeTracker are
 * both filtered by the org-level `physioOutcomeScoreConfig`. The config
 * is a per-specialty map (`{ specialtySlug: instrumentLabel[] }`) the
 * admin saves; clinicians then see only the enabled instruments,
 * narrowed further when they pick a specialty. Three things can break
 * this silently with no compile-time signal:
 *   1. the settings shape served by
 *      `GET /api/physio/settings/outcome-score-config`,
 *   2. the free-text → canonical-code alias map
 *      (`INSTRUMENT_ALIASES` in `physio-api.ts`), and
 *   3. the per-specialty DEFAULT config the backend falls back to for
 *      an org that never configured anything.
 *
 * The Vitest/RTL suites stub `physioApi` inside JSDOM, so they cannot
 * catch a regression in the *real* GET endpoint shape or the default
 * config. This spec therefore drives the real React build in Chromium
 * against the real settings endpoint, backed by a real
 * `org_settings.physio_outcome_score_config` row seeded in Postgres —
 * the only un-stubbed seam is the one under test. The unrelated
 * episode/outcomes/plans fetches (best-effort, swallowed on error) are
 * stubbed so the pages render deterministically.
 *
 * Two throwaway orgs are seeded:
 *   - CONFIGURED: a custom per-specialty config saved using *aliases*
 *     ("Oswestry", "Quick DASH", "Berg Balance Scale", "Modified
 *     Ashworth"). Asserting the dropdown shows the canonical codes
 *     (ODI, DASH, BBS, MAS) proves both the settings round-trip and
 *     the alias map. Switching specialty narrows to a different set.
 *   - DEFAULT: no config row → the backend serves
 *     DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG, whose union spans every
 *     canonical instrument, so an unconfigured org still shows all of
 *     them.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";

const TAG = `phys${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";

const CONFIGURED_USER = `${TAG}-cfg-admin`;
const DEFAULT_USER = `${TAG}-def-admin`;

// Fake episode id used only in the deep-link URL — the episode fetch is
// stubbed, so the row never has to exist.
const EPISODE_ID = 9_991_098;

// The custom config the "admin" saved for the CONFIGURED org. Values are
// deliberately free-text *aliases* so a passing assertion proves the
// frontend alias map resolves them to canonical codes.
const CONFIGURED_CONFIG = {
  musculoskeletal: ["Oswestry", "Quick DASH"], // → ODI, DASH
  neurological: ["Berg Balance Scale", "Modified Ashworth"], // → BBS, MAS
};
const MSK_EXPECTED = ["DASH", "ODI"];
const NEURO_EXPECTED = ["BBS", "MAS"];

// Union of the backend DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG across every
// specialty — what an unconfigured org must show. Kept in sync with
// `DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG` in
// `services/physio/settings.ts` and the canonical SCORE_TOOLS list.
const ALL_INSTRUMENTS = [
  "BBS",
  "Barthel",
  "DASH",
  "HOOS",
  "KOOS",
  "LEFS",
  "MAS",
  "NDI",
  "NPRS",
  "ODI",
  "OKS",
  "PSFS",
  "TUG",
  "WOMAC",
];

const fixtures: {
  configuredOrgId?: number;
  configuredBranchId?: number;
  configuredUserId?: number;
  defaultOrgId?: number;
  defaultBranchId?: number;
  defaultUserId?: number;
} = {};

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

async function seedOrg(
  label: string,
  username: string,
): Promise<{ orgId: number; branchId: number; userId: number }> {
  const orgRows = await q<{ id: number }>(
    `INSERT INTO auth_organizations (name, short_code, is_active)
     VALUES ($1, $2, true) RETURNING id`,
    [`${TAG} ${label} Org`, `${TAG.slice(0, 10)}${label.slice(0, 1)}`],
  );
  const orgId = orgRows[0]!.id;

  const branchRows = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [orgId, `${TAG}-${label}-br`, `${TAG} ${label} branch`],
  );
  const branchId = branchRows[0]!.id;

  const userRows = await q<{ id: number }>(
    `INSERT INTO auth_users
       (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, username, PASSWORD_HASH, `${TAG} ${label} Admin`, branchId],
  );
  const userId = userRows[0]!.id;

  await ensurePhysioEnabledForOrg(orgId);
  return { orgId, branchId, userId };
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const configured = await seedOrg("cfg", CONFIGURED_USER);
  fixtures.configuredOrgId = configured.orgId;
  fixtures.configuredBranchId = configured.branchId;
  fixtures.configuredUserId = configured.userId;

  // The "admin saved a per-specialty config" step: a real
  // `org_settings` row keyed on this org. The settings GET endpoint
  // reads exactly this column, so seeding it exercises the real
  // serve-side shape rather than a stub.
  await q(
    `INSERT INTO org_settings (org_id, physio_outcome_score_config)
     VALUES ($1, $2::jsonb)`,
    [configured.orgId, JSON.stringify(CONFIGURED_CONFIG)],
  );

  const def = await seedOrg("def", DEFAULT_USER);
  fixtures.defaultOrgId = def.orgId;
  fixtures.defaultBranchId = def.branchId;
  fixtures.defaultUserId = def.userId;
  // Intentionally NO org_settings row for the default org → backend
  // falls back to DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG.
});

test.afterAll(async () => {
  const userIds = [fixtures.configuredUserId, fixtures.defaultUserId].filter(
    (v): v is number => typeof v === "number",
  );
  for (const uid of userIds) {
    await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [uid]).catch(
      () => undefined,
    );
    await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [uid]).catch(
      () => undefined,
    );
    await q(`DELETE FROM auth_users WHERE id = $1`, [uid]).catch(
      () => undefined,
    );
  }
  const branchIds = [
    fixtures.configuredBranchId,
    fixtures.defaultBranchId,
  ].filter((v): v is number => typeof v === "number");
  for (const bid of branchIds) {
    await q(`DELETE FROM auth_branches WHERE id = $1`, [bid]).catch(
      () => undefined,
    );
  }
  const orgIds = [fixtures.configuredOrgId, fixtures.defaultOrgId].filter(
    (v): v is number => typeof v === "number",
  );
  for (const oid of orgIds) {
    await q(`DELETE FROM org_settings WHERE org_id = $1`, [oid]).catch(
      () => undefined,
    );
    await q(`DELETE FROM module_toggles WHERE org_id = $1`, [oid]).catch(
      () => undefined,
    );
    await q(`DELETE FROM auth_organizations WHERE id = $1`, [oid]).catch(
      () => undefined,
    );
  }
});

/**
 * Stub the unrelated, best-effort data fetches both pages fire on mount
 * so the page renders deterministically. The outcome-score-config
 * endpoint is deliberately NOT stubbed — it is the seam under test and
 * is served from the seeded `org_settings` row.
 */
async function stubAncillaryFetches(page: Page): Promise<void> {
  const json = (route: Route, body: unknown) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  await page.route("**/api/physio/episodes/*", (route) =>
    route.request().method() === "GET"
      ? json(route, { id: EPISODE_ID, referralId: null, patientId: 1 })
      : route.fallback(),
  );
  await page.route("**/api/physio/outcomes/episode/*", (route) =>
    json(route, { outcomes: [] }),
  );
  await page.route("**/api/physio/plans/episode/*", (route) =>
    json(route, { plans: [] }),
  );
}

/**
 * Open a shadcn/Radix Select by its trigger test id, read the canonical
 * instrument codes from the option list, then close it. Option labels
 * are either bare codes ("ODI") or "CODE — Long label"; we keep just
 * the leading code. Returns the codes sorted for stable comparison.
 */
async function readInstrumentOptions(
  page: Page,
  triggerTestId: string,
): Promise<string[]> {
  await page.getByTestId(triggerTestId).click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  const texts = await listbox.getByRole("option").allInnerTexts();
  await page.keyboard.press("Escape");
  await expect(listbox).toBeHidden();
  return texts
    .map((t) => t.split("—")[0].trim())
    .filter((t) => t.length > 0)
    .sort();
}

async function selectSpecialty(page: Page, name: string): Promise<void> {
  await page.getByTestId("select-physio-outcome-specialty").click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await listbox.getByRole("option", { name, exact: true }).click();
  await expect(listbox).toBeHidden();
}

test("Initial Assessment 'Add outcome tool' dropdown honours the per-specialty config (aliases resolved) and narrows on specialty switch", async ({
  page,
}) => {
  await stubAncillaryFetches(page);
  await login(page, { username: CONFIGURED_USER, password: PASSWORD });

  await page.goto(`/physio/episodes/${EPISODE_ID}/assessment/new`);

  // Expand the (collapsed-by-default) Outcome Scores section.
  await page.getByRole("button", { name: "Outcome Scores" }).click();
  await expect(
    page.getByTestId("select-physio-outcome-specialty"),
  ).toBeVisible();

  // Narrow to the musculoskeletal specialty → only its two configured
  // instruments, with the "Oswestry"/"Quick DASH" aliases resolved to
  // the canonical ODI/DASH codes.
  await selectSpecialty(page, "musculoskeletal");
  expect(await readInstrumentOptions(page, "outcome-add-tool")).toEqual(
    MSK_EXPECTED,
  );

  // Switching specialty narrows further to a different set.
  await selectSpecialty(page, "neurological");
  expect(await readInstrumentOptions(page, "outcome-add-tool")).toEqual(
    NEURO_EXPECTED,
  );
});

test("Outcome Tracker 'Record score' dropdown honours the per-specialty config and narrows on specialty switch", async ({
  page,
}) => {
  await stubAncillaryFetches(page);
  await login(page, { username: CONFIGURED_USER, password: PASSWORD });

  await page.goto(`/physio/episodes/${EPISODE_ID}/outcomes`);

  // Open the record form so the specialty filter + Score dropdown show.
  await page.getByTestId("button-physio-outcome-new").click();
  await expect(
    page.getByTestId("select-physio-outcome-specialty"),
  ).toBeVisible();

  await selectSpecialty(page, "musculoskeletal");
  expect(await readInstrumentOptions(page, "select-physio-outcome-name")).toEqual(
    MSK_EXPECTED,
  );

  await selectSpecialty(page, "neurological");
  expect(await readInstrumentOptions(page, "select-physio-outcome-name")).toEqual(
    NEURO_EXPECTED,
  );
});

test("Unconfigured org still shows every canonical instrument (backend default config)", async ({
  page,
}) => {
  await stubAncillaryFetches(page);
  await login(page, { username: DEFAULT_USER, password: PASSWORD });

  await page.goto(`/physio/episodes/${EPISODE_ID}/assessment/new`);

  await page.getByRole("button", { name: "Outcome Scores" }).click();
  await expect(
    page.getByTestId("select-physio-outcome-specialty"),
  ).toBeVisible();

  // Default "All enabled instruments" view (no specialty picked): the
  // union of the backend default per-specialty config spans every
  // canonical instrument, so the dropdown is effectively unfiltered.
  expect(await readInstrumentOptions(page, "outcome-add-tool")).toEqual(
    ALL_INSTRUMENTS,
  );
});
