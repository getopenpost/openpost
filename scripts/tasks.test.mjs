import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { affectedPlan, resolvePlan } from "./tasks.mjs";
import { checkoutTestPostgresDir, checkoutTestPostgresUrl } from "./test-postgres.mjs";

const root = path.resolve(import.meta.dirname, "..");

test("bun dev isolates local data and credentials while a split API honors operator settings", () => {
  const ambient = {
    OPENPOST_EDITION: "cloud",
    DATABASE_URL: "external",
    OPENPOST_DB_PATH: "/other/old.db",
    OPENPOST_JWT_SECRET_FILE: "/other/token",
    ENCRYPTION_KEY: "external",
    OPENPOST_ENCRYPTION_PREVIOUS_KEYS: "external",
    OPENPOST_MEDIA_SIGNING_KEY_FILE: "/other/media-key",
  };
  function apiEnvironment(scope) {
    const api = resolvePlan("dev", scope)
      .phases.flat(2)
      .flatMap((stage) => stage.steps)
      .find((step) => step.argv?.[0] === "go");
    assert.ok(api);
    return { ...ambient, ...api.env };
  }
  const isolated = apiEnvironment();
  assert.equal(isolated.OPENPOST_EDITION, "selfhost");
  assert.ok(isolated.OPENPOST_DATABASE_PATH.startsWith(path.join(root, ".devenv/state/app/")));
  for (const key of Object.keys(ambient).filter((key) => key !== "OPENPOST_EDITION")) {
    assert.equal(isolated[key], "", key);
  }
  const split = apiEnvironment("backend");
  for (const [key, value] of Object.entries(ambient)) assert.equal(split[key], value, key);
});

