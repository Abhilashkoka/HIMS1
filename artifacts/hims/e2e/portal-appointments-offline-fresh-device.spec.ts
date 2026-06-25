/**
 * Patient appointments portal — offline reschedule survives a hard
 * reload before reconnecting (Task #1258).
 *
 * `portal-appointments-offline.spec.ts` (Task #1130 + the Task #1184
 * reschedule case) covers the in-tab queue + replay path: a patient
 * reschedules offline, the typed reason is queued, and it replays on
 * reconnect — all without ever leaving the page. That spec never
 * reloads, so the queue (and the optimistic badge) live in JS memory
 * the whole time. It cannot prove the harder durability contract a
 * real patient hits: they type a reschedule reason on the bus, the
 * tab gets evicted (or they pull-to-refresh), and they reopen the
 * page *still offline* before any signal returns.
 *
 * Two things have to survive that fresh React mount:
 *  1. The typed `reason` must round-trip through the offline store
 *     (localStorage under `hims-portal-appts-queue:<token>`), not
 *     just component state, so the replayed POST on reconnect still
 *     carries the exact string the patient typed. A regression where
 *     the reason was held only in `useState` (or serialized to a key
 *     the next mount doesn't read) would leave the patient with a
 *     "synced" badge but the coordinator with no reason — and neither
 *     the confirm spec nor the in-tab reschedule spec would catch it.
 *  2. The optimistic "Reschedule requested — clinic will call you"
 *     badge must be rehydrated from the queue on the second mount,
 *     *before* the network comes back. The cached GET predates the
 *     offline tap, so the page has to overlay the queued action onto
 *     the cached row (`overlayQueuedActions` in
 *     `PatientAppointmentsView.tsx`) — otherwise the row would render
 *     un-actioned and the patient would think their request was lost.
 *
 * Server choice. A hard reload with no network only renders the SPA
 * shell if the `vite-plugin-pwa` service worker precache serves
 * `/index.html` and its bundles. The SW is intentionally disabled in
 * dev (`devOptions.enabled = false` in vite.config.ts), so — exactly
 * like `portal-hep-offline-fresh-device.spec.ts` — this spec runs
 * against the built `vite preview` output on 21598 and overrides
 * `baseURL` here.
 *
 * Network model. Same as the sibling specs: `context.setOffline(true)`
 * flips `navigator.onLine` and dispatches the `offline`/`online`
 * events but does NOT abort `page.route`-intercepted fetches on its
 * own, so we gate the route handlers on a shared `networkUp` flag and
 * `route.abort("failed")` while offline. That surfaces to the page as
 * a `TypeError`, which `isNetworkFailure()` keys off, so the page
 * takes the cache + queue branches it would in production.
 */
import { test, expect, type Route } from "@playwright/test";

test.use({
  baseURL: process.env.HIMS_BUILT_BASE_URL ?? "http://localhost:21598",
});

const TOKEN = "e2e-portal-appts-fresh-device-token-001";
const APPT_ID = 7800;
const RESCHEDULE_REASON =
  "Travelling that morning, can't make it — please call after 4pm";

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Minimal `PhysioPortalMyAppointmentsResponse`. The GET reflects the
 * `rescheduled` server flag so that the post-reconnect refetch (the
 * page refetches once it sees it's displaying cached data) stays
 * consistent with the replayed reschedule instead of racing it back
 * to an un-actioned row.
 */
function appointmentsResponse(opts: { rescheduled: boolean }) {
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
        patientConfirmedAt: null,
        rescheduleRequestedAt: opts.rescheduled ? new Date().toISOString() : null,
        rescheduleRequestReason: opts.rescheduled ? RESCHEDULE_REASON : null,
      },
    ],
    past: [],
  };
}

