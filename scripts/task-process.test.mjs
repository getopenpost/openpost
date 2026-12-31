import assert from "node:assert/strict";
import test from "node:test";

import { spawnTaskProcess } from "./task-process.mjs";

test("a finished step keeps its own status and passes on what it printed", async () => {
  let output = "";
  const run = (script) =>
    spawnTaskProcess(["sh", "-c", script], { onOutput: (text) => (output += text) });

  assert.equal(await run("echo out; echo err >&2"), 0);
  assert.equal(await run("exit 3"), 3);
  assert.match(output, /out/u);
  assert.match(output, /err/u);
});