function taskTools(t) {
  const bin = mkdtempSync(path.join(tmpdir(), "openpost-task-tools-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const tool = (name, script) =>
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { bin, tool, env: { DEVENV_ROOT: root, PATH: bin } };
}

async function runProcess(argv, options = {}) {
  const child = Bun.spawn(argv, {
    cwd: options.cwd ?? root,
    env: options.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { status, stdout, stderr };
}

test("scoped setup prepares fresh JS workspaces without server tools or browser downloads", async (t) => {
  const { bin, tool } = taskTools(t);
  tool("bun", 'echo "bun $*"');
  tool("node", "echo v24.19.0");
  tool("devenv", "exit 42");
  const run = (...args) =>
    runProcess([process.execPath, "--no-env-file", "scripts/tasks.mjs", "setup", ...args], {
      cwd: root,
      env: { CI: "1", PATH: bin },
    });
  const [frontend, marketing, docs, full, defaultSetup, help, invalid] = await Promise.all([
    run("frontend"),
    run("marketing"),
    run("docs"),
    run("--plan"),
    run(),
    run("--help"),
    run("typo"),
  ]);
  for (const [scope, result] of [
    ["frontend", frontend],
    ["marketing", marketing],
    ["docs", docs],
  ]) {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /bun install --frozen-lockfile/);
    assert.doesNotMatch(result.stdout, /browser:install|playwright/);
    if (scope === "docs") {
      assert.match(result.stdout, /@openpost\/docs prepare/);
      assert.doesNotMatch(result.stdout, /generate:i18n|svelte-kit/);
    } else if (scope === "frontend")
      assert.match(result.stdout, /generate:i18n[\s\S]*@openpost\/web sync/);
    else assert.match(result.stdout, /generate:i18n[\s\S]*bun x svelte-kit sync/);
  }
  assert.match(full.stdout, /browser:install/);
  assert.equal(
    defaultSetup.status,
    42,
    "full setup still loads missing server tools through Devenv",
  );
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /frontend.*marketing.*docs/);
  assert.doesNotMatch(help.stdout, /bun install/);
  assert.match(invalid.stderr, /unsupported setup scope/);
  assert.doesNotMatch(invalid.stdout, /bun install/);
  tool("node", "echo v18.20.0");
  const outdated = await run("docs");
  assert.equal(outdated.status, 1, outdated.stderr);
  assert.match(outdated.stderr, /Node.js v18\.20\.0/);
  assert.doesNotMatch(outdated.stdout, /bun install/);
  rmSync(path.join(bin, "node"));
  const missing = await run("docs");
  assert.equal(missing.status, 1, "a missing Node must not trigger the full Devenv shell");
  assert.match(missing.stderr, /Missing Node.js/);
});

test("doctor checks the Node.js version required by each site's toolchain", async (t) => {
  await Promise.all(
    [
      ["docs", "18.20.0", "WARN"],
      ["docs", "20.20.0", "OK"],
      ["docs", "22.21.0", "WARN"],
      ["frontend", "22.16.0", "WARN"],
      ["marketing", "22.17.0", "OK"],
      ["frontend", "24.0.0", "OK"],
    ].map(async ([scope, version, expected]) => {
      const { env, tool } = taskTools(t);
      tool("node", `echo v${version}`);
      const result = await runProcess(
        [process.execPath, "--no-env-file", "scripts/dev-doctor.mjs", scope],
        { cwd: root, env },
      );
      assert.equal(result.status, 0, result.stderr);
      const line = result.stdout.split("\n").find((entry) => entry.includes(`Node.js v${version}`));
      assert.ok(line?.startsWith(expected), result.stdout);
    }),
  );
});

test("scoped doctor reports missing Git and Node together without checking server tools", (t) => {
  const { bin, env } = taskTools(t);
  symlinkSync(process.execPath, path.join(bin, "bun"));
  const { status, stderr, stdout } = spawnSync(
    process.execPath,
    ["--no-env-file", "scripts/tasks.mjs", "doctor", "docs"],
    { cwd: root, encoding: "utf8", env },
  );
  assert.equal(status, 0, stderr);
  assert.match(stdout, /WARN.*git/i);
  assert.match(stdout, /WARN.*node/i);
  assert.doesNotMatch(stdout, /PostgreSQL|Chromium|\bgo\b/i);
});

function postgresTools(t) {
  const { bin, tool, env } = taskTools(t);
  tool("pg_isready", 'exit "${READY_STATUS:-0}"');
  tool(
    "psql",
    `[ -z "$PGHOSTADDR" ] || exit 1
  case "$*" in
    *"/postgres?"*"SHOW data_directory"*) echo "$SERVER_DIRECTORY" ;;
    *) [ "$READY_STATUS" != 2 ] || exit 1 ;;
  esac`,
  );
  return {
    bin,
    tool,
    env: { ...env, PGHOST: "unrelated.invalid", PGHOSTADDR: "192.0.2.1" },
  };
}

function browserTest(t, settings, args = []) {
  const { tool, env } = postgresTools(t);
  tool("bun", 'echo "$2 $OPENPOST_TEST_POSTGRES_URL PGHOST=${PGHOST-unset}"; echo "$*"');
  return spawnSync(
    process.execPath,
    ["--no-env-file", "scripts/tasks.mjs", "test", "e2e-app", ...args],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...env, ...settings },
    },
  );
}

test("app browser tests receive a checkout database without ambient PostgreSQL settings", (t) => {
  const result = browserTest(t, { SERVER_DIRECTORY: checkoutTestPostgresDir(root) }, [
    "inbox.spec.ts",
    "--list",
  ]);
  assert.match(result.stdout, /inbox\.spec\.ts --list\n/);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(
    result.stdout.includes(`playwright ${checkoutTestPostgresUrl(root)} PGHOST=unset\n`),
    result.stdout,
  );
});

test("app browser tests refuse another checkout's ready PostgreSQL on the same port", (t) => {
  const result = browserTest(t, { SERVER_DIRECTORY: checkoutTestPostgresDir("/other/checkout") });
  assert.equal(result.status, 1, result.stdout);
  assert.ok(result.stderr.includes(new URL(checkoutTestPostgresUrl(root)).port), result.stderr);
  assert.ok(result.stderr.includes(checkoutTestPostgresDir(root)), result.stderr);
  assert.doesNotMatch(result.stdout, /playwright postgres:/);
});

