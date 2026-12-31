import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { planCI } from "./ci-plan.mjs";
import { readReleaseSurfaceManifest } from "./release-surfaces.mjs";

const manifest = readReleaseSurfaceManifest();

test("changed files route to their CI paths", () => {
  const cases = [
    {
      name: "marketing illustrations and provenance rebuild the public site",
      files: ["assets/marketing/paper-plane.webp", "assets/marketing/paper-plane.webp.json"],
      on: ["marketing"],
      off: ["application", "frontend", "backend", "documentation", "image", "android"],
    },
    {
      name: "social artwork stays outside application builds",
      files: ["assets/social/openpost/banners/x-paper.png"],
      on: ["marketing"],
      off: ["application", "frontend", "backend", "documentation", "image", "android"],
    },
    {
      name: "shared product assets rebuild their consumers",
      files: ["assets/brand/icon.svg"],
      on: ["application", "frontend", "marketing", "documentation", "ui_site", "image"],
      off: ["backend", "android"],
    },
    {
      name: "UI site changes route only to ui_site",
      files: ["apps/ui-site/src/routes/(site)/+page.svelte"],
      on: ["ui_site"],
      off: ["application", "backend", "frontend", "marketing", "documentation", "image", "android"],
    },
    {
      name: "documentation-only changes",
      files: ["apps/docs/guide.md"],
      on: ["documentation"],
      off: ["backend", "frontend", "marketing", "image", "android"],
    },
    {
      name: "documentation catalogue changes",
      files: ["packages/social-images/src/docs-catalog.js"],
      on: ["documentation", "marketing"],
      off: [],
    },
    {
      name: "shared Agent-readable generator changes",
      files: ["scripts/generate-agent-surfaces.mjs"],
      on: ["documentation", "marketing"],
      off: [],
    },
    {
      name: "frontend changes",
      files: ["apps/web/src/routes/+page.svelte"],
      on: ["application", "frontend", "ui_site", "image"],
      off: ["android", "backend"],
    },
    {
      name: "shared video reaches web tests and both browser suites",
      files: ["tests/app/fixtures/product-screenshots/study-sos-demo.mp4"],
      on: ["application", "frontend", "marketing"],
      off: ["backend", "image", "android"],
    },
    {
      name: "application specs stay out of web component and marketing tests",
      files: ["tests/app/quick-trim.spec.ts"],
      on: ["application"],
      off: ["frontend", "marketing"],
    },
    {
      name: "standalone mobile changes",
      files: ["apps/mobile/src/app/(tabs)/drafts.tsx"],
      on: ["android"],
      off: ["frontend", "image"],
    },
    {
      name: "API contract changes also check mobile and CLI projections",
      files: ["apps/web/openapi.json"],
      on: ["android", "cli"],
      off: [],
    },
    {
      name: "shared Query packages",
      files: ["packages/api-contract/src/schema.d.ts", "packages/query-catalog/src/options.ts"],
      on: ["frontend", "android"],
      off: [],
    },
    {
      name: "shared native dithering",
      files: ["packages/dither/src/paint.ts"],
      on: ["android", "frontend"],
      off: [],
    },
    {
      name: "platform text package changes trigger frontend and marketing tests",
      files: ["packages/platform-text/src/index.ts"],
      on: ["frontend", "marketing", "android"],
      off: [],
    },
    {
      name: "video project package changes trigger frontend unit tests",
      files: ["packages/video-project/src/index.ts"],
      on: ["frontend", "android"],
      off: [],
    },
    {
      name: "marketing source edits trigger marketing tests without full frontend browser shards",
      files: ["apps/marketing/src/routes/tools/_lib/tool-utils.ts"],
      on: ["marketing"],
      off: ["application", "frontend", "backend", "documentation", "image", "android"],
    },
    {
      name: "n8n package changes",
      files: ["packages/n8n-nodes-openpost/README.md"],
      on: ["n8n"],
      off: [],
    },
    {
      name: "selected automation generator changes",
      files: ["scripts/generate-selected-automation-contract.mjs"],
      on: ["n8n"],
      off: [],
    },
    {
      name: "SDK changes",
      files: ["packages/sdk/src/index.ts"],
      on: ["npm"],
      off: ["n8n"],
    },
    {
      name: "CLI wrapper changes",
      files: ["packages/cli/src/resolve.ts"],
      on: ["npm"],
      off: ["n8n"],
    },
    {
      name: "shared npm release script changes",
      files: ["scripts/npm-package-release.mjs"],
      on: ["npm"],
      off: [],
    },
    {
      name: "npm payload gate changes",
      files: ["scripts/check-npm-package-build.mjs"],
      on: ["npm"],
      off: [],
    },
    {
      name: "changelog entries do not force the complete matrix",
      files: ["docs/changes/476.md"],
      on: [],
      off: [
        "application",
        "backend",
        "frontend",
        "marketing",
        "documentation",
        "cli",
        "n8n",
        "npm",
        "security",
        "image",
        "android",
      ],
    },
    {
      name: "repository script tests stay in the repository test job",
      files: [
        "scripts/release-watch.test.mjs",
        "scripts/oxlint/anti-slop/shared/type-references.test.ts",
      ],
      on: [],
      off: [
        "application",
        "backend",
        "frontend",
        "marketing",
        "documentation",
        "cli",
        "n8n",
        "npm",
        "security",
        "image",
        "android",
      ],
    },
    {
      name: "package-owned script tests still select their package",
      files: ["scripts/n8n-package-release.test.mjs"],
      on: ["n8n"],
      off: ["application", "frontend", "image"],
    },
    {
      name: "a changelog entry beside a documentation change stays on the documentation path",
      files: ["apps/docs/content/docs/guides/publishing.mdx", "docs/changes/476.md"],
      on: ["documentation"],
      off: [
        "application",
        "backend",
        "frontend",
        "marketing",
        "cli",
        "n8n",
        "npm",
        "security",
        "image",
        "android",
      ],
    },
  ];
  for (const { name, files, on, off } of cases) {
    const plan = planCI(files, manifest);
    for (const job of on) assert.equal(plan[job], true, `${name}: ${job}`);
    for (const job of off) assert.equal(plan[job], false, `${name}: ${job}`);
  }
});

