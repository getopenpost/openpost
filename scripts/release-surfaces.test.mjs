import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  maintainedReleasePaths,
  readReleaseSurfaceManifest,
  readReleaseSurfaceManifestAtRevision,
  releaseSurfacePlan,
  validateReleaseSurfaceManifest,
} from "./release-surfaces.mjs";

const cleanGitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};

test("untracked maintained paths participate in the ownership gate", () => {
  const root = mkdtempSync(path.join(tmpdir(), "openpost-maintained-paths-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "ignore", env: cleanGitEnv });
  try {
    git("init", "--quiet");
    writeFileSync(path.join(root, ".gitignore"), "ignored.txt\n");
    writeFileSync(path.join(root, "tracked.txt"), "tracked");
    git("add", ".gitignore", "tracked.txt");
    writeFileSync(path.join(root, "new.txt"), "untracked");
    writeFileSync(path.join(root, "ignored.txt"), "ignored");
    const maintained = maintainedReleasePaths(root);
    assert.deepEqual(maintained, [".gitignore", "new.txt", "tracked.txt"]);
    const manifest = {
      schema_version: 1,
      surfaces: {
        delivery: {
          description: "Tracked inputs",
          paths: [".gitignore", "tracked.txt"],
        },
      },
    };
    assert.deepEqual(validateReleaseSurfaceManifest(manifest, maintained, root), [
      "unowned tracked path: new.txt",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a new unowned path fails closed", () => {
  const manifest = readReleaseSurfaceManifest();
  const problems = validateReleaseSurfaceManifest(manifest, [
    ...maintainedReleasePaths(),
    "new-release-root.txt",
  ]);
  assert.deepEqual(problems, ["unowned tracked path: new-release-root.txt"]);
});

test("removed paths retain their previous release surface", () => {
  const currentManifest = {
    schema_version: 1,
    surfaces: {
      documentation: {
        description: "Current documentation",
        paths: ["README.md"],
      },
    },
  };
  const previousManifest = {
    schema_version: 1,
    surfaces: {
      documentation: {
        description: "Previous documentation",
        paths: ["removed.md"],
      },
    },
  };

  assert.deepEqual(releaseSurfacePlan(["removed.md"], currentManifest, previousManifest), [
    {
      file: "removed.md",
      surfaces: ["documentation"],
      exemption: undefined,
    },
  ]);
});

test("release comparisons can read manifests before and after the repository move", () => {
  const root = mkdtempSync(path.join(tmpdir(), "openpost-release-history-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "ignore", env: cleanGitEnv });
  try {
    git("init", "--quiet");
    const manifest = { schema_version: 1, surfaces: { application: { prefixes: ["backend/"] } } };
    writeFileSync(path.join(root, "release-surfaces.json"), JSON.stringify(manifest));
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--quiet",
      "-m",
      "Original layout",
    );
    git("tag", "before-move");
    mkdirSync(path.join(root, "config"));
    git("mv", "release-surfaces.json", "config/release-surfaces.json");
    const moved = { schema_version: 1, surfaces: { application: { prefixes: ["apps/server/"] } } };
    writeFileSync(path.join(root, "config/release-surfaces.json"), JSON.stringify(moved));
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--quiet",
      "-m",
      "Grouped layout",
    );
    assert.deepEqual(readReleaseSurfaceManifestAtRevision("before-move", root), manifest);
    assert.deepEqual(readReleaseSurfaceManifestAtRevision("HEAD", root), moved);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
