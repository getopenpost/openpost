import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

test("a surviving descendant holding a pipe open does not keep the runner alive past the drain deadline", async (t) => {
  const pidFile = path.join(
    tmpdir(),
    `openpost-task-process-sleeper-${process.pid}-${Date.now()}.pid`,
  );
  t.after(() => {
    try {
      const pgid = Number(readFileSync(pidFile, "utf8").trim());
      if (Number.isInteger(pgid) && pgid > 0) process.kill(-pgid, "SIGKILL");
    } catch {
      // Process group already exited.
    }
    rmSync(pidFile, { force: true });
  });
  const script = `echo $$ > ${JSON.stringify(pidFile)}; (sleep 5; echo late) & echo early; exit 1`;
  const runner = `
    import { spawnTaskProcess } from ${JSON.stringify(path.resolve(import.meta.dirname, "task-process.mjs"))};
    let captured = "";
    const status = await spawnTaskProcess(
      ["sh", "-c", ${JSON.stringify(script)}],
      { drainTimeoutMs: 150, onOutput: (text) => (captured += text) },
    );
    console.log(JSON.stringify({ status, captured: captured.trim() }));
  `;
  const started = performance.now();
  const child = spawn(process.execPath, ["--no-env-file", "-e", runner], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));

  const code = await new Promise((resolve) => child.on("close", resolve));
  const elapsedMs = performance.now() - started;

  assert.equal(code, 0, stderr);
  assert.deepEqual(JSON.parse(stdout.trim()), { status: 1, captured: "early" });
  assert.ok(elapsedMs < 2_500, `runner waited ${Math.round(elapsedMs)}ms for the descendant`);
});
