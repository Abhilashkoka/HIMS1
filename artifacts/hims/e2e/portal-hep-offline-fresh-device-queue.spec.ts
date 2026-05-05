/**
 * Patient HEP portal — queued submission survives a hard reload offline (Task #1196).
 *
 * Task #1143 / `portal-hep-offline-fresh-device.spec.ts` proves that
 * the *shell* survives a hard reload with no network — the SW
 * precache serves `/index.html` and its bundles, and the localStorage
 * HEP cache (Task #1079) drives the page so the patient still sees
 * their programme. That spec stops there: it never submits anything,
 * so it cannot prove the *other* half of the offline contract — that
 * a compliance log entered while offline survives the reload too.
 *
 * The page wires that contract together in three subtle places:
 *  - `enqueueSubmission` writes the body to localStorage under
 *    `hims-portal-hep-queue:<token>` (see `src/lib/physio-portal-offline.ts`).
 *  - `PatientHepPortal`'s `queuedCount` initial state reads
 *    `loadQueue(token).length` so a fresh mount starts with the
 *    right badge (see `src/pages/physio/PatientHepPortal.tsx`).
 *  - The mount-effect calls `flushPendingSubmissions()` after a
 *    successful fetch, and the `window.addEventListener("online")`
 *    listener calls it again on reconnect — both must fire exactly
 *    once for the queue to drain on its own.
 *
 * A regression in any of those — wrong localStorage key, queue not
 * JSON-round-trippable, mount effect dropped, online listener
 * registered against the wrong dep — would silently swallow a
 * patient's compliance log on reload, and no current spec would
 * catch it. The shell-only spec would still pass (the title still
 * renders) and the existing `portal-hep-offline.spec.ts` would also
 * still pass (it never reloads, so the queue lives in JS memory the
 * whole time, not on disk).
 *
 * Network model. Same as the sibling specs: `context.setOffline(true)`
 * flips `navigator.onLine` and dispatches the `offline`/`online`
 * events but does NOT abort `page.route`-intercepted fetches on its
 * own, so we gate the route handlers on a shared `networkUp` flag
 * and call `route.abort("failed")` while offline. That surfaces to
 * the page as a `TypeError`, which `isNetworkFailure()` keys off, so
 * the page takes the queue + cache branches it would in production.
 *
 * Server choice. `vite-plugin-pwa` is disabled in dev, so the SW
 * (and therefore any "hard reload with no network still renders the
 * shell" assertion) only exists against the built output served by
 * `vite preview`. The playwright config starts that preview on
 * 21598 — we override `baseURL` here just like the fresh-device
 * spec does.
 */
import { test, expect, type Route } from "@playwright/test";

test.use({
  baseURL: process.env.HIMS_BUILT_BASE_URL ?? "http://localhost:21598",
});

const TOKEN = "e2e-portal-fresh-device-queue-token-001";
const HEP_ID = 9401;
const EXERCISE_ID = 801;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Minimal HEP envelope — same hand-rolled shape as the sibling
 * fresh-device spec. Only the fields the portal renders or that the
 * cache/queue keys off (`hep.id`, `hep.hepVersion`, `exercises[].id`)
 * need to be real.
 */
function hepResponse() {
  const today = todayIso();
  return {
    hep: {
      id: HEP_ID,
      hepName: "Lower-back recovery — queued reload",
      hepVersion: 1,
      hepStatus: "active",
      issuedDate: today,
      validUntil: null,
      overallFrequency: "Daily",
      specialInstructions: null,
    },
    patient: { firstName: "Asha" },
    exercises: [
      {
        id: EXERCISE_ID,
        hepId: HEP_ID,
        exerciseLibraryId: null,
        exerciseName: "Pelvic tilt",
        description: null,
        sets: 2,
        reps: 10,
        holdSeconds: null,
        frequencyPerDay: 1,
        restBetweenSets: null,
        bodyPosition: null,
        equipmentNeeded: null,
        imageUrl: null,
        videoUrl: null,
        therapistNotes: null,
        painLimit: null,
        displayOrder: 1,
        createdAt: `${today}T00:00:00.000Z`,
      },
    ],
    recentLogs: [],
  };
}

