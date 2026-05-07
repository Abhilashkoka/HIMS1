/**
 * Patient appointments portal — end-to-end offline path (Task #1130).
 *
 * Sister spec to `portal-hep-offline.spec.ts`. Task #1079 + Task #1118
 * shipped the offline cache + queue for the HEP portal at
 * `/physio/portal/hep/:token`; Task #1130 extends the same protection
 * to the appointments page at `/physio/portal/appointments/:token`.
 * This spec drives the actual page through the same outage shape a
 * patient hits on the bus or in the gym, exercising the React wiring
 * (mount fetch → cache write, offline event → banner, confirm tap →
 * queue, online event → flush + replay) rather than the helpers in
 * isolation.
 *
 * Network model. `context.setOffline(true)` flips `navigator.onLine`
 * and dispatches the `offline`/`online` events but it does NOT abort
 * requests that `page.route()` is intercepting — fulfill/abort run
 * before the outage check. To get the real shape of an outage we
 * therefore gate the GET and the confirm/reschedule POST handlers on
 * the same `networkUp` flag and call `route.abort("failed")` while
 * offline. A `route.abort` surfaces to the page as a `TypeError` from
 * `fetch`, which is exactly what `isNetworkFailure()` keys off, so
 * the page takes the cache + queue branches it would in production.
 */
import { test, expect, type Route } from "@playwright/test";

const TOKEN = "e2e-portal-appts-offline-token-001";
const APPT_ID = 7700;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Minimal `PhysioPortalMyAppointmentsResponse`. We hand-roll this
 * (rather than importing a factory) so the spec stays readable as a
 * single self-contained file — the only fields the offline path
 * cares about are the upcoming row's `id`, `appointmentStatus`, and
 * the absence of `patientConfirmedAt` so the "I'll be there" button
 * actually renders.
 */
function appointmentsResponse(opts?: { confirmed?: boolean }) {
  const today = todayIso();
  return {
    patient: { firstName: "Asha" },
    upcoming: [
      {
        id: APPT_ID,
        appointmentDate: today,
        startTime: "10:00",
        endTime: "10:30",
        appointmentType: "follow_up",
        appointmentStatus: "scheduled",
        patientConfirmedAt: opts?.confirmed ? new Date().toISOString() : null,
        rescheduleRequestedAt: null,
        rescheduleRequestReason: null,
      },
    ],
    past: [],
  };
}

test("patient appointments portal still works with the network unplugged, then drains on reconnect", async ({
  page,
  context,
}) => {
  // Shared mutable state across the route handlers — flipping
  // `networkUp` lets the same handler model both an online server
  // and a hard outage. `confirmHits` proves the queued confirm is
  // actually replayed (and replayed only once) when we come back.
  let networkUp = true;
  const confirmHits: number[] = [];

  await page.route(
    `**/api/physio/public/my-appointments/${TOKEN}`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(appointmentsResponse()),
      });
    },
  );

  await page.route(
    `**/api/physio/public/my-appointments/${TOKEN}/${APPT_ID}/confirm`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      confirmHits.push(Date.now());
      const today = todayIso();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          appointment: {
            id: APPT_ID,
            appointmentDate: today,
            startTime: "10:00",
            endTime: "10:30",
            appointmentType: "follow_up",
            appointmentStatus: "scheduled",
            patientConfirmedAt: new Date().toISOString(),
            rescheduleRequestedAt: null,
            rescheduleRequestReason: null,
          },
        }),
      });
    },
  );

  // ── Phase 1: load online ─────────────────────────────────────────
  // The first navigation must succeed so the cache write happens —
  // the offline branch in the page is only reachable once
  // `cacheAppointments` has run for this token.
  await page.goto(`/physio/portal/appointments/${TOKEN}`);
  await expect(page.getByTestId("appts-title")).toContainText(
    "Your physio appointments",
  );
  await expect(page.getByTestId(`appt-${APPT_ID}`)).toBeVisible();
  // No outage yet → no banner, no queued count.
  await expect(page.getByTestId("appts-offline-banner")).toHaveCount(0);

  // ── Phase 2: pull the plug ───────────────────────────────────────
  networkUp = false;
  await context.setOffline(true);
  // setOffline flips navigator.onLine and dispatches `offline`; the
  // page's `isLikelyOffline()` reads navigator.onLine, so the banner
  // appears without us touching the page.
  await expect(page.getByTestId("appts-offline-banner")).toBeVisible();
  await expect(page.getByTestId("appts-offline-banner")).toContainText(
    /You're offline/,
  );

  // ── Phase 3: confirm while offline ───────────────────────────────
  // Tap "I'll be there" → opens the confirm card → "Yes, I'll be
  // there" submits. The POST aborts (network is down),
  // `isNetworkFailure` catches the TypeError, the page enqueues the
  // action, optimistically updates the row to "You confirmed", and
  // shows "Saved locally".
  await page.getByTestId(`button-confirm-${APPT_ID}`).click();
  await page.getByTestId("button-confirm-submit").click();

  await expect(page.getByTestId("appts-queued-notice")).toContainText(
    /Saved locally, will sync when online/,
  );
  await expect(page.getByTestId(`appt-${APPT_ID}-confirmed`)).toBeVisible();
  await expect(page.getByTestId("appts-queue-count")).toContainText(
    /1 update waiting to sync/,
  );
  // No POST should have actually reached the (mocked) server while
  // offline — otherwise we wouldn't be testing the queue at all.
  expect(confirmHits.length).toBe(0);

  // ── Phase 4: come back online and watch the queue drain ─────────
  networkUp = true;
  await context.setOffline(false);

  // The page binds to `window.online` and calls `flushPending`, which
  // replays every queued entry through the same POST helper. We
  // assert on the visible "synced" notice (the user-facing signal
  // that proves the React effect ran) AND on the recorded POST
  // (proves the replay actually hit the server).
  await expect(page.getByTestId("appts-queued-notice")).toContainText(
    /synced/,
  );
  await expect.poll(() => confirmHits.length, { timeout: 10_000 }).toBe(1);

  // Outage banner is gone now (online + queue empty) — proves
  // `refreshQueueCount` ran after the flush.
  await expect(page.getByTestId("appts-offline-banner")).toHaveCount(0);
  // The confirmed badge sticks (now backed by the server response,
  // not just the optimistic update).
  await expect(page.getByTestId(`appt-${APPT_ID}-confirmed`)).toBeVisible();
});

