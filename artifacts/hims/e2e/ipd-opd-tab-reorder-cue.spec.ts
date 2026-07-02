/**
 * Task #1433 — Browser-level companion to the jsdom consumer tests
 * landed by Task #531 (`DraggableTabs.consumers.test.tsx`).
 *
 * That jsdom suite mocks every data hook and fires synthetic
 * `keyDown` events at the grip. It can prove the React state wiring,
 * but it CANNOT catch failures that only a real browser surfaces:
 *
 *   - Tailwind's `opacity-50` class not actually compiling to a real
 *     reduced computed opacity (jsdom has no CSSOM that resolves
 *     utility classes),
 *   - the focus ring / grip being clipped or unreachable inside the
 *     `overflow-x-auto` tab-strip container,
 *   - Radix Tabs' real roving-focus keyboard handling eating Space /
 *     ArrowRight / ArrowLeft before the grip's handler runs.
 *
 * This spec drives the real app (Express + Postgres + Vite dev server)
 * for both DraggableTabsList call sites:
 *   - IPD admission page  (`/ipd/patient/:admissionId`)
 *   - OPD consultation    (`/opd/consultation/:queueId`)
 *
 * For each page it uses `page.keyboard` to Tab to a tab grip, presses
 * Space to grab, then ArrowRight / ArrowLeft and asserts:
 *   - the grabbed tab carries `data-kb-grabbed="1"` and a real,
 *     visibly-reduced computed opacity (< 1),
 *   - the displaced neighbour's `data-kb-drop-side` flips
 *     right → left as the grabbed tab swaps sides,
 *   - Escape restores the original tab order and clears every cue.
 *
 * Auth strategy mirrors `ipd-physio-refer-flow.spec.ts`: seed a real
 * org/branch/branch_admin so /api/auth/login emits an org-scoped JWT,
 * then stub the page's data-fetch routes via `page.route(...)` so we
 * don't have to seed the full IPD + OPD graph in Postgres.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `tabcue${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const ADMISSION_ID = 9_992_001;
const PATIENT_ID = 9_992_002;
const QUEUE_ID = 9_992_003;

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

// HIMS registers a service worker that intercepts every GET /api/*
// request (network-then-cache). With the SW active, Playwright's
// `page.route(...)` interception is bypassed entirely. Block the SW so
// our IPD/OPD page-hydration stubs actually take effect.
test.use({ serviceWorkers: "block" });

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
    [fixtures.orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, fixtures.branchId],
  );
  fixtures.userId = userRows[0]!.id;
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

const ADMISSION_PAYLOAD = {
  id: ADMISSION_ID,
  patientId: PATIENT_ID,
  patientName: "TabCue IPD Patient",
  doctorId: 1,
  doctorName: "Test Surgeon",
  bedId: null,
  bedNumber: "B-101",
  wardName: "General Ward",
  admissionDate: "2026-04-20T08:00:00.000Z",
  expectedDischargeDate: null,
  diagnosis: "Observation",
  notes: "",
  status: "admitted" as const,
  caseNumber: "CASE-9992",
  caseType: "general",
  createdAt: "2026-04-20T08:00:00.000Z",
  updatedAt: "2026-04-20T08:00:00.000Z",
};

const PATIENT_PAYLOAD = {
  id: PATIENT_ID,
  fullName: "TabCue IPD Patient",
  dateOfBirth: "1990-01-15",
  gender: "male" as const,
  phone: "+91-9990002222",
  email: null,
  address: null,
  bloodGroup: "O+",
  emergencyContact: null,
  emergencyPhone: null,
  allergies: null,
  insuranceProvider: null,
  insuranceId: null,
  aadhaarNumber: null,
  abhaId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-04-20T08:00:00.000Z",
};

const QUEUE_ENTRY_PAYLOAD = {
  id: QUEUE_ID,
  patientId: PATIENT_ID,
  patientName: "TabCue OPD Patient",
  patientMrn: "MRN-9992",
  patientGender: "female",
  patientPhone: "+91-9990003333",
  patientDateOfBirth: "1992-02-02",
  patientBloodGroup: "A+",
  caseId: null,
  caseNumber: "CASE-9993",
  doctorId: 1,
  doctorName: "Test Physician",
  tokenNumber: 1,
  status: "in_consultation",
  priority: "normal",
  chiefComplaint: null,
  symptomsType: null,
  symptomsTitle: null,
  symptomsDescription: null,
  consultationNotes: null,
  knownAllergies: null,
  checkInTime: "2026-04-20T08:00:00.000Z",
  consultationStartTime: null,
  consultationEndTime: null,
  createdAt: "2026-04-20T08:00:00.000Z",
};

/**
 * Stub the network requests the IpdPatient / Consultation pages issue
 * on mount with safe, empty responses so the page renders past its
 * loading / not-found guards and shows the tab strip. /api/auth/* is
 * deliberately left alive so the real login → JWT → localStorage flow
 * runs end-to-end.
 *
 * A single regex-based route is used because Playwright's glob URL
 * matcher was observed not to intercept some `authFetch`-issued
 * requests in this workspace (see ipd-physio-refer-flow.spec.ts).
 */
