import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import {
  fastTypecheck,
  goReverseDependents,
  reachedWebFiles,
  relatedWebTests,
  scanImports,
} from "./affected-graph.mjs";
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

// Tool and package configuration changes what every check means, and workflows
// have no focused local proof. The fast loop hands both to the full preflight.
const fastFallbackPath =
  /^\.github\/(?:workflows|actions)\/|(?:^|\/)(?:package\.json|turbo\.json|tsconfig[^/]*\.json|(?:eslint|playwright|svelte|vite|vitest)\.config\.[cm]?[jt]s|\.oxlintrc\.json|\.oxfmtrc\.json|\.golangci\.ya?ml|go\.(?:mod|sum|work))$|^apps\/web\/(?:dev-proxy\.ts$|project\.inlang\/|scripts\/)/u;

// Files that decide the generated API, capability, settings and tool contracts.
const contractPath =
  /^apps\/server\/(?:internal\/(?:api|capabilities|models)\/|internal\/config\/managed\.go$|cmd\/openpost-(?:openapi|media-limits|settings-reference|mcp-tools)\/)|^apps\/cli\/(?:cmd|internal\/api)\/|^apps\/web\/openapi\.json$|^scripts\/[^/]*(?:contract|openapi)[^/]*$/u;

// What proves a repository script beside the test next to it.
const scriptOwners = [
  [
    /^scripts\/(?:release|mobile-release|next-release-version|published-release-tag|check-release-workflows)/u,
    { checks: ["release-version", "workflows"] },
  ],
  [
    /^scripts\/(?:tasks|affected-checks|check-build-graph|frontend-vite-build|package-frontend|sync-assets)/u,
    { checks: ["build-graph"] },
  ],
  [
    /^scripts\/(?:check-contracts|check-handwritten-contracts|sync-docs-openapi|docs-input-cache|generate-selected-automation-contract)/u,
    { contracts: true },
  ],
  [/^scripts\/(?:check-doc-|sync-docs-)/u, { scope: "docs" }],
  [
    /^scripts\/(?:check-navigation|check-ui-consistency|sync-static-ui)/u,
    { checks: ["ui-consistency"] },
  ],
  [/^scripts\/check-query-/u, { checks: ["query-migration"] }],
  [/^scripts\/scan-secrets\.sh$/u, { checks: ["secret-scan"] }],
];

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
    if (!["--agent", "--base", "--fast", "--full", "--plan"].includes(flag) || seen.has(flag)) {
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
      stdio: ["ignore", "pipe", "pipe"],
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
  const fast = seen.has("--fast");
  const reasons = seen.has("--full") ? ["full preflight requested"] : [];
  const deferred = new Set();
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
    if (fast && fastFallbackPath.test(file)) {
      reasons.push(`full preflight required for configuration ${JSON.stringify(file)}`);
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
      // The fast loop reads the import graph below instead of assuming both sites.
      const reachesSites = !fast || !file.startsWith("apps/web/src/");
      if (
        reachesSites &&
        (file.startsWith("apps/web/src/lib/") || file.startsWith("apps/web/messages/"))
      ) {
        scopes.add("marketing");
      }
      if (
        reachesSites &&
        (file.startsWith("apps/web/src/") || file.startsWith("apps/web/messages/"))
      ) {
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
      const tests = siblingScriptTests(file, root);
      for (const testFile of tests) scriptTests.add(testFile);
      const owners = scriptOwners.filter(([pattern]) => pattern.test(file));
      for (const [, owner] of owners) {
        for (const name of owner.checks ?? []) extraChecks.add(name);
        if (owner.scope) scopes.add(owner.scope);
        if (owner.contracts) needsContracts = true;
      }
      if (fast && !tests.length && !owners.length && !webChecks([file], root).length) {
        reasons.push(`no focused check owns ${JSON.stringify(file)}`);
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
    if (fast) reasons.push(`no focused check owns ${JSON.stringify(file)}`);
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

  let focus = null;
  if (fast && reasons.length === 0) {
    if (needsContracts && !files.some((file) => contractPath.test(file))) {
      needsContracts = false;
      deferred.add("generated contracts (bun run check -- contracts)");
    }
    try {
      focus = focusSelection({ changedPackages, files, goPackages, root, scopes, deferred });
    } catch (error) {
      reasons.push(`change graph unavailable: ${error.message}`);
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
    lintFiles: lintSelection(files, root),
    needsContracts,
    needsFallow,
    fallback,
    reasons,
    ...(fast ? { fast, focus: fallback ? null : focus } : {}),
    ...(files.length === 0 && base === undefined ? { hint: committedChangesHint(git) } : {}),
    omitted: fallback
      ? separateGates
      : [
          ...deferred,
          "aggregate repository policy",
          "unselected module/workspace checks and tests",
          ...separateGates,
        ],
    proof: "Local checkout feedback only. No release proof or deployment verification.",
  };
}

/** Changed files grouped by the linter that owns them, relative to where it runs. */
function lintSelection(files, root) {
  const present = files.filter((file) => existsSync(path.join(root, file)));
  const script = /\.(?:[cm]?[jt]s|svelte)$/u;
  const within = (directory, pattern) =>
    present
      .filter((file) => file.startsWith(`${directory}/`) && pattern.test(file))
      .map((file) => file.slice(directory.length + 1));
  const goDirectories = (directory) =>
    [
      ...new Set(
        within(directory, /\.go$/u).map((file) =>
          path.posix.dirname(file) === "." ? "." : `./${path.posix.dirname(file)}`,
        ),
      ),
    ].sort();
  return {
    web: within("apps/web", script),
    webSvelte: within("apps/web", /\.svelte(?:\.[jt]s)?$/u).filter((file) =>
      file.startsWith("src/"),
    ),
    sites: present.filter(
      (file) => /^apps\/(?:marketing|ui-site)\//u.test(file) && script.test(file),
    ),
    server: goDirectories("apps/server"),
    cli: goDirectories("apps/cli"),
  };
}

/** Narrows the selected scopes to what the changed files can reach. */
function focusSelection({ changedPackages, files, goPackages, root, scopes, deferred }) {
  const focus = {
    go: null,
    packages: [...changedPackages].sort(),
    sites: [],
    web: null,
    webChecks: webChecks(files, root),
  };
  if (scopes.has("backend")) {
    if (goPackages.size === 0) throw new Error("no Go package owns the changed server files");
    focus.go = goReverseDependents([...goPackages], path.join(root, "apps/server"));
    if (focus.go.reverseDependents.length) {
      deferred.add(
        "tests of Go packages that depend on the change, and types of Go packages that import it only indirectly",
      );
    }
  }

  // `apps/docs` takes styles and textures from the packages it names itself, so
  // a package that only reaches it through another one leaves its pages as they were.
  if (scopes.has("docs") && !files.some((file) => ownsDocumentation(file))) {
    const manifest = JSON.parse(readFileSync(path.join(root, "apps/docs/package.json"), "utf8"));
    const direct = { ...manifest.dependencies, ...manifest.devDependencies };
    const names = focus.packages.map(
      (name) =>
        JSON.parse(readFileSync(path.join(root, "packages", name, "package.json"), "utf8")).name,
    );
    if (!names.some((name) => direct[name])) scopes.delete("docs");
  }
  // Checking the native app installs its own dependencies first.
  if (scopes.has("mobile") && !files.some((file) => file.startsWith("apps/mobile/"))) {
    scopes.delete("mobile");
    deferred.add("native mobile source checks");
  }

  const shared = files.filter((file) => /^(?:apps\/web\/src|packages)\//u.test(file));
  const web = files.filter((file) => file.startsWith("apps/web/"));
  const ownSites = ["marketing", "ui-site"].filter((site) =>
    files.some((file) => file.startsWith(`apps/${site}/`)),
  );
  focus.sites = ownSites;
  // Web tests read this from disk, which no import shows.
  if (files.includes(sharedVideoFixture)) throw new Error("the web app reads a changed fixture");
  if (shared.length === 0 && web.length === 0) return focus;
  const graph = scanImports(root, files);
  const reached = reachedWebFiles(root, graph);
  for (const site of ["marketing", "ui-site"]) {
    if (web.some((file) => reached[site].has(file))) scopes.add(site);
  }
  if (scopes.has("frontend")) {
    // Anything beside the web app's own TypeScript, such as a renamed message or a
    // shared package, can change the types of files that only the complete check reads.
    const ownSource =
      changedPackages.size === 0 &&
      web.length > 0 &&
      web.every((file) => file.startsWith("apps/web/src/"));
    const typecheck = ownSource ? fastTypecheck(web, root, graph) : null;
    focus.web = {
      ...relatedWebTests(shared, root, graph),
      typecheckFiles: typecheck?.files ?? null,
    };
    if (typecheck?.uncheckedImporters) {
      deferred.add(
        `types of ${typecheck.uncheckedImporters} Svelte importers (bun run check:frontend:types)`,
      );
    }
    if (focus.web.browserOmittedCount > 0) {
      deferred.add(
        `${focus.web.browserOmittedCount} indirectly related browser component test files`,
      );
    }
    if (web.some((file) => !file.startsWith("apps/web/src/"))) {
      deferred.add("web tests for translations, static files and generated inputs");
    }
  }
  // Each type check takes over a gigabyte. A site that only reads the change runs
  // its tests here and leaves its types to `check:affected`.
  for (const site of ["marketing", "ui-site"]) {
    if (scopes.has(site) && !ownSites.includes(site)) deferred.add(`${site} types`);
  }
  if (scopes.has("marketing")) deferred.add("marketing browser component tests");
  return focus;
}

const ownsDocumentation = (file) =>
  /^(?:docs|apps\/docs|tests\/docs)\//u.test(file) ||
  /^scripts\/(?:check-doc-|sync-docs-)/u.test(file) ||
  ["README.md", "PRODUCT.md", "DESIGN.md"].includes(file);

/** The generated-file checks of the web app whose Turbo inputs a changed file matches. */
function webChecks(files, root) {
  const { tasks } = JSON.parse(readFileSync(path.join(root, "apps/web/turbo.json"), "utf8"));
  const fromRoot = (input) =>
    input.startsWith("$TURBO_ROOT$/")
      ? input.slice("$TURBO_ROOT$/".length)
      : path.posix.join("apps/web", input);
  return Object.entries(tasks)
    .filter(([name]) => name.startsWith("check:") && name !== "check:typecheck")
    .filter(([, { inputs }]) => {
      const matches = (file, excluded) =>
        inputs.some(
          (input) =>
            input.startsWith("!") === excluded &&
            new Bun.Glob(fromRoot(input.replace(/^!/u, ""))).match(file),
        );
      return files.some((file) => matches(file, false) && !matches(file, true));
    })
    .map(([name]) => name);
}

/** A clean checkout selects nothing, which reads like a pass when the work is already committed. */
function committedChangesHint(git) {
  for (const reference of ["origin/main", "@{upstream}"]) {
    try {
      const ahead = Number(git("rev-list", "--count", `${reference}..HEAD`).trim());
      return ahead > 0
        ? `HEAD has ${ahead} commit${ahead === 1 ? "" : "s"} ahead of ${reference}; pass --base ${reference} to check committed changes`
        : null;
    } catch {
      // This checkout does not have that reference.
    }
  }
  return null;
}
