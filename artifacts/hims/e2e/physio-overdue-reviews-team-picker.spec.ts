/**
 * Physio dashboard → "Reviews due" caseload picker — manager team
 * switch + RBAC gating (Task #1257).
 *
 * Task #1172 added a "Caseload" picker to the dashboard's "Reviews
 * due" card. Manager-class roles (branch_admin, hospital_admin,
 * medical_superintendent, org/super admin) can pivot the card off
 * their own queue onto "Whole team" (or a specific physio) to triage
 * another clinician's overdue progress reviews. The rank-and-file
 * `physiotherapist` deliberately never sees the picker — they stay
 * pinned to their own caseload.
 *
 * That flow is currently only covered by Vitest unit tests against a
 * stubbed API. This spec locks it down end-to-end against the real
 * React build + api-server + Postgres stack, with nothing on the data
 * path mocked:
 *
 *   1. A branch_admin logs in. Their own caseload is empty (they own no
 *      episode), so the card starts "All caught up" and the seeded
 *      physiotherapist's overdue row is NOT visible. Switching the
 *      picker to "Whole team" re-fetches the org-wide list and the
 *      other physio's overdue row appears, deep-linking into that
 *      episode's Progress (reviews) tab.
 *   2. A plain physiotherapist logs in. The picker is never rendered
 *      (manager-only), but the page still works — their own overdue row
 *      shows under the default "My caseload" view.
 *
 * Auth + enablement strategy mirrors
 * `physio-episode-outcomes-baseline-regression.spec.ts`: seed a real
 * org/branch/users so /api/auth/login emits an org-scoped JWT, seed the
 * episode + pending review rows in Postgres, and enable physio via BOTH
 * gates (module_toggles for the frontend ModuleGate AND
 * org_settings.physio_module_enabled for the API-edge physioFeatureGuard).
 */
import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";