async function installPageStubs(page: Page): Promise<void> {
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  await page.route(/\/api\//, (route) => {
    const url = route.request().url();

    // ─── IPD page hydration ─────────────────────────────────────
    if (url.includes(`/api/ipd/admissions/${ADMISSION_ID}`)) {
      return json(route, ADMISSION_PAYLOAD);
    }
    // Physio integration flags OFF → physiotherapy tab filtered out
    // (we don't need it for the medication↔prescription reorder).
    if (url.includes("/api/physio/settings/integration-flags")) {
      return json(route, {
        physioModuleEnabled: false,
        physioIpdIntegration: false,
      });
    }

    // ─── OPD page hydration ─────────────────────────────────────
    if (/\/api\/opd\/queue(\?|$)/.test(url)) {
      return json(route, [QUEUE_ENTRY_PAYLOAD]);
    }
    if (/\/api\/opd\/queue\/\d+\/nurse-assessment(\?|$)/.test(url)) {
      return json(route, null);
    }
    if (url.includes("/api/opd/visits")) return json(route, []);

    // ─── Shared empty data so child queries never spinner-stall ──
    if (url.includes(`/api/patients/${PATIENT_ID}/vitals`)) {
      return json(route, []);
    }
    if (url.includes(`/api/patients/${PATIENT_ID}/timeline`)) {
      return json(route, []);
    }
    if (url.includes(`/api/patients/${PATIENT_ID}`)) {
      return json(route, PATIENT_PAYLOAD);
    }
    if (url.includes("/api/prescriptions")) return json(route, []);
    if (url.includes("/api/lab-reports")) return json(route, []);
    if (url.includes("/api/appointments")) return json(route, []);
    if (url.includes("/api/bills")) return json(route, []);
    if (url.includes("/api/pharmacy/med-reconciliation/admission-status/")) {
      return json(route, null);
    }

    // Everything else (auth, branding, permissions, …) hits the real
    // api-server — auth/login/permissions/me MUST stay real.
    return route.continue();
  });
}

/**
 * Tab through the page's focus order until `document.activeElement`
 * carries the requested data-testid. Returns true when reached.
 */
async function tabToTestId(
  page: Page,
  testId: string,
  maxTabs = 100,
): Promise<boolean> {
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press("Tab");
    const activeTestId = await page.evaluate(() =>
      document.activeElement?.getAttribute("data-testid"),
    );
    if (activeTestId === testId) return true;
  }
  return false;
}

/** Snapshot the current left-to-right order of tab trigger values. */
async function tabOrder(page: Page): Promise<(string | null)[]> {
  return page.$$eval('[role="tab"]', (els) =>
    els.map((e) => e.getAttribute("data-testid")),
  );
}

/** Resolve the real computed opacity of a tab trigger. */
async function tabOpacity(page: Page, value: string): Promise<number> {
  return page
    .getByTestId(`tab-${value}`)
    .evaluate((el) => parseFloat(getComputedStyle(el as HTMLElement).opacity));
}

/**
 * Shared assertions for a single page: grab `grabbedValue`'s grip via
 * the keyboard, swap it right/left past `neighbourValue`, and verify
 * the cue + opacity + Escape-restore contract on the real DOM.
 */
