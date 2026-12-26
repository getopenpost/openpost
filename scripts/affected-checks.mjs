import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { openApiPath, sharedVideoFixture } from "./ci-plan.mjs";
import {
  changedReleasePaths,
  classifyReleasePath,
  maintainedReleasePaths,
  readReleaseSurfaceManifest,
  validateReleaseSurfaceManifest,
} from "./release-surfaces.mjs";

// Only true repository-wide build, dependency, or CI pipeline files require
// falling back to the full repository preflight.
const fullFallbackExactPaths = new Set([
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "turbo.json",
  "devenv.nix",
  "devenv.lock",
  "devenv.yaml",
  "go.work",
  "go.work.sum",
  ".oxfmtrc.json",
  "config/knip.jsonc",
  "config/release-surfaces.json",
  ".github/workflows/ci.yml",
]);

const separateGates = [
  "Playwright app/marketing/docs E2E",
  "security/advisory scans",
  "Go race and Hosted integration checks",
  "production builds/container smoke and cross-platform/native packaging",
];

// Resolves which apps consume a changed `packages/<dir>` workspace package
// using the actual package.json dependency graph (including mobile file: deps).
function resolvePackageImpact(changedPackageDirs, root) {
  if (changedPackageDirs.size === 0) {
    return { appConsumers: new Set(), packageNames: new Set(), unknown: false };
  }
  try {
    const directories = readdirSync(path.join(root, "packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `packages/${entry.name}`);
    directories.push("apps/web", "apps/mobile", "apps/marketing", "apps/docs", "apps/ui-site");

    const packages = directories
      .filter((dir) => existsSync(path.join(root, dir, "package.json")))
      .map((directory) => {
        const manifest = JSON.parse(
          readFileSync(path.join(root, directory, "package.json"), "utf8"),
        );
        const declared = {
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.peerDependencies,
          ...manifest.optionalDependencies,
        };
        return { directory, name: manifest.name, scripts: manifest.scripts ?? {}, declared };
      });

    const affectedNames = new Set();
    const testablePackageNames = new Set();
    for (const dir of changedPackageDirs) {
      const pkg = packages.find((entry) => entry.directory === `packages/${dir}`);
      if (!pkg?.name) return { appConsumers: new Set(), packageNames: new Set(), unknown: true };
      affectedNames.add(pkg.name);
      if (pkg.scripts.test || pkg.scripts.check) testablePackageNames.add(pkg.name);
    }

    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const pkg of packages) {
        if (
          !affectedNames.has(pkg.name) &&
          Object.keys(pkg.declared).some((dep) => affectedNames.has(dep))
        ) {
          affectedNames.add(pkg.name);
          if (pkg.directory.startsWith("packages/") && (pkg.scripts.test || pkg.scripts.check)) {
            testablePackageNames.add(pkg.name);
          }
          expanded = true;
        }
      }
    }

    const appConsumers = new Set(
      packages
        .filter((pkg) => pkg.directory.startsWith("apps/") && affectedNames.has(pkg.name))
        .map((pkg) => pkg.directory.slice(5)),
    );
    return { appConsumers, packageNames: testablePackageNames, unknown: false };
  } catch {
    return { appConsumers: new Set(), packageNames: new Set(), unknown: true };
  }
}

function siblingScriptTests(file, root) {
  const matches = [];
  if (/^scripts\/.+\.test\.(?:mjs|ts|js)$/u.test(file)) {
    if (existsSync(path.join(root, file))) matches.push(file);
    return matches;
  }
  const stem = file.replace(/\.(?:mjs|ts|js|sh)$/u, "");
  for (const ext of [".test.mjs", ".test.ts", ".test.js"]) {
    const candidate = `${stem}${ext}`;
    if (existsSync(path.join(root, candidate))) matches.push(candidate);
  }
  return matches;
}

