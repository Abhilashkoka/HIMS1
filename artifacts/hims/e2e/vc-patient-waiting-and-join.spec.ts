/**
 * Patient-side join-link → consent → waiting-room → admit → connected
 * room flow (Task #983).
 *
 * The patient portal is the highest-risk surface in the VC stack
 * because patients can't ask for help when something breaks. Backend
 * state machines and the recording stitcher already have integration
 * coverage; this spec gives the patient UI the same regression
 * safety net by walking the actual multi-page flow with mocked
 * public VC endpoints.
 *
 * Steps exercised:
 *   1. /vc/join/:token         — appointment summary loads, CTA visible.
 *   2. /vc/consent/:token      — terms render, name/agree/signature
 *                                are filled, consent POST submitted.
 *   3. /vc/otp/:token          — code is auto-issued, patient enters
 *                                it, verify + enter-waiting-room POSTs
 *                                resolve, page redirects.
 *   4. /vc/waiting-room/:token — wait state is shown (doctor card,
 *                                queue position, self-test).
 *   5. Doctor admits           — polled payload flips to include
 *                                `roomId`; the page hands off to
 *                                `PatientCallStage` which renders the
 *                                connecting copy + call controls.
 *
 * The realtime layer (socket.io / WebRTC) is stubbed to no-op — the
 * sister spec `vc-patient-fallback-chain.spec.ts` exercises the
 * fallback chain through the DEV-only stats-observer test seam.
 */
import { test, expect, type Page, type Route } from "@playwright/test";

const TOKEN = "e2e-flow-token-001";
const ROOM_ID = "room-e2e-flow-001";
const DOCTOR_NAME = "Dr. Patient E2E";

interface WaitState {
  status: "waiting" | "admitted";
  roomId: string | null;
}

function makeWaitState(initial: WaitState): { current: WaitState } {
  return { current: { ...initial } };
}

function joinPayload() {
  return {
    appointment: {
      id: 99,
      scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      status: "scheduled",
      joinTokenExpiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      joinTokenUsedAt: null,
      feeAmount: "500.00",
    },
    patient: {
      firstName: "Asha",
      lastInitial: "K",
      phoneMasked: "+91 ******1234",
      emailMasked: null,
    },
    doctor: { displayName: DOCTOR_NAME, specialization: "General Medicine" },
    branch: { name: "Main Clinic", city: "Bengaluru" },
  };
}

function waitingRoomPayload(state: WaitState) {
  return {
    waitingRoom: {
      id: 42,
      status: state.status,
      enteredAt: new Date(Date.now() - 90_000).toISOString(),
      admittedAt: state.status === "admitted" ? new Date().toISOString() : null,
      leftAt: null,
      estimatedWaitMins: 5,
      queuePosition: state.status === "admitted" ? null : 2,
      roomId: state.roomId,
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      socketPath: "/api/dashboards/ws",
      socketNamespace: "/api/vc/ws",
    },
    appointment: {
      id: 99,
      scheduledAt: new Date().toISOString(),
      status: "in_progress",
    },
    doctor: {
      displayName: DOCTOR_NAME,
      specialization: "General Medicine",
      photoUrl: null,
    },
  };
}

/**
 * Stub `getUserMedia` and `WebSocket` and short-circuit the Engine.IO
 * polling endpoint so `useVcRoom.start()` never crashes on the call
 * stage. The real realtime path is intentionally not exercised here.
 */
async function installRealtimeStubs(page: Page) {
  await page.addInitScript(() => {
    const fakeStream = () => {
      const make = (kind: "audio" | "video") => ({
        kind,
        enabled: true,
        stop: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      });
      const audio = [make("audio")];
      const video = [make("video")];
      return {
        id: "fake-stream",
        active: true,
        getTracks: () => [...audio, ...video],
        getAudioTracks: () => audio,
        getVideoTracks: () => video,
        removeTrack: () => {},
        addTrack: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      } as unknown as MediaStream;
    };
    const md = navigator.mediaDevices ?? ({} as MediaDevices);
    Object.defineProperty(md, "getUserMedia", {
      configurable: true,
      writable: true,
      value: async () => fakeStream(),
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      get: () => md,
    });

    class NoopWebSocket {
      readyState = 0;
      url = "";
      send() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
      dispatchEvent() {
        return false;
      }
      onopen: ((ev: Event) => unknown) | null = null;
      onclose: ((ev: Event) => unknown) | null = null;
      onerror: ((ev: Event) => unknown) | null = null;
      onmessage: ((ev: MessageEvent) => unknown) | null = null;
    }
    (window as unknown as { WebSocket: unknown }).WebSocket = NoopWebSocket;
  });
  await page.route("**/api/dashboards/ws/**", (route: Route) =>
    route.fulfill({ status: 204, body: "" }),
  );
}

test.describe.configure({ mode: "serial" });

