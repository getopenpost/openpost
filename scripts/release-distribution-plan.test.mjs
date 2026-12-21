import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { distributionPlan } from "./release-distribution-plan.mjs";

test("selects independent packages and shared build inputs", () => {
  expect(distributionPlan(["apps/server/main.go", "scripts/release-notes.mjs"])).toEqual({
    sdk: false,
    n8n: false,
    cli: false,
  });
  expect(distributionPlan(["packages/sdk/src/index.ts"])).toEqual({
    sdk: true,
    n8n: false,
    cli: false,
  });
  expect(distributionPlan(["packages/n8n-nodes-openpost/nodes/a.ts"])).toEqual({
    sdk: false,
    n8n: true,
    cli: false,
  });
  expect(distributionPlan(["apps/cli/cmd/openpost/main.go"])).toEqual({
    sdk: false,
    n8n: false,
    cli: true,
  });
  expect(distributionPlan(["bun.lock"])).toEqual({ sdk: true, n8n: true, cli: false });
  expect(distributionPlan(["apps/web/openapi.json"])).toEqual({ sdk: true, n8n: true, cli: true });
  expect(distributionPlan(["scripts/verify-published-npm-package.mjs"])).toEqual({
    sdk: true,
    n8n: false,
    cli: false,
  });
});

test("mobile inputs include every declared local package and dependency lock", async () => {
  const { mobileChanged, mobileReleasePaths } = await import("./release-distribution-plan.mjs");
  const manifest = await Bun.file("apps/mobile/package.json").json();
  for (const value of Object.values({ ...manifest.dependencies, ...manifest.devDependencies })) {
    if (value.startsWith("file:../../packages/"))
      expect(mobileReleasePaths).toContain(value.slice("file:../../".length));
  }
  for (const input of [...mobileReleasePaths, "packages/platform-text/src/text.ts"])
    expect(mobileChanged([input])).toBe(true);
  expect(mobileChanged([".github/workflows/release.yml", "apps/server/main.go"])).toBe(false);
});

test("CLI writes --json-file while emitting key=value outputs in one pass", () => {
  const directory = mkdtempSync(join(tmpdir(), "openpost-dist-plan-"));
  const jsonPath = join(directory, "plan.json");
  try {
    const result = Bun.spawnSync([
      process.execPath,
      "scripts/release-distribution-plan.mjs",
      "HEAD",
      "HEAD",
      "--json-file",
      jsonPath,
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe("sdk=false\nn8n=false\ncli=false");
    expect(JSON.parse(readFileSync(jsonPath, "utf8"))).toEqual({
      sdk: false,
      n8n: false,
      cli: false,
      mobile: false,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
