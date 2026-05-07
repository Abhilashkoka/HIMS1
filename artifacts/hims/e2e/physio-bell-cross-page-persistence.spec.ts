/**
 * Physiotherapy global notification bell — cross-page persistence
 * (Task #1222).
 *
 * Task #1207's component tests cover the bell popover behaviour in
 * isolation, but there is no test that walks a logged-in therapist
 * through Schedule → Episode detail → Reports and verifies the bell
 * + unread count persist on each page. A regression that drops the
 * bell from one route (e.g. a page that forgets to render
 * `PhysioSubNav`) would slip past the unit suite.
 *
 * Strategy:
 *   1. Seed a minimal org/branch/branch_admin so the real /api/auth
 *      login emits an org-scoped JWT (same pattern as the discharge
 *      gating + episode-detail deep-link specs), and ensure physio is
 *      enabled on org 1 (the org that `routes/rbac.ts` resolves
 *      module toggles against).
 *   2. Stub `/api/physio/notifications/inbox*` to always return one
 *      unread `physio_review_due` row so the badge has a value to
 *      display on every page.
 *   3. Stub the page-specific loaders (appointments for Schedule,
 *      getEpisode for Episode Detail, the seven `/reports/*`
 *      endpoints for Reports) so each page renders past its top-level
 *      loading skeleton — the bell lives inside `PhysioSubNav` at
 *      the top of every page so it'd render even on a partial load,
 *      but a clean render makes the assertions less ambiguous.
 *   4. Visit the three pages in order, asserting on each:
 *        - the bell button is visible,
 *        - `data-unread-count="1"` is set,
 *        - the amber `1` badge is rendered.
 *   5. On the third page (Reports — i.e. NOT the dashboard), click
 *      the bell and confirm the popover opens with the seeded inbox
 *      row visible.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `phyb${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — matches the other physio
// e2e specs (indent-approval-flow.spec.ts).
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const EPISODE_ID = 9_991_222;
const PATIENT_ID = 9_991_223;
const INBOX_ROW_ID = 9_991_224;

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

  // Physio is a strict-toggle paid addon (`defaultEnabled: false`).
  // `routes/rbac.ts` hardcodes ORG_ID = 1 when resolving disabled
  // modules for the caller, so the toggle row that matters is the
  // one keyed to org 1 — see physio-episode-detail-tab-deep-link
  // .spec.ts for the same pattern + rationale.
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

const INBOX_ROW = {
  id: INBOX_ROW_ID,
  episodeId: EPISODE_ID,
  appointmentId: null,
  notificationType: "physio_review_due",
  message: "Progress review is overdue for episode PHY-EP-1222.",
  payload: { detail: "Progress review is overdue for episode PHY-EP-1222." },
  sentAt: "2026-05-07T08:00:00.000Z",
  createdAt: "2026-05-07T08:00:00.000Z",
  readAt: null,
};

const INBOX_RESPONSE = {
  rows: [INBOX_ROW],
  unreadCount: 1,
  limit: 20,
};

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

const EMPTY_REPORT = {
  totals: {},
  rows: [],
  series: [],
  byPhysio: [],
  byOutcome: [],
  byDay: [],
  weekly: [],
};

/**
 * Install the cross-page route stubs. The inbox stub is the one we
 * really care about (it's what the bell polls); the rest exist so
 * each page renders its own body without console-noise from failed
 * loaders.
 */
async function installRouteStubs(page: Page): Promise<void> {
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  // Inbox — the one the bell actually drives off of. Match both the
  // bare path and the `?limit=20` form the hook uses.
  await page.route("**/api/physio/notifications/inbox**", (route) =>
    json(route, INBOX_RESPONSE),
  );

  // Schedule loaders.
  await page.route("**/api/physio/appointments**", (route) =>
    json(route, { appointments: [], limit: 50, offset: 0 }),
  );

  // Episode detail (Overview tab only — Radix lazy-mounts the rest).
  await page.route(`**/api/physio/episodes/${EPISODE_ID}`, (route) =>
    json(route, EPISODE_PAYLOAD),
  );

  // Reports — all seven endpoints share an empty-shape response. The
  // PhysioReports page tolerates partial/empty data on each card.
  await page.route("**/api/physio/reports/**", (route) =>
    json(route, EMPTY_REPORT),
  );
}

async function expectBellWithUnread(page: Page, expected: number): Promise<void> {
  const bell = page.getByTestId("btn-physio-bell");
  await expect(bell).toBeVisible();
  await expect(bell).toHaveAttribute(
    "data-unread-count",
    String(expected),
  );
  if (expected > 0) {
    const badge = page.getByTestId("badge-physio-bell-count");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText(
      expected > 99 ? "99+" : String(expected),
    );
  }
}

test("bell + unread badge persist across Schedule → Episode detail → Reports, and the popover opens off-dashboard", async ({
  page,
}) => {
  await installRouteStubs(page);
  await login(page, { username: USERNAME, password: PASSWORD });

  // 1) Schedule.
  await page.goto("/physio/schedule");
  await expect(page.getByTestId("page-physio-schedule")).toBeVisible();
  await expect(page.getByTestId("physio-sub-nav")).toBeVisible();
  await expectBellWithUnread(page, 1);

  // 2) Episode detail (Overview tab is the default).
  await page.goto(`/physio/episodes/${EPISODE_ID}`);
  await expect(
    page.getByTestId("page-physio-episode-detail"),
  ).toBeVisible();
  await expect(page.getByTestId("physio-sub-nav")).toBeVisible();
  await expectBellWithUnread(page, 1);

  // 3) Reports — and click the bell here to prove the popover works
  //    on a non-dashboard page.
  await page.goto("/physio/reports");
  await expect(page.getByTestId("page-physio-reports")).toBeVisible();
  await expect(page.getByTestId("physio-sub-nav")).toBeVisible();
  await expectBellWithUnread(page, 1);

  await page.getByTestId("btn-physio-bell").click();
  const popover = page.getByTestId("popover-physio-bell");
  await expect(popover).toBeVisible();
  // The popover header echoes the unread count.
  await expect(
    page.getByTestId("badge-physio-bell-popover-count"),
  ).toHaveText("1 unread");
  // And the seeded row is rendered inside the popover list.
  await expect(
    page.getByTestId(`row-physio-bell-inbox-${INBOX_ROW_ID}`),
  ).toBeVisible();
});
