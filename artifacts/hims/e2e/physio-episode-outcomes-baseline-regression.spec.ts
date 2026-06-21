/**
 * PhysioEpisodeDetail → Outcomes tab — baseline-regression chip shows
 * up on a real episode (Task #1169).
 *
 * The baseline-regression signal (`computeOutcomeTrendSignals` in
 * `OutcomeTrendSignals.tsx`) catches a slow drift back toward — and
 * past — the patient's first reading that NEVER trips the per-step
 * regression check, because each individual step stays under the
 * instrument's MCID. It is currently only covered by a pure-helper
 * unit test and the small render component; nothing exercises the
 * full per-episode Outcomes tab.
 *
 * Why a browser test (and not just the helper unit test): the signal
 * is computed client-side from whatever rows the page actually loads
 * via `physioApi.listOutcomes(episodeId)` and renders inside the
 * Outcomes TabsContent. A regression in the page-level wiring — the
 * GET response shape, the row sort order the chip relies on to find
 * the "first" reading, or the trend block layout — could silently
 * hide the signal in production while leaving the helper test green.
 * This spec drives the real React build in Chromium against the real
 * `/api/physio/outcomes/episode/:id` endpoint, backed by real rows
 * seeded in Postgres, so nothing on the data path is stubbed.
 *
 * Scenario (NPRS, lower score = better, published MCID = 2):
 *   A series of small-step readings that improve from baseline and
 *   then drift back past it — 3 → 2 → 2 → 3 → 4 → 5 → 6. Every
 *   consecutive step is ≤ 1 (under the MCID of 2) so the per-step
 *   "regressed" check never fires, and the latest three readings span
 *   exactly 2 so the "plateau" check never fires either. But the
 *   latest reading (6) is 3 worse than the baseline (3) — over the
 *   MCID — so ONLY the baseline-regression signal must surface.
 *
 * Asserts the `outcome-trend-signal-baseline_regression-NPRS` chip is
 * visible inside the trend block, right next to the trend chart.
 */
import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";

const TAG = `phyt${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// NPRS readings, oldest → latest. Each consecutive step is ≤ 1 (under
// the MCID of 2) so neither the per-step "regressed" nor the "plateau"
// signal fires; the net drift from baseline (3 → 6 = +3) clears the
// MCID, so only the baseline-regression chip should appear.
const NPRS_SERIES = [3, 2, 2, 3, 4, 5, 6];
const NPRS_MAX = 10;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  patientId?: number;
  episodeId?: number;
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

  // org_admin so the login JWT bypasses the physio_reports RBAC check
  // and resolves to all-branch scope — the outcomes endpoint then sees
  // the seeded episode regardless of branch. (The signal under test is
  // purely client-side; the role only governs visibility of the rows.)
  const userRows = await q<{ id: number }>(
    `INSERT INTO auth_users
       (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [fixtures.orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, fixtures.branchId],
  );
  fixtures.userId = userRows[0]!.id;

  const patientRows = await q<{ id: number }>(
    `INSERT INTO patients
       (mrn, first_name, last_name, date_of_birth, gender, phone, status,
        registration_branch_id)
     VALUES ($1, 'Trend', 'Drift', '1985-06-15', 'other', $2, 'active', $3)
     RETURNING id`,
    [`MRN-${TAG}`, `+1999${Math.floor(Math.random() * 9_000_000) + 1_000_000}`, fixtures.branchId],
  );
  fixtures.patientId = patientRows[0]!.id;

  const episodeRows = await q<{ id: number }>(
    `INSERT INTO physio_care_episodes
       (org_id, branch_id, patient_id, episode_type, episode_status, start_date)
     VALUES ($1, $2, $3, 'outpatient', 'active', CURRENT_DATE)
     RETURNING id`,
    [fixtures.orgId, fixtures.branchId, fixtures.patientId],
  );
  fixtures.episodeId = episodeRows[0]!.id;

  // Seed the NPRS series across the last ~30 days, oldest first. We
  // leave `change_from_baseline` NULL on purpose so the chip computes
  // the drift itself from the date-sorted readings — exercising the
  // exact sort-order path the page relies on.
  const points = [
    "baseline",
    "week_2",
    "week_4",
    "mid_treatment",
    "follow_up_3m",
    "follow_up_6m",
    "follow_up_6m",
  ];
  for (let i = 0; i < NPRS_SERIES.length; i++) {
    const daysAgo = (NPRS_SERIES.length - 1 - i) * 5;
    const scoreDate = new Date(
      Date.now() - daysAgo * 24 * 60 * 60 * 1000,
    ).toISOString();
    await q(
      `INSERT INTO physio_outcome_scores
         (org_id, episode_id, patient_id, score_date, measurement_point,
          score_name, raw_score, max_score)
       VALUES ($1, $2, $3, $4, $5, 'NPRS', $6, $7)`,
      [
        fixtures.orgId,
        fixtures.episodeId,
        fixtures.patientId,
        scoreDate,
        points[i],
        NPRS_SERIES[i],
        NPRS_MAX,
      ],
    );
  }

  // `ensurePhysioEnabledForOrg` wires the frontend `ModuleGate`
  // (module_toggles → /api/auth/permissions). The strict API-edge
  // `physioFeatureGuard`, however, reads its own source of truth —
  // `org_settings.physio_module_enabled` — so the /physio/* routes
  // 403 (PHYSIO_MODULE_DISABLED) without a real org_settings row.
  // Seed one enabling physio org-wide; leaving physio_enabled_branches
  // at its `[]` default means every branch (including the caller's)
  // counts as enabled.
  await ensurePhysioEnabledForOrg(fixtures.orgId);
  await q(
    `INSERT INTO org_settings (org_id, physio_module_enabled, physio_enabled_at)
     VALUES ($1, TRUE, NOW())
     ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE`,
    [fixtures.orgId],
  );
});