/**
 * Sister case to the confirm spec above — the reschedule branch has
 * its own moving parts (a typed reason that has to round-trip
 * through the queue and land on the POST body when we reconnect).
 * A regression where the queued entry forgot to persist `reason`,
 * or where the replay sent `{}` instead of `{ reason }`, would not
 * be caught by the confirm spec, so we drive the full flow end to
 * end here too.
 */
test("patient appointments portal queues an offline reschedule with the typed reason and replays it on reconnect", async ({
  page,
  context,
}) => {
  const RESCHEDULE_REASON =
    "Travelling that morning, can't make it — please call after 4pm";

  let networkUp = true;
  // Capture every body the page POSTs to the reschedule endpoint so
  // we can assert the replayed request carries the typed reason
  // verbatim (not `{}`, not a stale empty string).
  const rescheduleBodies: unknown[] = [];

  await page.route(
    `**/api/physio/public/my-appointments/${TOKEN}`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(appointmentsResponse()),
      });
    },
  );

  await page.route(
    `**/api/physio/public/my-appointments/${TOKEN}/${APPT_ID}/reschedule`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      const raw = route.request().postData();
      rescheduleBodies.push(raw ? JSON.parse(raw) : null);
      const today = todayIso();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          appointment: {
            id: APPT_ID,
            appointmentDate: today,
            startTime: "10:00",
            endTime: "10:30",
            appointmentType: "follow_up",
            appointmentStatus: "scheduled",
            patientConfirmedAt: null,
            rescheduleRequestedAt: new Date().toISOString(),
            rescheduleRequestReason: RESCHEDULE_REASON,
          },
        }),
      });
    },
  );

  // ── Phase 1: load online so the cache is primed ──────────────────
  await page.goto(`/physio/portal/appointments/${TOKEN}`);
  await expect(page.getByTestId(`appt-${APPT_ID}`)).toBeVisible();
  await expect(page.getByTestId("appts-offline-banner")).toHaveCount(0);

  // ── Phase 2: pull the plug ───────────────────────────────────────
  networkUp = false;
  await context.setOffline(true);
  await expect(page.getByTestId("appts-offline-banner")).toBeVisible();

  // ── Phase 3: ask to reschedule, type a reason, submit offline ────
  await page.getByTestId(`button-reschedule-${APPT_ID}`).click();
  await page
    .getByTestId("appts-reschedule-reason")
    .fill(RESCHEDULE_REASON);
  await page.getByTestId("button-reschedule-submit").click();

  // The optimistic "Reschedule requested — clinic will call you"
  // badge must appear immediately so the patient sees their tap
  // landed even though the network is dead.
  await expect(
    page.getByTestId(`appt-${APPT_ID}-reschedule-pending`),
  ).toBeVisible();
  await expect(
    page.getByTestId(`appt-${APPT_ID}-reschedule-pending`),
  ).toContainText(/Reschedule requested — clinic will call you/);
  await expect(page.getByTestId("appts-queued-notice")).toContainText(
    /Saved locally, will sync when online/,
  );
  await expect(page.getByTestId("appts-queue-count")).toContainText(
    /1 update waiting to sync/,
  );
  // Nothing should have actually reached the server while offline.
  expect(rescheduleBodies.length).toBe(0);

  // ── Phase 4: reconnect and watch the queue replay ────────────────
  networkUp = true;
  await context.setOffline(false);

  await expect(page.getByTestId("appts-queued-notice")).toContainText(
    /synced/,
  );
  await expect
    .poll(() => rescheduleBodies.length, { timeout: 10_000 })
    .toBe(1);

  // The whole point of this spec: the typed reason has to survive
  // the queue round-trip and land on the replayed POST body exactly
  // as the patient typed it — not `{}`, not a truncated string.
  expect(rescheduleBodies[0]).toEqual({ reason: RESCHEDULE_REASON });

  // Optimistic badge is still there after the real server response
  // takes over (now backed by `rescheduleRequestedAt` from the
  // mocked reply, not just the local optimistic patch).
  await expect(
    page.getByTestId(`appt-${APPT_ID}-reschedule-pending`),
  ).toBeVisible();
  await expect(page.getByTestId("appts-offline-banner")).toHaveCount(0);
});
