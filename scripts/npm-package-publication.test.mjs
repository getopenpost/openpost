import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  assessRegistryVersion,
  assessVersionChange,
  splitPackageSpec,
  verifyPublishedPackage,
} from "./npm-package-publication.mjs";

test("version policy allows initial release, requires higher stable versions, and ignores non-publishable changes", () => {
  const base = {
    label: "example",
    directory: "packages/example",
    isPublishable: (file) => file.startsWith("packages/example/"),
  };
  assert.deepEqual(
    assessVersionChange({
      ...base,
      changedFiles: ["packages/example/package.json"],
      currentVersion: "0.1.0",
      previousVersion: null,
    }),
    { changed: true, initial: true, version: "0.1.0" },
  );
  assert.deepEqual(
    assessVersionChange({
      ...base,
      changedFiles: ["packages/example/src/index.ts"],
      currentVersion: "0.2.0",
      previousVersion: "0.1.9",
    }),
    { changed: true, initial: false, version: "0.2.0" },
  );
  assert.deepEqual(
    assessVersionChange({
      ...base,
      changedFiles: ["apps/server/go.mod"],
      currentVersion: "0.1.0",
      previousVersion: "0.1.0",
    }),
    { changed: false, initial: false, version: "0.1.0" },
  );
  assert.throws(
    () =>
      assessVersionChange({
        ...base,
        changedFiles: ["packages/example/README.md"],
        currentVersion: "0.1.0",
        previousVersion: "0.1.0",
      }),
    /must increase the package version/u,
  );
  assert.throws(
    () =>
      assessVersionChange({
        ...base,
        changedFiles: ["packages/example/package.json"],
        currentVersion: "0.1.0-beta.1",
        previousVersion: null,
      }),
    /stable semantic version/u,
  );
  assert.throws(
    () =>
      assessVersionChange({
        ...base,
        changedFiles: ["packages/example/package.json"],
        currentVersion: "0.1.0",
        previousVersion: "0.2.0",
      }),
    /must be higher/u,
  );
});

test("registry reconciliation distinguishes absent, matching, and conflict", () => {
  assert.deepEqual(assessRegistryVersion({ localIntegrity: "sha512-a", metadata: null }), {
    state: "absent",
  });
  assert.deepEqual(
    assessRegistryVersion({ localIntegrity: "sha512-a", metadata: { integrity: "sha512-a" } }),
    { state: "matching" },
  );
  assert.deepEqual(
    assessRegistryVersion({ localIntegrity: "sha512-a", metadata: { integrity: "sha512-b" } }),
    { state: "conflict", publishedIntegrity: "sha512-b" },
  );
});

test("package specs split at the version separator, including scoped names", () => {
  assert.deepEqual(splitPackageSpec("@getopenpost/sdk@1.2.3"), {
    name: "@getopenpost/sdk",
    version: "1.2.3",
  });
  assert.deepEqual(splitPackageSpec("left-pad@1.3.0"), { name: "left-pad", version: "1.3.0" });
});

// npm can serve a new version minutes after accepting it. Every release script
// must wait out the same delay before declaring a failed publish lost.
const releases = [
  {
    script: "./npm-package-release.mjs",
    args: ["--package", "packages/sdk"],
    directory: "packages/sdk",
  },
  { script: "./n8n-package-release.mjs", args: [], directory: "packages/n8n-nodes-openpost" },
];

for (const { script, args, directory } of releases) {
  test(`${script} reconciles a failed publish that becomes readable after three minutes`, () => {
    const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), "openpost-registry-delay-"));
    const manifest = JSON.parse(
      readFileSync(new URL(`../${directory}/package.json`, import.meta.url), "utf8"),
    );
    const metadata = JSON.stringify({
      name: manifest.name,
      version: manifest.version,
      "dist.integrity": "sha512-matching-package",
    });
    try {
      writeFileSync(path.join(temporaryDirectory, "elapsed"), "0");
      writeFileSync(
        path.join(temporaryDirectory, "npm"),
        `#!/bin/sh
case "$1" in
  pack) echo '[{"filename":"package.tgz","integrity":"sha512-matching-package"}]' ;;
  publish) echo publish >> "$REGISTRY_FIXTURE/publishes"; exit 1 ;;
  view)
    elapsed=$(cat "$REGISTRY_FIXTURE/elapsed")
    if [ "$elapsed" -ge 180 ]; then
      echo '${metadata}'
    else
      echo 'E404 Not Found' >&2
      exit 1
    fi ;;
  *) exit 99 ;;
esac
`,
        { mode: 0o700 },
      );
      writeFileSync(
        path.join(temporaryDirectory, "sleep"),
        `#!/bin/sh
elapsed=$(cat "$REGISTRY_FIXTURE/elapsed")
echo "$((elapsed + $1))" > "$REGISTRY_FIXTURE/elapsed"
`,
        { mode: 0o700 },
      );
      const result = spawnSync(
        "node",
        [fileURLToPath(new URL(script, import.meta.url)), "publish", ...args],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${temporaryDirectory}${path.delimiter}${process.env.PATH}`,
            REGISTRY_FIXTURE: temporaryDirectory,
            GITHUB_OUTPUT: path.join(temporaryDirectory, "output"),
          },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      const outputs = readFileSync(path.join(temporaryDirectory, "output"), "utf8");
      assert.match(outputs, /integrity=sha512-matching-package/u);
      assert.match(outputs, /published=false/u);
      assert.equal(readFileSync(path.join(temporaryDirectory, "publishes"), "utf8"), "publish\n");
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });
}

test("a new version whose signatures are not readable yet is checked again until they are", async () => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), "openpost-registry-signatures-"));
  const searchPath = process.env.PATH;
  try {
    writeFileSync(path.join(fixture, "elapsed"), "0");
    writeFileSync(
      path.join(fixture, "npm"),
      `#!/bin/sh
case "$1" in
  install) mkdir -p node_modules/late && echo '{"version":"1.2.3"}' > node_modules/late/package.json ;;
  audit) [ "$(cat "${fixture}/elapsed")" -ge 60 ] ;;
  view) echo '"sha512-late"' ;;
  *) exit 99 ;;
esac
`,
      { mode: 0o700 },
    );
    writeFileSync(
      path.join(fixture, "sleep"),
      `#!/bin/sh
echo "$(($(cat "${fixture}/elapsed") + $1))" > "${fixture}/elapsed"
`,
      { mode: 0o700 },
    );
    process.env.PATH = `${fixture}${path.delimiter}${searchPath}`;
    const verify = (propagation) =>
      verifyPublishedPackage({
        packageSpec: "late@1.2.3",
        expectedIntegrity: "sha512-late",
        smoke: () => {},
        propagation,
      });
    await assert.rejects(verify({ timeoutSeconds: 20, intervalSeconds: 5 }), /audit signatures/u);
    await verify();
    assert.equal(readFileSync(path.join(fixture, "elapsed"), "utf8").trim(), "60");
  } finally {
    process.env.PATH = searchPath;
    rmSync(fixture, { recursive: true, force: true });
  }
});
