/**
 * Patient-side fallback chain: video → audio → chat (Task #983).
 *
 * `useVcRoom.startStatsObserver` polls `RTCPeerConnection.getStats()`
 * every 5s and downgrades the active modality after two consecutive
 * "bad" samples (>12% loss OR >800ms RTT). This spec exercises that
 * exact code path by:
 *
 *   1. Driving the patient to the connected-call stage with mocked
 *      public VC endpoints.
 *   2. Constructing a stub peer whose `_pc.getStats()` returns reports
 *      indicating high packet loss + high RTT.
 *   3. Invoking the *real* internal observer (exposed in DEV via the
 *      `window.__vcRoomTest` test seam in `useVcRoom.ts`) on that stub
 *      peer, then advancing Playwright's fake clock through two
 *      observer ticks (5s each) and asserting the visible mode flips.
 *   4. Re-invoking the observer (production code rebinds the closure
 *      when modality changes; the doctor- and patient-room callers do
 *      this implicitly via the `webrtc-offer`/`reconnect-attempt`
 *      handlers) and re-driving high-loss stats to assert the second
 *      downgrade audio → chat.
 *
 * Threshold logic, consecutive-tick counting, and stats-report parsing
 * are all under test — not just the final UI setter.
 */
import { test, expect, type Page, type Route } from "@playwright/test";

const TOKEN = "e2e-fallback-token-001";
const ROOM_ID = "room-e2e-fallback-001";
const DOCTOR_NAME = "Dr. Fallback E2E";

function admittedPayload() {
  return {
    waitingRoom: {
      id: 43,
      status: "admitted" as const,
      enteredAt: new Date(Date.now() - 60_000).toISOString(),
      admittedAt: new Date().toISOString(),
      leftAt: null,
      estimatedWaitMins: null,
      queuePosition: null,
      roomId: ROOM_ID,
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      socketPath: "/api/dashboards/ws",
      socketNamespace: "/api/vc/ws",
    },
    appointment: {
      id: 100,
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

    // Helper used inside `page.evaluate` blocks below to spin up a
    // peer-shaped object whose internal `_pc.getStats()` returns the
    // exact report shapes the production observer reads.
    (
      window as unknown as {
        __makeFakePeer: (loss: number, rttSec: number) => unknown;
      }
    ).__makeFakePeer = (loss: number, rttSec: number) => {
      type Report = {
        type: string;
        fractionLost?: number;
        state?: string;
        currentRoundTripTime?: number;
      };
      const reports: Report[] = [
        { type: "remote-inbound-rtp", fractionLost: loss },
        { type: "candidate-pair", state: "succeeded", currentRoundTripTime: rttSec },
      ];
      const fakeStats = {
        forEach: (cb: (r: Report) => void) => reports.forEach(cb),
      };
      return { _pc: { getStats: async () => fakeStats } };
    };
  });

  await page.route("**/api/dashboards/ws/**", (route: Route) =>
    route.fulfill({ status: 204, body: "" }),
  );
}