test("an explicit test database may live outside the checkout", (t) => {
  const url = "postgres://localhost:4321/other";
  const result = browserTest(t, { OPENPOST_TEST_POSTGRES_URL: url });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(`playwright ${url} PGHOST=unset\n`), result.stdout);
});

test("startup checks the listener before creating a database and leaves PID recovery to PostgreSQL", (t) => {
  const { bin, tool, env } = postgresTools(t);
  const directory = checkoutTestPostgresDir(bin);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "PG_VERSION"), "17");
  const pid = path.join(directory, "postmaster.pid");
  writeFileSync(pid, "stale");
  tool(
    "pg_ctl",
    `case "$*" in
    *status) exit 3 ;;
    *start) echo "\${PGHOST-unset} \${PGHOSTADDR-unset}" > "$DEVENV_ROOT/start" ;;
  esac`,
  );
  const result = spawnSync(
    process.execPath,
    [
      "--no-env-file",
      "-e",
      'import {ensureTestPostgres} from "./scripts/test-postgres.mjs"; ensureTestPostgres({root: process.env.DEVENV_ROOT})',
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...env,
        DEVENV_ROOT: bin,
        READY_STATUS: "2",
        SERVER_DIRECTORY: checkoutTestPostgresDir(root),
      },
    },
  );
  assert.equal(result.status, 1, result.stdout);
  assert.ok(result.stderr.includes(directory), result.stderr);
  assert.ok(result.stderr.includes(checkoutTestPostgresDir(root)), result.stderr);
  assert.equal(readFileSync(path.join(bin, "start"), "utf8"), "unset unset\n");
  assert.equal(readFileSync(pid, "utf8"), "stale");
});

