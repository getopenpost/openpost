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
import { localToolPath } from "./local-tools.mjs";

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
  env.PATH = localToolPath(root, baseEnv);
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
  const existing = process.env.OPENPOST_TEST_POSTGRES_URL;
  if (existing) {
    const env = sanitizedTestPostgresEnv(existing, { root });
    if (isReady(existing, env)) return { url: existing, env, managed: false };
  }

  const port = checkoutTestPostgresPort(root);
  const url = checkoutTestPostgresUrl(root);
  const directory = checkoutTestPostgresDir(path.resolve(root));
  const env = sanitizedTestPostgresEnv(url, { root });
  const runTool = (argv, toolEnv = env) => {
    const result = Bun.spawnSync(argv, {
      cwd: root,
      env: toolEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `${argv.join(" ")} failed: ${result.stderr.toString().trim() || result.stdout.toString().trim()}`,
      );
    }
  };

  if (!isReady(url, env)) startTestPostgres(directory, port, env, runTool, quiet);

  // Ports can collide. Verify the listener before creating or using any test database.
  // The maintenance database exists even on the first run, before openpost is created.
  const maintenance = new URL(url);
  maintenance.pathname = "/postgres";
  const probe = Bun.spawnSync(
    ["psql", "-X", "-w", "-At", "-d", maintenance.href, "-c", "SHOW data_directory"],
    {
      env,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const actual = probe.stdout.toString().replace(/\r?\n$/, "");
  if (probe.exitCode !== 0 || actual !== directory) {
    const reason = probe.exitCode === 0 ? `found ${actual}` : probe.stderr.toString().trim();
    throw new Error(
      `Cannot verify PostgreSQL on port ${port} for ${directory}: ${reason}. Free this port or set OPENPOST_TEST_POSTGRES_URL explicitly.`,
    );
  }

  const dbCheck = Bun.spawnSync(["psql", url, "-X", "-w", "-tA", "-c", "SELECT 1"], {
    env,
    stdout: "ignore",
    stderr: "ignore",
  });
  if (dbCheck.exitCode !== 0) {
    runTool(["createdb", "-h", "127.0.0.1", "-p", String(port), "-U", "openpost", "openpost"], {
      ...env,
      PGPASSWORD: "openpost",
    });
  }
  return { url, env, managed: true };
}

function startTestPostgres(directory, port, env, runTool, quiet) {
  const logFile = `${directory}.log`;
  const passwordFile = `${directory}.password`;
  mkdirSync(path.dirname(directory), { recursive: true });

  if (!existsSync(path.join(directory, "PG_VERSION"))) {
    writeFileSync(passwordFile, "openpost\n");
    try {
      if (!quiet) console.log(`Initializing local test PostgreSQL on port ${port}...`);
      runTool([
        "initdb",
        "-U",
        "openpost",
        "--pwfile",
        passwordFile,
        "--encoding=UTF8",
        "--locale=C",
        "-D",
        directory,
      ]);
    } finally {
      rmSync(passwordFile, { force: true });
    }
  } else if (!quiet) {
    console.log(`Starting local test PostgreSQL on port ${port}...`);
  }

  // PostgreSQL owns stale PID recovery.
  const status = Bun.spawnSync(["pg_ctl", "-D", directory, "status"], {
    env,
    stdout: "ignore",
    stderr: "ignore",
  });
  if (status.exitCode !== 0) {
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
}

export function stopTestPostgres({ root = defaultRoot } = {}) {
  const directory = checkoutTestPostgresDir(root);
  if (!existsSync(path.join(directory, "PG_VERSION"))) return false;
  const baseEnv = { ...process.env, PATH: localToolPath(root) };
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
