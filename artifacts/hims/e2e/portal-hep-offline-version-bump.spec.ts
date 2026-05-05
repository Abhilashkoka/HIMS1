/**
 * Patient HEP portal — version-bump pruning end-to-end (Task #1131).
 *
 * `physio-portal-offline.ts` ships `pruneQueueForVersion`, which is
 * fired from `cacheHepResponse` whenever a fresh online HEP fetch
 * returns a different `hep.hepVersion` than the one we had cached.
 * The intent is to drop any submission the patient queued against the
 * old programme so we don't POST yesterday's exercise IDs (or, worse,
 * a "done" tick for an exercise that no longer exists) against the
 * therapist's freshly republished v2 — that would silently corrupt
 * the patient's compliance row.
 *
 * The helper itself has unit coverage in
 * `physio-portal-offline.test.ts`, and the happy-path drain has e2e
 * coverage in `portal-hep-offline.spec.ts`. What was missing was a
 * spec that proved the *React wiring* fires the prune correctly:
 * the cache-write path runs before any flush attempt, so a queued
 * v1 entry never gets replayed once the server starts returning v2.
 *
 * Network model. Same shape as the sibling spec: both the GET and
 * the POST handlers are gated on `networkUp` and call
 * `route.abort("failed")` while offline so the page sees a real
 * `TypeError` from `fetch` and takes the cache + queue branches it
 * would in production.
 *
 * Sequencing trick. The page registers a `window.online` listener
 * that calls `flushPendingSubmissions` directly — i.e. the queued
 * POST would be replayed *before* any new GET if we just toggled
 * `setOffline(false)` on the live page. The realistic scenario this
 * test is modelling is "patient closed the tab while offline and
 * came back later, by which time the therapist had republished",
 * so we navigate to `about:blank` first to tear down the offline
 * page (and its `online` listener), flip the server to v2, and
 * only then navigate back to the portal. The fresh mount runs
 * `cacheHepResponse(v2)` — which sees the cached v1, prunes the
 * queue — *before* `flushPendingSubmissions` ever fires, so the
 * v1 POST never reaches the server.
 */
import { test, expect, type Route } from "@playwright/test";

