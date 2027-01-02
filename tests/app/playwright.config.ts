import { defineConfig, devices } from "@playwright/test";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { adminDatabaseURL, e2eDatabaseName, e2eDatabaseURL } from "./database";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

const port = Number(process.env.OPENPOST_APP_E2E_PORT ?? 18180);
const host = "127.0.0.1";
const baseURL = `http://${host}:${port}`;
const firstUsePort = port + 10;
const firstUseURL = `http://${host}:${firstUsePort}`;
const boundaryPort = port + 12;
const smtpPort = port + 13;
const mastodonPort = port + 14;
const boundaryURL = `http://${host}:${boundaryPort}`;
const mastodonCertPath = `/tmp/openpost-app-e2e-${port}-mastodon.crt`;
const mastodonKeyPath = `/tmp/openpost-app-e2e-${port}-mastodon.key`;
// Only the server under test trusts the stand-in Mastodon, never the tools that build it.
const trustMastodon = `env SSL_CERT_FILE=${mastodonCertPath}`;
// Fails fast, with a clear message, when no PostgreSQL server is configured.
const adminURL = adminDatabaseURL();
const databaseName = e2eDatabaseName(port);
const databaseURL = e2eDatabaseURL(port);
const reuseExistingServer = process.env.OPENPOST_APP_E2E_REUSE_SERVER === "1";
const usePrebuiltArtifact = process.env.OPENPOST_E2E_PREBUILT === "1";
// CI builds the dev-tagged server once (with the frontend embedded) and every
// shard starts that binary instead of compiling it again with `go run`.
const serverBinary = process.env.OPENPOST_APP_E2E_SERVER_BINARY;
const defaultWorkers = process.env.CI
  ? 3
  : Math.min(5, Math.max(2, Math.floor(os.cpus().length / 2)));
const workers = Number(process.env.OPENPOST_APP_E2E_WORKERS ?? defaultWorkers);
const chromiumExecutablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
// Extra Chromium flags for local runs whose browser renders differently from
// the pinned CI browser (for example newer engines without overlay
// scrollbars, which break the deterministic screenshot widths). Comma
// separated, unset by default so CI behavior never changes.
const extraChromiumArgs = (process.env.OPENPOST_CHROMIUM_EXTRA_ARGS ?? "")
  .split(",")
  .map((arg) => arg.trim())
  .filter((arg) => arg.length > 0);
const chromiumUse = {
  // Use the full browser's headless backend; headless shell can stall context creation.
  channel: "chromium",
  launchOptions: {
    ...(chromiumExecutablePath ? { executablePath: chromiumExecutablePath } : {}),
    // Keep software WebGL available without emulating a GPU for the whole browser.
    args: [
      "--enable-unsafe-swiftshader",
      "--use-gl=angle",
      "--use-angle=swiftshader-webgl",
      ...extraChromiumArgs,
    ],
  },
};

// The handoff suite also needs the marketing artifact, so CI runs it apart.
// Shard the core suite with Playwright's native `--shard`.
const suite = process.env.OPENPOST_APP_E2E_SUITE;
if (suite && suite !== "core" && suite !== "handoff")
  throw new Error("Unknown application browser suite");

