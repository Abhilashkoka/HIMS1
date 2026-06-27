/**
 * Task #1401 — Browser-level companion to the Vitest + RTL coverage
 * landed by Task #1381 (`OPDAppointmentsBookedHintRefresh.test.tsx`).
 *
 * That unit test pins the sessionStorage-backed "Appointment Already
 * Booked" hint surviving a fresh *mount* of OPDAppointments, but it
 * uses a mocked fetch and a simulated remount. It never exercises a
 * real browser navigation/reload, the real auth flow, or the real OPD
 * booking endpoint. A change that accidentally moved the hint from
 * sessionStorage to in-memory React state would still pass the unit
 * test but break in production.
 *
 * This spec drives the wizard inside a real browser against the actual
 * Express + Postgres + Vite-dev-server stack:
 *
 *   1. Log in as a receptionist and book an OPD appointment for a
 *      (branch, doctor, today, patient) scope end-to-end. The booking
 *      success path writes the hint into sessionStorage.
 *   2. Call `page.reload()` — a true browser reload that drops all
 *      in-memory React state but keeps sessionStorage.
 *   3. Drive the Book Appointment wizard back to the confirm step for
 *      the same patient/doctor/date and assert the visible disabled
 *      "Appointment Already Booked" button — with NO second POST to
 *      /api/opd/appointments/book (asserted via network interception).
 *   4. Scope isolation: after another reload (same browser session),
 *      walk the wizard with a DIFFERENT doctor for the same patient and
 *      assert the enabled "Confirm Appointment" button — the hint was
 *      scoped to the first doctor, so the second doctor is unaffected.
 */