test("test PostgreSQL initializes a deterministic UTF8 C-locale cluster", (t) => {
  const { bin, tool, env } = postgresTools(t);
  tool("initdb", `printf '%s\n' "$@" > "$DEVENV_ROOT/initdb.args"`);
  tool("createdb", "exit 0");
  tool(
    "pg_ctl",
    `case "$*" in
    *status) exit 3 ;;
    *start) exit 0 ;;
  esac`,
  );
  const result = spawnSync(
    process.execPath,
    [
      "--no-env-file",
      "-e",
      'import {ensureTestPostgres} from "./scripts/test-postgres.mjs"; ensureTestPostgres({root: process.env.DEVENV_ROOT})',
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...env,
        DEVENV_ROOT: bin,
        READY_STATUS: "2",
        SERVER_DIRECTORY: checkoutTestPostgresDir(bin),
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const args = readFileSync(path.join(bin, "initdb.args"), "utf8").trim().split("\n");
  assert.ok(args.includes("--encoding=UTF8"), args.join(" "));
  assert.ok(args.includes("--locale=C"), args.join(" "));
});

test("ui-site scope is wired for dev, format, lint, check, test, and build", () => {
  const lint = resolvePlan("lint", "ui-site");
  assert.deepEqual(lint.phases[0][0].steps[0].argv, [
    "bun",
    "lint",
    "--no-script",
    "--config",
    "apps/web/.oxlintrc.json",
    "apps/ui-site",
  ]);

  const format = resolvePlan("format:check", "ui-site");
  assert.equal(format.phases[0][0].steps[0].cwd, "apps/ui-site");

  const check = resolvePlan("check", "ui-site");
  assert.equal(check.phases.length, 2);
  assert.match(check.phases[0][0].steps[0].argv.join(" "), /generate:i18n/);
  assert.equal(check.phases[1][0].steps[0].env.OPENPOST_CHECK_PREPARED, "1");
  assert.ok(check.phases[1][0].steps[0].argv.includes("@openpost/ui-site"));

  const fullCheck = resolvePlan("check");
  const webTypeStage = fullCheck.phases[1].find((item) => item.label.includes("UI site"));
  assert.ok(webTypeStage);
  assert.ok(webTypeStage.steps[0].argv.includes("@openpost/web"));
  assert.ok(webTypeStage.steps[0].argv.includes("@openpost/site"));
  assert.ok(webTypeStage.steps[0].argv.includes("@openpost/ui-site"));

  const unitTest = resolvePlan("test", "ui-site");
  assert.equal(unitTest.phases[0][0].steps[0].cwd, "apps/ui-site");

  const build = resolvePlan("build", "ui-site");
  assert.ok(build.phases[0][0].steps[0].argv.includes("@openpost/ui-site"));

  const fullBuild = resolvePlan("build");
  assert.ok(fullBuild.phases[1][0].steps[0].argv.includes("!@openpost/ui-site"));
  assert.ok(fullBuild.phases[2].some((item) => item.label === "UI site build"));

  const dev = resolvePlan("dev", "ui-site");
  assert.ok(dev.phases[1][0].steps[0].argv.includes("@openpost/ui-site"));
});

test("frontend and marketing test plans cover shared workspace packages without duplicating marketing server tests", () => {
  const frontendSteps = resolvePlan("test", "frontend").phases[0][0].steps;
  const packageStep = frontendSteps[1];
  for (const pkg of [
    "@openpost/query-catalog",
    "@openpost/telemetry",
    "@openpost/social-preview",
    "@openpost/platform-text",
    "@openpost/video-project",
    "@openpost/dither",
  ]) {
    assert.ok(packageStep.argv.includes(pkg), `frontend test plan must include ${pkg}`);
  }

  const marketingSteps = resolvePlan("test", "marketing").phases[0][0].steps;
  assert.deepEqual(
    marketingSteps
      .filter((step) => step.cwd === "apps/marketing")
      .map((step) => step.argv.join(" ")),
    ["bun run test"],
  );
});

// What `affectedSelection` returns for a change nothing else depends on.
const selection = (overrides) => ({
  buildTests: [],
  extraChecks: [],
  fallback: false,
  files: ["apps/web/src/lib/example.ts"],
  lintFiles: { cli: [], server: [], sites: [], web: [], webSvelte: [] },
  mergeBase: null,
  omitted: [],
  packages: [],
  reasons: [],
  scopes: [],
  scriptTests: [],
  ...overrides,
});
const fast = (focus, overrides) =>
  affectedPlan(
    selection({
      fast: true,
      focus: { go: null, packages: [], sites: [], web: null, webChecks: [], ...focus },
      ...overrides,
    }),
  );
const steps = (plan) => plan.phases.flat().flatMap((item) => item.steps);
const commands = (plan) => steps(plan).map((step) => step.argv?.join(" ") ?? step.type);

test("check:affected lints the changed files with each owner's linter", () => {
  const plan = affectedPlan(
    selection({
      lintFiles: {
        cli: ["./cmd"],
        server: ["./internal/text"],
        sites: ["apps/ui-site/src/page.ts"],
        web: ["src/lib/card.svelte"],
        webSvelte: ["src/lib/card.svelte"],
      },
    }),
  );

  const lint = commands(plan).filter((command) => /\blint\b/u.test(command));
  assert.equal(lint.length, 5);
  assert.ok(lint.some((command) => /eslint\.config\.js src\/lib\/card\.svelte$/u.test(command)));
  assert.ok(
    lint.some((command) =>
      /golangci-lint run .*--build-tags dev \.\/internal\/text$/u.test(command),
    ),
  );
});

test("check:fast starts PostgreSQL only for Go tests that can reach it", () => {
  const go = (needsDatabase) =>
    commands(
      fast({
        go: {
          packages: ["./internal/text"],
          reverseDependents: ["./internal/publisher"],
          needsDatabase,
        },
      }),
    );

  assert.deepEqual(go(false).slice(-2), [
    "go vet -tags dev ./internal/text ./internal/publisher",
    "go test -tags dev ./internal/text",
  ]);
  assert.ok(go(true).includes("postgres-check"));
});

test("check:fast sends each related test to the runner that can load it", () => {
  const web = {
    browser: ["apps/web/src/lib/card.svelte.test.ts"],
    browserOmittedCount: 0,
    serverBunEligible: ["apps/web/src/lib/count.test.ts"],
    serverVitest: ["apps/web/src/lib/navigate.test.ts", "packages/ui/tests/button.test.ts"],
    typecheckFiles: ["apps/web/src/lib/count.ts"],
  };
  const run = commands(fast({ web }));

  assert.ok(run.some((command) => /^bun test .*\.\/src\/lib\/count\.test\.ts$/u.test(command)));
  assert.ok(
    run.some((command) =>
      /vitest run --project server \.\/src\/lib\/navigate\.test\.ts \.\.\/\.\.\/packages\/ui\/tests\/button\.test\.ts$/u.test(
        command,
      ),
    ),
  );
  assert.ok(
    run.some((command) =>
      /component-browser-tests\.mjs src\/lib\/card\.svelte\.test\.ts$/u.test(command),
    ),
  );
  assert.ok(run.some((command) => /^bun check .*\.\/src\/lib\/count\.ts$/u.test(command)));
  assert.ok(!run.some((command) => command.includes("check:typecheck")));

  // A Svelte change needs the types only `svelte-check` knows.
  const svelte = commands(fast({ web: { ...web, typecheckFiles: null } }));
  assert.ok(svelte.some((command) => command.includes("@openpost/web#check:typecheck")));
  assert.ok(!svelte.some((command) => command.startsWith("bun check")));
});

test("check:fast never syncs the web app from two tasks at once", () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, "apps/web/package.json"), "utf8"));
  const syncing = Object.keys(scripts).filter(
    (name) =>
      name.startsWith("check:") && name !== "check:watch" && scripts[name].includes("run sync"),
  );
  assert.deepEqual(syncing.sort(), ["check:mcp-video-commands", "check:typecheck"]);

  const plan = fast({
    web: { browser: [], serverBunEligible: [], serverVitest: [], typecheckFiles: null },
    webChecks: ["check:i18n", ...syncing.filter((name) => name !== "check:typecheck")],
  });
  const tasks = (step) => syncing.filter((name) => step.argv?.includes(`@openpost/web#${name}`));
  assert.deepEqual(steps(plan).flatMap(tasks).sort(), syncing);
  for (const phase of plan.phases) {
    // Stages of one phase run side by side, and so do the tasks of one Turbo run.
    assert.ok(phase.filter((item) => item.steps.some((step) => tasks(step).length)).length <= 1);
    for (const step of phase.flatMap((item) => item.steps)) {
      if (tasks(step).length < 2) continue;
      assert.equal(step.argv[step.argv.indexOf("--concurrency") + 1], "1");
    }
  }
});