test("a queued offline reschedule reason survives a hard reload and replays with the typed reason on reconnect", async ({
  page,
  context,
}) => {
  // Shared mutable state across the route handlers. `networkUp` lets
  // the same handlers model both an online server (initial load +
  // post-reconnect drain) and a hard outage (everything between).
  // `rescheduled` is the server's view of the appointment so the
  // post-reconnect GET refetch returns the same reschedule state the
  // replayed POST just wrote. `rescheduleBodies` proves the typed
  // reason actually reaches the server, verbatim and exactly once.
  let networkUp = true;
  let rescheduled = false;
  const rescheduleBodies: unknown[] = [];

  await page.route(
    `**/api/physio/public/my-appointments/${TOKEN}`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(appointmentsResponse({ rescheduled })),
      });
    },
  );

  await page.route(
    `**/api/physio/public/my-appointments/${TOKEN}/${APPT_ID}/reschedule`,
    async (route: Route) => {
      if (!networkUp) return route.abort("failed");
      const raw = route.request().postData();
      rescheduleBodies.push(raw ? JSON.parse(raw) : null);
      rescheduled = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          appointment: appointmentsResponse({ rescheduled: true }).upcoming[0],
        }),
      });
    },
  );

  // ── Phase 1: initial online load ─────────────────────────────────
  // This single navigation both registers `/sw.js` (which `main.tsx`
  // does on `window.load`) and succeeds in fetching the appointments,
  // which writes the envelope into localStorage via
  // `cacheAppointments`. We need both halves: the SW for the offline
  // reload, and the cache so the post-reload mount has a list to
  // render.
  await page.goto(`/physio/portal/appointments/${TOKEN}`);
  await expect(page.getByTestId("appts-title")).toContainText(
    "Your physio appointments",
  );
  await expect(page.getByTestId(`appt-${APPT_ID}`)).toBeVisible();
  await expect(page.getByTestId("appts-offline-banner")).toHaveCount(0);

  // ── Phase 2: wait for the SW to install + activate ───────────────
  // `navigator.serviceWorker.ready` resolves once there's an active
  // controller, which by spec means the install handler (running
  // Workbox's `precacheAndRoute`) finished. Without this gate the
  // hard reload below would race the precache and intermittently hit
  // chrome-error://chromewebdata.
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!reg.active) {
      throw new Error("expected an active service worker after ready");
    }
  });

  // ── Phase 3: pull the network plug ───────────────────────────────
  // We don't assert on the offline banner here. Before any queued
  // state exists the banner is gated only on `isLikelyOffline()`, and
  // the `offline` listener just calls `refreshQueueCount`, which
  // writes the same `0` it already had — so React bails out and there
  // is no re-render to surface the banner. The reschedule submit
  // below forces the re-render we need, and from `queuedCount > 0` on
  // the banner stays visible (the queue-count badge below is the real
  // assertion). Same reasoning as `portal-hep-offline-fresh-device-queue`.
  networkUp = false;
  await context.setOffline(true);

  // ── Phase 4: ask to reschedule, type a reason, submit offline ────
  // The POST aborts (network down), `isNetworkFailure` catches the
  // TypeError, the page enqueues the action *with the reason* via
  // `enqueueAppointmentAction` (which writes to localStorage),
  // optimistically flips the row to the pending badge, and shows
  // "Saved locally". The queue badge then reflects the single
  // entry — proof the reason is on disk, not just in JS memory,
  // before we reload.
  await page.getByTestId(`button-reschedule-${APPT_ID}`).click();
  await page.getByTestId("appts-reschedule-reason").fill(RESCHEDULE_REASON);
  await page.getByTestId("button-reschedule-submit").click();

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

  // ── Phase 5: hard reload, still offline ──────────────────────────
  // The moment of truth. With the network down and no SW the reload
  // would yield chrome-error:// and every locator below would time
  // out. With the SW the shell renders again from the precache, the
  // appointments cache (Task #1130) drives the list, and the queued
  // reschedule is overlaid back onto the cached row so the pending
  // badge reappears — all before any network returns. A regression
  // in the queue serialization, in the `queuedCount` initial state,
  // or in the badge rehydration (`overlayQueuedActions`) would land
  // here as a missing badge or a "0 updates" count.
  await page.reload({ waitUntil: "load" });

  await expect(page.getByTestId("appts-title")).toContainText(
    "Your physio appointments",
    { timeout: 30_000 },
  );
  // The optimistic badge survived the fresh mount, rehydrated from
  // the offline store while we're still offline.
  await expect(
    page.getByTestId(`appt-${APPT_ID}-reschedule-pending`),
  ).toContainText(/Reschedule requested — clinic will call you/);
  // The queue survived the fresh mount too.
  await expect(page.getByTestId("appts-queue-count")).toContainText(
    /1 update waiting to sync/,
  );
  // Still nothing shipped — we're still offline, so the badge isn't
  // lying.
  expect(rescheduleBodies.length).toBe(0);

  // ── Phase 6: come back online and watch the queue drain ─────────
  networkUp = true;
  await context.setOffline(false);

  // The page binds `window.online` → `flushAppointmentQueue`, which
  // replays the queued reschedule through the same POST helper.
  await expect(page.getByTestId("appts-queued-notice")).toContainText(
    /synced/,
  );
  await expect
    .poll(() => rescheduleBodies.length, { timeout: 10_000 })
    .toBe(1);

  // The whole point of this spec: the typed reason survived being
  // queued to disk, surviving a fresh React mount, and lands on the
  // replayed POST body exactly as the patient typed it — not `{}`,
  // not an empty string.
  expect(rescheduleBodies[0]).toEqual({ reason: RESCHEDULE_REASON });

  // Badge is still there after the real server response takes over
  // (now backed by `rescheduleRequestedAt` from the mocked reply),
  // and the offline banner is gone (online + queue empty).
  await expect(
    page.getByTestId(`appt-${APPT_ID}-reschedule-pending`),
  ).toBeVisible();
  await expect(page.getByTestId("appts-offline-banner")).toHaveCount(0);
});
