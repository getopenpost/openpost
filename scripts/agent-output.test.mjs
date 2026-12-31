import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { agentCommand, compactDiagnostics, reproduceCommand } from "./agent-output.mjs";
import { resolvePlan } from "./tasks.mjs";

const goTest = agentCommand(["go", "test", "-tags", "dev", "./internal/text"]);
const events = (rows) =>
  rows
    .map(([Action, Test, Output]) =>
      JSON.stringify({ Action, Package: "example.com/org/server/internal/text", Test, Output }),
    )
    .join("\n");

test("a failing Go test keeps its own lines and says where they are", () => {
  const output = events([
    ["run", "TestCount"],
    ["output", "TestCount", "=== RUN   TestCount\n"],
    ["output", "TestCount/long", "=== RUN   TestCount/long\n"],
    ["output", "TestCount/long", "    count_test.go:14: got 2, want 3\n"],
    ["output", "TestCount/long", "    --- FAIL: TestCount/long (0.00s)\n"],
    ["fail", "TestCount/long"],
    ["output", "TestCount", "--- FAIL: TestCount (0.00s)\n"],
    ["fail", "TestCount"],
    ["output", "TestOther", "    other_test.go:9: only a log line\n"],
    ["pass", "TestOther"],
    ["output", undefined, "FAIL\n"],
    ["fail", undefined],
  ]);

  assert.deepEqual(compactDiagnostics(goTest, output), [
    "  internal/text/count_test.go:14: got 2, want 3",
    "    --- FAIL: TestCount/long (0.00s)",
  ]);
});

test("a failing Go parent keeps its own diagnostics when a subtest also fails", () => {
  const output = events([
    ["run", "TestParent"],
    ["output", "TestParent", "=== RUN   TestParent\n"],
    ["output", "TestParent", "    parent_test.go:10: PARENT_CAUSE\n"],
    ["output", "TestParent/child", "=== RUN   TestParent/child\n"],
    ["output", "TestParent/child", "    parent_test.go:14: CHILD_CAUSE\n"],
    ["output", "TestParent/child", "    --- FAIL: TestParent/child (0.00s)\n"],
    ["fail", "TestParent/child"],
    ["output", "TestParent", "--- FAIL: TestParent (0.00s)\n"],
    ["fail", "TestParent"],
    ["output", undefined, "FAIL\n"],
    ["fail", undefined],
  ]);

  assert.deepEqual(compactDiagnostics(goTest, output), [
    "  internal/text/parent_test.go:14: CHILD_CAUSE",
    "    --- FAIL: TestParent/child (0.00s)",
    "  internal/text/parent_test.go:10: PARENT_CAUSE",
  ]);
});

test("Go test timeouts, background panics, os.Exit, and TestMain teardown keep their cause", () => {
  const timeoutOutput = events([
    ["run", "TestPassing"],
    ["output", "TestPassing", "    passing_test.go:5: PASSING_NOISE\n"],
    ["pass", "TestPassing"],
    ["run", "TestSlow"],
    ["output", "TestSlow", "=== RUN   TestSlow\n"],
    ["output", "TestSlow", "panic: test timed out after 10ms\n"],
    ["output", undefined, "FAIL\texample.com/org/server/internal/text\t0.02s\n"],
    ["fail", undefined],
  ]);
  const timeoutLines = compactDiagnostics(goTest, timeoutOutput);
  assert.ok(timeoutLines.includes("panic: test timed out after 10ms"));
  assert.ok(
    timeoutLines.some((line) => line.startsWith("FAIL\texample.com/org/server/internal/text")),
  );
  assert.ok(!timeoutLines.some((line) => line.includes("PASSING_NOISE")));

  const bgPanicOutput = events([
    ["run", "TestBg"],
    ["output", "TestBg", "panic: BG_PANIC\n"],
    ["output", undefined, "FAIL\texample.com/org/server/internal/text\t0.01s\n"],
    ["fail", undefined],
  ]);
  assert.ok(compactDiagnostics(goTest, bgPanicOutput).includes("panic: BG_PANIC"));

  const osExitOutput = events([
    ["run", "TestExit"],
    ["output", "TestExit", "    exit_test.go:9: ABOUT_TO_EXIT\n"],
    ["output", undefined, "FAIL\texample.com/org/server/internal/text\t0.01s\n"],
    ["fail", undefined],
  ]);
  const osExitLines = compactDiagnostics(goTest, osExitOutput);
  assert.ok(osExitLines.includes("  internal/text/exit_test.go:9: ABOUT_TO_EXIT"));

  const teardownOutput = events([
    ["run", "TestPassing"],
    ["output", "TestPassing", "    passing_test.go:5: PASSING_NOISE\n"],
    ["pass", "TestPassing"],
    ["run", "TestFails"],
    ["output", "TestFails", "    fails_test.go:12: TEST_CAUSE\n"],
    ["fail", "TestFails"],
    ["output", undefined, "TEARDOWN_FAILED: db cleanup\n"],
    ["output", undefined, "FAIL\texample.com/org/server/internal/text\t0.01s\n"],
    ["fail", undefined],
  ]);
  const teardownLines = compactDiagnostics(goTest, teardownOutput);
  assert.ok(teardownLines.includes("  internal/text/fails_test.go:12: TEST_CAUSE"));
  assert.ok(teardownLines.includes("TEARDOWN_FAILED: db cleanup"));
  assert.ok(!teardownLines.some((line) => line.includes("PASSING_NOISE")));
});

