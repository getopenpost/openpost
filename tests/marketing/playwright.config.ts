import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

const port = Number(process.env.OPENPOST_MARKETING_E2E_PORT ?? 4322);
const host = "127.0.0.1";
const baseURL = `http://${host}:${port}`;
const reuseExistingServer = process.env.OPENPOST_MARKETING_E2E_REUSE_SERVER === "1";
const usePrebuiltArtifact = process.env.OPENPOST_E2E_PREBUILT === "1";
const chromiumExecutablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const chromiumUse = chromiumExecutablePath
  ? { launchOptions: { executablePath: chromiumExecutablePath } }
  : {};
const pagesPreview = `cd apps/marketing && bunx wrangler pages dev dist --ip ${host} --port ${port} --compatibility-date 2026-08-06`;
const webServerCommand = usePrebuiltArtifact
  ? pagesPreview
  : `bun run build -- marketing && ${pagesPreview}`;

export default defineConfig({
  testDir: ".",
  outputDir: `${repositoryRoot}/test-results`,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // Keep retries disabled by default so flakes surface immediately instead of
  // being masked on CI.
  retries: Number(process.env.OPENPOST_MARKETING_E2E_RETRIES ?? 0),
  failOnFlakyTests: !!process.env.CI,
  workers: process.env.CI ? 4 : undefined,
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never", outputFolder: `${repositoryRoot}/playwright-report` }]]
    : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  webServer: {
    cwd: repositoryRoot,
    command: webServerCommand,
    env: {
      VITE_POSTHOG_PROJECT_TOKEN: "phc_browser_fixture",
      VITE_POSTHOG_API_HOST: baseURL,
      VITE_POSTHOG_UI_HOST: baseURL,
      VITE_OPENPOST_ENVIRONMENT: "ci",
      POSTHOG_SOURCEMAPS_ENABLED: "0",
    },
    url: baseURL,
    reuseExistingServer,
    timeout: 120_000,
  },
  projects: [
    {
      name: "chrome",
      use: { ...devices["Desktop Chrome"], ...chromiumUse },
    },
    {
      // Only behaviour that differs on a phone runs twice.
      name: "mobile-chrome",
      grep: /@mobile/,
      use: { ...devices["Pixel 5"], ...chromiumUse },
    },
  ],
});
