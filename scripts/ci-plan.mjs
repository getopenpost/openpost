#!/usr/bin/env bun

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  classifyReleasePath,
  maintainedReleasePaths,
  readReleaseSurfaceManifest,
  validateReleaseSurfaceManifest,
} from "./release-surfaces.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Also an input to the web Turbo tests and the marketing social preview suite.
export const sharedVideoFixture = "tests/app/fixtures/product-screenshots/study-sos-demo.mp4";
export const openApiPath = "apps/web/openapi.json";

export function planCI(
  files,
  manifest,
  { full = false, release = false, repositoryRoot = root } = {},
) {
  if (release) {
    // Tags and nightly runs force the core gates; distributions follow the
    // published-release diff so a server-only release skips Android/n8n.
    const filtered = planFiltered(files, manifest, { full, repositoryRoot });
    return {
      ...filtered,
      application: true,
      backend: true,
      frontend: true,
      security: true,
      image: true,
    };
  }
  return planFiltered(files, manifest, { full, repositoryRoot });
}

// Resolve workspace consumers from declared dependencies, including native file: packages.
// An unknown/deleted package or unreadable graph widens checks rather than hiding them.
function packageConsumers(files, repositoryRoot) {
  const changed = new Set(
    files.filter((file) => file.startsWith("packages/")).map((file) => file.split("/")[1]),
  );
  if (changed.size === 0) return new Set();
  const all = new Set(["web", "mobile", "marketing", "docs", "ui-site"]);
  try {
    const directories = readdirSync(path.join(repositoryRoot, "packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `packages/${entry.name}`);
    directories.push("apps/web", "apps/mobile", "apps/marketing", "apps/docs", "apps/ui-site");
    const packages = directories.map((directory) => ({
      directory,
      ...JSON.parse(readFileSync(path.join(repositoryRoot, directory, "package.json"), "utf8")),
    }));
    const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
    if (byName.size !== packages.length || packages.some((pkg) => !pkg.name)) return all;
    const affected = new Set();
    for (const directory of changed) {
      const pkg = packages.find((pkg) => pkg.directory === `packages/${directory}`);
      if (!pkg) return all;
      affected.add(pkg.name);
    }
    for (const pkg of packages) {
      pkg.localDependencies = Object.keys({
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.peerDependencies,
        ...pkg.optionalDependencies,
      });
      const declared = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.peerDependencies,
        ...pkg.optionalDependencies,
      };
      if (
        pkg.localDependencies.some(
          (name) =>
            (name.startsWith("@openpost/") || /^(?:workspace:|file:)/.test(declared[name])) &&
            !byName.has(name),
        )
      )
        return all;
    }
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const pkg of packages) {
        if (!affected.has(pkg.name) && pkg.localDependencies.some((name) => affected.has(name))) {
          affected.add(pkg.name);
          expanded = true;
        }
      }
    }
    return new Set(
      packages
        .filter((pkg) => pkg.directory.startsWith("apps/") && affected.has(pkg.name))
        .map((pkg) => pkg.directory.slice(5)),
    );
  } catch {
    return all;
  }
}

