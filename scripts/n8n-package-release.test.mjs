import assert from "node:assert/strict";
import test from "node:test";

import { assessPackageVersionChange } from "./n8n-package-release.mjs";
import { resolveN8nWorkflowPeer } from "./verify-published-n8n-package.mjs";

test("n8n compiler-excluded test files do not require a package version increase", () => {
  for (const testFile of [
    "packages/n8n-nodes-openpost/test/OpenPost.node.test.ts",
    "packages/n8n-nodes-openpost/test/unit/helper.ts",
    "packages/n8n-nodes-openpost/test/package-contract.test.ts",
  ]) {
    assert.deepEqual(
      assessPackageVersionChange({
        changedFiles: [testFile],
        currentVersion: "0.1.0",
        previousVersion: "0.1.0",
      }),
      { changed: false, initial: false, version: "0.1.0" },
      testFile,
    );
  }
});

test("n8n production, build configuration, README, and non-excluded test-looking files stay publishable", () => {
  for (const changedFile of [
    "packages/n8n-nodes-openpost/nodes/OpenPost/OpenPost.node.ts",
    "packages/n8n-nodes-openpost/credentials/OpenPostApi.credentials.ts",
    "packages/n8n-nodes-openpost/tsconfig.json",
    "packages/n8n-nodes-openpost/README.md",
    "packages/n8n-nodes-openpost/tests/helper.ts",
    "packages/n8n-nodes-openpost/test-helper.ts",
  ]) {
    assert.throws(
      () =>
        assessPackageVersionChange({
          changedFiles: [changedFile],
          currentVersion: "0.1.0",
          previousVersion: "0.1.0",
        }),
      /must increase the package version/u,
      changedFile,
    );
  }
});

test("n8n mixed test-only and publishable changes still require a higher version", () => {
  for (const changedFiles of [
    [
      "packages/n8n-nodes-openpost/test/unit/helper.ts",
      "packages/n8n-nodes-openpost/tsconfig.json",
    ],
    ["packages/n8n-nodes-openpost/test/unit/helper.ts", "packages/n8n-nodes-openpost/README.md"],
    // `--no-renames` reports both sides of a rename; the production side remains publishable.
    [
      "packages/n8n-nodes-openpost/test/legacy.test.ts",
      "packages/n8n-nodes-openpost/nodes/OpenPost/OpenPost.node.ts",
    ],
  ]) {
    assert.throws(
      () =>
        assessPackageVersionChange({
          changedFiles,
          currentVersion: "0.1.0",
          previousVersion: "0.1.0",
        }),
      /must increase the package version/u,
      changedFiles.join(", "),
    );
  }
});

test("n8n verification resolves the exact n8n-workflow peer for npm 11 and npm 12 view output", () => {
  assert.equal(
    resolveN8nWorkflowPeer("2.35.7", {
      runView: (spec, field) => {
        assert.equal(spec, "n8n@2.35.7");
        assert.equal(field, "dependencies.n8n-workflow");
        return JSON.stringify("2.35.3");
      },
    }),
    "n8n-workflow@2.35.3",
  );
  assert.equal(
    resolveN8nWorkflowPeer("2.35.7", {
      runView: () => JSON.stringify(["2.35.3"]),
    }),
    "n8n-workflow@2.35.3",
  );
  assert.throws(
    () =>
      resolveN8nWorkflowPeer("2.35.7", {
        runView: () => JSON.stringify(""),
      }),
    /did not declare a dependencies\.n8n-workflow version/u,
  );
});