test("delivery changes run core gates without rebuilding unchanged Android", () => {
  const plan = planCI([".github/workflows/ci.yml"], manifest);
  assert.deepEqual(plan, {
    application: true,
    backend: true,
    frontend: true,
    marketing: true,
    documentation: true,
    ui_site: true,
    cli: true,
    n8n: true,
    npm: true,
    security: true,
    image: true,
    android: false,
    cache_contract: false,
  });
});

test("Android build inputs select packaging", () => {
  for (const file of [
    "bunfig.toml",
    "apps/mobile/bun.lock",
    "apps/mobile/plugins/example.js",
    "scripts/mobile-release.mjs",
    "apps/web/openapi.json",
  ]) {
    assert.equal(planCI([file], manifest).android, true, file);
  }
  for (const file of [".github/workflows/ci.yml", "bun.lock", "package.json"])
    assert.equal(planCI([file], manifest, { release: true }).android, false);
  assert.equal(planCI([], manifest, { full: true }).android, true);
});

test("main candidates always run the complete matrix", () => {
  const plan = planCI([], manifest, { full: true });
  assert.ok(
    Object.entries(plan)
      .filter(([name]) => name !== "cache_contract")
      .every(([, enabled]) => enabled),
  );
  assert.equal(plan.cache_contract, false);
});

test("release tags prove the full core candidate while distributions follow the supplied diff", () => {
  const serverOnly = planCI(["apps/server/internal/api/handlers/foo.go"], manifest, {
    release: true,
  });
  assert.deepEqual(serverOnly, {
    application: true,
    backend: true,
    frontend: true,
    marketing: false,
    documentation: false,
    ui_site: false,
    cli: false,
    n8n: false,
    npm: false,
    security: true,
    image: true,
    android: false,
    cache_contract: false,
  });

  const mobile = planCI(["apps/mobile/src/app/(tabs)/drafts.tsx"], manifest, {
    release: true,
  });
  assert.equal(mobile.android, true);
  assert.equal(mobile.backend, true);
  assert.equal(mobile.image, true);

  // A canceled server run followed by a release-only commit cannot hide
  // missing core proof: core gates run even when the diff is release-only.
  const releaseOnly = planCI(["CHANGELOG.md"], manifest, { release: true });
  assert.equal(releaseOnly.backend, true);
  assert.equal(releaseOnly.frontend, true);
  assert.equal(releaseOnly.security, true);
});

test("package selection follows consumers rather than every package selecting the web app", () => {
  for (const name of ["sdk", "cli", "n8n-nodes-openpost", "social-images"]) {
    const plan = planCI([`packages/${name}/src/index.ts`], manifest);
    assert.equal(plan.frontend, false, name);
    assert.equal(plan.application, false, name);
    assert.equal(plan.image, false, name);
  }
  const shared = planCI(["packages/dither/src/index.ts"], manifest);
  assert.equal(shared.frontend, true);
  assert.equal(shared.android, true);
  assert.equal(shared.marketing, true);
  assert.equal(shared.documentation, true);
  assert.equal(shared.ui_site, true);
  const native = planCI(["packages/telemetry/src/index.ts"], manifest);
  assert.equal(native.android, true);
});