const TAG = `phtm${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
const PHYSIO_USERNAME = `${TAG}-physio`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminUserId?: number;
  physioUserId?: number;
  patientId?: number;
  episodeId?: number;
  reviewId?: number;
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

  // The manager: a branch_admin is in PHYSIO_REVIEW_MANAGER_ROLES, so
  // the "Caseload" picker renders for them.
  const adminRows = await q<{ id: number }>(
    `INSERT INTO auth_users
       (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [
      fixtures.orgId,
      ADMIN_USERNAME,
      PASSWORD_HASH,
      `${TAG} Admin`,
      fixtures.branchId,
    ],
  );
  fixtures.adminUserId = adminRows[0]!.id;

  // The episode owner / rank-and-file clinician: the `physiotherapist`
  // role is deliberately excluded from the manager set, so the picker
  // must stay hidden for them.
  const physioRows = await q<{ id: number }>(
    `INSERT INTO auth_users
       (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'physiotherapist', $5, true) RETURNING id`,
    [
      fixtures.orgId,
      PHYSIO_USERNAME,
      PASSWORD_HASH,
      `${TAG} Physio`,
      fixtures.branchId,
    ],
  );
  fixtures.physioUserId = physioRows[0]!.id;

  // RBAC wiring. The login JWT carries the legacy `role` string above,
  // which is all the FRONTEND needs to decide picker visibility
  // (PHYSIO_REVIEW_MANAGER_ROLES). The API edge is stricter: the overdue
  // endpoint is gated by `requireRbac("physio", "physio_assessments",
  // null, "view")`, which resolves permissions + branch scope from the
  // `user_roles` table — and ALWAYS against org 1 (the hardcoded
  // ORG_ID_DEFAULT in require-permission.ts), independent of the JWT's
  // org. A freshly-seeded user with no `user_roles` row therefore 403s on
  // every physio endpoint ("No roles assigned"), so we must grant rows
  // explicitly against the org-1 system roles.
  //
  //   • branch_admin → `hospital_admin` role: this is exactly the
  //     codebase's own convention for branch admins (see
  //     services/rbac/demo-user-roles.ts, which maps the demo
  //     `branch.admin` user onto `hospital_admin`). `hospital_admin`
  //     carries `grant_all_except` so it includes `physio_assessments`
  //     view — the branch_admin's own `grant_screens.physio` set omits
  //     it. The legacy JWT role stays `branch_admin`, so the manager
  //     picker still renders.
  //   • physiotherapist → `physiotherapist` role: the rank-and-file role
  //     grants `physio_assessments` view, so their own ("My caseload")
  //     overdue row loads — proving the missing picker in test 2 is a
  //     deliberate gate, not a blank page.
  //
  // `branch_ids = [branchId]` pins each user's scope to the seeded
  // branch, so `resolveRequestBranchScope` returns it and the overdue
  // query's `e.branch_id = ANY(...)` filter matches the seeded episode.
  const RBAC_ORG_ID = 1;
  const roleRows = await q<{ id: number; role_key: string }>(
    `SELECT id, role_key FROM roles
     WHERE org_id = $1 AND role_key IN ('hospital_admin', 'physiotherapist')`,
    [RBAC_ORG_ID],
  );
  const roleIdByKey = new Map(roleRows.map((r) => [r.role_key, r.id]));
  const hospitalAdminRoleId = roleIdByKey.get("hospital_admin");
  const physiotherapistRoleId = roleIdByKey.get("physiotherapist");
  if (!hospitalAdminRoleId || !physiotherapistRoleId) {
    throw new Error(
      `Missing org-${RBAC_ORG_ID} system roles for RBAC seed ` +
        `(hospital_admin=${hospitalAdminRoleId}, ` +
        `physiotherapist=${physiotherapistRoleId}); ` +
        `the RBAC seed-runner must have populated org ${RBAC_ORG_ID}.`,
    );
  }

  await q(
    `INSERT INTO user_roles
       (user_id, role_id, org_id, branch_id, branch_ids, is_primary, is_active)
     VALUES ($1, $2, $3, $4, $5, true, true)`,
    [
      fixtures.adminUserId,
      hospitalAdminRoleId,
      RBAC_ORG_ID,
      fixtures.branchId,
      [fixtures.branchId],
    ],
  );
  await q(
    `INSERT INTO user_roles
       (user_id, role_id, org_id, branch_id, branch_ids, is_primary, is_active)
     VALUES ($1, $2, $3, $4, $5, true, true)`,
    [
      fixtures.physioUserId,
      physiotherapistRoleId,
      RBAC_ORG_ID,
      fixtures.branchId,
      [fixtures.branchId],
    ],
  );

  const patientRows = await q<{ id: number }>(
    `INSERT INTO patients
       (mrn, first_name, last_name, date_of_birth, gender, phone, status,
        registration_branch_id)
     VALUES ($1, 'Teamview', 'Patient', '1985-06-15', 'other', $2, 'active', $3)
     RETURNING id`,
    [
      `MRN-${TAG}`,
      `+1999${Math.floor(Math.random() * 9_000_000) + 1_000_000}`,
      fixtures.branchId,
    ],
  );
  fixtures.patientId = patientRows[0]!.id;

  // Episode owned by the physiotherapist (primary_physio_id) so the
  // overdue review surfaces under "Whole team" for the admin and under
  // "My caseload" for the physio — but never under the admin's own
  // "My caseload" view.
  const episodeRows = await q<{ id: number }>(
    `INSERT INTO physio_care_episodes
       (org_id, branch_id, patient_id, primary_physio_id, episode_number,
        episode_type, episode_status, start_date)
     VALUES ($1, $2, $3, $4, $5, 'outpatient', 'active', CURRENT_DATE)
     RETURNING id`,
    [
      fixtures.orgId,
      fixtures.branchId,
      fixtures.patientId,
      fixtures.physioUserId,
      `EP-${TAG}`,
    ],
  );
  fixtures.episodeId = episodeRows[0]!.id;

  // A single pending progress review whose scheduled_date is in the
  // past → strictly overdue, so it lands in the "Reviews due" card.
  const reviewRows = await q<{ id: number }>(
    `INSERT INTO physio_progress_reviews
       (org_id, episode_id, patient_id, physio_id, review_status,
        scheduled_date)
     VALUES ($1, $2, $3, $4, 'pending', CURRENT_DATE - INTERVAL '5 days')
     RETURNING id`,
    [
      fixtures.orgId,
      fixtures.episodeId,
      fixtures.patientId,
      fixtures.physioUserId,
    ],
  );
  fixtures.reviewId = reviewRows[0]!.id;

  // Enable physio on BOTH gates: module_toggles powers the frontend
  // ModuleGate (/api/auth/permissions), while the API-edge
  // physioFeatureGuard reads org_settings.physio_module_enabled. Leaving
  // physio_enabled_branches at its `[]` default means every branch
  // (including the seeded one) counts as enabled.
  await ensurePhysioEnabledForOrg(fixtures.orgId);
  await q(
    `INSERT INTO org_settings (org_id, physio_module_enabled, physio_enabled_at)
     VALUES ($1, TRUE, NOW())
     ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE`,
    [fixtures.orgId],
  );
});

