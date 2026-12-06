#!/usr/bin/env bun
// Deterministic, persistent local PostgreSQL 17 instance for backend and E2E tests.
//
// Why a fixed checkout-scoped port and persistent data dir instead of a random
// port per run:
// 1. Go's test cache hashes every `os.Getenv` call made by a test binary,
//    including `OPENPOST_TEST_POSTGRES_URL`. A random port busts 100% of Go's
//    database test cache on every run.
// 2. Keeping the cluster warm preserves the schema-hashed template database
//    (`v8tpl_s_<hash>`) across runs, skipping baseline migrations completely.
// 3. Because this cluster holds only disposable test databases (never the dev
//    database), non-durable settings are safe and eliminate checkpoint stalls.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function checkoutTestPostgresPort(root = defaultRoot) {
  const digest = createHash("sha256").update(path.resolve(root)).digest("hex");
  return 56000 + (Number.parseInt(digest.slice(0, 6), 16) % 1000);
}

export function checkoutTestPostgresDir(root = defaultRoot) {
  return path.join(root, ".devenv", "state", "test-postgres");
}

export function checkoutTestPostgresUrl(root = defaultRoot) {
  const port = checkoutTestPostgresPort(root);
  return `postgres://openpost:openpost@127.0.0.1:${port}/openpost?sslmode=disable`;
}

function profilePathEnv(root = defaultRoot, baseEnv = process.env) {
  const profileBin = path.join(root, ".devenv", "profile", "bin");
  if (!existsSync(profileBin)) return baseEnv.PATH ?? "";
  const current = baseEnv.PATH ?? "";
  return current.split(path.delimiter).includes(profileBin)
    ? current
    : `${profileBin}${path.delimiter}${current}`;
}

/**
 * Strips ambient `PG*` variables that libpq/pgx inspect via `os.Getenv`,
 * keeping Go's test cache keys stable across shells.
 */
export function sanitizedTestPostgresEnv(url, { root = defaultRoot, baseEnv = process.env } = {}) {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key.startsWith("PG")) continue;
    env[key] = value;
  }
  env.PATH = profilePathEnv(root, baseEnv);
  env.OPENPOST_TEST_POSTGRES_URL = url;
  return env;
}

function isReady(url, env) {
  const probe = Bun.spawnSync(["pg_isready", "-q", "-d", url], {
    env,
    stdout: "ignore",
    stderr: "ignore",
  });
  return probe.exitCode === 0;
}

/**
 * Ensures a reachable PostgreSQL 17 test server and returns `{ url, env, managed }`.
 * Honors an already-reachable `OPENPOST_TEST_POSTGRES_URL` (e.g., CI or `devenv up`).
 */
export function ensureTestPostgres({ root = defaultRoot, quiet = false } = {}) {
  const baseEnv = { ...process.env, PATH: profilePathEnv(root) };
  const existing = process.env.OPENPOST_TEST_POSTGRES_URL;
  if (existing && isReady(existing, baseEnv)) {
    return {
      url: existing,
      env: sanitizedTestPostgresEnv(existing, { root }),
      managed: false,
    };
  }

  const port = checkoutTestPostgresPort(root);
  const url = checkoutTestPostgresUrl(root);
  if (isReady(url, baseEnv)) {
    return {
      url,
      env: sanitizedTestPostgresEnv(url, { root }),
      managed: true,
    };
  }

  const directory = checkoutTestPostgresDir(root);
  const logFile = `${directory}.log`;
  const passwordFile = `${directory}.password`;
  mkdirSync(path.dirname(directory), { recursive: true });

  const runTool = (argv) => {
    const result = Bun.spawnSync(argv, {
      cwd: root,
      env: { ...baseEnv, PGPASSWORD: "openpost" },
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `${argv.join(" ")} failed: ${result.stderr.toString().trim() || result.stdout.toString().trim()}`,
      );
    }
  };

  if (!existsSync(path.join(directory, "PG_VERSION"))) {
    rmSync(directory, { recursive: true, force: true });
    writeFileSync(passwordFile, "openpost\n");
    try {
      if (!quiet) console.log(`Initializing local test PostgreSQL on port ${port}...`);
      runTool(["initdb", "-U", "openpost", "--pwfile", passwordFile, "-D", directory]);
    } finally {
      rmSync(passwordFile, { force: true });
    }
  } else if (!quiet) {
    console.log(`Starting local test PostgreSQL on port ${port}...`);
  }

  // Remove a stale pid file only if pg_ctl status says the server is not running.
  const status = Bun.spawnSync(["pg_ctl", "-D", directory, "status"], {
    env: baseEnv,
    stdout: "ignore",
    stderr: "ignore",
  });
  if (status.exitCode !== 0) {
    rmSync(path.join(directory, "postmaster.pid"), { force: true });
    runTool([
      "pg_ctl",
      "-D",
      directory,
      "-l",
      logFile,
      "-o",
      [
        `-p ${port}`,
        "-k ''",
        "-c listen_addresses=127.0.0.1",
        "-c max_locks_per_transaction=1024",
        "-c max_connections=256",
        "-c shared_buffers=256MB",
        "-c fsync=off",
        "-c synchronous_commit=off",
        "-c full_page_writes=off",
        "-c checkpoint_timeout=30min",
      ].join(" "),
      "-w",
      "start",
    ]);
  }

  // Ensure the admin `openpost` database exists.
  const dbCheck = Bun.spawnSync(["psql", url, "-X", "-tA", "-c", "SELECT 1"], {
    env: baseEnv,
    stdout: "ignore",
    stderr: "ignore",
  });
  if (dbCheck.exitCode !== 0) {
    runTool(["createdb", "-h", "127.0.0.1", "-p", String(port), "-U", "openpost", "openpost"]);
  }

  return {
    url,
    env: sanitizedTestPostgresEnv(url, { root }),
    managed: true,
  };
}

export function stopTestPostgres({ root = defaultRoot } = {}) {
  const directory = checkoutTestPostgresDir(root);
  if (!existsSync(path.join(directory, "PG_VERSION"))) return false;
  const baseEnv = { ...process.env, PATH: profilePathEnv(root) };
  const result = Bun.spawnSync(["pg_ctl", "-D", directory, "-m", "fast", "stop"], {
    env: baseEnv,
    stdout: "ignore",
    stderr: "ignore",
  });
  return result.exitCode === 0;
}

if (import.meta.main) {
  const action = process.argv[2] ?? "ensure";
  if (action === "ensure" || action === "url") {
    const { url } = ensureTestPostgres({ quiet: action === "url" });
    console.log(url);
  } else if (action === "stop") {
    stopTestPostgres();
    console.log("stopped");
  } else {
    console.error(`Usage: bun scripts/test-postgres.mjs [ensure|url|stop]`);
    process.exit(2);
  }
}
