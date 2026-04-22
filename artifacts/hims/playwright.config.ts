import { defineConfig, devices } from "@playwright/test";

const HIMS_BASE_URL =
  process.env.HIMS_BASE_URL ?? "http://localhost:21597";

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: 0,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: HIMS_BASE_URL,
    trace: "retain-on-failure",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
