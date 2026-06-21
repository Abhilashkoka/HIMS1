// Single source of truth for the patient-PWA service worker's
// precache glob list.
//
// This list decides what `vite-plugin-pwa` stamps into
// `self.__WB_MANIFEST` (and therefore what the service worker
// downloads on install). It is consumed in three places, which all
// import from here instead of re-declaring the list:
//   - `artifacts/hims/vite.config.ts`
//     (`VitePWA({ injectManifest: { globPatterns } })`)
//   - `artifacts/hims/scripts/check-sw-precache-budget.mjs`
//     (totals the precached bytes against the install cap)
//   - `artifacts/hims/scripts/check-sw-precache-graph.mjs`
//     (verifies the entry's static import graph is fully precached)
//
// Change the list here once and all three pick it up — there is no
// longer a "keep these lists in lockstep" obligation.
export const SW_PRECACHE_GLOBS = [
  "index.html",
  "manifest.json",
  "favicon.svg",
  "assets/index-*.css",
  "assets/index-*.js",
  "assets/react-vendor-*.js",
  "assets/query-vendor-*.js",
  "assets/router-vendor-*.js",
  // Portal pages render Button/Label/Slider/Textarea/Badge (which
  // wrap radix primitives) and lucide icons; both vendor chunks must
  // be precached so the patient portal boots offline as well as
  // online.
  "assets/radix-vendor-*.js",
  "assets/icons-vendor-*.js",
  "assets/style-utils-vendor-*.js",
  // i18n is statically imported by `src/main.tsx` (`import "./i18n";`),
  // so the entry chunk references `i18n-vendor` synchronously. If this
  // glob is dropped, an offline reload still serves `/index.html` from
  // the precache but the browser fails to fetch
  // `assets/i18n-vendor-*.js`, the entry never finishes evaluating,
  // React never mounts and the patient sees a blank page — exactly the
  // regression the `portal-hep-offline-fresh-device*` Playwright specs
  // guard against (Task #1225).
  "assets/i18n-vendor-*.js",
  "assets/portal-*.js",
];
