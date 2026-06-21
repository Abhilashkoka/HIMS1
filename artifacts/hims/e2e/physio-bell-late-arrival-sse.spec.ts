/**
 * Physiotherapy global notification bell — live SSE push (Task #1242).
 *
 * Task #1222's cross-page spec proves the bell + unread badge *persist*
 * across routes, but it stubs the inbox endpoint, so it never exercises
 * the realtime push path: a server-side event must light the bell up
 * within ~1 s WITHOUT the user touching anything. That path is
 *
 *     POST /api/physio/sessions  (auto-promotes present → late)
 *         → maybeNotifyLateArrival()
 *         → recordPhysioNotification()  (writes the in_app row)
 *         → realtimeEmitter.emitChange("physio_inbox:{org}:{user}")
 *         → GET /api/physio/notifications/inbox/stream  (SSE handler)
 *         → useInbox() `inbox_new` listener  → unread badge 0 → 1
 *
 * A regression anywhere on that chain (emitter wiring, the SSE
 * subscribe/emit channel name, the client listener) would leave the
 * badge stuck at 0 until the 30 s fallback poll — and slip past the
 * stubbed cross-page suite entirely.
 *
 * Strategy:
 *   1. Seed a throwaway org/branch + a `physiotherapist` user so the
 *      real /api/auth login emits an org-scoped JWT that can both view
 *      the /physio pages (the bell lives in `PhysioSubNav`) AND POST a
 *      session note. Enable physio on the seeded org (module_toggles
 *      for the frontend ModuleGate + org_settings.physio_module_enabled
 *      for the API feature guard).
 *   2. Seed a care episode + a today appointment whose `physio_id`
 *      equals the logged-in user's `auth_users.id`. The late-arrival
 *      route addresses the in_app row to `recipient_id = physio_id`, and
 *      the bell stream subscribes to `physio_inbox:{org}:{auth_users.id}`
 *      — so the two only line up when `physio_id == userId`. (physio_id
 *      is a plain INTEGER with no FK to `doctors`, so this is legal.)
 *   3. Open /physio/schedule, wait for the SSE stream connection to
 *      open, and assert the bell starts at `data-unread-count="0"`.
 *   4. Fire the trigger purely server-side via `page.request.post`
 *      (a separate HTTP call carrying the stored bearer token) — the
 *      browser tab is NOT interacted with. The check-in is 25 min past
 *      a 10-min grace window, so the route auto-promotes the attendance
 *      to `late` and enqueues the `physio_late_arrival` notification.
 *   5. Assert the bell badge ticks 0 → 1 well within the 30 s fallback
 *      poll cadence — the *only* mechanism that can move it that fast is
 *      the SSE push, which is exactly what we're proving.
 */
import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { ensurePhysioEnabledForOrg } from "./_helpers/physio-module";

const TAG = `phyl${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — matches the other physio
// e2e specs (physio-bell-cross-page-persistence.spec.ts).
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-physio`;

// Scheduled slot + a check-in 25 min later. These are fixed clock
// times compared against each other (not the wall clock), so the
// late-by-25 math is deterministic regardless of when CI runs.
const APPT_START = "09:00:00";
const CHECKIN_TIME = "09:25";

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

  // `physiotherapist` grants the full physio module (view + create), so
  // this one user can render the bell-bearing pages AND POST the
  // session that triggers the alert.
  const userRows = await q<{ id: number }>(
    `INSERT INTO auth_users
       (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'physiotherapist', $5, true) RETURNING id`,
    [
      fixtures.orgId,
      USERNAME,
      PASSWORD_HASH,
      `${TAG} Physio`,
      fixtures.branchId,
    ],
  );
  fixtures.userId = userRows[0]!.id;

  // Frontend gate: ModuleGate reads /api/auth/permissions, which
  // resolves the caller's org toggle row.
  await ensurePhysioEnabledForOrg(fixtures.orgId);

  // API gate: the physio feature guard + grace-period lookup read
  // org_settings. Defensively ensure the columns exist (older dev DBs
  // may predate migration 0006), then upsert the org's row with physio
  // enabled, the late-arrival nudge ON, and a 10-min grace window.
  await q(
    `ALTER TABLE org_settings
       ADD COLUMN IF NOT EXISTS physio_module_enabled BOOLEAN NOT NULL DEFAULT FALSE,
       ADD COLUMN IF NOT EXISTS physio_late_arrival_notify_enabled BOOLEAN NOT NULL DEFAULT TRUE,
       ADD COLUMN IF NOT EXISTS physio_grace_period_minutes INTEGER NOT NULL DEFAULT 10`,
  );
  await q(
    `INSERT INTO org_settings
       (org_id, physio_module_enabled, physio_late_arrival_notify_enabled, physio_grace_period_minutes)
     VALUES ($1, TRUE, TRUE, 10)
     ON CONFLICT (org_id) DO UPDATE SET
       physio_module_enabled = TRUE,
       physio_late_arrival_notify_enabled = TRUE,
       physio_grace_period_minutes = 10`,
    [fixtures.orgId],
  );

  const patientRows = await q<{ id: number }>(
    `INSERT INTO patients
       (mrn, first_name, last_name, date_of_birth, gender, phone, status)
     VALUES ($1, 'Riya', 'Sharma', '1990-01-01', 'female', $2, 'active')
     RETURNING id`,
    [`MRN-${TAG}`, `+1999${Math.floor(Math.random() * 9_000_000) + 1_000_000}`],
  );
  fixtures.patientId = patientRows[0]!.id;

  const episodeRows = await q<{ id: number }>(
    `INSERT INTO physio_care_episodes
       (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id)
     VALUES ($1, $2, $3, 'outpatient', 'active', CURRENT_DATE, $4)
     RETURNING id`,
    [fixtures.orgId, fixtures.branchId, fixtures.patientId, fixtures.userId],
  );
  fixtures.episodeId = episodeRows[0]!.id;

  // CRITICAL: physio_id = the logged-in user's auth_users.id so the
  // late-arrival in_app row (recipient_id = physio_id) lands on the
  // same channel the bell stream subscribes to (keyed by the JWT user).
  await q(
    `INSERT INTO physio_appointments
       (org_id, branch_id, episode_id, patient_id, physio_id, appointment_type,
        appointment_date, start_time, duration_minutes, appointment_status)
     VALUES ($1, $2, $3, $4, $5, 'session', CURRENT_DATE, $6, 30, 'scheduled')`,
    [
      fixtures.orgId,
      fixtures.branchId,
      fixtures.episodeId,
      fixtures.patientId,
      fixtures.userId,
      APPT_START,
    ],
  );
});

