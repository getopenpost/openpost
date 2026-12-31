import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";

import { spawnTaskProcess } from "./task-process.mjs";

// Turbo behaves like this: told to stop, it leaves with a success status.
const politeChild = ["sh", "-c", 'trap "exit 0" TERM; echo ready; while :; do sleep 0.05; done'];

test("a step stopped by another one's failure does not count as passed", async () => {
  const controller = new AbortController();

  const status = await spawnTaskProcess(
    politeChild,
    { onOutput: (text) => text.includes("ready") && controller.abort() },
    controller.signal,
  );

  assert.notEqual(status, 0);
});

test("a step stopped with its runner does not count as passed", async () => {
  const runner = `
    import { spawnTaskProcess } from ${JSON.stringify(path.resolve(import.meta.dirname, "task-process.mjs"))};
    const status = await spawnTaskProcess(${JSON.stringify(politeChild)}, {});
    console.log("status " + status);
  `;
  const child = spawn("bun", ["-e", runner], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
    if (String(chunk).includes("ready")) child.kill("SIGTERM");
  });

  const code = await new Promise((resolve) => child.on("close", resolve));

  assert.equal(output.includes("status 0"), false, output);
  assert.notEqual(code, 0);
});

test("a finished step keeps its own status and passes on what it printed", async () => {
  let output = "";
  const run = (script) =>
    spawnTaskProcess(["sh", "-c", script], { onOutput: (text) => (output += text) });

  assert.equal(await run("echo out; echo err >&2"), 0);
  assert.equal(await run("exit 3"), 3);
  assert.match(output, /out/u);
  assert.match(output, /err/u);
});
