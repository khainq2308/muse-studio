import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  WEB_ORIGIN,
  WEB_PORT,
  generationTimeoutSeconds,
  isLiveMode,
  readHandoff,
  reportDir,
} from "./support/config";

/**
 * Real-backend browser end-to-end test (NO API mocking). Separate from the mocked
 * `playwright.config.ts`: that one only runs `e2e/`, this one only runs `e2e-real/`.
 *
 * It needs the real stack (API + ARQ worker + Redis + FFmpeg + a muse2api gateway) that
 * `scripts/ui_e2e_real.sh` starts; running `playwright test` directly fails fast without it.
 */
const live = isLiveMode();
const handoff = readHandoff();
const studioWebDir = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: true,
  // One serial test: sign in, create everything, generate (live: minutes), edit, export.
  timeout: (live ? generationTimeoutSeconds() + 900 : 420) * 1000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  outputDir: path.join(reportDir(), "playwright-output"),
  use: {
    baseURL: WEB_ORIGIN,
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    // Live mode types a real gateway key into a form: nothing that could capture it is kept.
    trace: live ? "off" : "retain-on-failure",
    video: live ? "off" : "retain-on-failure",
    screenshot: live ? "off" : "only-on-failure",
    acceptDownloads: true,
  },
  webServer: {
    // `env -u` keeps the live gateway credentials out of the build/preview processes.
    command:
      "env -u MUSE2API_LIVE_KEY -u MUSE2API_LIVE_URL -u MUSE2API_LIVE_CONFIRM_SPEND " +
      `sh -c 'npm run build && npx vite preview --host 127.0.0.1 --port ${WEB_PORT} --strictPort'`,
    cwd: studioWebDir,
    url: WEB_ORIGIN,
    env: {
      // Same-origin /api/... requests; `vite preview` proxies them to the real API.
      VITE_ORCHESTRATOR_URL: ".",
      ORCHESTRATOR_PROXY_TARGET: handoff.api_url,
    },
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