test("a failing Go test in the module's root package keeps a relative path", () => {
  const event = { Package: "example.com/org/cli", Test: "TestRun" };
  const output = [
    { ...event, Action: "output", Output: "    main_test.go:14: got 2, want 3\n" },
    { ...event, Action: "fail" },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");

  assert.deepEqual(compactDiagnostics(goTest, output), ["  main_test.go:14: got 2, want 3"]);
});

test("a Go package that does not build reports the compiler's lines", () => {
  const output = [
    '{"ImportPath":"example.com/org/server/internal/text","Action":"build-output","Output":"# example.com/org/server/internal/text\\n"}',
    '{"ImportPath":"example.com/org/server/internal/text","Action":"build-output","Output":"internal/text/count.go:7:9: undefined: total\\n"}',
    '{"ImportPath":"example.com/org/server/internal/text","Action":"build-fail"}',
    '{"Action":"output","Package":"example.com/org/server/internal/text","Output":"FAIL\\texample.com/org/server/internal/text [build failed]\\n"}',
    '{"Action":"fail","Package":"example.com/org/server/internal/text","FailedBuild":"example.com/org/server/internal/text"}',
  ].join("\n");

  assert.ok(
    compactDiagnostics(goTest, output).includes("internal/text/count.go:7:9: undefined: total"),
  );
});

test("colour, blank lines and passing work are dropped from other tools", () => {
  const output =
    "$ bun lint src\n\n✓ passing stage (0.10s)\n\u001b[31msrc/a.ts:3:7\u001b[39m error: unused\r\n";

  assert.deepEqual(compactDiagnostics(["bun", "lint"], output), ["src/a.ts:3:7 error: unused"]);
});

test("a failing component run is not buried under Vite's startup messages", () => {
  const output = `ℹ [paraglide-js] Compiling inlang project ...
vite_config_overridden
The following Vite config options will be overridden by SvelteKit:
  - publicDir
https://svelte.dev/e/kit/vite_config_overridden
 RUN  v4.1.12 /work/apps/web
12:59:01 AM [vite] (client) [optimizer] scanning dependencies...
Port 63315 is in use, trying another one...
[vite-plugin-static-copy] Collected 193 items.
 FAIL  |client (chromium)| src/lib/card.svelte.test.ts > opens
12:59:40 AM [vite] Internal server error: Expected token }`;

  assert.deepEqual(compactDiagnostics(["node", "scripts/component-browser-tests.mjs"], output), [
    " FAIL  |client (chromium)| src/lib/card.svelte.test.ts > opens",
    "12:59:40 AM [vite] Internal server error: Expected token }",
  ]);
});

test("a failing Turbo task keeps its diagnostics and its name", () => {
  const output = `   • turbo 2.11.10
   • Packages in scope: @openpost/web
   • Running @openpost/web#check:typecheck in 1 package
   • Remote caching disabled, using shared worktree cache
cache miss, executing 43dae9c6843e7a2e
1798681475504 START "apps/web"
1798681475505 ERROR "src/lib/card.svelte" 68:8 "Type 'string' is not assignable to type 'number'."
 Tasks:    3 successful, 4 total
Cached:    3 cached, 4 total
  Time:    1m1.86s
Failed:    @openpost/web#check:typecheck
 ERROR  run failed: command  exited (1)`;

  assert.deepEqual(compactDiagnostics(["bun", "x", "turbo", "run"], output), [
    `1798681475505 ERROR "src/lib/card.svelte" 68:8 "Type 'string' is not assignable to type 'number'."`,
    "Failed:    @openpost/web#check:typecheck",
  ]);
});

test("a long failure keeps its first errors and its totals", () => {
  const output = Array.from({ length: 500 }, (_, index) => `error ${index}`).join("\n");

  const lines = compactDiagnostics(["bun", "check"], output);

  assert.equal(lines.length, 81);
  assert.equal(lines[0], "error 0");
  assert.equal(lines.at(-1), "error 499");
  assert.ok(lines.includes("… 420 more lines"));
});

test("the repro line repeats a step with its directory, settings, input and quoting", () => {
  const step = {
    argv: [
      "node",
      "-e",
      'process.stdin.on("data", (d) => console.log(process.env.MODE, process.argv[1], String(d).split("\\0").join("|")))',
      "it's one argument",
    ],
    cwd: "scripts",
    env: { MODE: "agent run" },
    input: "a file.ts\0(group)/+page.svelte\0",
  };
  const root = new URL("..", import.meta.url).pathname;

  const line = reproduceCommand(step, root);
  const result = spawnSync("bash", ["-c", line], { cwd: root, encoding: "utf8" });

  assert.equal(line.includes("\n"), false);
  assert.equal(result.stdout.trim(), "agent run it's one argument a file.ts|(group)/+page.svelte|");
});

const repro = (step) => reproduceCommand(step, new URL("..", import.meta.url).pathname);
const planSteps = (...request) =>
  resolvePlan(...request)
    .phases.flat()
    .flatMap((stage) => stage.steps);

test("a step the task runner carries out itself is repeated with a root command", () => {
  for (const [step, expected] of [
    [{ type: "gofmt", directory: "apps/server", check: true }, "bun run format:check -- backend"],
    [{ type: "gofmt", directory: "apps/cli", check: true }, "bun run format:check -- cli"],
    [{ type: "gofmt", directory: "apps/cli", check: false }, "bun run format -- cli"],
    [{ type: "actionlint", version: "1.7.12" }, "bun run check -- workflows"],
    [{ type: "backend-build" }, "bun run build -- backend"],
    [{ type: "postgres-check" }, "bun scripts/test-postgres.mjs url"],
    [{ type: "task", task: "lint" }, "bun run lint"],
    [{ type: "task", task: "check", scope: "backend" }, "bun run check -- backend"],
  ]) {
    assert.equal(repro(step), expected);
  }
});

test("a test that needs the database is repeated through the task that starts it", () => {
  const backend = {
    type: "command",
    argv: ["go", "test", "-tags", "dev", "./internal/publisher", "./internal/worker"],
    cwd: "apps/server",
    useTestPostgresEnv: true,
  };
  assert.equal(repro(backend), "bun run test -- backend ./internal/publisher ./internal/worker");
  assert.equal(
    repro({ ...backend, argv: ["go", "test", "-tags", "dev", "-run", "TestA|TestB", "./..."] }),
    "bun run test -- backend -run 'TestA|TestB' ./...",
  );
  // Without a database the plain command is enough.
  assert.equal(
    repro({ ...backend, useTestPostgresEnv: undefined }),
    "cd apps/server && go test -tags dev ./internal/publisher ./internal/worker",
  );

  const browser = planSteps("test", "e2e-app", ["tests/app/theme.spec.ts", "--grep", "two words"]);
  assert.equal(
    repro(browser.at(-1)),
    "bun run test -- e2e-app tests/app/theme.spec.ts --grep 'two words'",
  );
});

test("every step of the real plans that is not a plain command has a repro that contains it", () => {
  const plans = [
    ["preflight"],
    ["verify"],
    ["check"],
    ["lint"],
    ["format"],
    ["format:check"],
    ["build"],
    ["test"],
    ["test", "e2e-app"],
    ["test", "backend", ["./internal/publisher"]],
  ];
  const special = plans
    .flatMap((request) => planSteps(...request))
    .filter((step) => !step.argv || step.useTestPostgresEnv);
  assert.deepEqual([...new Set(special.map((step) => step.type))].sort(), [
    "actionlint",
    "backend-build",
    "command",
    "gofmt",
    "postgres-check",
    "task",
  ]);

  for (const step of special) {
    if (step.type === "postgres-check") continue;
    const [, task, scope, ...args] = repro(step)
      .replace(/^bun /u, "")
      .replace(" -- ", " ")
      .split(" ");
    const repeated = planSteps(task, scope, args);
    if (step.type === "task") assert.ok(repeated.length > 0, repro(step));
    else
      assert.ok(
        repeated.some((other) => isDeepStrictEqual(other, step)),
        repro(step),
      );
  }
});