export function affectedSelection(args, root) {
  let base;
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (!["--base", "--plan"].includes(flag) || seen.has(flag)) {
      throw new Error(`check:affected: invalid or duplicate argument ${JSON.stringify(flag)}`);
    }
    seen.add(flag);
    if (flag === "--base") {
      base = args[++index];
      if (!base || base.startsWith("-")) throw new Error("check:affected: --base needs a revision");
    }
  }
  const git = (...argv) =>
    execFileSync("git", argv, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  if (git("ls-files", "--unmerged", "-z")) {
    throw new Error("check:affected: resolve index conflicts before checking");
  }
  const resolveCommit = (revision) => {
    const resolved = spawnSync(
      "git",
      [
        "-c",
        "core.warnAmbiguousRefs=true",
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${revision}^{commit}`,
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    const commit = resolved.stdout?.trim() ?? "";
    const diagnostic = resolved.stderr?.trim() ?? "";
    if (
      resolved.error ||
      resolved.status !== 0 ||
      diagnostic ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(commit)
    ) {
      throw new Error(
        `check:affected: cannot resolve ${JSON.stringify(revision)} unambiguously to one commit; use an explicit ref such as refs/heads/<name> or refs/tags/<name>. ${diagnostic || resolved.error?.message || "Git must return exactly one commit ID."}`,
      );
    }
    return commit;
  };
  const head = resolveCommit("HEAD");
  let baseSha = null;
  let mergeBase = null;
  if (base !== undefined) {
    baseSha = resolveCommit(base);
    const bases = git("merge-base", "--all", baseSha, head).trim().split("\n").filter(Boolean);
    if (bases.length !== 1) throw new Error("check:affected: require exactly one merge-base");
    [mergeBase] = bases;
  }

  // The maintained helper unions NUL-delimited committed, working, staged and
  // untracked paths; --no-renames keeps both sides, including deletions.
  const files = changedReleasePaths(mergeBase ?? head, root);
  const reasons = [];
  const scopes = new Set();
  const extraChecks = new Set();
  const scriptTests = new Set();
  const buildTests = new Set();
  const changedPackages = new Set();
  const goPackages = new Set();
  let needsContracts = false;
  let needsFallow = false;

  let manifest;
  try {
    manifest = readReleaseSurfaceManifest(root);
    const problems = validateReleaseSurfaceManifest(manifest, maintainedReleasePaths(root), root);
    if (problems.length) reasons.push(`release ownership: ${problems[0]}`);
  } catch (error) {
    reasons.push(`release ownership unavailable: ${error.message}`);
  }

  for (const file of files) {
    if (fullFallbackExactPaths.has(file) || file.startsWith("patches/")) {
      reasons.push(`full preflight required for ${JSON.stringify(file)}`);
      continue;
    }

    const classification = manifest ? classifyReleasePath(file, manifest) : { surfaces: [] };
    if (classification.surfaces.length === 0) {
      reasons.push(`unclassified path ${JSON.stringify(file)}`);
      continue;
    }

    // Provider facts cross the server, public catalogue and generated reference pages.
    if (
      file.startsWith("apps/server/internal/providerlimits/") ||
      file.startsWith("packages/platform-text/src/") ||
      file.startsWith("docs/reference/providers/") ||
      file === "apps/server/internal/capabilities/capabilities.go" ||
      file === "apps/server/internal/api/handlers/oauth.go" ||
      file === "apps/marketing/src/routes/_marketing.ts" ||
      file === "apps/marketing/scripts/sync-provider-reference-limits.mjs" ||
      file === "scripts/provider-catalog-facts.mjs" ||
      file === "scripts/check-platform-text-conformance.mjs"
    ) {
      extraChecks.add("provider-facts");
    }

    // Changelog and docs-only files never require code compilation or test suites.
    if (file.startsWith("docs/changes/") || file === "CHANGELOG.md") {
      extraChecks.add("changelog");
      continue;
    }
    if (file === ".fallowrc.jsonc") {
      needsFallow = true;
      continue;
    }
    if (file === ".gitleaks.toml") {
      extraChecks.add("secret-scan");
      continue;
    }
    if (file === "AGENTS.md" || file.startsWith(".agents/")) {
      extraChecks.add("agents");
      continue;
    }
    if (
      file.startsWith("docs/") ||
      file.startsWith("apps/docs/") ||
      file.startsWith("tests/docs/") ||
      ["README.md", "PRODUCT.md", "DESIGN.md"].includes(file)
    ) {
      scopes.add("docs");
      continue;
    }
    if (file.startsWith("apps/server/")) {
      scopes.add("backend");
      if (!file.endsWith("_test.go")) needsContracts = true;
      const rel = path.dirname(file.slice("apps/server/".length));
      if (rel && rel !== ".") goPackages.add(`./${rel}`);
      continue;
    }
    if (file.startsWith("apps/cli/")) {
      scopes.add("cli");
      if (!file.endsWith("_test.go")) needsContracts = true;
      continue;
    }
    if (file.startsWith("apps/web/") || file === sharedVideoFixture) {
      scopes.add("frontend");
      if (file === openApiPath) {
        needsContracts = true;
        scopes.add("cli");
      }
      if (file.startsWith("apps/web/src/lib/") || file.startsWith("apps/web/messages/")) {
        scopes.add("marketing");
      }
      if (file.startsWith("apps/web/src/") || file.startsWith("apps/web/messages/")) {
        scopes.add("ui-site");
      }
      continue;
    }
    if (file.startsWith("apps/marketing/") || file.startsWith("tests/marketing/")) {
      scopes.add("marketing");
      continue;
    }
    if (file.startsWith("apps/ui-site/")) {
      scopes.add("ui-site");
      continue;
    }
    if (file.startsWith("apps/mobile/")) {
      scopes.add("mobile");
      if (file === "apps/mobile/app.json" || file === "apps/mobile/package.json") {
        extraChecks.add("release-version");
      }
      continue;
    }
    if (file.startsWith("packages/")) {
      const pkgDir = file.split("/")[1];
      if (pkgDir === "cli" || pkgDir === "sdk") {
        extraChecks.add("npm-packages");
        if (pkgDir === "cli") {
          for (const testFile of siblingScriptTests("scripts/release-identities.mjs", root)) {
            scriptTests.add(testFile);
          }
        }
      } else if (pkgDir === "n8n-nodes-openpost") {
        extraChecks.add("n8n-package");
      } else if (pkgDir === "plan-catalog") {
        extraChecks.add("plan-catalog");
        changedPackages.add(pkgDir);
      } else if (pkgDir === "changelog") {
        extraChecks.add("changelog");
      } else if (pkgDir === "legal-policy") {
        extraChecks.add("legal-policy");
      } else if (pkgDir === "social-images") {
        extraChecks.add("social-images");
        changedPackages.add(pkgDir);
      } else if (pkgDir) {
        changedPackages.add(pkgDir);
      }
      continue;
    }
    if (file.startsWith("scripts/")) {
      for (const testFile of siblingScriptTests(file, root)) scriptTests.add(testFile);
      if (
        /^scripts\/(?:release|mobile-release|next-release-version|published-release-tag|check-release-workflows)/.test(
          file,
        )
      ) {
        extraChecks.add("release-version");
        extraChecks.add("workflows");
      }
      if (
        /^scripts\/(?:tasks|affected-checks|check-build-graph|frontend-vite-build|package-frontend|sync-assets)/.test(
          file,
        )
      ) {
        extraChecks.add("build-graph");
      }
      if (
        /^scripts\/(?:check-contracts|check-handwritten-contracts|sync-docs-openapi|docs-input-cache|generate-selected-automation-contract)/.test(
          file,
        )
      ) {
        needsContracts = true;
      }
      if (/^scripts\/(?:check-doc-|sync-docs-)/.test(file)) {
        scopes.add("docs");
      }
      if (/^scripts\/(?:check-ui-consistency|sync-static-ui)/.test(file)) {
        extraChecks.add("ui-consistency");
      }
      if (/^scripts\/(?:check-query-)/.test(file)) {
        extraChecks.add("query-migration");
      }
      if (file === "scripts/scan-secrets.sh") {
        extraChecks.add("secret-scan");
      }
      continue;
    }
    if (file.startsWith(".github/workflows/")) {
      extraChecks.add("workflows");
      continue;
    }
    if (file.startsWith("assets/")) {
      extraChecks.add("assets");
      continue;
    }
    if (file.startsWith("config/provider-certification/")) {
      extraChecks.add("provider-certification");
      extraChecks.add("provider-facts");
      continue;
    }
    if (file.startsWith("config/mcp/")) {
      extraChecks.add("mcp-registry");
      continue;
    }
    if (file === "config/compatibility-surfaces.json") {
      extraChecks.add("compatibility");
      continue;
    }
    if (file.startsWith("tests/build/")) {
      if (existsSync(path.join(root, file))) buildTests.add(file);
      continue;
    }
    if (file.startsWith("tests/app/") || file.startsWith("tests/capture/")) {
      // E2E spec edits are verified by Playwright, not full backend/docs preflight.
      continue;
    }
    if (file.startsWith("deploy/") || file.startsWith(".github/") || file.startsWith("licenses/")) {
      extraChecks.add("workflows");
      continue;
    }
  }

  const pkgImpact = resolvePackageImpact(changedPackages, root);
  if (pkgImpact.unknown) {
    reasons.push("could not resolve workspace package consumers");
  } else {
    for (const app of pkgImpact.appConsumers) {
      if (app === "web") scopes.add("frontend");
      else if (app === "marketing") scopes.add("marketing");
      else if (app === "mobile") scopes.add("mobile");
      else if (app === "docs") scopes.add("docs");
      else if (app === "ui-site") scopes.add("ui-site");
    }
  }

  if (needsContracts) extraChecks.add("contracts");

  const fallback = reasons.length > 0;
  return {
    files,
    head,
    base: base ?? null,
    baseSha,
    mergeBase,
    scopes: [...scopes].sort(),
    extraChecks: [...extraChecks].sort(),
    scriptTests: [...scriptTests].sort(),
    buildTests: [...buildTests].sort(),
    packages: [...pkgImpact.packageNames].sort(),
    goPackages: [...goPackages].sort(),
    needsContracts,
    needsFallow,
    fallback,
    reasons,
    omitted: fallback
      ? separateGates
      : [
          "aggregate repository policy",
          "unselected module/workspace checks and tests",
          ...separateGates,
        ],
    proof: "Local checkout feedback only. No release proof or deployment verification.",
  };
}