function planFiltered(files, manifest, { full = false, repositoryRoot = root } = {}) {
  const consumers = packageConsumers(files, repositoryRoot);
  const web = consumers.has("web");
  const native = consumers.has("mobile");
  const touched = new Set(
    files
      .filter((file) => !file.startsWith("docs/changes/"))
      .flatMap((file) => classifyReleasePath(file, manifest).surfaces),
  );
  // A changelog entry is required on every PR. It must not force the complete
  // test matrix; the policy job still validates the entry on every PR.
  // Repository script tests run in the unconditional repository test job;
  // packages that run their own script tests list them explicitly below.
  const delivery = full
    ? true
    : files.some(
        (file) =>
          !file.startsWith("docs/changes/") &&
          !/^scripts\/.+\.test\.(?:mjs|ts)$/u.test(file) &&
          classifyReleasePath(file, manifest).surfaces.includes("delivery"),
      );
  const sharedAssets = manifest.surfaces["shared-assets"].prefixes;
  const matches = (prefixes, paths = []) =>
    full ||
    delivery ||
    files.some(
      (file) => paths.includes(file) || prefixes.some((prefix) => file.startsWith(prefix)),
    );

  return {
    application:
      matches([
        "apps/server/",
        "apps/cli/",
        "apps/web/",
        "apps/mobile/",
        "tests/app/",
        "docs/examples/",
        ...sharedAssets,
      ]) ||
      web ||
      native,
    backend: matches(["apps/server/"], ["go.work", "go.work.sum"]),
    frontend:
      web ||
      matches(
        ["apps/web/", ...sharedAssets],
        ["package.json", "bun.lock", "bunfig.toml", "turbo.json", sharedVideoFixture],
      ),
    marketing:
      full ||
      delivery ||
      consumers.has("marketing") ||
      files.some((file) => file.startsWith("apps/web/src/lib/") || file === sharedVideoFixture) ||
      touched.has("marketing") ||
      touched.has("shared-assets"),
    documentation:
      full ||
      delivery ||
      consumers.has("docs") ||
      touched.has("documentation") ||
      touched.has("shared-assets"),
    ui_site:
      full ||
      delivery ||
      consumers.has("ui-site") ||
      files.some(
        (file) => file.startsWith("apps/web/src/") || file.startsWith("apps/web/messages/"),
      ) ||
      touched.has("ui-site") ||
      touched.has("shared-assets"),
    cli: matches(["apps/cli/"], ["go.work", "go.work.sum", openApiPath]),
    n8n: matches(
      ["packages/n8n-nodes-openpost/"],
      [
        "bun.lock",
        "package.json",
        "scripts/generate-selected-automation-contract.mjs",
        "scripts/generate-selected-automation-contract.test.mjs",
        "scripts/n8n-package-release.mjs",
        "scripts/n8n-package-release.test.mjs",
        "scripts/npm-package-publication.mjs",
        "scripts/npm-package-publication.test.mjs",
        "scripts/npm-registry.mjs",
      ],
    ),
    npm: matches(
      ["packages/sdk/", "packages/cli/"],
      [
        "bun.lock",
        "package.json",
        "scripts/npm-package-release.mjs",
        "scripts/npm-package-release.test.mjs",
        "scripts/npm-package-publication.mjs",
        "scripts/npm-package-publication.test.mjs",
        "scripts/npm-registry.mjs",
        "scripts/check-npm-package-build.mjs",
        "tests/build/npm-package-build.test.mjs",
        "scripts/verify-published-npm-package.mjs",
      ],
    ),
    security: matches(
      ["apps/server/", "apps/cli/", "apps/web/", "apps/mobile/", "packages/"],
      ["bun.lock", "package.json", "go.work", "go.work.sum"],
    ),
    image:
      web ||
      matches(
        [
          "apps/server/",
          "apps/web/",
          ...sharedAssets,
          "deploy/docker/",
          "config/provider-certification/",
        ],
        [".dockerignore", "bun.lock", "bunfig.toml", "package.json", "turbo.json"],
      ),
    android:
      full ||
      native ||
      files.some(
        (file) =>
          file.startsWith("apps/mobile/") ||
          /^scripts\/(?:mobile-release|android[-/])/.test(file) ||
          [openApiPath, "bunfig.toml"].includes(file),
      ),
    cache_contract: files.some(
      (file) =>
        [
          "scripts/verify-frontend-build-cache.mjs",
          "scripts/package-frontend.mjs",
          "scripts/frontend-vite-build.mjs",
          "scripts/sync-assets.mjs",
        ].includes(file) ||
        [
          "bun.lock",
          "bunfig.toml",
          "package.json",
          "turbo.json",
          "apps/web/package.json",
          "apps/web/turbo.json",
        ].includes(file),
    ),
  };
}

function changedFiles(base, head) {
  return execFileSync("git", ["diff", "--name-only", "--no-renames", `${base}...${head}`], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean)
    .sort();
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function main() {
  const manifest = readReleaseSurfaceManifest(root);
  const problems = validateReleaseSurfaceManifest(manifest, maintainedReleasePaths(root), root);
  if (problems.length) {
    throw new Error(`release surface ownership failed: ${problems.join("; ")}`);
  }

  const full = process.argv.includes("--full");
  const release = process.argv.includes("--release");
  const base = option("--base");
  const head = option("--head") ?? "HEAD";
  if (!release && !full && !base)
    throw new Error("pass --full, --release, or --base REV [--head REV]");
  const files = base ? changedFiles(base, head) : [];
  const plan = planCI(files, manifest, { full, release });
  const mode = release ? "release" : full ? "full" : "filtered";
  const output = process.env.GITHUB_OUTPUT;
  for (const [name, value] of Object.entries({ ...plan, mode })) {
    const line = `${name}=${value}\n`;
    if (output) appendFileSync(output, line);
    else process.stdout.write(line);
  }
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const rows = Object.entries(plan)
      .map(([name, enabled]) => `| ${name} | ${enabled ? "run" : "skip"} |`)
      .join("\n");
    appendFileSync(
      summary,
      `## CI surface plan\n\n${release ? `Release candidate: core gates forced, distributions from ${files.length} changed path(s) since the last published stable release.` : full ? "Full candidate." : `${files.length} changed path(s).`}\n\n| Check | Decision |\n| --- | --- |\n${rows}\n`,
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`ci-plan: ${error.message}`);
    process.exitCode = 1;
  }
}
