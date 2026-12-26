import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { affectedSelection } from "./affected-checks.mjs";

// A miniature repository whose maintained paths are all owned by the release
// surface manifest, so a real release range can be routed deterministically.
function fixtureRepository() {
  const root = mkdtempSync(path.join(tmpdir(), "openpost-affected-checks-"));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    });
  git("init", "--quiet");
  git("config", "user.email", "affected-checks-test@openpost.local");
  git("config", "user.name", "OpenPost Affected Checks Test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", "/dev/null");
  const write = (file, contents) => {
    mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(root, file), contents);
  };
  write(
    "config/release-surfaces.json",
    JSON.stringify({
      schema_version: 1,
      surfaces: {
        application: { description: "Server application", prefixes: ["apps/server/"] },
        browser: { description: "Application browser suite", prefixes: ["tests/app/"] },
        tooling: { description: "Repository scripts", prefixes: ["scripts/"] },
        sdk: { description: "Published SDK", prefixes: ["packages/sdk/"] },
        "release-notes": { description: "Changelog fragments", prefixes: ["docs/changes/"] },
        ownership: {
          description: "Release ownership and the dependency lock",
          paths: ["config/release-surfaces.json", "bun.lock"],
        },
      },
    }),
  );
  write("apps/server/main.go", "package main\n");
  write("packages/sdk/package.json", '{\n  "name": "@fixture/sdk"\n}\n');
  write("packages/sdk/src/index.ts", "export {};\n");
  write("docs/changes/README.md", "# Changes fragments\n");
  write("bun.lock", "{}\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "chore: fixture base");
  git("tag", "v9.3.1");

  const change = (file, contents) => write(file, contents);
  change("apps/server/internal/providerlimits/x.go", "package providerlimits\n");
  change("scripts/example.mjs", "export {};\n");
  change("scripts/example.test.mjs", 'import test from "node:test";\n');
  change("packages/sdk/src/client.ts", "export {};\n");
  change("tests/app/fixtures/product-screenshots/study-sos-demo.mp4", "updated video");
  change("docs/changes/123.md", "### Fixed\n\n- Fixture fix.\n");
  return root;
}

test("routes a release range to scoped checks without blanket fallback", (t) => {
  const root = fixtureRepository();
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const plan = affectedSelection(["--base", "v9.3.1"], root);

  assert.deepEqual(plan.reasons, []);
  assert.equal(plan.fallback, false);
  assert.deepEqual(
    plan.files,
    [
      "apps/server/internal/providerlimits/x.go",
      "docs/changes/123.md",
      "packages/sdk/src/client.ts",
      "scripts/example.mjs",
      "scripts/example.test.mjs",
      "tests/app/fixtures/product-screenshots/study-sos-demo.mp4",
    ].sort(),
  );
  assert.deepEqual(plan.scopes, ["backend", "frontend"]);
  assert.deepEqual(plan.goPackages, ["./internal/providerlimits"]);
  assert.deepEqual(plan.extraChecks, ["changelog", "contracts", "npm-packages", "provider-facts"]);
  assert.deepEqual(plan.scriptTests, ["scripts/example.test.mjs"]);
});

test("repository-wide files require the full preflight fallback", (t) => {
  const root = fixtureRepository();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "bun.lock"), '{\n  "packages": {}\n}\n');

  const plan = affectedSelection(["--base", "v9.3.1"], root);

  assert.equal(plan.fallback, true);
  assert.ok(
    plan.reasons.some((reason) => reason.includes('full preflight required for "bun.lock"')),
    plan.reasons.join("; "),
  );
});

test("routes ui-site, shared UI/dither packages, and web source changes to ui-site", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "openpost-affected-ui-site-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    });
  git("init", "--quiet");
  git("config", "user.email", "affected-checks-test@openpost.local");
  git("config", "user.name", "OpenPost Affected Checks Test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", "/dev/null");
  const write = (file, contents) => {
    mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(root, file), contents);
  };
  write(
    "config/release-surfaces.json",
    JSON.stringify({
      schema_version: 1,
      surfaces: {
        application: { description: "App and packages", prefixes: ["apps/web/", "packages/"] },
        "ui-site": { description: "UI site", prefixes: ["apps/ui-site/"] },
        delivery: { description: "Manifest", paths: ["config/release-surfaces.json"] },
      },
    }),
  );
  write("packages/dither/package.json", JSON.stringify({ name: "@openpost/dither" }));
  write("packages/dither/src/index.ts", "export {};\n");
  write(
    "packages/ui/package.json",
    JSON.stringify({ name: "@openpost/ui", dependencies: { "@openpost/dither": "workspace:*" } }),
  );
  write("packages/ui/src/index.ts", "export {};\n");
  write(
    "apps/web/package.json",
    JSON.stringify({ name: "@openpost/web", dependencies: { "@openpost/ui": "workspace:*" } }),
  );
  write("apps/web/src/routes/+page.svelte", "<p>app</p>\n");
  write(
    "apps/ui-site/package.json",
    JSON.stringify({
      name: "@openpost/ui-site",
      dependencies: {
        "@openpost/dither": "workspace:*",
        "@openpost/ui": "workspace:*",
        "@openpost/web": "workspace:*",
      },
    }),
  );
  write("apps/ui-site/src/routes/(site)/+page.svelte", "<p>ui</p>\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "chore: fixture base");
  git("tag", "v1.0.0");

  write("apps/ui-site/src/routes/(site)/+page.svelte", "<p>ui updated</p>\n");
  let plan = affectedSelection(["--base", "v1.0.0"], root);
  assert.equal(plan.fallback, false);
  assert.deepEqual(plan.scopes, ["ui-site"]);

  git("checkout", "--", ".");
  write("packages/ui/src/index.ts", "export const a = 1;\n");
  plan = affectedSelection(["--base", "v1.0.0"], root);
  assert.equal(plan.fallback, false);
  assert.ok(plan.scopes.includes("ui-site"));
  assert.ok(plan.scopes.includes("frontend"));

  git("checkout", "--", ".");
  write("packages/dither/src/index.ts", "export const b = 2;\n");
  plan = affectedSelection(["--base", "v1.0.0"], root);
  assert.equal(plan.fallback, false);
  assert.ok(plan.scopes.includes("ui-site"));

  git("checkout", "--", ".");
  write("apps/web/src/routes/+page.svelte", "<p>app updated</p>\n");
  plan = affectedSelection(["--base", "v1.0.0"], root);
  assert.equal(plan.fallback, false);
  assert.deepEqual(plan.scopes, ["frontend", "ui-site"]);
});
