import { defineConfig } from "@playwright/test";

const existingServer = process.env.PLAYWRIGHT_BASE_URL;
const baseURL = existingServer ?? "http://127.0.0.1:3106";
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  use: { baseURL, trace: "retain-on-failure" },
  webServer: existingServer ? undefined : {
    command: "node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 3106",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 90_000,
  },
});