test("a fast selection that fell back runs everything the preflight runs", () => {
  const plan = affectedPlan(
    selection({ fallback: true, fast: true, focus: null, reasons: ["bun.lock changed"] }),
  );

  assert.deepEqual(plan.phases.slice(-4), resolvePlan("preflight").phases);
});

test("agent output is one line per passing stage and ends a failing one with its repro", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "openpost-agent-output-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = path.join(directory, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "golangci-lint"),
    '#!/bin/sh\necho "\033[31mcmd/main.go:4:2: ineffassign\033[0m"\nexit 1\n',
    { mode: 0o755 },
  );

  const result = spawnSync("bun", ["scripts/tasks.mjs", "lint", "cli", "--agent"], {
    cwd: root,
    encoding: "utf8",
    // A CI run keeps the PATH it is given instead of adding the checkout's tools.
    env: { ...process.env, CI: "true", PATH: `${bin}:${process.env.PATH}` },
  });

  assert.notEqual(result.status, 0);
  const lines = result.stderr.trim().split("\n");
  assert.match(lines[0], /^✗ .+ \(\d+\.\d{2}s\)$/u);
  assert.equal(lines[1], "cmd/main.go:4:2: ineffassign");
  assert.equal(lines[2], "Repro: cd apps/cli && golangci-lint run ./...");
});
