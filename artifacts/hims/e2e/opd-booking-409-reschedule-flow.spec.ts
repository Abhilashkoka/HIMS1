/**
 * Task #1388 — Browser-level companion to the Vitest + RTL coverage
 * landed by Task #1377 (`OPDAppointments.bookingButtonStates.test.tsx`).
 *
 * Those unit tests prove the 409 branching logic via a mocked fetch.
 * This spec walks the same wizard inside a real browser against the
 * actual Express + Postgres + Vite-dev-server stack so a regression
 * in either the backend's 409 conflict shape (`{ existing: { id, … } }`)
 * or the modal wiring on the frontend can be caught by CI.
 *
 * Both scenarios pre-seed the "existing" appointment directly in the
 * database, then drive the wizard once. That keeps each test focused
 * on the single network round-trip we care about and side-steps the
 * page's client-side `bookedPatientIds` short-circuit — that
 * short-circuit only triggers AFTER a successful booking inside the
 * same browser session, so it never sees the pre-seeded row.
 *
 *   1. Reschedule: existing row in status='booked'. The Confirm CTA
 *      gets 409, the page fetches the existing appointment, classifies
 *      it as "still waiting", and opens the Reschedule modal
 *      pre-populated with the date + slot start the user just chose.
 *   2. Auto-retry as Review: existing row in status='completed'. The
 *      Confirm CTA gets 409, the page auto-retries with
 *      appointment_type="review" and surfaces the
 *      "Review appointment booked: …" banner — without the
 *      receptionist touching the appointment-type dropdown.
 *   3. Currently with the doctor: existing row in status='in_progress'.
 *      The Confirm CTA gets 409, the page classifies the visit as
 *      "in progress" and surfaces the "Patient is currently with the
 *      doctor (APT-…). Mark that visit complete before booking a
 *      Review." warning — without opening the Reschedule modal or
 *      creating a second appointment row.
 */
