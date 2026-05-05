/**
 * Patient HEP portal — service-worker precache end-to-end (Task #1143).
 *
 * Task #1117 wired up the `vite-plugin-pwa` (`injectManifest`) flow
 * that emits `dist/public/sw.js` from `src/sw.ts` and precaches the
 * SPA shell so the patient HEP portal can boot with no network at
 * all. The unit suite around `InstallPrompt` covers the install
 * button, but it never proves the *actual* outcome we shipped that
 * task for: a patient on the bus, on a fresh device, hard-reloading
 * after their data drops, must still see the page render. A
 * regression in `vite.config.ts` (e.g. `injectManifest` glob trimmed,
 * `devOptions.enabled` flipped on so dev/prod diverge) or in
 * `src/sw.ts` (e.g. NavigationRoute denylist widened, precache call
 * removed) would silently break that promise — the helper-level
 * tests would still pass and the dev preview would look fine.
 *
 * What this spec proves end-to-end:
 *  1. The built app actually registers `/sw.js` and the SW reaches
 *     `activated` (i.e. install ran, precache populated).
 *  2. With the network physically off, a hard reload still renders
 *     the SPA shell — only possible if the precache served the
 *     navigation request and the JS/CSS bundles, since `page.route`
 *     handlers do NOT run for SW-served subresources.
 *  3. Once the React app mounts, the cached HEP envelope from
 *     localStorage (Task #1079) drives the page so the patient sees
 *     `portal-hep-title`, not the rose-50 "link doesn't work" error.
 *
 * Why a separate spec from the existing offline coverage:
 *  - `portal-hep-offline.spec.ts` covers the React-level offline
 *    path (banner, queue, drain) but never reloads the page, so it
 *    never exercises the SW at all — the JS bundle stays in memory
 *    across `setOffline` toggles.
 *  - That spec also runs against the dev server (port 21597), where
 *    `vite-plugin-pwa` is intentionally disabled
 *    (`devOptions: { enabled: false }`). There is no SW in dev. To
 *    test the precache we have to run against the *built* output
 *    served by `vite preview`.
 *
 * Server choice. The Playwright config starts a second `webServer`
 * for this spec at `HIMS_BUILT_BASE_URL` (default
 * `http://localhost:21598`) that runs `vite build && vite preview`.
 * The other specs keep using the dev server on 21597 via the
 * default `baseURL`. This spec overrides `baseURL` via `test.use`
 * so it points at the preview output.
 *
 * Network model. `context.setOffline(true)` flips
 * `navigator.onLine` and dispatches the `offline` event. Critically,
 * it does NOT abort SW-handled subresource fetches — Workbox's
 * precache cache hits resolve from CacheStorage without ever
 * touching the network, which is exactly what we want to verify.
 * The HEP API request is the one branch that DOES still hit
 * `page.route`, so we gate it on a `networkUp` flag and
 * `route.abort("failed")` while offline. That surfaces to
 * `physioPortalGet` as a `TypeError`, which `isNetworkFailure()`
 * keys off, so the page takes the `loadCachedHep` branch it would
 * in production.
 */
import { test, expect, type Route } from "@playwright/test";

// The rest of the suite runs against the dev server on 21597, but
// `vite-plugin-pwa` is disabled in dev (see vite.config.ts), so the
// SW only exists in the built output served by `vite preview`. The
// playwright config starts that preview on 21598; override `baseURL`
// here so just this spec navigates to it.
test.use({
  baseURL: process.env.HIMS_BUILT_BASE_URL ?? "http://localhost:21598",
});

const TOKEN = "e2e-portal-fresh-device-token-001";
const HEP_ID = 9301;
const EXERCISE_ID = 701;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Minimal HEP envelope. Same hand-rolled shape as the sibling specs
 * — only the fields the portal renders or the cache keys off
 * (`hep.id`, `hep.hepVersion`, `exercises[].id`) need to be real.
 */
function hepResponse() {
  const today = todayIso();
  return {
    hep: {
      id: HEP_ID,
      hepName: "Lower-back recovery — offline reload",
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

test("patient HEP portal still renders after a hard reload with no network, served from the precached service worker", async ({
  page,
  context,
}) => {
  // Shared mutable network flag — the HEP API handler reads it on
  // every request so the same handler models both the online server
  // (initial load seeds the localStorage HEP cache) and the outage
  // (post-reload, the React app sees a fetch failure and falls
  // back to the cache).
  let networkUp = true;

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

  // ── Phase 1: initial online load ─────────────────────────────────
  // The first navigation does two things in one shot: it lets the
  // browser register `/sw.js` (which `main.tsx` does on `window.load`)
  // AND it succeeds in fetching the HEP, which triggers
  // `cacheHepResponse` to write the envelope into localStorage.
  // Without both halves, Phase 4 has nothing to fall back to.
  await page.goto(`/physio/portal/hep/${TOKEN}`);
  await expect(page.getByTestId("portal-hep-title")).toContainText(
    "Lower-back recovery",
  );

  // ── Phase 2: wait for the SW to install + activate ───────────────
  // `navigator.serviceWorker.ready` resolves once there's an active
  // controller — by spec, that means the install handler (which
  // runs Workbox's `precacheAndRoute`) has completed. So when this
  // promise resolves we know the precache is fully populated, which
  // is the precondition for the offline reload to work. We assert
  // on `reg.active` defensively so a registration failure surfaces
  // here as a clear error rather than as a confusing timeout in
  // Phase 4.
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!reg.active) {
      throw new Error("expected an active service worker after ready");
    }
  });

  // ── Phase 3: pull the network plug ───────────────────────────────
  networkUp = false;
  await context.setOffline(true);

  // ── Phase 4: hard reload with no network ─────────────────────────
  // This is the moment of truth. With the network down and no SW,
  // `page.reload()` would yield a chrome-error://chromewebdata page
  // and every locator below would time out. The reload only renders
  // anything if the SW intercepts the navigation request and serves
  // `/index.html` from the precache, *and* serves every JS/CSS
  // bundle the shell pulls in. `waitUntil: "load"` makes sure we're
  // asserting on a fully-mounted page, not a transient blank one.
  await page.reload({ waitUntil: "load" });

  // The shell rendered (proves the SW precache served the SPA) and
  // the cached HEP envelope drove the title (proves the
  // localStorage fallback in `loadCachedHep` is wired to the
  // post-reload mount). A regression in either layer would land
  // here as a timeout on this assertion.
  await expect(page.getByTestId("portal-hep-title")).toContainText(
    "Lower-back recovery",
    { timeout: 30_000 },
  );

  // Sanity check: `navigator.onLine` is false, so the portal's
  // `isLikelyOffline()` path must fire and the offline banner must
  // be visible. If this fails while the title above passes, the
  // page is rendering from a stale in-memory state rather than from
  // the real cache + offline branches — i.e. the test would be
  // vacuously passing.
  await expect(page.getByTestId("portal-hep-offline-banner")).toBeVisible();
});