import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Keep this short: the server generates appointment numbers as
// `APT/<year>/<branch_code>/<7-digit-seq>` into a varchar(30) column,
// and branch_code here is `${TAG}-br`. 17 fixed chars + branch_code
// must stay ≤ 30, so branch_code ≤ 13 → TAG ≤ 9 chars.
const TAG = `obh${Math.random().toString(36).slice(2, 6)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// The page defaults the booking date to
//   new Date().toISOString().split("T")[0]
// which is the UTC date. Mirror that exactly here so the seeded
// schedule lines up and timezone boundaries never flip the date out
// from under the test.
const TODAY_ISO = new Date().toISOString().split("T")[0];
const TODAY_DOW = new Date(`${TODAY_ISO}T00:00:00Z`).getUTCDay();

const fixtures: {
  orgId?: number;
  branchId?: number;
  branchCode?: string;
  userId?: number;
  departmentId?: number;
  doctorAId?: number;
  doctorBId?: number;
  patientId?: number;
} = {};

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

// The HIMS shell registers a service worker that intercepts /api/*.
// Block it so the real api-server handles every request and the
// network-interception counts below reflect authentic round-trips.
test.use({ serviceWorkers: "block" });

async function seedDoctor(lastName: string): Promise<number> {
  const [{ id: doctorId }] = await q<{ id: number }>(
    `INSERT INTO doctors
       (first_name, last_name, specialization, department_id, phone,
        license_number, is_available, org_id, branch_id)
     VALUES ($1, $2, 'General', $3, '5550000000', $4, true, $5, $6)
     RETURNING id`,
    [
      "Doctor",
      lastName,
      fixtures.departmentId,
      `${lastName}-lic`,
      fixtures.orgId,
      fixtures.branchId,
    ],
  );
  await q(
    `INSERT INTO doctor_opd_schedules
       (doctor_id, branch_id, department_id, day_of_week, slot_start, slot_end,
        slot_duration_min, max_patients_per_slot, consultation_fees, is_active)
     VALUES ($1, $2, $3, $4, '09:00:00', '17:00:00', 15, 5, 500, true)`,
    [doctorId, fixtures.branchId, fixtures.departmentId, TODAY_DOW],
  );
  return doctorId;
}

test.beforeAll(async () => {
  const [{ id: orgId }] = await q<{ id: number }>(
    `INSERT INTO auth_organizations (name, short_code, is_active)
     VALUES ($1, $2, true) RETURNING id`,
    [`${TAG} Org`, `${TAG.slice(0, 12)}o`],
  );
  fixtures.orgId = orgId;

  const branchCode = `${TAG}-br`;
  const [{ id: branchId }] = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [orgId, branchCode, `${TAG} branch`],
  );
  fixtures.branchId = branchId;
  fixtures.branchCode = branchCode;

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users
       (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  const [{ id: departmentId }] = await q<{ id: number }>(
    `INSERT INTO departments (name, is_active, org_id, branch_id)
     VALUES ($1, true, $2, $3) RETURNING id`,
    [`${TAG}-dep`, orgId, branchId],
  );
  fixtures.departmentId = departmentId;

  fixtures.doctorAId = await seedDoctor(`${TAG}a`);
  fixtures.doctorBId = await seedDoctor(`${TAG}b`);

  // RBAC: every /opd/* route is gated by requireRbac("opd", …, "view"),
  // which goes through hasPermission → the `user_roles` table. A freshly
  // INSERTed auth_users row has no `user_roles` row, so it 403s ("No
  // roles assigned") on the very first doctors/list call. requireRbac
  // hardcodes ORG_ID_DEFAULT = 1, so the role + branch-scope lookup
  // ALWAYS resolves against org 1 (where the system roles are seeded),
  // regardless of the JWT org. Map our branch_admin user onto the
  // org-1 `hospital_admin` role (grant_all_except → includes opd view) —
  // this mirrors the codebase's own demo convention — and pin
  // branch_ids to the test branch so resolveRequestBranchScope returns
  // it. The data query still filters by the JWT org via getOrgId(req),
  // so the seeded doctors/patient (under the test org) remain visible.
  const RBAC_ORG_ID = 1;
  const [hospitalAdminRole] = await q<{ id: number }>(
    `SELECT id FROM roles WHERE org_id = $1 AND role_key = 'hospital_admin'`,
    [RBAC_ORG_ID],
  );
  if (!hospitalAdminRole) {
    throw new Error(
      `Missing org-${RBAC_ORG_ID} 'hospital_admin' system role for the ` +
        `RBAC seed; the RBAC seed-runner must have populated org ${RBAC_ORG_ID}.`,
    );
  }
  await q(
    `INSERT INTO user_roles
       (user_id, role_id, org_id, branch_id, branch_ids, is_primary, is_active)
     VALUES ($1, $2, $3, $4, $5, true, true)`,
    [userId, hospitalAdminRole.id, RBAC_ORG_ID, branchId, [branchId]],
  );

  const [{ id: patientId }] = await q<{ id: number }>(
    `INSERT INTO patients
       (mrn, first_name, last_name, date_of_birth, gender, phone, status,
        registration_branch_id)
     VALUES ($1, $2, $3, '1990-01-01', 'F', '5550001111', 'active', $4)
     RETURNING id`,
    [`${TAG}-mrn`, "Asha", `Patel${TAG}`, branchId],
  );
  fixtures.patientId = patientId;
});

test.afterAll(async () => {
  for (const docId of [fixtures.doctorAId, fixtures.doctorBId]) {
    if (!docId) continue;
    await q(`DELETE FROM opd_appointments WHERE doctor_id = $1`, [docId]).catch(
      () => undefined,
    );
    await q(`DELETE FROM doctor_opd_schedules WHERE doctor_id = $1`, [
      docId,
    ]).catch(() => undefined);
    await q(`DELETE FROM doctors WHERE id = $1`, [docId]).catch(
      () => undefined,
    );
  }
  if (fixtures.patientId) {
    await q(`DELETE FROM patients WHERE id = $1`, [fixtures.patientId]).catch(
      () => undefined,
    );
  }
  if (fixtures.departmentId) {
    await q(`DELETE FROM departments WHERE id = $1`, [
      fixtures.departmentId,
    ]).catch(() => undefined);
  }
  if (fixtures.branchId) {
    await q(
      `DELETE FROM opd_appointment_branch_counters WHERE branch_id = $1`,
      [fixtures.branchId],
    ).catch(() => undefined);
  }
  if (fixtures.userId) {
    // user_roles has no ON DELETE CASCADE on user_id — clear it first.
    await q(`DELETE FROM user_roles WHERE user_id = $1`, [
      fixtures.userId,
    ]).catch(() => undefined);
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

/**
 * Walk the booking wizard from the Book Appointment sub-tab through to
 * the confirm step for the given doctor + the seeded patient. Picks the
 * 9:00 AM slot. Assumes the page is freshly loaded on
 * `/book-appointments` (so the wizard is back at the dept step).
 */
async function walkToConfirm(page: Page, doctorLastName: string): Promise<void> {
  await page.getByRole("button", { name: /^Book Appointment$/ }).click();
  await page.getByRole("button", { name: /All Departments/i }).click();
  await page
    .getByRole("button", { name: new RegExp(`Doctor ${doctorLastName}`, "i") })
    .click();

  // Slot step auto-loads availability on entering. Pick 9:00 AM.
  await page
    .getByRole("button", { name: /^9:00 AM$/ })
    .click({ timeout: 15_000 });

  await page
    .getByPlaceholder(/search by name, uhid, phone/i)
    .fill(`Patel${TAG}`);
  await page
    .getByRole("button", { name: new RegExp(`Asha Patel${TAG}`, "i") })
    .click({ timeout: 10_000 });

  await page.getByRole("button", { name: /review & confirm/i }).click();
}

test("the disabled 'Appointment Already Booked' button survives a real page reload, driven from sessionStorage with no second booking POST", async ({
  page,
}) => {
  // Count every POST the browser actually fires at the booking endpoint.
  let bookPosts = 0;
  page.on("request", (req) => {
    if (
      req.method() === "POST" &&
      /\/api\/opd\/appointments\/book(\?|$)/.test(req.url())
    ) {
      bookPosts += 1;
    }
  });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/book-appointments");

  // ── 1. Book the appointment end-to-end ─────────────────────────
  await walkToConfirm(page, `${TAG}a`);
  await page.getByRole("button", { name: /^Confirm Appointment$/ }).click();

  // Success: the green disabled "Appointment Booked" button appears.
  await expect(
    page.getByRole("button", { name: /^Appointment Booked$/i }),
  ).toBeVisible({ timeout: 10_000 });
  expect(bookPosts).toBe(1);

  // The booking actually persisted in the DB for this scope.
  const booked = await q<{ id: number }>(
    `SELECT id FROM opd_appointments
       WHERE patient_id = $1 AND doctor_id = $2 AND appointment_date = $3
         AND status = 'booked'`,
    [fixtures.patientId, fixtures.doctorAId, TODAY_ISO],
  );
  expect(booked.length).toBe(1);

  // ── 2. A real browser reload — drops in-memory React state but
  //       keeps sessionStorage ───────────────────────────────────
  await page.reload();
  bookPosts = 0; // only count network activity after the reload

  // ── 3. Walk back to the confirm step for the SAME doctor/patient/
  //       date. The hint is rehydrated from sessionStorage alone. ──
  await walkToConfirm(page, `${TAG}a`);

  const alreadyBooked = page.getByRole("button", {
    name: /^Appointment Already Booked$/i,
  });
  await expect(alreadyBooked).toBeVisible({ timeout: 10_000 });
  await expect(alreadyBooked).toBeDisabled();
  // The normal CTA and the post-success green button are both absent.
  await expect(
    page.getByRole("button", { name: /^Confirm Appointment$/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Appointment Booked$/i }),
  ).toHaveCount(0);

  // The hint was satisfied purely from sessionStorage — no booking
  // POST was issued after the reload. Clicking the disabled button
  // must not fire one either.
  await alreadyBooked.click({ force: true }).catch(() => undefined);
  await page.waitForTimeout(300);
  expect(bookPosts).toBe(0);

  // Still exactly one booking persisted — the reload did not create a
  // duplicate.
  const afterReload = await q<{ id: number }>(
    `SELECT id FROM opd_appointments
       WHERE patient_id = $1 AND doctor_id = $2 AND appointment_date = $3
         AND status = 'booked'`,
    [fixtures.patientId, fixtures.doctorAId, TODAY_ISO],
  );
  expect(afterReload.length).toBe(1);
});

test("scope isolation: a different doctor in the same browser session shows the enabled 'Confirm Appointment' button", async ({
  page,
}) => {
  let bookPosts = 0;
  page.on("request", (req) => {
    if (
      req.method() === "POST" &&
      /\/api\/opd\/appointments\/book(\?|$)/.test(req.url())
    ) {
      bookPosts += 1;
    }
  });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/book-appointments");

  // Doctor A was booked in the previous (serial) test, so its hint is
  // present in sessionStorage. Driving the wizard with Doctor B for the
  // same patient must NOT inherit that hint.
  await walkToConfirm(page, `${TAG}b`);

  const confirm = page.getByRole("button", {
    name: /^Confirm Appointment$/,
  });
  await expect(confirm).toBeVisible({ timeout: 10_000 });
  await expect(confirm).toBeEnabled();
  await expect(
    page.getByRole("button", { name: /^Appointment Already Booked$/i }),
  ).toHaveCount(0);

  // We only verified button state — no booking was attempted for
  // Doctor B.
  expect(bookPosts).toBe(0);
});
