/**
 * Phase 11 — IPD ↔ Physiotherapy integration E2E (Task #1076).
 *
 * Browser-level companion to the Vitest API integration tests in
 * `artifacts/api-server/src/__tests__/physio-ipd-orders.integration.test.ts`
 * and the RTL component tests in
 * `artifacts/hims/src/components/physio/__tests__/`.
 *
 * What this spec covers — the parts of the flow that ONLY a real browser
 * can verify because they exercise wouter routing, real React Query
 * effects, the DraggableTabs filter pipeline, and the actual IpdPatient
 * page composition:
 *
 *   1. With both `physioModuleEnabled` AND `physioIpdIntegration` flags
 *      ON, the admitted IPD patient page exposes:
 *        - the "Refer to Physio" header button (testid
 *          `button-refer-physio`),
 *        - the "Physiotherapy" tab in the DraggableTabsList,
 *        - and renders the `IpdPhysioPanel` (empty-state header
 *          "Physiotherapy") when that tab is activated.
 *
 *   2. With `physioIpdIntegration` OFF (module on), the same page hides:
 *        - the "Refer to Physio" header button,
 *        - the "Physiotherapy" tab.
 *
 * Auth strategy mirrors `physio-discharge-letter-button-gating.spec.ts`:
 * seed a real org/branch/branch_admin so /api/auth/login emits an
 * org-scoped JWT, then stub the page's data-fetch routes via
 * `page.route(...)` so we don't have to seed the entire IPD + physio
 * graph in Postgres.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `ipdph${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — see indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const ADMISSION_ID = 9_991_001;
const PATIENT_ID = 9_991_002;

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

// HIMS registers a service worker (`/sw.js`) that intercepts every GET
// /api/* request and responds from network-then-cache. With the SW
// active, Playwright's `page.route(...)` interception is bypassed
// entirely (the SW's `event.respondWith(fetch(...))` runs before the
// browser ever consults the page-level route table). Disabling the
// SW for this spec restores route interception so we can stub
// /api/ipd/* and /api/physio/* without seeding a full IPD graph.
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
    [
      fixtures.orgId,
      USERNAME,
      PASSWORD_HASH,
      `${TAG} Admin`,
      fixtures.branchId,
    ],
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
  patientName: "Phase11 Test Patient",
  doctorId: 1,
  doctorName: "Test Surgeon",
  bedId: null,
  bedNumber: "B-101",
  wardName: "General Ward",
  admissionDate: "2026-04-20T08:00:00.000Z",
  expectedDischargeDate: null,
  diagnosis: "Post-op ACL reconstruction",
  notes: "",
  status: "admitted" as const,
  caseNumber: "CASE-9991",
  caseType: "general",
  createdAt: "2026-04-20T08:00:00.000Z",
  updatedAt: "2026-04-20T08:00:00.000Z",
};

const PATIENT_PAYLOAD = {
  id: PATIENT_ID,
  fullName: "Phase11 Test Patient",
  dateOfBirth: "1990-01-15",
  gender: "male" as const,
  phone: "+91-9990001111",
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

interface PhysioFlagState {
  physioModuleEnabled: boolean;
  physioIpdIntegration: boolean;
}

interface InstallStubsResult {
  /**
   * Mutable state captured by the stubs. After the spec triggers a
   * referral submit, `referralCreate` will hold the parsed JSON body
   * the modal POSTed (so the spec can assert what was sent), and
   * `orderCreate` will hold the companion IPD-order body. The
   * `by-admission` stub flips from `{order: null}` to `{order: {…}}`
   * once the submit completes, so the IpdPhysioPanel re-fetch shows
   * the post-referral state in the browser.
   */
  state: {
    referralCreate: Record<string, unknown> | null;
    orderCreate: Record<string, unknown> | null;
    referralCreateCount: number;
  };
}

/**
 * Stub the network requests the IpdPatient page (and IpdPhysioPanel)
 * issue on mount. We deliberately leave /api/auth/* alive so the
 * real login → JWT → localStorage flow runs end-to-end.
 *
 * Endpoints whose data the page tolerates being absent (timeline,
 * prescriptions, lab reports, bills, recon-status, …) are stubbed
 * with empty responses so the page renders without spinner-stalling
 * or unhandled fetch errors in the console.
 */