test("patient walks join → consent → waiting room → admit → connected room", async ({ page }) => {
  const state = makeWaitState({ status: "waiting", roomId: null });
  let consentPosts = 0;
  let otpSendPosts = 0;
  let otpVerifyPosts = 0;
  let enterWaitingRoomPosts = 0;

  await installRealtimeStubs(page);

  // ── Public VC endpoint mocks ──────────────────────────────────────
  await page.route(`**/api/public/vc/join/${TOKEN}`, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(joinPayload()),
    }),
  );
  await page.route(`**/api/public/vc/consent/${TOKEN}`, async (route: Route) => {
    consentPosts += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, consentId: 1 }),
    });
  });
  await page.route(`**/api/public/vc/otp/${TOKEN}/send`, async (route: Route) => {
    otpSendPosts += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        channel: "sms",
        destinationMasked: "+91 ******1234",
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        devCode: "123456",
      }),
    });
  });
  await page.route(`**/api/public/vc/otp/${TOKEN}/verify`, async (route: Route) => {
    otpVerifyPosts += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route(`**/api/public/vc/enter-waiting-room/${TOKEN}`, async (route: Route) => {
    enterWaitingRoomPosts += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route(`**/api/public/vc/waiting-room/${TOKEN}`, async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(waitingRoomPayload(state.current)),
    });
  });

  // ── Step 1: Join landing ──────────────────────────────────────────
  await page.goto(`/vc/join/${TOKEN}`);
  await expect(
    page.getByRole("heading", { name: /welcome to your video consult/i }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("appt-doctor")).toContainText(DOCTOR_NAME);
  // Click the actual CTA so the join-link → triage transition is under
  // test (this is the navigation patients hit in production).
  await page.getByTestId("cta-start-triage").click();
  await expect(page).toHaveURL(new RegExp(`/vc/triage/${TOKEN}$`), { timeout: 10_000 });

  // ── Step 2: Consent ───────────────────────────────────────────────
  // Triage form is covered by its own dedicated tests and would
  // dominate this spec with field plumbing; the task explicitly names
  // join-link → consent → waiting-room → admit → connected as the
  // milestones to exercise here, so we hop past triage with a direct
  // URL navigation rather than mocking out the triage POST + symptom
  // form interactions. The /vc/consent route is the next required
  // patient step regardless of whether triage was completed.
  await page.goto(`/vc/consent/${TOKEN}`);
  await expect(page.getByRole("heading", { name: /consent to telemedicine/i })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("consent-template-body")).toContainText(/Telemedicine/);
  // Patient name pre-fills from the appointment lookup but we still
  // exercise editing the field (same code path real users will hit).
  await page.getByTestId("input-patient-name").fill("Asha K.");
  await page.getByTestId("checkbox-consent-agree").click();
  await page.getByTestId("input-signature-typed").fill("Asha K.");
  await page.getByTestId("button-submit-consent").click();

  // The consent submit POSTs once and then routes to OTP.
  await expect.poll(() => consentPosts, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect(page).toHaveURL(new RegExp(`/vc/otp/${TOKEN}$`), { timeout: 15_000 });

  // ── Step 3: OTP ───────────────────────────────────────────────────
  await expect(page.getByRole("heading", { name: /verify it's you/i })).toBeVisible({
    timeout: 15_000,
  });
  await expect.poll(() => otpSendPosts, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  // The OTP component renders 6 individual <input> slots; targeting
  // the wrapper testid and using keyboard input is the most robust
  // way to populate it across shadcn/input-otp versions.
  await page.getByTestId("input-otp").click();
  await page.keyboard.type("123456");
  await page.getByTestId("button-verify-otp").click();

  await expect.poll(() => otpVerifyPosts, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect.poll(() => enterWaitingRoomPosts, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect(page).toHaveURL(new RegExp(`/vc/waiting-room/${TOKEN}$`), { timeout: 15_000 });

  // ── Step 4: Waiting room ──────────────────────────────────────────
  await expect(page.getByRole("heading", { name: /you're in the waiting room/i })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("waiting-doctor-card")).toContainText(DOCTOR_NAME);
  await expect(page.getByTestId("wait-position")).toHaveText("2");
  await expect(page.getByTestId("self-test")).toBeVisible();

  // ── Step 5: Admit + connected room ────────────────────────────────
  state.current = { status: "admitted", roomId: ROOM_ID };
  // Polling cadence is 8s (see WaitingRoomLanding), generous timeout
  // here absorbs cold-server jitter on the dev box.
  await expect(page.getByTestId("patient-call-stage")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(`Connecting to ${DOCTOR_NAME}`)).toBeVisible();
  // Controls render so a confused patient is never trapped.
  await expect(page.getByTestId("patient-toggle-mute")).toBeVisible();
  await expect(page.getByTestId("patient-toggle-video")).toBeVisible();
  await expect(page.getByTestId("patient-end-call")).toBeVisible();
  await expect(page.getByTestId("patient-call-status")).toContainText(/Status:/);
});

test("invalid join token surfaces the dedicated blocker, not a generic error", async ({ page }) => {
  await installRealtimeStubs(page);
  await page.route(`**/api/public/vc/join/bad-token`, async (route: Route) => {
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: "INVALID_JOIN_TOKEN" }),
    });
  });

  await page.goto(`/vc/join/bad-token`);

  await expect(page.getByRole("heading", { name: /link not recognised/i })).toBeVisible({
    timeout: 15_000,
  });
});
