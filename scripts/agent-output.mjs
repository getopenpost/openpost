// Compact task output for coding agents: one line for a stage that passes, and
// for one that fails only its diagnostics and a command that repeats it.

import path from "node:path";
import { stripVTControlCharacters } from "node:util";

const maximumLines = 80;

/** Adds the terse flags each tool has. The authored command stays the one to repeat. */
export function agentCommand(argv) {
  const [tool, task, ...rest] = argv;
  if (tool === "bun" && task === "lint") {
    return [tool, task, "--format=agent", "--no-color", ...rest];
  }
  if (tool === "golangci-lint" && task === "run") {
    return [
      tool,
      task,
      "--output.text.print-issued-lines=false",
      "--output.text.colors=false",
      "--show-stats=false",
      ...rest,
    ];
  }
  const turbo = argv.indexOf("turbo");
  if (turbo !== -1 && argv[turbo + 1] === "run") {
    return [
      ...argv.slice(0, turbo + 2),
      "--ui=stream",
      "--log-order=grouped",
      "--log-prefix=none",
      "--output-logs=errors-only",
      "--no-color",
      ...argv.slice(turbo + 2),
    ];
  }
  if (tool === "go" && task === "test") return [tool, task, "-json", ...rest];
  return argv;
}

/** Keeps the failing tests and build errors of a `go test -json` run. */
function goTestDiagnostics(output) {
  const tests = new Map();
  const failed = new Set();
  const finished = new Set();
  const failedPackages = new Set();
  const lines = [];
  for (const line of output.split("\n")) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      // The toolchain prints its own problems beside the events.
      if (line.trim()) lines.push(line);
      continue;
    }
    const { Action, ImportPath, Output, Package, Test } = event;
    const name = ImportPath ?? `${Package}\t${Test ?? ""}`;
    if (Action === "output" || Action === "build-output") {
      if (!tests.has(name)) tests.set(name, []);
      tests.get(name).push(Output);
    } else if (Action === "fail" || Action === "build-fail") {
      failed.add(name);
      if (Action === "fail" && Package && !Test) failedPackages.add(Package);
    } else if (Action === "pass" || Action === "skip") {
      finished.add(name);
    }
  }
  // A test cut short by a panic, timeout or os.Exit never receives a fail event.
  for (const name of tests.keys()) {
    const [packageName, test] = name.split("\t");
    if (test && !finished.has(name) && !failed.has(name) && failedPackages.has(packageName)) {
      failed.add(name);
    }
  }
  for (const name of failed) {
    const [importPath, test] = name.split("\t");
    // A failing parent with a failing subtest keeps its own diagnostics,
    // dropping only its redundant `--- FAIL:` summary marker.
    const hasFailedSubtest =
      Boolean(test) && [...failed].some((other) => other !== name && other.startsWith(`${name}/`));
    // The package at the root of a module has no directory of its own.
    const directory = importPath.split(" ")[0].split("/").slice(3).join("/");
    const location = directory ? `${directory}/` : "";
    lines.push(
      ...(tests.get(name) ?? [])
        .join("")
        .split("\n")
        .filter(
          (line) =>
            !/^\s*(?:===|FAIL\s*$|FAIL\t.*\[build failed\]|exit status)/u.test(line) &&
            !(hasFailedSubtest && /^\s*--- FAIL:\s/u.test(line)),
        )
        .map((line) => (test ? line.replace(/^\s+([\w.-]+\.go:\d+)/u, `  ${location}$1`) : line)),
    );
  }
  return lines;
}

const passed = /^(?:✓ |▶ |\(pass\)|\$ |note: |bun test v|ok\s+\S+\s)/u;
// Turbo names the failed task as well; its banner and totals add nothing.
const turbo =
  /^\s*(?:• (?:turbo|Packages in scope|Running|Remote caching)\b|cache (?:miss|hit|bypass), |(?:Tasks|Cached|Time):\s|\d{13} START |ERROR\s+run failed)/u;
// What Vite and SvelteKit print whenever a test server starts.
const startup =
  /^\s*(?:RUN\s+v\d|(?:https:\/\/svelte\.dev\/e\/kit\/)?(?:vite_config_overridden|transform_index_html_unsupported)$|The following (?:Vite config options will be overridden by|plugins may not work correctly because)|- (?:publicDir|vitest:browser:transform-tester-html)$|\[vite-plugin-static-copy\] Collected|[\d:]+ [AP]M \[vite\] \(\w+\) \[optimizer\]|Port \d+ is in use|. \[paraglide-js\] (?:Compiling|Successfully))/u;

/** The lines of a failed step worth reading, without colour, progress or passing work. */
export function compactDiagnostics(argv, output) {
  const plain = stripVTControlCharacters(output).replaceAll("\r", "\n");
  const lines = (
    argv?.[0] === "go" && argv.includes("-json") ? goTestDiagnostics(plain) : plain.split("\n")
  )
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() && ![passed, startup, turbo].some((noise) => noise.test(line)));
  if (lines.length <= maximumLines) return lines;
  // The first errors matter most, and most tools end with their totals.
  const tail = 15;
  return [
    ...lines.slice(0, maximumLines - tail),
    `… ${lines.length - maximumLines} more lines`,
    ...lines.slice(-tail),
  ];
}

const quote = (value) =>
  /^[\w@%+=:,./-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

const rootTask = (task, scope, ...args) => [
  "bun",
  "run",
  task,
  ...(scope ? ["--", scope] : []),
  ...args,
];

/** Steps `tasks.mjs` carries out itself, by the command that runs them alone. */
const ownSteps = {
  actionlint: () => rootTask("check", "workflows"),
  "backend-build": () => rootTask("build", "backend"),
  gofmt: ({ check, directory }) =>
    rootTask(check ? "format:check" : "format", directory === "apps/cli" ? "cli" : "backend"),
  "postgres-check": () => ["bun", "scripts/test-postgres.mjs", "url"],
  task: ({ task, scope }) => rootTask(task, scope),
};

/** What `bun run test` puts before the arguments of a suite it first starts PostgreSQL for. */
const databaseSuites = {
  backend: ["go", "test", "-tags", "dev"],
  "e2e-app": ["bun", "x", "playwright", "test", "--config", "tests/app/playwright.config.ts"],
};

function rootCommand({ argv, type, useTestPostgresEnv, ...step }) {
  if (!argv) return ownSteps[type](step);
  if (!useTestPostgresEnv) return null;
  const [scope, start] = Object.entries(databaseSuites).find(([, words]) =>
    words.every((word, index) => argv[index] === word),
  );
  return rootTask("test", scope, ...argv.slice(start.length));
}

/** One shell line, run from the repository root, that repeats a step. */
export function reproduceCommand(step, root) {
  const throughRoot = rootCommand(step);
  if (throughRoot) return throughRoot.map(quote).join(" ");
  const command = [
    ...Object.entries(step.env ?? {}).map(([name, value]) => `${name}=${quote(value)}`),
    ...step.argv.map(quote),
  ].join(" ");
  const input =
    step.input === undefined
      ? ""
      : `printf '%s\\0' ${step.input.split("\0").filter(Boolean).map(quote).join(" ")} | `;
  const directory = step.cwd
    ? `cd ${quote(path.relative(root, path.join(root, step.cwd)))} && `
    : "";
  return `${directory}${input}${command}`;
}