async function runReorderCueChecks(
  page: Page,
  grabbedValue: string,
  neighbourValue: string,
): Promise<void> {
  const grabbedTab = page.getByTestId(`tab-${grabbedValue}`);
  const neighbourTab = page.getByTestId(`tab-${neighbourValue}`);
  await expect(grabbedTab).toBeVisible();
  await expect(neighbourTab).toBeVisible();

  // Original order + a baseline (un-grabbed) opacity to compare against.
  const originalOrder = await tabOrder(page);
  expect(originalOrder).toContain(`tab-${grabbedValue}`);
  const baselineOpacity = await tabOpacity(page, grabbedValue);
  expect(baselineOpacity).toBeGreaterThan(0.99);

  // ── Tab to the grabbed tab's grip with real keyboard focus ───
  const gripTestId = `drag-handle-tab-${grabbedValue}`;
  expect(await tabToTestId(page, gripTestId)).toBe(true);
  await expect(page.getByTestId(gripTestId)).toBeFocused();

  // ── Space grabs: dim + grabbed flag, no cue yet ──────────────
  await page.keyboard.press(" ");
  await expect(grabbedTab).toHaveAttribute("data-kb-grabbed", "1");
  await expect(page.getByTestId(gripTestId)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Real CSSOM: opacity-50 must actually compute to a reduced value,
  // and visibly less than the un-grabbed baseline.
  const grabbedOpacity = await tabOpacity(page, grabbedValue);
  expect(grabbedOpacity).toBeLessThan(1);
  expect(grabbedOpacity).toBeLessThan(baselineOpacity);
  await expect(neighbourTab).toHaveAttribute("data-kb-drop-side", "");

  // ── ArrowRight: grabbed swaps right, neighbour now sits to its
  //    LEFT and lights its RIGHT edge. Order actually changes. ───
  await page.keyboard.press("ArrowRight");
  await expect(neighbourTab).toHaveAttribute("data-kb-drop-side", "right");
  await expect(grabbedTab).toHaveAttribute("data-kb-grabbed", "1");
  expect(await tabOpacity(page, grabbedValue)).toBeLessThan(1);
  const movedOrder = await tabOrder(page);
  expect(movedOrder).not.toEqual(originalOrder);

  // ── ArrowLeft: swap back, cue flips to LEFT, order restored ──
  await page.keyboard.press("ArrowLeft");
  await expect(neighbourTab).toHaveAttribute("data-kb-drop-side", "left");
  expect(await tabOrder(page)).toEqual(originalOrder);

  // ── ArrowRight again to leave the tab in a MOVED state so the
  //    Escape-restores-order assertion is meaningful. ───────────
  await page.keyboard.press("ArrowRight");
  await expect(neighbourTab).toHaveAttribute("data-kb-drop-side", "right");
  expect(await tabOrder(page)).not.toEqual(originalOrder);

  // ── Escape: cancel restores the ORIGINAL order and clears every
  //    cue + the grabbed flag + the reduced opacity. ────────────
  await page.keyboard.press("Escape");
  await expect(grabbedTab).toHaveAttribute("data-kb-grabbed", "0");
  await expect(page.getByTestId(gripTestId)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(neighbourTab).toHaveAttribute("data-kb-drop-side", "");
  expect(await tabOrder(page)).toEqual(originalOrder);
  expect(await tabOpacity(page, grabbedValue)).toBeGreaterThan(0.99);
}

test("IPD admission page: keyboard grab dims the tab, flips the neighbour cue, and Escape restores the order", async ({
  page,
}) => {
  await installPageStubs(page);
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/ipd/patient/${ADMISSION_ID}`);

  // Page hydrated (h1 confirms the admission detail query resolved).
  await expect(
    page.locator("h1").filter({ hasText: "TabCue IPD Patient" }),
  ).toBeVisible();

  // Default IPD order: overview, nurse-notes, medication, prescription, …
  // → medication's right neighbour is prescription.
  await runReorderCueChecks(page, "medication", "prescription");
});

test("OPD consultation page: keyboard grab dims the tab, flips the neighbour cue, and Escape restores the order", async ({
  page,
}) => {
  await installPageStubs(page);
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/opd/consultation/${QUEUE_ID}`);

  // Page hydrated (h1 confirms the queue entry resolved).
  await expect(
    page.locator("h1").filter({ hasText: "TabCue OPD Patient" }),
  ).toBeVisible();

  // Default OPD order: overview, visits, vitals, lab-investigation,
  // medication, procedures, … → medication's right neighbour is procedures.
  await runReorderCueChecks(page, "medication", "procedures");
});