test("a queued patient submission survives a hard reload with no network and drains exactly once on reconnect", async ({
  page,
  context,
}) => {
  // Shared mutable state across the route handlers — flipping
  // `networkUp` lets the same handlers model both an online server
  // (initial load + post-reconnect drain) and a hard outage
  // (everything between). `postBodies` lets us assert the queued
  // submission is actually replayed and replayed *exactly* once,
  // which is the contract the patient cares about (no double-logged
  // adherence days after a flaky reconnect).
  let networkUp = true;
  const postBodies: Array<{
    overallCompliance?: string;
    painScore?: number;
    patientNotes?: string;
    logDate?: string;
  }> = [];

  await page.route(
    `**/api/physio/public/hep/${TOKEN}`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(hepResponse()),
      });
    },
  );

  await page.route(
    `**/api/physio/public/hep/${TOKEN}/log`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      const body = JSON.parse(route.request().postData() ?? "{}");
      postBodies.push(body);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: 9500 + postBodies.length,
          hepId: HEP_ID,
          patientId: 0,
          logDate: body.logDate,
          exercisesCompleted: body.exercisesCompleted ?? null,
          overallCompliance: body.overallCompliance,
          patientNotes: body.patientNotes ?? null,
          loggedVia: "patient_app",
          createdAt: new Date().toISOString(),
        }),
      });
    },
  );

  // ── Phase 1: initial online load ─────────────────────────────────
  // Same as the fresh-device spec — this single navigation both
  // registers `/sw.js` (which `main.tsx` does on `window.load`) and
  // succeeds in fetching the HEP, which writes the envelope into
  // localStorage via `cacheHepResponse`. We need both halves: the
  // SW for the offline reload, and the cache so the post-reload
  // mount has a HEP to render.
  await page.goto(`/physio/portal/hep/${TOKEN}`);
  await expect(page.getByTestId("portal-hep-title")).toContainText(
    "Lower-back recovery",
  );

  // ── Phase 2: wait for the SW to install + activate ───────────────
  // `navigator.serviceWorker.ready` resolves once there's an active
  // controller, which by spec means the install handler (running
  // Workbox's `precacheAndRoute`) finished. Without this gate the
  // hard reload below would race the precache and intermittently
  // hit chrome-error://chromewebdata.
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!reg.active) {
      throw new Error("expected an active service worker after ready");
    }
  });

  // ── Phase 3: pull the network plug ───────────────────────────────
  // We don't assert on the offline banner here because before any
  // queued state exists the banner is gated only on
  // `isLikelyOffline()`, and the React render that would re-evaluate
  // it has nothing to trigger it (the `offline` listener calls
  // `refreshQueueCount`, which writes the same `0` it already had,
  // and React bails out). The submit click below forces the
  // re-render we need, and from that point on `queuedCount > 0`
  // keeps the banner visible — so the queue-count badge below is
  // the real assertion.
  networkUp = false;
  await context.setOffline(true);

  // ── Phase 4: tick + submit while offline ─────────────────────────
  // The POST aborts (network down), `isNetworkFailure` catches the
  // TypeError, the page enqueues the body via `enqueueSubmission`
  // (which writes to localStorage). The badge then reflects the
  // single queued entry — that's our proof the queue is on disk and
  // not just in JS memory before we reload.
  await page.getByTestId(`portal-ex-${EXERCISE_ID}-toggle-done`).click();
  await page.getByTestId("button-portal-hep-submit").click();

  await expect(page.getByTestId("portal-hep-queued-notice")).toContainText(
    /Saved locally, will sync when online/,
  );
  await expect(page.getByTestId("portal-hep-queue-count")).toHaveText(
    "1 update waiting to sync",
  );
  // No POST should have actually reached the (mocked) server while
  // offline — otherwise we'd be testing the online path, not the
  // queue.
  expect(postBodies.length).toBe(0);

  // ── Phase 5: hard reload, still offline ──────────────────────────
  // This is the moment of truth for this spec. With the network
  // down and no SW the reload would yield chrome-error:// and every
  // locator below would time out. With the SW the shell renders
  // again, but the queued count badge only re-renders correctly if
  // (a) the queue actually serialized to localStorage in Phase 4
  // and (b) `PatientHepPortal`'s `queuedCount` initial state reads
  // `loadQueue(token).length` on the fresh mount — i.e. the very
  // contract Task #1196 is asking us to lock in.
  await page.reload({ waitUntil: "load" });

  // Title still renders (proves the SW + cache still works for
  // shell + HEP — same baseline as the sibling spec).
  await expect(page.getByTestId("portal-hep-title")).toContainText(
    "Lower-back recovery",
    { timeout: 30_000 },
  );
  // The queue survived the fresh mount. A regression in the queue
  // serialization or in the `queuedCount` initial state would land
  // here as the badge missing or reading "0 updates".
  await expect(page.getByTestId("portal-hep-queue-count")).toHaveText(
    "1 update waiting to sync",
  );
  // And we still haven't actually shipped anything to the server
  // (we're still offline) — the badge isn't lying.
  expect(postBodies.length).toBe(0);

  // ── Phase 6: come back online and watch the queue drain ─────────
  networkUp = true;
  await context.setOffline(false);

  // The page binds `window.online` → `flushPendingSubmissions`,
  // which replays each queued entry through the same POST helper.
  // After it lands we expect:
  //  - the offline banner to disappear (online + queue empty, so
  //    `refreshQueueCount` ran after the flush),
  //  - exactly one POST recorded (no double-fire from the mount
  //    effect + online listener racing),
  //  - the replayed body to carry today's date and the patient's
  //    actual selection ("done" because the only exercise was
  //    ticked) — that's the proof the queued payload was the real
  //    one, not a stale snapshot.
  await expect(page.getByTestId("portal-hep-offline-banner")).toHaveCount(0);
  await expect.poll(() => postBodies.length, { timeout: 10_000 }).toBe(1);

  const replayed = postBodies[0]!;
  expect(replayed.logDate).toBe(todayIso());
  expect(replayed.overallCompliance).toBe("done");
});