test("unknown packages fail closed for application consumers", () => {
  const plan = planCI(["packages/not-yet-registered/src/index.ts"], manifest);
  for (const key of ["frontend", "android", "application", "image", "marketing", "documentation"])
    assert.equal(plan[key], true, key);
});

test("package selection follows transitive consumers and fails closed when metadata disappears", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "openpost-ci-consumers-"));
  const writePackage = (name, data) => {
    mkdirSync(path.join(directory, name), { recursive: true });
    writeFileSync(path.join(directory, name, "package.json"), JSON.stringify(data));
  };
  try {
    writePackage("packages/core", { name: "@openpost/core" });
    writePackage("packages/ui", {
      name: "@openpost/ui",
      dependencies: { "@openpost/core": "workspace:*" },
    });
    writePackage("apps/web", { name: "web", dependencies: { "@openpost/ui": "workspace:*" } });
    for (const app of ["mobile", "marketing", "docs", "ui-site"])
      writePackage(`apps/${app}`, { name: app });
    const files = ["packages/core/src/index.ts"];
    const selected = planCI(files, manifest, { repositoryRoot: directory });
    assert.equal(selected.frontend, true);
    assert.equal(selected.android, false);
    assert.equal(selected.marketing, false);
    assert.equal(selected.documentation, false);
    rmSync(path.join(directory, "packages/ui/package.json"));
    const fallback = planCI(files, manifest, { repositoryRoot: directory });
    for (const key of ["frontend", "android", "application", "image", "marketing", "documentation"])
      assert.equal(fallback[key], true, key);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("backend changes retain the application build and browser qualification", () => {
  const plan = planCI(["apps/server/internal/services/publication/store.go"], manifest);
  assert.equal(plan.backend, true);
  assert.equal(plan.application, true);
  assert.equal(plan.image, true);
});

test("shared editor and web library changes include their real consumers", () => {
  const editor = planCI(["packages/editor-shared/src/workspace.ts"], manifest);
  assert.equal(editor.frontend, true);
  const library = planCI(["apps/web/src/lib/components/button.svelte"], manifest);
  assert.equal(library.marketing, true);
});

test("sparse plan checkout with only workspace manifests resolves consumers identically and fails closed", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "openpost-ci-sparse-plan-"));
  const writePackage = (name, data) => {
    mkdirSync(path.join(directory, name), { recursive: true });
    writeFileSync(path.join(directory, name, "package.json"), JSON.stringify(data));
  };
  try {
    writePackage("packages/sdk", { name: "@getopenpost/sdk" });
    writePackage("packages/dither", { name: "@openpost/dither" });
    writePackage("packages/ui", {
      name: "@openpost/ui",
      dependencies: { "@openpost/dither": "workspace:*" },
    });
    writePackage("apps/web", {
      name: "@openpost/web",
      dependencies: { "@openpost/ui": "workspace:*" },
    });
    writePackage("apps/mobile", {
      name: "mobile",
      dependencies: { "@openpost/dither": "file:../../packages/dither" },
    });
    writePackage("apps/marketing", {
      name: "@openpost/site",
      dependencies: { "@openpost/ui": "workspace:*" },
    });
    writePackage("apps/docs", {
      name: "@openpost/docs",
      dependencies: { "@openpost/ui": "workspace:*" },
    });
    writePackage("apps/ui-site", {
      name: "@openpost/ui-site",
      dependencies: { "@openpost/ui": "workspace:*" },
    });

    const sdkOnly = planCI(["packages/sdk/src/index.ts"], manifest, { repositoryRoot: directory });
    assert.equal(sdkOnly.npm, true);
    assert.equal(sdkOnly.frontend, false);
    assert.equal(sdkOnly.android, false);

    const dither = planCI(["packages/dither/src/index.ts"], manifest, {
      repositoryRoot: directory,
    });
    assert.equal(dither.frontend, true);
    assert.equal(dither.android, true);
    assert.equal(dither.marketing, true);
    assert.equal(dither.documentation, true);
    assert.equal(dither.ui_site, true);

    // A changed package whose manifest is absent in a sparse checkout must still fail closed.
    const unknown = planCI(["packages/unregistered/src/index.ts"], manifest, {
      repositoryRoot: directory,
    });
    for (const key of [
      "frontend",
      "android",
      "application",
      "image",
      "marketing",
      "documentation",
    ]) {
      assert.equal(unknown[key], true, key);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
