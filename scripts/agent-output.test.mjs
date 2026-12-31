import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { agentCommand, compactDiagnostics, reproduceCommand } from "./agent-output.mjs";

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
