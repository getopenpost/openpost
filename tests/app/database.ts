import { execFileSync } from "node:child_process";

// The application suite runs the OpenPost server against its own empty
// PostgreSQL database, created from the test server named by
// OPENPOST_TEST_POSTGRES_URL (a role that may CREATE DATABASE) and recreated
// by the Playwright webServer command before every run.
export const e2ePort = Number(process.env.OPENPOST_APP_E2E_PORT ?? 18180);

export function adminDatabaseURL(): string {
  const url = process.env.OPENPOST_TEST_POSTGRES_URL;
  if (!url)
    throw new Error(
      "Set OPENPOST_TEST_POSTGRES_URL to a PostgreSQL server whose role can create databases (devenv provides one; start it with `devenv up`).",
    );
  return url;
}

export function e2eDatabaseName(port = e2ePort): string {
  return `openpost_e2e_${port}`;
}

export function e2eDatabaseURL(port = e2ePort): string {
  const url = new URL(adminDatabaseURL());
  url.pathname = `/${e2eDatabaseName(port)}`;
  return url.toString();
}

// Runs SQL against the suite's database, for fixtures the public API cannot
// create. Returns psql's unaligned, tuples-only output.
export function execute(statement: string): string {
  return execFileSync(
    "psql",
    [e2eDatabaseURL(), "-X", "-v", "ON_ERROR_STOP=1", "-q", "-A", "-t", "-c", statement],
    { encoding: "utf8" },
  ).trim();
}