import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `opd409${Math.random().toString(36).slice(2, 6)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// The page defaults the booking date to
//   new Date().toISOString().split("T")[0]
// which is the UTC date. Mirror that exactly here so the pre-seeded
// row matches and timezone boundaries never flip the date out from
// under the test.
const TODAY_ISO = new Date().toISOString().split("T")[0];
// day_of_week 0..6 = Sunday..Saturday, computed from the same UTC date
// the page will book against. Used to seed the doctor's schedule for
// exactly that day.
const TODAY_DOW = new Date(`${TODAY_ISO}T00:00:00Z`).getUTCDay();

const fixtures: {
  orgId?: number;
  branchId?: number;
  branchCode?: string;
  userId?: number;
  departmentId?: number;
  doctorId?: number;
  patientId?: number;
} = {};

async function q<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

let aptSeq = 1;
async function seedExistingAppointment(opts: {
  status: "booked" | "completed" | "in_progress";
}): Promise<{ id: number; appointment_number: string }> {
  const aptNumber = `APT/${TODAY_ISO.slice(0, 4)}/${fixtures.branchCode}/${String(
    aptSeq++,
  ).padStart(7, "0")}`;
  const [row] = await q<{ id: number; appointment_number: string }>(
    `INSERT INTO opd_appointments
       (appointment_number, patient_id, doctor_id, branch_id, department_id,
        appointment_date, slot_start, slot_end, appointment_type,
        booking_source, status, priority, consultation_fees, token_number)
     VALUES ($1, $2, $3, $4, $5, $6, '09:00:00', '09:15:00',
             'new', 'walk_in', $7, 'normal', 500, $8)
     RETURNING id, appointment_number`,
    [
      aptNumber,
      fixtures.patientId,
      fixtures.doctorId,
      fixtures.branchId,
      fixtures.departmentId,
      TODAY_ISO,
      opts.status,
      aptSeq,
    ],
  );
  return row;
}

test.describe.configure({ mode: "serial" });

// The HIMS shell registers a service worker that intercepts /api/*.
// Block it so the real api-server handles every request and we see
// authentic 201/409 status codes from the backend.
test.use({ serviceWorkers: "block" });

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

  const [{ id: doctorId }] = await q<{ id: number }>(
    `INSERT INTO doctors
       (first_name, last_name, specialization, department_id, phone,
        license_number, is_available, org_id, branch_id)
     VALUES ($1, $2, 'General', $3, '5550000000', $4, true, $5, $6)
     RETURNING id`,
    ["Doctor", TAG, departmentId, `${TAG}-lic`, orgId, branchId],
  );
  fixtures.doctorId = doctorId;

  await q(
    `INSERT INTO doctor_opd_schedules
       (doctor_id, branch_id, department_id, day_of_week, slot_start, slot_end,
        slot_duration_min, max_patients_per_slot, consultation_fees, is_active)
     VALUES ($1, $2, $3, $4, '09:00:00', '17:00:00', 15, 5, 500, true)`,
    [doctorId, branchId, departmentId, TODAY_DOW],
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
  if (fixtures.doctorId) {
    await q(`DELETE FROM opd_appointments WHERE doctor_id = $1`, [
      fixtures.doctorId,
    ]).catch(() => undefined);
    await q(`DELETE FROM doctor_opd_schedules WHERE doctor_id = $1`, [
      fixtures.doctorId,
    ]).catch(() => undefined);
    await q(`DELETE FROM doctors WHERE id = $1`, [fixtures.doctorId]).catch(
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
 * Walk the booking wizard from dept → confirm. Assumes the page is
 * already on `/book-appointments` with the Book Appointment sub-tab
 * selected. Picks the 9:00 AM slot and the seeded patient.
 */
async function walkToConfirm(page: Page): Promise<void> {
  await page.getByRole("button", { name: /All Departments/i }).click();
  await page
    .getByRole("button", { name: new RegExp(`Doctor ${TAG}`, "i") })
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

test("409 with existing booked appointment opens the Reschedule modal pre-populated with the chosen date + slot", async ({
  page,
}) => {
  const existing = await seedExistingAppointment({ status: "booked" });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/book-appointments");
  await page.getByRole("button", { name: /^Book Appointment$/ }).click();

  await walkToConfirm(page);
  await page.getByRole("button", { name: /^Confirm Appointment$/ }).click();

  // ── Reschedule modal appears ───────────────────────────────
  await expect(
    page.getByRole("heading", { name: /Reschedule Appointment/i }),
  ).toBeVisible({ timeout: 10_000 });

  // Banner names the existing appointment number — proves the page
  // hit the GET /opd/appointments/:id branch and surfaced the right
  // pretty-text classification.
  await expect(
    page.getByText(new RegExp(existing.appointment_number)),
  ).toBeVisible();
  await expect(
    page.getByText(/opening reschedule/i),
  ).toBeVisible();

  // Pre-population: the modal's date input carries the date the user
  // picked (today, UTC) and the slot-start time input carries 09:00.
  // The Reschedule CTA also gates on these fields being non-empty, so
  // its enabled state doubles as proof.
  await expect(
    page.locator(`input[type="date"][value="${TODAY_ISO}"]`),
  ).toHaveCount(1);
  await expect(
    page.locator('input[type="time"][value="09:00"]'),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: /^Reschedule$/ }),
  ).toBeEnabled();
});

test("409 with existing completed appointment auto-retries as Review with no manual selection", async ({
  page,
}) => {
  // Cleanup the row from the previous test, then seed a completed one
  // so the only existing appointment for (patient, doctor, today) is
  // in status='completed'.
  await q(`DELETE FROM opd_appointments WHERE doctor_id = $1`, [
    fixtures.doctorId,
  ]);
  await seedExistingAppointment({ status: "completed" });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/book-appointments");
  await page.getByRole("button", { name: /^Book Appointment$/ }).click();

  await walkToConfirm(page);

  // Sanity-check: the appointment-type dropdown is still
  // "New Consultation" — the auto-retry below is NOT the user
  // manually flipping the form to Review.
  const apptType = page.locator("select").filter({
    hasText: /New Consultation/i,
  });
  await expect(apptType).toHaveValue("new");

  await page.getByRole("button", { name: /^Confirm Appointment$/ }).click();

  // The page's 409 handler classifies existing.status === "completed"
  // → retries with appointment_type="review" → success banner reads
  // "Review appointment booked: APT/… | Token #…".
  await expect(page.getByText(/Review appointment booked/i)).toBeVisible({
    timeout: 10_000,
  });
  await expect(
    page.getByRole("button", { name: /Appointment Booked/i }),
  ).toBeVisible();

  // And the retry actually persisted as a review-type appointment.
  const rows = await q<{ appointment_type: string; status: string }>(
    `SELECT appointment_type, status FROM opd_appointments
       WHERE patient_id = $1 AND doctor_id = $2 AND appointment_date = $3
         AND status = 'booked'
       ORDER BY id DESC LIMIT 1`,
    [fixtures.patientId, fixtures.doctorId, TODAY_ISO],
  );
  expect(rows[0]?.appointment_type).toBe("review");
});

test("409 with existing in_progress appointment warns 'currently with the doctor' without rescheduling or double-booking", async ({
  page,
}) => {
  // Cleanup any rows from the previous tests, then seed a single
  // in_progress appointment so the only existing appointment for
  // (patient, doctor, today) is the one the patient is mid-visit on.
  await q(`DELETE FROM opd_appointments WHERE doctor_id = $1`, [
    fixtures.doctorId,
  ]);
  const existing = await seedExistingAppointment({ status: "in_progress" });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/book-appointments");
  await page.getByRole("button", { name: /^Book Appointment$/ }).click();

  await walkToConfirm(page);
  await page.getByRole("button", { name: /^Confirm Appointment$/ }).click();

  // The page's 409 handler fetches the existing appointment, classifies
  // status === "in_progress" as "visited" but NOT "completed", so it
  // surfaces the warning banner naming the in-progress appointment
  // number rather than auto-retrying as a Review.
  await expect(
    page.getByText(/Patient is currently with the doctor/i),
  ).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByText(new RegExp(existing.appointment_number)),
  ).toBeVisible();
  await expect(
    page.getByText(/Mark that visit complete before booking a Review/i),
  ).toBeVisible();

  // The Reschedule modal must NOT open — in_progress is not a "still
  // waiting" reschedule case.
  await expect(
    page.getByRole("heading", { name: /Reschedule Appointment/i }),
  ).toHaveCount(0);

  // And no second appointment row was created: the only row for
  // (patient, doctor, today) is still the seeded in_progress one.
  const rows = await q<{ id: number; status: string }>(
    `SELECT id, status FROM opd_appointments
       WHERE patient_id = $1 AND doctor_id = $2 AND appointment_date = $3
       ORDER BY id`,
    [fixtures.patientId, fixtures.doctorId, TODAY_ISO],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]?.id).toBe(existing.id);
  expect(rows[0]?.status).toBe("in_progress");
});
