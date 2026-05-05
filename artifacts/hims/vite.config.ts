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
    // The 16 MiB cap covers the current ~9 MB SPA bundle.
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      injectRegister: false,
      manifest: false,
      injectManifest: {
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        globPatterns: ["**/*.{js,css,html,svg,png,ico,webp,woff,woff2}"],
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
