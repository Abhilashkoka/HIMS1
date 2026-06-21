import { defineConfig, devices } from "@playwright/test";

const HIMS_BASE_URL =
  process.env.HIMS_BASE_URL ?? "http://localhost:21597";

// Built-app preview server, used only by
// `portal-hep-offline-fresh-device.spec.ts`. The service worker
// emitted by `vite-plugin-pwa` is intentionally disabled in dev
// (`devOptions.enabled = false` in vite.config.ts), so any spec that
// needs to exercise the precache must run against the production
// `vite preview` output rather than the dev server. We start it on a
// dedicated port (21598) so it can coexist with the dev server on
// 21597 that the rest of the suite uses.
const HIMS_BUILT_PORT = 21598;
const HIMS_BUILT_BASE_URL =
  process.env.HIMS_BUILT_BASE_URL ?? `http://localhost:${HIMS_BUILT_PORT}`;

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: 0,
  fullyParallel: false,
  // Always print the live `list` reporter to the console. In CI we also
  // emit the self-contained HTML report so reviewers can download the
  // `playwright-report/` artifact and open it directly in a browser
  // (no local Playwright install or `show-trace` needed). `open: "never"`
  // stops the HTML reporter from trying to spawn a blocking web server
  // when the run finishes on a failure, which would otherwise hang CI.
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }]]
    : [["list"]],
  use: {
    baseURL: HIMS_BASE_URL,
    trace: "retain-on-failure",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  // Build + serve the production output for the SW spec. `reuseExistingServer`
  // is on so a contributor running the suite locally can pre-build once and
  // skip the rebuild on subsequent runs by leaving `vite preview` open in
  // another terminal. CI sets `HIMS_SKIP_E2E_BUILD=1` after building HIMS
  // in a dedicated, cache-restored step (see `.github/workflows/hims-tests.yml`)
  // so playwright only has to start `vite preview`. Local runs without that
  // env var still build from scratch (~30–60s, well under the 180s timeout).
  webServer: {
    command:
      process.env.HIMS_SKIP_E2E_BUILD === "1"
        ? `PORT=${HIMS_BUILT_PORT} pnpm run serve`
        : `pnpm run build && PORT=${HIMS_BUILT_PORT} pnpm run serve`,
    url: `${HIMS_BUILT_BASE_URL}/`,
    reuseExistingServer: true,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
