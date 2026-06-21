/**
 * Physiotherapy global notification bell — two-tab convergence
 * (Task #1238).
 *
 * Task #1222's spec (physio-bell-cross-page-persistence.spec.ts)
 * proved the bell + unread badge follow a clinician across pages in
 * a SINGLE tab. But a therapist commonly has two physio tabs open
 * (e.g. Schedule + Episode detail). Today, marking an alert read in
 * one tab only converges in the other after the next poll OR when the
 * second tab regains focus — the `visibilitychange` refresh in
 * `useInbox`. A regression that breaks that refresh would leave the
 * second tab's badge stale indefinitely, and nothing guarded it.
 *
 * Strategy (mirrors the sibling spec's seed/teardown shape):
 *   1. Seed a minimal org/branch/branch_admin so the real /api/auth
 *      login emits an org-scoped JWT, and enable physio on org 1
 *      (the org `routes/rbac.ts` resolves module toggles against).
 *   2. Drive the inbox off a SHARED, mutable in-test fixture rather
 *      than the DB so the two tabs read the same authoritative state
 *      and we can flip it deterministically mid-test:
 *        - GET  /inbox*        → current `{ rows, unreadCount }`
 *        - POST /inbox/read-all → clears the shared state to 0
 *        - the SSE /inbox/stream is aborted so the only convergence
 *          paths left are exactly the ones under test — the poll
 *          fallback and the `visibilitychange` refresh. (Aborting
 *          also keeps the long-lived stream from claiming an
 *          HTTP/1.1 connection slot — see the SSE-starvation note in
 *          the multi-tab webhook specs.)
 *   3. Open two pages in one context (tab A = Schedule, tab B =
 *      Episode detail), assert both bells start at `1`.
 *   4. Mark all read in tab A; flip tab B hidden→visible and assert
 *      its badge converges to `0` via the visibility refresh — no
 *      manual reload.
 *   5. Inverse: while tab B is hidden, a new alert lands in the
 *      shared state; flip tab B back to visible and assert the badge
 *      surfaces it (`1`) the moment focus returns.
 *
 * Visibility is simulated by redefining `document.hidden` /
 * `document.visibilityState` and dispatching `visibilitychange`
 * (the same technique the webhook presence specs use) because
 * Playwright keeps background pages "visible" via focus emulation,
 * so `bringToFront()` alone wouldn't toggle `document.hidden` — which
 * is exactly the field `useInbox` reads.
 */
import { test, expect, type Page, type Route, type BrowserContext } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `phy2t${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — matches the other physio
// e2e specs (indent-approval-flow.spec.ts / cross-page persistence).
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const EPISODE_ID = 9_991_238;
const PATIENT_ID = 9_991_239;
const FIRST_ROW_ID = 9_991_240;
const SECOND_ROW_ID = 9_991_241;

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

  // Physio is a strict-toggle paid addon (`defaultEnabled: false`), so
  // unless a toggle row enables it the frontend `<ModuleGate>` renders
  // the "module unavailable" screen instead of the page. `routes/rbac.ts`
  // resolves disabled modules against the CALLER's real org
  // (`getUserOrgId(req) ?? 1`), so the toggle that matters is the one
  // keyed to the org this test's user actually belongs to.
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
  // Enable physio for BOTH the freshly-seeded org AND org 1:
  //   - On a fresh CI test DB, `auth_organizations` starts empty so the
  //     seeded org's id IS 1 — the ids coincide and one row enables it.
  //   - On a populated local dev DB the seeded org gets a high id while
  //     org 1 already exists; keying the toggle to the real org id is what
  //     makes the gate pass locally (a hardcoded `1` would silently leave
  //     the caller's real org disabled, blocking the page).
  for (const oid of [fixtures.orgId!, 1]) {
    await q(
      `INSERT INTO module_toggles (org_id, branch_id, module_key, is_enabled)
       VALUES ($1, NULL, 'physio', TRUE)
       ON CONFLICT (org_id, module_key) WHERE branch_id IS NULL
       DO UPDATE SET is_enabled = TRUE`,
      [oid],
    );
  }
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
    // Drop the per-org physio toggle we added (leave the org-1 row alone —
    // on a fresh CI DB it IS this org, and on a local dev DB org 1 is a
    // pre-existing org whose state we should not delete out from under).
    if (fixtures.orgId !== 1) {
      await q(
        `DELETE FROM module_toggles WHERE org_id = $1 AND module_key = 'physio' AND branch_id IS NULL`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    await q(`DELETE FROM auth_organizations WHERE id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
  }
});

type InboxRow = {
  id: number;
  episodeId: number | null;
  appointmentId: number | null;
  notificationType: string;
  message: string;
  payload: { detail: string };
  sentAt: string;
  createdAt: string;
  readAt: string | null;
};

function makeRow(id: number, detail: string): InboxRow {
  return {
    id,
    episodeId: EPISODE_ID,
    appointmentId: null,
    notificationType: "physio_review_due",
    message: detail,
    payload: { detail },
    sentAt: "2026-05-07T08:00:00.000Z",
    createdAt: "2026-05-07T08:00:00.000Z",
    readAt: null,
  };
}

