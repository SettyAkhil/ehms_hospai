import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  retries: 0,
  // The specs share one doctor account and one patient queue on a single stack: run them one at a time.
  workers: 1,
  use: {
    baseURL: process.env.E2E_BASE_URL || "http://127.0.0.1:8443",
    headless: true,
    channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
  },
})
