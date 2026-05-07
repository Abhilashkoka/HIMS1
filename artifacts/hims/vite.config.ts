import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { VitePWA } from "vite-plugin-pwa";

// PORT is only required for the dev/preview server, NOT for `vite build`.
// Throwing here at module top-level breaks production builds (publishing
// runs `vite build` without PORT set), which leaves no dist/ to promote.
const rawPort = process.env.PORT;
const port = rawPort ? Number(rawPort) : undefined;
if (rawPort && (Number.isNaN(port!) || port! <= 0)) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// BASE_PATH defaults to "/" so production builds (which set it via
// artifact.toml's services.env) and dev (which sets it via the workflow)
// both work, but the build step itself never has to fail just because
// the env wasn't injected by a wrapper.
const basePath = process.env.BASE_PATH || "/";

export default defineConfig({
  base: basePath,
  // simple-peer (used by the video-call module) pulls in `randombytes`,
  // which references the Node `global` identifier at module top level.
  // In dev Vite pre-bundles it as-is and the browser throws
  // "global is not defined" before React can mount, leaving every page
  // (including /login) blank. The standard browser polyfill is to alias
  // `global` to `globalThis`. Production `vite build` rewrites this
  // automatically so this `define` is only needed for the dev/preview
  // server.
  define: {
    global: "globalThis",
  },
  plugins: [
    react(),
    tailwindcss(),
    runtimeErrorOverlay(),
    // Precaches the app shell so the patient portal loads offline.
    // `injectManifest` keeps the custom SW in `src/sw.ts`; the plugin
    // emits `dist/public/sw.js`, which `main.tsx` registers manually.
    //
    // Task #1142 — every page is now lazy-loaded (see App.tsx) and the
    // patient portal pages live in their own `portal-physio-*.js`
    // chunk (see `manualChunks` below). We only precache the assets a
    // patient actually needs offline: the HTML shell, CSS, the entry
    // chunk, the React/Query vendor chunks the entry pulls in
    // synchronously, and the portal chunks themselves. Admin/CRM
    // chunks load on demand and rely on the normal HTTP cache, so
    // re-installs no longer have to download ~9 MB of unrelated
    // code. The 2 MiB default `maximumFileSizeToCacheInBytes` is
    // restored — no single precached file should exceed it now.
    //
    // Task #1200 — the gzipped size of the patient-portal initial
    // load closure (entry CSS + entry JS + react-vendor +
    // query-vendor + portal-* chunks — a subset of the precache list
    // below) is enforced by `scripts/check-portal-budget.mjs`, which
    // runs at the end of `pnpm --filter @workspace/hims run build`.
    // The current budget is 700 KB gzipped; bump it in *both* places
    // if a portal change intentionally pushes it over.
    //
    // Task #1205 — the *full* precache list below (a strict superset
    // of the portal closure: it also pins radix-vendor / icons-vendor
    // / style-utils-vendor / router-vendor so the patient portal
    // works fully offline) is enforced by
    // `scripts/check-sw-precache-budget.mjs`, which also runs at the
    // end of `pnpm --filter @workspace/hims run build`. The current
    // budget is 1.5 MB raw / 500 KB gzipped — picked to keep us well
    // under iOS Safari's per-install cache headroom so a single
    // chunky vendor upgrade can't push the precache over and start
    // failing offline installs silently. The same script also prints
    // a non-fatal WARN line (Task #1212) when either total crosses
    // 80% of its hard budget (~1228.8 KB raw / 400 KB gzipped) so
    // admins see the precache creeping up before a chunky upgrade
    // actually breaks the build — keep SOFT_WARN_RATIO in lockstep
    // with the hard budget. If you add a glob below or intentionally
    // bump the precache size, update RAW_BUDGET_BYTES /
    // GZIP_BUDGET_BYTES (and SOFT_WARN_RATIO if you want a different
    // soft threshold) in that script AND the SW_PRECACHE_GLOBS
    // mirror so the two stay in lockstep.
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      injectRegister: false,
      manifest: false,
      injectManifest: {
        globPatterns: [
          "index.html",
          "manifest.json",
          "favicon.svg",
          "assets/index-*.css",
          "assets/index-*.js",
          "assets/react-vendor-*.js",
          "assets/query-vendor-*.js",
          "assets/router-vendor-*.js",
          // Portal pages render Button/Label/Slider/Textarea/Badge
          // (which wrap radix primitives) and lucide icons; both
          // vendor chunks must be precached so the patient portal
          // boots offline as well as online.
          "assets/radix-vendor-*.js",
          "assets/icons-vendor-*.js",
          "assets/style-utils-vendor-*.js",
          // i18n is statically imported by `src/main.tsx` (`import "./i18n";`),
          // so the entry chunk references `i18n-vendor` synchronously. If
          // this glob is dropped, an offline reload still serves
          // `/index.html` from the precache but the browser fails to
          // fetch `assets/i18n-vendor-*.js`, the entry never finishes
          // evaluating, React never mounts and the patient sees a blank
          // page — exactly the regression the
          // `portal-hep-offline-fresh-device*` Playwright specs guard
          // against (Task #1225).
          "assets/i18n-vendor-*.js",
          "assets/portal-*.js",
        ],
      },
      devOptions: { enabled: false },
    }),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, ".."),
            }),
          ),
          await import("@replit/vite-plugin-dev-banner").then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@assets": path.resolve(import.meta.dirname, "..", "..", "attached_assets"),
    },
    dedupe: ["react", "react-dom"],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    // Task #1142 — with everything lazy + vendor splitting below, no
    // chunk should approach 1 MiB. If one ever does, the warning
    // surfaces it again so we can decide whether to split further.
    //
    // Task #1206 — the warning is also enforced as a hard build
    // failure by `scripts/check-chunk-budget.mjs`, which runs at the
    // end of `pnpm --filter @workspace/hims run build` and fails the
    // build when any single chunk exceeds the per-chunk budget
    // (currently 1 MB raw / 350 KB gzipped). Bump that script's
    // RAW_BUDGET_BYTES / GZIP_BUDGET_BYTES (or add an ALLOWLIST
    // entry) if a legitimate change pushes a chunk over.
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        // Task #1142 — explicit manual chunks so:
        //  1. Patient portal pages share one predictably-named
        //     `portal-physio-*.js` chunk that the SW precaches.
        //  2. Heavy third-party libs (charts, PDF/Excel exporters,
        //     WebRTC, etc.) only download for the page that needs
        //     them, instead of riding inside the giant entry chunk.
        manualChunks(id) {
          if (id.includes("node_modules")) {
            // Style utilities used by *every* UI component
            // (Button, Badge, Label, …). Pinning them into their
            // own chunk stops Rollup from co-locating them with
            // the first big consumer it sees (recharts) — without
            // this the patient portal's `cn()` import was dragging
            // in the entire `charts-vendor` chunk.
            if (
              id.includes("/clsx/") ||
              id.includes("/tailwind-merge/") ||
              id.includes("/class-variance-authority/")
            ) {
              return "style-utils-vendor";
            }
            // React core — needed by the entry shell, kept stable so
            // the SW can precache it under a known name.
            if (
              id.includes("/react-dom/") ||
              id.includes("/react/") ||
              id.includes("/scheduler/") ||
              id.includes("/react-is/")
            ) {
              return "react-vendor";
            }
            if (id.includes("@tanstack/react-query")) {
              return "query-vendor";
            }
            if (id.includes("/wouter/")) {
              return "router-vendor";
            }
            if (id.includes("@radix-ui")) {
              return "radix-vendor";
            }
            if (
              id.includes("/recharts/") ||
              id.includes("/d3-") ||
              id.includes("/victory-vendor/")
            ) {
              return "charts-vendor";
            }
            // Heavy export libs are split per-package so no single
            // chunk exceeds the 1 MB warning threshold. Each one is
            // only pulled by a handful of admin/report pages, and
            // splitting them lets the browser/HTTP cache keep them
            // independently versioned.
            //
            // NOTE: `jspdf` and `jspdf-autotable` are intentionally
            // NOT pinned to a manual chunk. All in-app usages are
            // dynamic `await import("jspdf")` calls, so Rollup will
            // auto-split them into their own async chunk. Pinning
            // them here previously caused Vite to hoist the
            // `__vitePreload` helper into `jspdf-vendor`, which in
            // turn forced the entry chunk to statically import
            // `jspdf-vendor`. That broke the patient PWA when offline
            // (the SW does not precache `jspdf-vendor`, so the static
            // import failed and React never mounted). See Task #1225.
            if (id.includes("/html2canvas")) {
              return "html2canvas-vendor";
            }
            if (id.includes("/exceljs")) {
              return "exceljs-vendor";
            }
            if (id.includes("/file-saver")) {
              return "file-saver-vendor";
            }
            if (
              id.includes("/simple-peer") ||
              id.includes("/socket.io-client") ||
              id.includes("/engine.io-client")
            ) {
              return "realtime-vendor";
            }
            if (id.includes("/framer-motion")) {
              return "motion-vendor";
            }
            if (
              id.includes("/i18next") ||
              id.includes("/react-i18next")
            ) {
              return "i18n-vendor";
            }
            if (id.includes("/lucide-react")) {
              return "icons-vendor";
            }
            if (
              id.includes("/@dnd-kit/") ||
              id.includes("/react-grid-layout/")
            ) {
              return "dnd-vendor";
            }
            if (
              id.includes("/html5-qrcode") ||
              id.includes("/@zxing/") ||
              id.includes("/jsbarcode") ||
              id.includes("/qrcode.react")
            ) {
              return "qr-vendor";
            }
            return undefined;
          }

          // Patient (token-gated) portal pages + their helpers ride
          // in one predictably-named chunk so the SW can precache
          // them and patients on flaky 4G see the page render after
          // a single small download.
          if (
            id.includes("/pages/physio/PatientHepPortal") ||
            id.includes("/pages/physio/PatientAppointmentsView") ||
            id.includes("/pages/physio/PatientProgressView") ||
            id.includes("/pages/physio/components/HepComplianceBar") ||
            id.includes("/lib/physio-portal-api") ||
            id.includes("/lib/physio-portal-offline")
          ) {
            return "portal-physio";
          }

          return undefined;
        },
      },
    },
  },
  server: {
    ...(port ? { port } : {}),
    host: "0.0.0.0",
    allowedHosts: true,
    proxy: {
      "/api": {
        target: "http://localhost:8080",
        changeOrigin: true,
      },
    },
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
  preview: {
    ...(port ? { port } : {}),
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