test.afterAll(async () => {
  if (fixtures.episodeId) {
    await q(`DELETE FROM physio_outcome_scores WHERE episode_id = $1`, [
      fixtures.episodeId,
    ]).catch(() => undefined);
    await q(`DELETE FROM physio_care_episodes WHERE id = $1`, [
      fixtures.episodeId,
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
    await q(`DELETE FROM org_settings WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM module_toggles WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM auth_organizations WHERE id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
  }
});

test("baseline-regression chip surfaces next to the trend chart on a real episode", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/physio/episodes/${fixtures.episodeId}?tab=outcomes`);

  // Page header proves the route resolved and the episode loaded —
  // without it, the chip assertion below would be ambiguous (a missing
  // page also has no chip).
  await expect(
    page.getByTestId("page-physio-episode-detail"),
  ).toBeVisible();

  // The Outcomes tab must be the active one (deep-linked via ?tab=).
  await expect(page.getByTestId("tab-physio-outcomes")).toHaveAttribute(
    "data-state",
    "active",
  );

  // The trend block — chart + signals — only renders once the real
  // GET /api/physio/outcomes/episode/:id returns the seeded rows.
  const trend = page.getByTestId("physio-episode-outcomes-trend");
  await expect(trend).toBeVisible();
  await expect(trend.getByTestId("outcome-trend-chart")).toBeVisible();

  // The signal under test: the baseline-regression chip for NPRS,
  // rendered right next to the trend chart inside the same block.
  const chip = trend.getByTestId(
    "outcome-trend-signal-baseline_regression-NPRS",
  );
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("worse than baseline");

  // The NPRS series was engineered so NEITHER the per-step "regressed"
  // nor the "plateau" signal can fire — only the baseline drift does.
  // Asserting their absence guards against a future change to the
  // thresholds quietly turning this into a different signal.
  await expect(
    trend.getByTestId("outcome-trend-signal-regressed-NPRS"),
  ).toHaveCount(0);
  await expect(
    trend.getByTestId("outcome-trend-signal-plateau-NPRS"),
  ).toHaveCount(0);
});
