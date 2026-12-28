import { defineConfig, devices } from "@playwright/test";

const port = 8799;
/** Uses the Edge that ships with Windows, so nothing has to be downloaded. CI installs Chromium. */
const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === "win32" && !process.env.CI ? "msedge" : undefined);
const live = process.env.BASE_URL;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  // Two stay under the live site's limit of 300 requests a minute.
  workers: live ? 2 : process.env.CI ? 2 : 4,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: live ?? `http://127.0.0.1:${port}`, channel, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1440, height: 900 } } },
    { name: "phone", use: { ...devices["Pixel 7"], channel }, testMatch: /(pages|landing)\.spec\.ts/ },
  ],
  // Runs the built site with a throwaway workflow database. Set BASE_URL to test a deployed copy instead.
  webServer: live ? undefined : {
    command: "npx tsx server/local.ts", url: `http://127.0.0.1:${port}/api/health`, timeout: 60_000, reuseExistingServer: false,
    env: { PORT: String(port), WORKFLOW_DB: ":memory:", RATE_LIMIT: "100000" },
  },
});
