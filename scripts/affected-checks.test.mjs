import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { affectedSelection } from "./affected-checks.mjs";
import { affectedPlan } from "./tasks.mjs";

function emptyRepository() {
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
  return { root, git, write };
}

// A miniature repository whose maintained paths are all owned by the release
// surface manifest, so a real release range can be routed deterministically.
function fixtureRepository() {
  const { root, git, write } = emptyRepository();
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
  const { root, git, write } = emptyRepository();
  t.after(() => rmSync(root, { recursive: true, force: true }));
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

// Two apps, a shared package and a server, committed and clean.
const sharedVideo = "tests/app/fixtures/product-screenshots/study-sos-demo.mp4";

function fastRepository(t) {
  const { root, git, write } = emptyRepository();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(
    "config/release-surfaces.json",
    JSON.stringify({
      schema_version: 1,
      surfaces: {
        repository: {
          description: "Everything else",
          prefixes: ["apps/", "packages/", "scripts/", "tests/", ".github/"],
        },
        delivery: { description: "Manifest", paths: ["config/release-surfaces.json"] },
      },
    }),
  );
  const manifest = (name, dependencies = {}) => JSON.stringify({ name, dependencies });
  const workspace = (...names) => Object.fromEntries(names.map((name) => [name, "workspace:*"]));
  write("packages/text/package.json", manifest("@openpost/text"));
  write("packages/text/src/index.ts", "export const count = 1;\n");
  write("packages/ui/package.json", manifest("@openpost/ui", workspace("@openpost/text")));
  write("apps/docs/package.json", manifest("@openpost/docs", workspace("@openpost/ui")));
  write("packages/query-catalog/package.json", manifest("@openpost/query-catalog"));
  write(
    "apps/web/package.json",
    manifest(
      "@openpost/web",
      workspace("@openpost/text", "@openpost/ui", "@openpost/query-catalog"),
    ),
  );
  write(
    "apps/web/turbo.json",
    JSON.stringify({
      tasks: {
        "check:typecheck": {},
        "check:kernel": {
          inputs: [
            "$TURBO_ROOT$/scripts/generate-kernel.mjs",
            "src/lib/kernel/**",
            "!src/lib/kernel/**/*.test.ts",
          ],
        },
      },
    }),
  );
  write(
    "apps/web/src/app.d.ts",
    "declare global {\n  interface Window { marker: string }\n}\nexport {};\n",
  );
  write("apps/web/src/lib/shared.ts", "export const shared = 1;\n");
  write("apps/web/src/lib/own.ts", "export const own = 1;\n");
  write("apps/web/src/lib/own.test.ts", 'import "./own.ts";\n');
  write("apps/web/src/lib/kernel/add.ts", "export const add = 1;\n");
  write("apps/web/src/lib/kernel/add.test.ts", 'import "./add.ts";\n');
  write("apps/marketing/package.json", manifest("@openpost/site", workspace("@openpost/web")));
  write("apps/marketing/src/page.ts", 'import "#lib/shared.ts";\n');
  write("apps/ui-site/package.json", manifest("@openpost/ui-site", workspace("@openpost/web")));
  write("apps/ui-site/src/page.ts", 'import "@openpost/web/lib/shared.ts";\n');
  write("scripts/generate-kernel.mjs", "export {};\n");
  write("scripts/lonely.mjs", "export {};\n");
  write(sharedVideo, "video\n");
  write(".github/workflows/lint.yml", "on: push\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "chore: fixture base");
  const select = (files, ...flags) => {
    git("checkout", "--quiet", "--", ".");
    git("clean", "-fdq");
    for (const file of [files].flat()) write(file, "export const edited = 2;\n");
    return affectedSelection(flags, root);
  };
  return { root, git, write, select };
}

test("fast mode checks a site only when it reaches the changed file", (t) => {
  const { select } = fastRepository(t);

  const own = select("apps/web/src/lib/own.ts", "--fast");
  assert.deepEqual(own.reasons, []);
  assert.deepEqual(own.scopes, ["frontend"]);
  assert.deepEqual(own.focus.web.serverBunEligible, ["apps/web/src/lib/own.test.ts"]);

  const shared = select("apps/web/src/lib/shared.ts", "--fast");
  assert.deepEqual(shared.scopes, ["frontend", "marketing", "ui-site"]);

  // The release gate keeps assuming that both sites can read any web file.
  const release = select("apps/web/src/lib/own.ts");
  assert.deepEqual(release.scopes, ["frontend", "marketing", "ui-site"]);
  assert.equal(release.focus, undefined);
});

test("fast mode leaves documentation out when it only uses the package indirectly", (t) => {
  const { select } = fastRepository(t);

  assert.ok(select("packages/text/src/index.ts").scopes.includes("docs"));
  const fast = select("packages/text/src/index.ts", "--fast");
  assert.deepEqual(fast.reasons, []);
  assert.deepEqual(fast.scopes, ["frontend", "marketing", "ui-site"]);
  assert.deepEqual(fast.focus.packages, ["text"]);
});

test("fast mode runs the web app's complete type check for a shared package", (t) => {
  const { select } = fastRepository(t);
  const commands = (files) => {
    const selection = select(files, "--fast");
    assert.deepEqual(selection.reasons, []);
    return affectedPlan(selection)
      .phases.flat()
      .flatMap((stage) => stage.steps)
      .map((step) => step.argv?.join(" ") ?? step.type);
  };
  const complete = (command) => command.includes("@openpost/web#check:typecheck");

  for (const files of [
    "packages/ui/src/lib/components/button/button.svelte",
    "packages/query-catalog/src/inbox.ts",
    ["packages/query-catalog/src/inbox.ts", "apps/web/src/lib/own.ts"],
  ]) {
    assert.ok(commands(files).some(complete), [files].flat().join(", "));
  }
  // The web app's own TypeScript keeps the quick one.
  const own = commands("apps/web/src/lib/own.ts");
  assert.ok(own.some((command) => /^bun check .*\.\/src\/lib\/own\.ts/u.test(command)));
  assert.ok(!own.some(complete));

  // Ambient declarations affect consumers that never import them, so they need the full type check.
  const ambient = commands("apps/web/src/app.d.ts");
  assert.ok(ambient.some(complete));
  assert.ok(!ambient.some((command) => command.startsWith("bun check")));
});

test("fast mode notes deferred Go dependent tests and indirect importer types", (t) => {
  const { root, write } = fastRepository(t);
  write("apps/server/internal/text/text.go", "package text\n");
  const bin = mkdtempSync(path.join(tmpdir(), "openpost-fake-go-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(
    path.join(bin, "go"),
    [
      "#!/bin/sh",
      "printf 'example.com/server\\texample.com/server/internal/text\\t\\t,\\n'",
      "printf 'example.com/server\\texample.com/server/internal/publisher\\texample.com/server/internal/text\\t,\\n'",
      "printf 'example.com/server\\texample.com/server/internal/worker\\texample.com/server/internal/publisher\\t,\\n'",
    ].join("\n") + "\n",
    { mode: 0o755 },
  );
  const script = `
    import { affectedSelection } from ${JSON.stringify(path.resolve(import.meta.dirname, "affected-checks.mjs"))};
    console.log(JSON.stringify(affectedSelection(["--fast"], ${JSON.stringify(root)})));
  `;
  const result = spawnSync(process.execPath, ["--no-env-file", "-e", script], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.fallback, false);
  assert.ok(
    plan.omitted.includes(
      "tests of Go packages that depend on the change, and types of Go packages that import it only indirectly",
    ),
    plan.omitted.join("; "),
  );
});

test("fast mode selects a generated-file check from the inputs Turbo hashes for it", (t) => {
  const { select } = fastRepository(t);
  const checks = (file) => select(file, "--fast").focus.webChecks;

  assert.deepEqual(checks("apps/web/src/lib/kernel/add.ts"), ["check:kernel"]);
  assert.deepEqual(checks("scripts/generate-kernel.mjs"), ["check:kernel"]);
  assert.deepEqual(checks("apps/web/src/lib/kernel/add.test.ts"), []);
});

test("fast mode runs the full preflight for whatever it cannot narrow", (t) => {
  const { select } = fastRepository(t);

  for (const [file, reason] of [
    ["apps/web/vite.config.ts", /configuration "apps\/web\/vite\.config\.ts"/u],
    ["apps/web/package.json", /configuration/u],
    [".github/workflows/lint.yml", /configuration/u],
    ["scripts/lonely.mjs", /no focused check owns "scripts\/lonely\.mjs"/u],
    ["elsewhere/file.ts", /unclassified path|release ownership/u],
    // The fixture has no Go module, so its package graph cannot be read.
    ["apps/server/internal/text/text.go", /change graph unavailable/u],
  ]) {
    const plan = select(file, "--fast");
    assert.equal(plan.fallback, true, file);
    assert.match(plan.reasons.join("; "), reason);
    assert.equal(plan.focus, null, file);
  }
  assert.deepEqual(select("apps/web/src/lib/own.ts", "--fast", "--full").reasons, [
    "full preflight requested",
  ]);
});

test("fast mode runs the full preflight for the shared video, whatever changed beside it", (t) => {
  const { select } = fastRepository(t);

  for (const files of [[sharedVideo], [sharedVideo, "apps/web/src/lib/own.ts"]]) {
    const plan = select(files, "--fast");
    assert.match(plan.reasons.join("; "), /the web app reads a changed fixture/u);
    assert.equal(plan.focus, null);
  }
});

test("changed files are grouped by the linter that owns them", (t) => {
  const { git, root, select } = fastRepository(t);

  const plan = select([
    "apps/web/src/lib/own.ts",
    "apps/web/src/lib/card.svelte",
    "apps/marketing/src/page.ts",
    "apps/server/internal/text/a.go",
    "apps/server/internal/text/b.go",
    "apps/cli/main.go",
  ]);
  assert.deepEqual(plan.lintFiles, {
    web: ["src/lib/card.svelte", "src/lib/own.ts"],
    webSvelte: ["src/lib/card.svelte"],
    sites: ["apps/marketing/src/page.ts"],
    server: ["./internal/text"],
    cli: ["."],
  });

  git("rm", "--quiet", "--force", "apps/web/src/lib/own.ts");
  assert.deepEqual(affectedSelection([], root).lintFiles.web, ["src/lib/card.svelte"]);
});

test("a clean checkout says when its work is already committed", (t) => {
  const { root, git, write } = fastRepository(t);
  assert.equal(affectedSelection([], root).hint, null);

  git("update-ref", "refs/remotes/origin/main", "HEAD");
  assert.equal(affectedSelection([], root).hint, null);

  write("apps/web/src/lib/own.ts", "export const own = 2;\n");
  assert.equal(affectedSelection([], root).hint, undefined);
  git("commit", "--quiet", "-am", "feat: change");
  assert.match(
    affectedSelection([], root).hint,
    /^HEAD has 1 commit ahead of origin\/main; pass --base origin\/main/u,
  );
});