export default defineConfig({
  testDir: ".",
  ...(suite === "handoff" ? { testMatch: "tool-draft-handoff.spec.ts" } : {}),
  ...(suite === "core" ? { testIgnore: "tool-draft-handoff.spec.ts" } : {}),
  outputDir: `${repositoryRoot}/test-results`,
  fullyParallel: true,
  workers,
  forbidOnly: !!process.env.CI,
  // Keep retries disabled by default so flakes surface immediately instead of
  // being masked on CI. Override with OPENPOST_APP_E2E_RETRIES when diagnosing.
  retries: Number(process.env.OPENPOST_APP_E2E_RETRIES ?? 0),
  failOnFlakyTests: !!process.env.CI,
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never", outputFolder: `${repositoryRoot}/playwright-report` }]]
    : "list",
  use: {
    baseURL,
    // An active /sw.js answers requests past page.route() and can break page.reload().
    // pwa.spec.ts opts back in.
    serviceWorkers: "block",
    // Snapshot injection triggers script errors in sandboxed theme previews.
    trace: { mode: "retain-on-failure", snapshots: false, screenshots: true },
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      cwd: repositoryRoot,
      command: [
        `rm -f ${mastodonCertPath} ${mastodonKeyPath}`,
        "&&",
        `openssl req -x509 -newkey rsa:2048 -nodes -keyout ${mastodonKeyPath} -out ${mastodonCertPath} -days 1 -subj /CN=${host} -addext subjectAltName=IP:${host}`,
        "&&",
        `OPENPOST_APP_E2E_BOUNDARY_PORT=${boundaryPort}`,
        `OPENPOST_APP_E2E_SMTP_PORT=${smtpPort}`,
        `OPENPOST_APP_E2E_MASTODON_PORT=${mastodonPort}`,
        `OPENPOST_APP_E2E_MASTODON_CERT=${mastodonCertPath}`,
        `OPENPOST_APP_E2E_MASTODON_KEY=${mastodonKeyPath}`,
        `OPENPOST_APP_E2E_APP_URL="${firstUseURL}"`,
        'OPENPOST_APP_E2E_PADDLE_WEBHOOK_SECRET="e2e-paddle-webhook-secret"',
        "bun run scripts/e2e-external-boundaries.ts",
      ].join(" "),
      url: `${boundaryURL}/health`,
      reuseExistingServer,
      timeout: 30_000,
    },
    {
      cwd: repositoryRoot,
      env: {
        OPENPOST_DIAGNOSTICS_ENABLED: "false",
        OPENPOST_DIAGNOSTICS_INGEST_ENABLED: "false",
        OPENPOST_TELEMETRY_ENABLED: "false",
        // The local suite simulates distinct clients through its controlled loopback upstream.
        OPENPOST_TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
        // The isolated test server runs all roles after migration, so review admission is safe.
        OPENPOST_CLIENT_REVIEWS_ENABLED: "true",
        // Stored Builder fixtures exercise mutations without sending generation requests.
        OPENPOST_AI_API_KEY: "e2e-unused-openrouter-key",
        // The stand-in Mastodon of scripts/e2e-external-boundaries.ts runs on this machine.
        OPENPOST_ALLOWED_PRIVATE_CIDRS: `${host}/32`,
        MASTODON_REDIRECT_URI: `${baseURL}/accounts/mastodon/callback`,
        MASTODON_SERVERS: JSON.stringify([
          {
            name: "Mastodon",
            client_id: "e2e-mastodon-client",
            client_secret: "e2e-mastodon-secret",
            instance_url: `https://${host}:${mastodonPort}`,
          },
        ]),
      },
      command: [
        // Start from a fresh, empty database; the server migrates it on boot.
        `psql "${adminURL}" -X -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)" -c "CREATE DATABASE ${databaseName}"`,
        ...(usePrebuiltArtifact || serverBinary ? [] : ["bun run build -- frontend"]),
        [
          "cd apps/server &&",
          `OPENPOST_PORT=${port}`,
          `OPENPOST_DATABASE_URL="${databaseURL}"`,
          'OPENPOST_JWT_SECRET="jjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjj"',
          'OPENPOST_ENCRYPTION_KEY="eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"',
          // Keep the expired X account fixture independent of local provider credentials.
          'X_CLIENT_ID="e2e-x-client"',
          'X_CLIENT_SECRET="e2e-x-secret"',
          'THREADS_CLIENT_ID="e2e-threads-client"',
          'THREADS_CLIENT_SECRET="e2e-threads-secret"',
          "OPENPOST_LINK_SHARED_HOST=go.example.net",
          "OPENPOST_LINK_CNAME=links.example.net",
          "OPENPOST_DISABLE_REGISTRATIONS=false",
          "OPENPOST_EMAIL_PROVIDER=smtp",
          'OPENPOST_EMAIL_FROM="OpenPost <hello@openpost.test>"',
          `OPENPOST_SMTP_HOST=${host}`,
          `OPENPOST_SMTP_PORT=${smtpPort}`,
          "OPENPOST_SMTP_TLS_MODE=none",
          `OPENPOST_APP_URL="${baseURL}"`,
          serverBinary
            ? `${trustMastodon} ${JSON.stringify(serverBinary)}`
            : `go run -tags dev -exec "${trustMastodon}" ./cmd/openpost`,
        ].join(" "),
      ].join(" && "),
      url: baseURL,
      reuseExistingServer,
      timeout: 300_000,
    },
  ],
  projects: [
    {
      name: "chrome",
      use: { ...devices["Desktop Chrome"], ...chromiumUse },
    },
  ],
});