// Shared, mutable inbox state read by BOTH tabs' GET /inbox stub.
// Mutating it mid-test is how we model the server changing underneath
// two already-open tabs.
const inboxState: { rows: InboxRow[]; unreadCount: number } = {
  rows: [makeRow(FIRST_ROW_ID, "Progress review is overdue for episode 1238.")],
  unreadCount: 1,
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

/**
 * Install the shared-state route stubs on the CONTEXT so both tabs
 * (current + future pages) are intercepted identically.
 *
 * Registration order matters: Playwright runs the most-recently-added
 * matching handler first, so we register the broad `/inbox*` GET stub
 * first and the `/read-all` + `/stream` specialisations afterwards so
 * they win for those URLs.
 */
async function installContextStubs(context: BrowserContext): Promise<void> {
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  // Broad inbox listing — reads the live shared state every call so a
  // tab that re-fetches after the state changes sees the new value.
  await context.route("**/api/physio/notifications/inbox**", (route) =>
    json(route, {
      rows: inboxState.rows,
      unreadCount: inboxState.unreadCount,
      limit: 20,
    }),
  );

  // Mark-all-read — clears the shared state so the OTHER tab's next
  // refresh converges to zero.
  await context.route(
    "**/api/physio/notifications/inbox/read-all**",
    (route) => {
      inboxState.rows = [];
      inboxState.unreadCount = 0;
      return json(route, { updated: 1 });
    },
  );

  // Abort the SSE stream so the only convergence mechanisms left are
  // the poll fallback + the visibilitychange refresh — exactly what
  // this spec is here to guard.
  await context.route(
    "**/api/physio/notifications/inbox/stream**",
    (route) => route.abort(),
  );

  // Page-body loaders so each tab renders past its loading skeleton.
  await context.route("**/api/physio/appointments**", (route) =>
    json(route, { appointments: [], limit: 50, offset: 0 }),
  );
  await context.route(`**/api/physio/episodes/${EPISODE_ID}`, (route) =>
    json(route, EPISODE_PAYLOAD),
  );
}

/** Toggle a page's tab-visibility the way the browser would, and fire
 * the `visibilitychange` the `useInbox` hook listens for. We redefine
 * `document.hidden` (the field the hook actually reads) because
 * Playwright's focus emulation otherwise keeps every page "visible". */
async function setTabHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => h,
    });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (h ? "hidden" : "visible"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

async function expectBellUnread(page: Page, expected: number): Promise<void> {
  const bell = page.getByTestId("btn-physio-bell");
  await expect(bell).toBeVisible();
  await expect(bell).toHaveAttribute("data-unread-count", String(expected));
  const badge = page.getByTestId("badge-physio-bell-count");
  if (expected > 0) {
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText(expected > 99 ? "99+" : String(expected));
  } else {
    await expect(badge).toHaveCount(0);
  }
}

test("two physio tabs converge: mark-all in tab A clears tab B's bell on focus, and a new alert surfaces on tab B when it regains focus", async ({
  page,
  context,
}) => {
  await installContextStubs(context);
  await login(page, { username: USERNAME, password: PASSWORD });

  // Tab A — Schedule.
  const tabA = page;
  await tabA.goto("/physio/schedule");
  await expect(tabA.getByTestId("page-physio-schedule")).toBeVisible();
  await expect(tabA.getByTestId("physio-sub-nav")).toBeVisible();
  await expectBellUnread(tabA, 1);

  // Tab B — Episode detail (same context ⇒ shares the auth token).
  const tabB = await context.newPage();
  await tabB.goto(`/physio/episodes/${EPISODE_ID}`);
  await expect(tabB.getByTestId("page-physio-episode-detail")).toBeVisible();
  await expect(tabB.getByTestId("physio-sub-nav")).toBeVisible();
  await expectBellUnread(tabB, 1);

  // ── Scenario 1: mark all read in A ⇒ B converges on focus ──────
  // Background tab B first so the later focus is a real hidden→visible
  // transition (and so its poll loop is paused, proving convergence
  // is driven by the visibility refresh, not a lucky poll tick).
  await setTabHidden(tabB, true);

  // Clear the backlog from tab A's bell popover.
  await tabA.getByTestId("btn-physio-bell").click();
  await expect(tabA.getByTestId("popover-physio-bell")).toBeVisible();
  await tabA.getByTestId("btn-physio-bell-mark-all").click();
  await expectBellUnread(tabA, 0);

  // Tab B is still showing the stale "1" while hidden...
  await expectBellUnread(tabB, 1);
  // ...until it regains focus, at which point the visibilitychange
  // refresh pulls the now-zero shared state — no manual reload.
  await setTabHidden(tabB, false);
  await expectBellUnread(tabB, 0);

  // ── Scenario 2: a new alert lands while B is hidden ────────────
  await setTabHidden(tabB, false); // ensure A→hidden transition next is clean
  await setTabHidden(tabB, true);
  // Server-side, a fresh unread alert appears for this therapist.
  inboxState.rows = [makeRow(SECOND_ROW_ID, "New progress review is due.")];
  inboxState.unreadCount = 1;
  // Still hidden ⇒ still zero (the poll is paused while backgrounded).
  await expectBellUnread(tabB, 0);
  // Regaining focus surfaces it immediately.
  await setTabHidden(tabB, false);
  await expectBellUnread(tabB, 1);

  await tabB.close();
});