test.afterAll(async () => {
  if (fixtures.reviewId) {
    await q(`DELETE FROM physio_progress_reviews WHERE id = $1`, [
      fixtures.reviewId,
    ]).catch(() => undefined);
  }
  if (fixtures.episodeId) {
    await q(`DELETE FROM physio_care_episodes WHERE id = $1`, [
      fixtures.episodeId,
    ]).catch(() => undefined);
  }
  if (fixtures.patientId) {
    await q(`DELETE FROM patients WHERE id = $1`, [fixtures.patientId]).catch(
      () => undefined,
    );
  }
  for (const uid of [fixtures.adminUserId, fixtures.physioUserId]) {
    if (!uid) continue;
    // user_roles has no ON DELETE CASCADE on user_id, so clear it
    // explicitly before removing the auth_users row.
    await q(`DELETE FROM user_roles WHERE user_id = $1`, [uid]).catch(
      () => undefined,
    );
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

test("branch_admin can switch the overdue card to 'Whole team' and see a teammate's row", async ({
  page,
}) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await page.goto("/physio");

  // Page rendered (ModuleGate passed) — without this, the picker/row
  // assertions below would be ambiguous (a blocked page has neither).
  await expect(page.getByTestId("page-physio-dashboard")).toBeVisible();

  const card = page.getByTestId("card-physio-dashboard-overdue-reviews");
  await expect(card).toBeVisible();

  // The manager-only picker is rendered for a branch_admin.
  const picker = page.getByTestId(
    "select-physio-dashboard-overdue-reviews-physio",
  );
  await expect(picker).toBeVisible();

  const teammateRow = page.getByTestId(
    `row-physio-dashboard-overdue-review-${fixtures.reviewId}`,
  );

  // Default "My caseload" → the admin owns no episode, so the
  // teammate's overdue row must NOT be visible yet. The card shows the
  // empty / all-caught-up state. Wait for the overdue fetch to settle
  // by asserting the count label leaves its "Loading…" state first.
  await expect(
    page.getByTestId("text-physio-dashboard-overdue-reviews-count"),
  ).not.toHaveText(/Loading/i, { timeout: 15_000 });
  await expect(teammateRow).toHaveCount(0);

  // Switch to "Whole team" → org-wide re-fetch surfaces the seeded
  // physio's overdue row.
  await picker.selectOption("all");

  await expect(teammateRow).toBeVisible({ timeout: 15_000 });
  await expect(teammateRow).toContainText(`EP-${TAG}`);
  await expect(teammateRow).toContainText("Teamview Patient");

  // The row deep-links into that episode's Progress (reviews) tab.
  await expect(
    teammateRow.getByTestId(
      `link-physio-dashboard-overdue-review-${fixtures.reviewId}`,
    ),
  ).toHaveAttribute(
    "href",
    `/physio/episodes/${fixtures.episodeId}?tab=reviews`,
  );
});

test("a rank-and-file physiotherapist never sees the caseload picker", async ({
  page,
}) => {
  await login(page, { username: PHYSIO_USERNAME, password: PASSWORD });
  await page.goto("/physio");

  await expect(page.getByTestId("page-physio-dashboard")).toBeVisible();
  await expect(
    page.getByTestId("card-physio-dashboard-overdue-reviews"),
  ).toBeVisible();

  // The picker is manager-only — a physiotherapist must never see it.
  await expect(
    page.getByTestId("select-physio-dashboard-overdue-reviews-physio"),
  ).toHaveCount(0);

  // But the page still works for them: their own overdue review shows
  // under the implicit "My caseload" view (no picker needed). This
  // proves the missing picker is a deliberate gate, not a broken card.
  await expect(
    page.getByTestId(`row-physio-dashboard-overdue-review-${fixtures.reviewId}`),
  ).toBeVisible({ timeout: 15_000 });
});