test("poor stats downgrade the patient call from video → audio → chat", async ({ page }) => {
  await installRealtimeStubs(page);
  await page.route(`**/api/public/vc/waiting-room/${TOKEN}`, async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(admittedPayload()),
    });
  });

  // Fake clock so we can advance through observer ticks deterministically
  // instead of waiting 20+ real seconds.
  await page.clock.install();

  await page.goto(`/vc/waiting-room/${TOKEN}`);

  // The waiting-room landing immediately routes to the call stage
  // because the mocked payload already includes a roomId.
  await expect(page.getByTestId("patient-call-stage")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("patient-call-status")).toContainText(/Mode: video/);

  // Test seam exposes the real observer + the fake-peer factory.
  await expect
    .poll(
      async () =>
        await page.evaluate(() =>
          Boolean(
            (
              window as unknown as {
                __vcRoomTest?: { startStatsObserver?: unknown };
              }
            ).__vcRoomTest?.startStatsObserver,
          ),
        ),
      { timeout: 10_000 },
    )
    .toBe(true);

  // ── Phase 1: poor stats while modality === "video" → expect audio ─
  // Two ticks of >12% loss + >800ms RTT trip the threshold (see
  // useVcRoom startStatsObserver). The observer interval fires every
  // 5s, so we advance the fake clock 11s (covers two ticks + jitter).
  await page.evaluate(() => {
    type Test = {
      startStatsObserver: (peer: unknown) => void;
    };
    type Win = { __vcRoomTest: Test; __makeFakePeer: (l: number, r: number) => unknown };
    const w = window as unknown as Win;
    // 50% loss + 1.5s RTT — comfortably past the 12% / 800ms cutoffs.
    const peer = w.__makeFakePeer(0.5, 1.5);
    w.__vcRoomTest.startStatsObserver(peer);
  });

  await page.clock.runFor(11_000);
  await expect(page.getByTestId("patient-call-status")).toContainText(/Mode: audio/, {
    timeout: 10_000,
  });

  // ── Phase 2: rebind observer with current modality, drive chat ────
  // The observer's `modality` closure is captured at start time, so
  // production restarts it on socket events that imply a fresh peer
  // (webrtc-offer / reconnect-attempt). We replicate that here so the
  // audio → chat transition also exercises the real threshold logic
  // rather than just the modality setter.
  await page.evaluate(() => {
    type Test = {
      startStatsObserver: (peer: unknown) => void;
    };
    type Win = { __vcRoomTest: Test; __makeFakePeer: (l: number, r: number) => unknown };
    const w = window as unknown as Win;
    const peer = w.__makeFakePeer(0.5, 1.5);
    w.__vcRoomTest.startStatsObserver(peer);
  });

  await page.clock.runFor(11_000);
  await expect(page.getByTestId("patient-call-status")).toContainText(/Mode: chat/, {
    timeout: 10_000,
  });

  // The leave / mute / video controls must still be reachable in chat
  // mode — patients can never be stranded without a way out.
  await expect(page.getByTestId("patient-end-call")).toBeVisible();
  await expect(page.getByTestId("patient-toggle-mute")).toBeVisible();
});

test("a single bad tick does NOT downgrade — observer requires two consecutive samples", async ({
  page,
}) => {
  await installRealtimeStubs(page);
  await page.route(`**/api/public/vc/waiting-room/${TOKEN}`, async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(admittedPayload()),
    });
  });

  await page.clock.install();
  await page.goto(`/vc/waiting-room/${TOKEN}`);
  await expect(page.getByTestId("patient-call-stage")).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      async () =>
        await page.evaluate(() =>
          Boolean(
            (
              window as unknown as {
                __vcRoomTest?: { startStatsObserver?: unknown };
              }
            ).__vcRoomTest?.startStatsObserver,
          ),
        ),
      { timeout: 10_000 },
    )
    .toBe(true);

  // First tick: bad. Second tick: good. badTicks resets and no
  // downgrade fires, even after enough wall-time for two ticks.
  await page.evaluate(() => {
    type Test = { startStatsObserver: (peer: unknown) => void };
    type Win = { __vcRoomTest: Test; __makeFakePeer: (l: number, r: number) => unknown };
    const w = window as unknown as Win;
    // We need a peer whose getStats result FLIPS over time. Build a
    // tiny stub that the seam reads each interval.
    let n = 0;
    const peer = {
      _pc: {
        getStats: async () => {
          n += 1;
          const reports =
            n === 1
              ? [
                  { type: "remote-inbound-rtp", fractionLost: 0.5 },
                  { type: "candidate-pair", state: "succeeded", currentRoundTripTime: 1.5 },
                ]
              : [
                  { type: "remote-inbound-rtp", fractionLost: 0.0 },
                  { type: "candidate-pair", state: "succeeded", currentRoundTripTime: 0.05 },
                ];
          return {
            forEach: (cb: (r: (typeof reports)[number]) => void) => reports.forEach(cb),
          };
        },
      },
    };
    w.__vcRoomTest.startStatsObserver(peer);
  });

  await page.clock.runFor(12_000);

  // Mode must still be "video" — the observer's debounce held.
  await expect(page.getByTestId("patient-call-status")).toContainText(/Mode: video/);
});
