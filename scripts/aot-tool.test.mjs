import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { artifactPath, compileTool, packageVersion } from "./aot-tool.mjs";

const root = path.resolve(import.meta.dirname, "..");

test("artifactPath keys AOT programs by package version, Bun version, OS and arch", () => {
  const first = artifactPath("openapi-typescript", {
    cacheDir: "/tmp/aot",
    pkgVersion: "7.13.0",
    bunVersion: "1.5.0",
    platform: "darwin",
    arch: "arm64",
  });
  const upgraded = artifactPath("openapi-typescript", {
    cacheDir: "/tmp/aot",
    pkgVersion: "7.13.0",
    bunVersion: "1.5.1",
    platform: "darwin",
    arch: "arm64",
  });
  assert.equal(first, "/tmp/aot/openapi-typescript-bun1.5.0-v7.13.0-darwin-arm64.aot");
  assert.notEqual(first, upgraded);
});

test("openapi-typescript compiles to an AOT program and verifies the OpenAPI schema", () => {
  assert.ok(packageVersion("openapi-typescript", root));
  const program = compileTool("openapi-typescript");
  assert.ok(existsSync(program), `expected AOT artifact at ${program}`);
  const result = spawnSync(
    process.execPath,
    [
      "scripts/aot-tool.mjs",
      "openapi-typescript",
      "apps/web/openapi.json",
      "-o",
      "packages/api-contract/src/schema.d.ts",
      "--check",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