async function installIpdPhysioStubs(
  page: Page,
  flags: PhysioFlagState,
): Promise<InstallStubsResult> {
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  const state: InstallStubsResult["state"] = {
    referralCreate: null,
    orderCreate: null,
    referralCreateCount: 0,
  };

  // After a successful referral submit, the IpdPhysioPanel will
  // refetch by-admission. Flip the response so the panel renders the
  // active-order state instead of the empty state.
  let byAdmissionResponse: unknown = { order: null };

  // Single regex-based route covers every endpoint we care about.
  // Playwright's glob URL matcher (`**/api/...`) was observed to NOT
  // intercept some `customFetch`/`authFetch`-issued requests in this
  // workspace; a regex matched against `route.request().url()` is the
  // reliable fallback.
  await page.route(/\/api\//, (route) => {
    const url = route.request().url();
    const method = route.request().method();

    // ─── POST: submit referral ─────────────────────────────────
    if (
      method === "POST" &&
      /\/api\/physio\/referrals(\?|$)/.test(url) &&
      !url.includes("/queue")
    ) {
      try {
        state.referralCreate = JSON.parse(
          route.request().postData() ?? "{}",
        ) as Record<string, unknown>;
      } catch {
        state.referralCreate = {};
      }
      state.referralCreateCount += 1;
      return json(route, {
        id: 5_001,
        referralNumber: "REF-9991-001",
        status: "pending",
        patientId: PATIENT_ID,
        ipdAdmissionId: ADMISSION_ID,
        urgency: "routine",
      });
    }
    // ─── POST: companion IPD rehab order ────────────────────────
    if (method === "POST" && /\/api\/physio\/ipd-orders(\?|$)/.test(url)) {
      try {
        state.orderCreate = JSON.parse(
          route.request().postData() ?? "{}",
        ) as Record<string, unknown>;
      } catch {
        state.orderCreate = {};
      }
      // Once the order is created, the next by-admission GET should
      // return that order so the panel hydrates into the active-order
      // render path.
      byAdmissionResponse = {
        order: {
          id: 7_001,
          ipdAdmissionId: ADMISSION_ID,
          patientId: PATIENT_ID,
          physioReferralId: 5_001,
          status: "active",
          surgeryType: null,
          postOpDay: null,
          weightBearingStatus: null,
          phaseAdvancementAuth: "physio",
          createdAt: new Date().toISOString(),
        },
        phases: [],
        sessions: [],
        alerts: [],
      };
      return json(route, {
        id: 7_001,
        ipdAdmissionId: ADMISSION_ID,
        patientId: PATIENT_ID,
        physioReferralId: 5_001,
        status: "active",
      });
    }

    // ─── AI suggestion (best-effort, can fail noisily) ──────────
    if (url.includes("/api/physio/ai/")) {
      return json(route, {
        data: {
          recommended_protocol: "Stub protocol",
          current_phase: "phase_1",
          key_precautions: [],
        },
        modelUsed: "stub",
      });
    }

    // ─── GET: page hydration ────────────────────────────────────
    if (url.includes(`/api/ipd/admissions/${ADMISSION_ID}`)) {
      return json(route, ADMISSION_PAYLOAD);
    }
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
    if (url.includes("/api/bills")) return json(route, []);
    if (url.includes("/api/pharmacy/med-reconciliation/admission-status/")) {
      return json(route, null);
    }
    if (url.includes("/api/physio/settings/integration-flags")) {
      return json(route, flags);
    }
    if (
      url.includes(`/api/physio/ipd-orders/by-admission/${ADMISSION_ID}`)
    ) {
      return json(route, byAdmissionResponse);
    }
    if (url.includes(`/api/physio/episodes/patient/${PATIENT_ID}`)) {
      return json(route, { episodes: [] });
    }
    // Everything else (auth, branding, dashboard, …) flows through to
    // the real api-server — auth/login/permissions/me MUST stay real.
    return route.continue();
  });

  return { state };
}