test.afterAll(async () => {
  if (fixtures.orgId) {
    await q(`DELETE FROM physio_notifications_log WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM physio_session_notes WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM physio_appointments WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM physio_care_episodes WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM org_settings WHERE org_id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
    await q(`DELETE FROM module_toggles WHERE org_id = $1`, [
      fixtures.orgId,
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
    await q(`DELETE FROM auth_organizations WHERE id = $1`, [
      fixtures.orgId,
    ]).catch(() => undefined);
  }
});

test("a server-side late-arrival event lights the bell badge 0 → 1 over SSE without any user interaction", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Arm the SSE-connection wait BEFORE the bell-bearing page mounts so
  // we don't miss the stream request. `waitForResponse` resolves on
  // response headers, which the SSE handler flushes the moment it
  // accepts the connection.
  const streamConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/api/physio/notifications/inbox/stream") &&
      r.status() === 200,
    { timeout: 20_000 },
  );

  await page.goto("/physio/schedule");
  await expect(page.getByTestId("page-physio-schedule")).toBeVisible();
  await expect(page.getByTestId("physio-sub-nav")).toBeVisible();

  const bell = page.getByTestId("btn-physio-bell");
  await expect(bell).toBeVisible();
  // Fresh user, no seeded notifications → badge starts empty.
  await expect(bell).toHaveAttribute("data-unread-count", "0");
  await expect(page.getByTestId("badge-physio-bell-count")).toHaveCount(0);

  await streamConnected;
  // The SSE handler flushes `inbox_ready` and registers its emitter
  // listener immediately after the headers; a short settle guarantees
  // the subscribe has landed before we fire the event so the push
  // isn't dropped on the floor.
  await page.waitForTimeout(1_000);

  // Trigger the notification entirely server-side: a separate
  // authenticated HTTP call, NOT a UI action. The bearer token was
  // stashed in localStorage by the login flow.
  const token = await page.evaluate(() =>
    window.localStorage.getItem("hims_access_token"),
  );
  expect(token, "expected a stored access token after login").toBeTruthy();

  const today = new Date().toISOString().slice(0, 10);
  const resp = await page.request.post("/api/physio/sessions", {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    data: {
      episodeId: fixtures.episodeId,
      sessionDate: today,
      sessionTime: CHECKIN_TIME,
      attendanceStatus: "present",
    },
  });
  expect(resp.status(), await resp.text()).toBe(201);
  const body = await resp.json();
  // The 09:25 check-in is 25 min past the 10-min grace window, so the
  // route must auto-promote present → late (which is what fires the
  // therapist nudge).
  expect(body.attendanceStatus).toBe("late");

  // The badge must tick to 1 far inside the 30 s fallback-poll cadence.
  // No part of the page was clicked, scrolled, or re-navigated — the
  // ONLY thing that can flip it this fast is the realtime SSE push, so
  // this proves the dispatcher → emitter → stream → bell chain end to
  // end. (4 s ≪ 30 s poll, so a passing poll cannot be the cause.)
  await expect(bell).toHaveAttribute("data-unread-count", "1", {
    timeout: 4_000,
  });
  await expect(page.getByTestId("badge-physio-bell-count")).toHaveText("1");
});
