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
    }
  }
  for (const name of failed) {
    const [importPath, test] = name.split("\t");
    // A failing parent only repeats that one of its subtests failed.
    if ([...failed].some((other) => other !== name && other.startsWith(`${name}/`))) continue;
    if (test === "" && [...failed].some((other) => other.startsWith(name) && other !== name)) {
      continue;
    }
    const directory = importPath.split(" ")[0].split("/").slice(3).join("/");
    lines.push(
      ...(tests.get(name) ?? [])
        .join("")
        .split("\n")
        .filter((line) => !/^\s*(?:===|FAIL\s*$|FAIL\t.*\[build failed\]|exit status)/u.test(line))
        .map((line) => (test ? line.replace(/^\s+([\w.-]+\.go:\d+)/u, `  ${directory}/$1`) : line)),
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

/** One shell line, run from the repository root, that repeats a step. */
export function reproduceCommand(step, root) {
  const argv = step.argv ?? ["bun", "scripts/tasks.mjs", step.task ?? step.type];
  const command = [
    ...Object.entries(step.env ?? {}).map(([name, value]) => `${name}=${quote(value)}`),
    ...argv.map(quote),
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