test("with physioIpdIntegration ON, admitted IPD patient page exposes Refer button + Physiotherapy tab + IpdPhysioPanel, and submitting the refer modal sends the referral", async ({
  page,
}) => {
  const { state } = await installIpdPhysioStubs(page, {
    physioModuleEnabled: true,
    physioIpdIntegration: true,
  });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/ipd/patient/${ADMISSION_ID}`);

  // Page-header H1 hydrates with the seeded patient name → confirms
  // the admission detail query resolved through our stub. (Use h1
  // explicitly: the Overview tab also renders an H3 with the same
  // name in the patient demographics card.)
  await expect(
    page.locator("h1").filter({ hasText: "Phase11 Test Patient" }),
  ).toBeVisible();

  // ── 1. Header surfaces the Refer button ──────────────────────
  // Only renders when integration enabled AND admission.status ===
  // "admitted" (IpdPatient.tsx:358).
  const referBtn = page.getByTestId("button-refer-physio");
  await expect(referBtn).toBeVisible();
  await expect(referBtn).toContainText(/Refer to Physio/i);

  // ── 2. Physiotherapy tab present in DraggableTabsList ────────
  const physioTab = page.getByRole("tab", { name: /Physiotherapy/i });
  await expect(physioTab).toBeVisible();

  // ── 3. Activating the tab renders IpdPhysioPanel empty-state ─
  await physioTab.click();
  await expect(physioTab).toHaveAttribute("data-state", "active");

  const physioTabPanel = page.getByRole("tabpanel", {
    name: /Physiotherapy/i,
  });
  await expect(physioTabPanel).toBeVisible();
  await expect(physioTabPanel).toContainText(
    /No physiotherapy referral or rehab order on file/i,
  );
  await expect(
    physioTabPanel.getByRole("button", { name: /Refer to Physiotherapy/i }),
  ).toBeVisible();

  // ── 4. Click header Refer button → modal opens ───────────────
  await referBtn.click();
  const modal = page.getByTestId("physio-referral-modal");
  await expect(modal).toBeVisible();
  await expect(modal).toContainText(`admission #${ADMISSION_ID}`);

  // ── 5. Fill required reason and submit ───────────────────────
  await modal
    .getByTestId("textarea-reason")
    .fill("POD-1 mobilisation, transfers training, ROM.");
  await modal.getByTestId("input-diagnosis").fill("ACL reconstruction");

  await modal.getByTestId("button-submit-referral").click();

  // ── 6. Modal closes and "Referral sent" toast appears ────────
  // The modal's onSuccess path: toast({title: "Referral sent"}) +
  // onOpenChange(false). The toast renders the stubbed
  // referralNumber ("REF-9991-001").
  await expect(modal).toBeHidden();
  await expect(
    page.getByText(/Referral sent/i).first(),
  ).toBeVisible({ timeout: 10_000 });

  // ── 7. Stub captured the POSTed referral payload ─────────────
  expect(state.referralCreateCount).toBeGreaterThanOrEqual(1);
  expect(state.referralCreate).not.toBeNull();
  expect(state.referralCreate).toMatchObject({
    patientId: PATIENT_ID,
    ipdAdmissionId: ADMISSION_ID,
    referralSource: "ipd",
    referralReason: expect.stringContaining("mobilisation"),
    diagnosis: "ACL reconstruction",
    urgency: "routine",
  });
  // Companion ipd-order POST is best-effort but should also have
  // fired with the new referral id.
  expect(state.orderCreate).not.toBeNull();
  expect(state.orderCreate).toMatchObject({
    ipdAdmissionId: ADMISSION_ID,
    patientId: PATIENT_ID,
    physioReferralId: 5_001,
    phaseAdvancementAuth: "physio",
  });

  // ── 8. Post-referral state: reload the page so the
  //       IpdPhysioPanel re-issues the by-admission query (which
  //       our stub has flipped to return the active order). The
  //       empty-state copy must be gone, replaced with the
  //       "Active rehab order" panel chrome. ────────────────────
  await page.reload();
  await expect(
    page.locator("h1").filter({ hasText: "Phase11 Test Patient" }),
  ).toBeVisible();
  const physioTab2 = page.getByRole("tab", { name: /Physiotherapy/i });
  await physioTab2.click();
  const physioTabPanel2 = page.getByRole("tabpanel", {
    name: /Physiotherapy/i,
  });
  await expect(physioTabPanel2).toBeVisible();
  await expect(physioTabPanel2).not.toContainText(
    /No physiotherapy referral or rehab order on file/i,
    { timeout: 10_000 },
  );
});

test("with physioIpdIntegration OFF, the same page hides the Refer button and Physiotherapy tab", async ({
  page,
}) => {
  await installIpdPhysioStubs(page, {
    physioModuleEnabled: true,
    physioIpdIntegration: false,
  });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto(`/ipd/patient/${ADMISSION_ID}`);

  // Same admission renders (proves the page actually loaded; we are
  // not asserting on a 404 / empty state).
  await expect(
    page.locator("h1").filter({ hasText: "Phase11 Test Patient" }),
  ).toBeVisible();

  // Discharge button (which is gated only on admission.status) MUST
  // still be present — this proves the header rendered fully and the
  // missing Refer button is not just a generic header failure.
  await expect(
    page.getByRole("button", { name: /^Discharge$/ }),
  ).toBeVisible();

  // Refer to Physio button is hidden.
  await expect(page.getByTestId("button-refer-physio")).toHaveCount(0);

  // Physiotherapy tab is filtered out of ipdTabs (IpdPatient.tsx:231).
  await expect(
    page.getByRole("tab", { name: /Physiotherapy/i }),
  ).toHaveCount(0);
});
