/**
 * Patient HEP portal — end-to-end offline path (Task #1118).
 *
 * Task #1079 shipped the offline cache + queue helpers and gave them
 * unit coverage in `physio-portal-offline.test.ts`. This spec is the
 * missing end-to-end safety net: it drives the actual
 * `/physio/portal/hep/:token` page through the same outage shape a
 * patient would hit on the bus or in the gym, exercising the React
 * wiring (mount fetch → cache write, offline event → banner, submit
 * → queue, online event → flush + replay) rather than the helpers in
 * isolation. A regression in any of those joins — the wrong dep array
 * on the online listener, a stale closure in `flushPendingSubmissions`,
 * an offline banner gated on the wrong piece of state — would slip
 * past the helper-level tests but would be caught here.
 *
 * Network model. `context.setOffline(true)` flips
 * `navigator.onLine` and dispatches the `offline`/`online` events
 * (which is what the portal binds to) but it does NOT abort requests
 * that `page.route()` is intercepting — fulfill/abort run before the
 * outage check. To get the real shape of an outage we therefore gate
 * BOTH the GET and the POST handlers on the same `networkUp` flag and
 * call `route.abort("failed")` while offline. A `route.abort` surfaces
 * to the page as a `TypeError` from `fetch`, which is exactly what
 * `isNetworkFailure()` keys off, so the page takes the cache + queue
 * branches it would in production.
 */
import { test, expect, type Route } from "@playwright/test";

const TOKEN = "e2e-portal-offline-token-001";
const HEP_ID = 9001;
const EXERCISE_ID = 501;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Minimal HEP response that satisfies `PhysioPortalHepResponse`. We
 * keep this hand-rolled (rather than importing a factory) so the test
 * stays readable as a single self-contained spec — the only fields
 * that matter for the offline path are the ones the page renders or
 * the ones the cache/queue keys off (`hep.id`, `hep.hepVersion`,
 * `exercises[].id`).
 */
function hepResponse() {
  const today = todayIso();
  return {
    hep: {
      id: HEP_ID,
      hepName: "Lower-back recovery programme",
      hepVersion: 3,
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

test("patient HEP portal still works with the network unplugged, then drains on reconnect", async ({
  page,
  context,
}) => {
  // Shared mutable state across the route handlers — flipping
  // `networkUp` lets the same handler model both an online server and
  // a hard outage. `postBodies` lets us assert the queued submission
  // is actually replayed (and replayed only once) when we come back.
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
          id: 9100 + postBodies.length,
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

  // ── Phase 1: load online ─────────────────────────────────────────
  // The first navigation must succeed so the cache write happens —
  // the offline branch in the page is only reachable once
  // `cacheHepResponse` has run for this token.
  await page.goto(`/physio/portal/hep/${TOKEN}`);
  await expect(page.getByTestId("portal-hep-title")).toContainText(
    "Lower-back recovery programme",
  );
  // No outage yet → no banner, no queued count.
  await expect(page.getByTestId("portal-hep-offline-banner")).toHaveCount(0);

  // ── Phase 2: pull the plug ───────────────────────────────────────
  networkUp = false;
  await context.setOffline(true);
  // setOffline flips navigator.onLine and dispatches the `offline`
  // event; the portal's `isLikelyOffline()` reads navigator.onLine,
  // so the banner appears without us touching the page.
  await expect(page.getByTestId("portal-hep-offline-banner")).toBeVisible();
  await expect(page.getByTestId("portal-hep-offline-banner")).toContainText(
    /You're offline/,
  );

  // ── Phase 3: submit while offline ────────────────────────────────
  // Tick today's only exercise and submit. The POST aborts (network
  // is down), `isNetworkFailure` catches the TypeError, the page
  // enqueues the body and shows "Saved locally".
  await page.getByTestId(`portal-ex-${EXERCISE_ID}-toggle-done`).click();
  await page.getByTestId("button-portal-hep-submit").click();

  await expect(page.getByTestId("portal-hep-queued-notice")).toContainText(
    /Saved locally, will sync when online/,
  );
  // No POST should have actually reached the (mocked) server while
  // offline — otherwise we wouldn't be testing the queue at all.
  expect(postBodies.length).toBe(0);

  // ── Phase 4: come back online and watch the queue drain ─────────
  networkUp = true;
  await context.setOffline(false);

  // The page binds to `window.online` and calls `flushPendingSubmissions`,
  // which replays every queued entry through the same POST helper.
  // We assert on the visible "synced" notice (the user-facing signal
  // that proves the React effect ran) AND on the recorded POST body
  // (proves the replay actually hit the server with the right shape).
  await expect(page.getByTestId("portal-hep-queued-notice")).toContainText(
    /synced/,
  );
  await expect.poll(() => postBodies.length, { timeout: 10_000 }).toBe(1);

  const replayed = postBodies[0]!;
  expect(replayed.logDate).toBe(todayIso());
  // Single exercise was ticked, so the overall compliance must be
  // "done" (not "partial") — that's the signal that the queued body
  // carried the patient's actual selections, not a stale snapshot.
  expect(replayed.overallCompliance).toBe("done");

  // Outage banner is gone now (online + queue empty) — proves
  // `refreshQueueCount` ran after the flush.
  await expect(page.getByTestId("portal-hep-offline-banner")).toHaveCount(0);
});