const TOKEN = "e2e-portal-version-bump-token-001";
const HEP_ID = 9101;
// v1 prescribes "Pelvic tilt"; v2 swaps in "Glute bridge". Keeping
// the exercise ids different is what makes the corruption case
// concrete: a v1 POST replayed against v2 would tick an exercise id
// that doesn't exist on the new programme.
const EXERCISE_ID_V1 = 601;
const EXERCISE_ID_V2 = 602;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function hepResponse(version: 1 | 2) {
  const today = todayIso();
  const v1 = version === 1;
  return {
    hep: {
      id: HEP_ID,
      hepName: v1
        ? "Lower-back recovery — v1"
        : "Lower-back recovery — v2 (re-published)",
      hepVersion: version,
      hepStatus: "active",
      issuedDate: today,
      validUntil: null,
      overallFrequency: "Daily",
      specialInstructions: null,
    },
    patient: { firstName: "Asha" },
    exercises: [
      {
        id: v1 ? EXERCISE_ID_V1 : EXERCISE_ID_V2,
        hepId: HEP_ID,
        exerciseLibraryId: null,
        exerciseName: v1 ? "Pelvic tilt" : "Glute bridge",
        description: null,
        sets: v1 ? 2 : 3,
        reps: v1 ? 10 : 8,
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

test("a queued v1 submission is dropped (not replayed) once the server starts returning v2", async ({
  page,
  context,
}) => {
  // Shared mutable state across the route handlers — the same
  // handler models the v1 server, the outage, and the v2 server by
  // flipping `networkUp` and `serveVersion`. `postBodies` lets us
  // assert (negatively) that the queued v1 POST is NEVER seen by
  // the server after the version bump.
  let networkUp = true;
  let serveVersion: 1 | 2 = 1;
  const postBodies: Array<{
    overallCompliance?: string;
    exercisesCompleted?: Record<string, unknown> | null;
    logDate?: string;
  }> = [];

  await page.route(
    `**/api/physio/public/hep/${TOKEN}`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(hepResponse(serveVersion)),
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
          id: 9200 + postBodies.length,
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

  // ── Phase 1: load v1 online ──────────────────────────────────────
  // First navigation seeds the cache with hepVersion=1. Without this,
  // the prune branch in `cacheHepResponse` has no "previous" to
  // compare against and won't fire on the v2 fetch.
  await page.goto(`/physio/portal/hep/${TOKEN}`);
  await expect(page.getByTestId("portal-hep-title")).toContainText("v1");

  // ── Phase 2: pull the plug, queue a v1 submission ────────────────
  // We don't assert on the offline banner here. The page only re-
  // evaluates `isLikelyOffline()` on a render, and the offline-event
  // handler bails on its own setState (same values), so the banner
  // doesn't appear until the next interaction triggers a render
  // anyway — which for our purposes is the toggle/submit below. The
  // *queue badge* further down is the meaningful signal that the
  // offline branch fired, so we wait on that instead.
  networkUp = false;
  await context.setOffline(true);

  await page.getByTestId(`portal-ex-${EXERCISE_ID_V1}-toggle-done`).click();
  await page.getByTestId("button-portal-hep-submit").click();
  await expect(page.getByTestId("portal-hep-queued-notice")).toContainText(
    /Saved locally/,
  );
  // The queue badge is the user-visible signal that the entry
  // actually landed in localStorage; if this fails the rest of the
  // test would be a vacuous "no POSTs happened" pass.
  await expect(page.getByTestId("portal-hep-queue-count")).toContainText(
    "1 update waiting to sync",
  );
  expect(postBodies.length).toBe(0);

  // ── Phase 3: tear the offline page down before reconnecting ──────
  // Navigating away unmounts the React app, removing its `online`
  // listener. Without this step, `setOffline(false)` would fire
  // the listener on the live page and `flushPendingSubmissions`
  // would replay the v1 POST *before* the v2 GET ever happens —
  // i.e. the prune we're trying to test would never get a chance
  // to run. The localStorage cache + queue survive the navigation
  // because the browser context is the same.
  await page.goto("about:blank");

  // Therapist publishes v2 in the meantime. From now on the server
  // returns the v2 HEP envelope.
  serveVersion = 2;
  networkUp = true;
  await context.setOffline(false);

  // ── Phase 4: fresh mount with v2 → prune fires before any flush ──
  // The mount effect calls `cacheHepResponse(v2)`, which sees the
  // cached v1, calls `pruneQueueForVersion(2)` and drops the v1
  // entry. Only then does it call `flushPendingSubmissions` — by
  // which time the queue is empty, so no POST goes out.
  await page.goto(`/physio/portal/hep/${TOKEN}`);
  await expect(page.getByTestId("portal-hep-title")).toContainText("v2");
  // v2's exercise card should be the one rendered now — proves the
  // page is on the new programme, not falling back to the v1 cache.
  await expect(
    page.getByTestId(`portal-ex-${EXERCISE_ID_V2}-toggle-done`),
  ).toBeVisible();

  // The whole point of the prune: the queued v1 POST must NOT be
  // replayed against the v2 programme. Give the page a generous
  // window in case the flush effect is delayed; if a stray POST
  // were going to happen, it would happen in this window.
  await expect
    .poll(() => postBodies.length, {
      message: "v1 submission must not be replayed after the version bump",
      timeout: 5_000,
    })
    .toBe(0);

  // Queue is empty → the offline/queue banner should not be
  // rendered at all (the page only shows it when offline OR when
  // there's something queued).
  await expect(page.getByTestId("portal-hep-offline-banner")).toHaveCount(0);
  await expect(page.getByTestId("portal-hep-queue-count")).toHaveCount(0);
});
