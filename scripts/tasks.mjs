#!/usr/bin/env bun

import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { agentCommand, compactDiagnostics, reproduceCommand } from "./agent-output.mjs";
import { missingMobileDependencies } from "./check-mobile-install.mjs";
import { shardRunPattern } from "./go-test-shards.mjs";
import {
  announceDevServer,
  devAddresses,
  localToolPath,
  nodeTool,
  privateServerSettings,
  serverToolProblem,
} from "./local-tools.mjs";
import { DEFAULT_STEP_TIMEOUT_MS, spawnTaskProcess } from "./task-process.mjs";
import { ensureTestPostgres, sanitizedTestPostgresEnv } from "./test-postgres.mjs";

const root = path.resolve(import.meta.dir, "..");
let resolvedTestPostgresEnv = null;
// Set for the whole process tree, so a task that runs other tasks stays compact.
let agentOutput = false;
const [command, rawScope, ...flags] = process.argv.slice(2);
const scope = rawScope?.startsWith("--") ? undefined : rawScope;
const options = new Set(rawScope?.startsWith("--") ? [rawScope, ...flags] : flags);

const surfaceScopes = ["frontend", "backend", "cli", "marketing", "docs", "ui-site"];
const webScopes = ["frontend", "marketing", "docs", "ui-site"];
const browserScopes = ["e2e", "e2e-app"];

const installWorkspace = bun("install", "--frozen-lockfile");
const prepareDocsWorkspace = bunRun("--filter", "@openpost/docs", "prepare");
const generateTranslations = bunRun("--filter", "@openpost/web", "generate:i18n");
const ensureFreshTranslations = bunRun("--filter", "@openpost/web", "generate:i18n:fresh");

// Expo is a separate install. Knip loads its Metro config before the mobile source checks.
const installMobile = bun("install", "--frozen-lockfile", { cwd: "apps/mobile" });
const mobileCheck = bunRun("check:source", { cwd: "apps/mobile" });

function mobileDependenciesFresh(directory = root) {
  const mobileDir = path.join(directory, "apps/mobile");
  const nodeModules = path.join(mobileDir, "node_modules");
  const expoDir = path.join(nodeModules, "expo");
  if (!existsSync(expoDir)) return false;
  try {
    if (missingMobileDependencies(mobileDir).length > 0) return false;
    const installedMtime = Math.max(statSync(nodeModules).mtimeMs, statSync(expoDir).mtimeMs);
    for (const manifest of ["bun.lock", "package.json"]) {
      const manifestPath = path.join(mobileDir, manifest);
      if (existsSync(manifestPath) && statSync(manifestPath).mtimeMs > installedMtime) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

const mobileInstallSteps = () => (mobileDependenciesFresh() ? [] : [installMobile]);

const checks = {
  contracts: stage("contracts", [
    bun("scripts/check-contracts.mjs"),
    bun("scripts/check-handwritten-contracts.mjs"),
  ]),
  // The payload assertions run after both builds because they inspect the
  // built dist output that clean checkouts only produce here.
  "npm-packages": stage("npm packages", [
    commandStep("bun", "run", "check", { cwd: "packages/sdk" }),
    commandStep("bun", "run", "test", { cwd: "packages/sdk" }),
    commandStep("bun", "run", "build", { cwd: "packages/sdk" }),
    commandStep("bun", "check", "--no-script", { cwd: "packages/cli" }),
    commandStep("bun", "test", { cwd: "packages/cli" }),
    commandStep("bun", "run", "build", { cwd: "packages/cli" }),
    bunTest("tests/build/npm-package-build.test.mjs"),
    bun("scripts/check-npm-package-build.mjs"),
  ]),
  "n8n-package": stage("n8n package", [
    bun("scripts/generate-selected-automation-contract.mjs", "--check"),
    commandStep("bun", "check", "--no-script", "-p", "tsconfig.json", {
      cwd: "packages/n8n-nodes-openpost",
    }),
    commandStep("bun", "run", "test", { cwd: "packages/n8n-nodes-openpost" }),
    commandStep("bun", "run", "lint", { cwd: "packages/n8n-nodes-openpost" }),
    commandStep("bun", "run", "build", { cwd: "packages/n8n-nodes-openpost" }),
    bunTest("tests/build/n8n-package-build.test.mjs"),
    bun("scripts/check-n8n-package-build.mjs"),
  ]),
  "build-graph": stage("build graph", [bun("scripts/check-build-graph.mjs")]),
  assets: stage("asset surfaces", [bun("scripts/asset-surfaces.mjs")]),
  workflows: stage("GitHub Actions workflows", [
    bun("scripts/check-automation-paths.mjs"),
    bun("scripts/check-release-workflows.mjs"),
    {
      type: "actionlint",
      version: "1.7.12",
      display: "actionlint v1.7.12",
    },
  ]),
  "mcp-registry": stage("MCP registry", [bun("scripts/check-mcp-registry.mjs")]),
  docs: stage("documentation policy", [
    prepareDocsWorkspace,
    bunRun("--filter", "@openpost/docs", "check"),
    bunTest(
      "apps/docs/lib/api-document.test.ts",
      "apps/docs/lib/page-tree.test.ts",
      "apps/docs/lib/search-ranking.test.ts",
    ),
    bun("scripts/check-doc-links.mjs"),
    bun("scripts/check-doc-redirects.mjs"),
  ]),
  "release-version": stage("release version", [
    bunTest("tests/build/posthog-source-maps.test.ts"),
    bun("scripts/release-surfaces.mjs"),
  ]),
  "app-routes": stage("application routes", [
    bun("scripts/generate-app-route-manifest.mjs", "--check"),
  ]),
  "public-routes": stage("public routes", [
    bunX("turbo", "run", "_test:public-build", {
      env:
        !process.env.CI && process.env.OPENPOST_PUBLIC_ARTIFACTS_REBUILD_PROOF !== "1"
          ? {
              OPENPOST_PUBLIC_ARTIFACTS_PREBUILT: "1",
              OPENPOST_PUBLIC_ARTIFACTS_REBUILD_PROOF: "0",
            }
          : {},
    }),
    bun("scripts/check-marketing-route-manifest.mjs"),
  ]),
  "legal-policy": stage("legal policy", [
    bun("scripts/legal-policy-manifest.mjs", "check"),
    bun("scripts/check-browser-storage-inventory.mjs"),
  ]),
  "provider-certification": stage("provider certification", [
    bun("scripts/provider-certification-manifest.mjs", "check"),
  ]),
  "provider-facts": stage("provider facts", [
    bun("scripts/provider-catalog-facts.mjs"),
    bun("scripts/check-platform-text-conformance.mjs"),
    bun("apps/marketing/scripts/sync-provider-reference-limits.mjs", "--check"),
  ]),
  "plan-catalog": stage("plan catalog", [
    bun("scripts/plan-catalog.mjs", "--check"),
    bunTest("packages/plan-catalog/src/index.test.ts"),
  ]),
  changelog: stage("changelog", [
    bun("scripts/check-changelog.mjs"),
    bunTest("packages/changelog/src/index.test.mjs"),
  ]),
  "social-images": stage("social images", [bun("scripts/social-images/catalog.mjs", "--check")]),
  "go-reachability": stage("Go reachability", [commandStep("scripts/check-go-deadcode.sh")]),
  reachability: stage("production reachability", [
    ...mobileInstallSteps(),
    bunX(
      "knip",
      "--config",
      "config/knip.jsonc",
      "--production",
      "--include",
      "files",
      "--no-config-hints",
    ),
  ]),
  "secret-scan": stage("secret scan", [commandStep("bash", "scripts/scan-secrets.sh")]),
  compatibility: stage("compatibility surfaces", [bun("scripts/compatibility-surfaces.mjs")]),
  "ui-consistency": stage("UI consistency", [
    bun("scripts/check-ui-consistency.mjs"),
    bun("scripts/check-navigation.mjs"),
    bun("scripts/sync-static-ui.mjs", "--check"),
    commandStep("bun", "scripts/sync-static-404.mjs", "--check", { cwd: "apps/marketing" }),
  ]),
  "query-migration": stage("Query migration", [
    bun("scripts/check-query-migration.mjs"),
    bun("scripts/check-query-effect-fetch.mjs"),
  ]),
  agents: stage("agent instructions", [bun("scripts/agent-doctor.mjs")]),
};

// Check stages inspect the checkout. Repository regression tests have one
// owner: `bun test ./scripts` (the `test` task and the CI repository job).
// Public routes build both production sites twice, so they stay out of the
// policy aggregate. CI proves them in a dedicated job; local `check` still
// runs them as their own phase. Go reachability belongs to the Go quality
// job in CI and to the full local check.
// The contract check generates into a snapshot and never writes the checkout,
// so read-only checks that neither read nor write Paraglide translations or
// generated docs outputs run concurrently with `docs` and `translations`.
const policyParallelWithDocs = [
  "workflows",
  "mcp-registry",
  "release-version",
  "secret-scan",
  "app-routes",
  "legal-policy",
  "provider-certification",
  "provider-facts",
  "plan-catalog",
  "changelog",
  "compatibility",
  "ui-consistency",
];
// These checks read generated docs outputs (or walk apps/web/src including
// paraglide), so they run in the follow-up phase after `docs` and `translations`.
const policyAfterDocsAndTranslations = [
  "build-graph",
  "social-images",
  "query-migration",
  "assets",
  "reachability",
];

if (import.meta.main) {
  try {
    const local = ["setup", "dev", "doctor"].includes(command);
    if (local && (options.has("--help") || rawScope === "-h")) {
      console.log(localHelp());
      process.exit(0);
    }
    if (local && [...options].some((option) => option !== "--plan")) {
      throw new Error(localHelp());
    }
    if (local) delete process.env.OPENPOST_AGENT_OUTPUT;
    else if (options.has("--agent")) process.env.OPENPOST_AGENT_OUTPUT = "1";
    agentOutput = process.env.OPENPOST_AGENT_OUTPUT === "1";
    process.env.PATH = localToolPath(root);
    process.env.GOTOOLCHAIN ??= "auto";
    const plan =
      command === "check:affected"
        ? affectedPlan(
            (await import("./affected-checks.mjs")).affectedSelection(process.argv.slice(3), root),
          )
        : resolvePlan(
            command,
            scope,
            (flags[0] === "--" ? flags.slice(1) : flags).filter(
              (flag) => flag !== "--plan" && flag !== "--agent",
            ),
          );
    if (options.has("--plan")) {
      console.log(JSON.stringify(publicPlan(plan), null, 2));
    } else {
      if (command === "setup" || command === "dev") await ensureLocalTools();
      if (plan.affected) {
        console.log(
          agentOutput ? affectedSummary(plan) : JSON.stringify(publicPlan(plan), null, 2),
        );
      }
      await execute(plan);
      if (plan.command !== "dev" && plan.command !== "doctor") await pruneTurboCache();
      if (plan.affected) {
        console.log(
          plan.affected.files.length || plan.affected.fallback
            ? `${plan.command}: selected checks passed`
            : `${plan.command}: no local changes selected`,
        );
        if (plan.affected.hint) console.log(plan.affected.hint);
        console.log(`Omitted: ${plan.affected.omitted.join("; ")}. ${plan.affected.proof}`);
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

async function ensureLocalTools() {
  let problem = scope === "backend" ? undefined : nodeTool(scope).problem;
  if (!problem && (!scope || scope === "backend")) problem = serverToolProblem();
  if (!problem) return;
  // Loading the entire profile would provision server tools for a web-only checkout.
  if (
    webScopes.includes(scope) ||
    process.env.DEVENV_ROOT ||
    !Bun.which("devenv", { PATH: process.env.PATH })
  ) {
    throw new Error(scope ? problem : `${problem}\nRun bun run setup --help for web-only options.`);
  }
  console.log("Loading the checkout's pinned tools with Devenv…");
  process.exit(
    await spawnTaskProcess(["devenv", "shell", "--", "bun", ...process.argv.slice(1)], {
      timeoutMs: command === "dev" ? 0 : DEFAULT_STEP_TIMEOUT_MS,
    }),
  );
}

export function resolvePlan(requestedCommand, requestedScope, args = []) {
  if (!requestedCommand) throw new Error(help());
  switch (requestedCommand) {
    case "setup":
    case "doctor": {
      if (requestedScope && !webScopes.includes(requestedScope))
        throw unsupported(requestedCommand, requestedScope, webScopes);
      if (requestedCommand === "setup") return setupPlan(requestedScope);
      const doctor = bun(
        "--no-install",
        "scripts/dev-doctor.mjs",
        ...(requestedScope ? [requestedScope] : []),
      );
      return plan("doctor", requestedScope, [[stage("local tools", [doctor])]]);
    }
    case "dev":
      return devPlan(requestedScope);
    case "format":
    case "format:check":
      return formatPlan(requestedCommand, requestedScope);
    case "lint":
      return lintPlan(requestedScope);
    case "fallow":
      if (requestedScope) throw unsupported("fallow", requestedScope, []);
      return fallowPlan();
    case "check":
      return checkPlan(requestedScope);
    case "test":
      return testPlan(requestedScope, args);
    case "build":
      return buildPlan(requestedScope);
    case "preflight":
    case "verify":
      if (requestedScope) throw unsupported(requestedCommand, requestedScope, []);
      return verificationPlan(requestedCommand);
    default:
      throw new Error(`unknown task ${JSON.stringify(requestedCommand)}\n${help()}`);
  }
}

function verificationPlan(command) {
  const local = command === "preflight";
  const format = taskStage("format check", "format:check");
  const quality = [taskStage("lint", "lint"), taskStage("dead code", "fallow")];
  const phases = [[taskStage("static checks", "check")]];
  if (local) {
    phases.unshift([format]);
    quality.push(
      checks["npm-packages"],
      checks["n8n-package"],
      stage("mobile source checks", [mobileCheck]),
    );
  } else {
    quality.unshift(format);
  }
  phases.push(quality, [taskStage("tests", "test")]);
  if (!local) phases.push([taskStage("production builds", "build")]);
  return plan(command, undefined, phases);
}

function affectedPathPhases(selection) {
  if (!selection.files.length) return [];
  const phases = [];
  if (selection.mergeBase)
    phases.push([
      stage("committed whitespace", [
        commandStep("git", "diff", "--check", selection.mergeBase, selection.head),
      ]),
    ]);
  phases.push([
    stage("changed syntax and format", [
      commandStep("bash", "scripts/changed-files-check.sh", "--files0", {
        input: `${selection.files.join("\0")}\0`,
      }),
    ]),
  ]);
  return phases;
}

/** What was selected, in the few lines an agent needs to trust the result. */
function affectedSummary({ affected, phases }) {
  const { fallback, files, reasons } = affected;
  const shown = files.slice(0, 5).join(", ");
  return [
    `${files.length} changed file${files.length === 1 ? "" : "s"}${files.length ? `: ${shown}` : ""}${files.length > 5 ? ", …" : ""}`,
    ...(fallback ? [`Full preflight: ${reasons.join("; ")}`] : []),
    ...(files.length || fallback ? [`${phases.flat().length} checks`] : []),
  ].join("\n");
}

/** Lints only the changed files, or for Go only the packages that hold them. */
function changedLintStages({ server, cli, sites, web, webSvelte }) {
  // A selection can consist of files the linter's own configuration ignores.
  const lint = (...args) => bun("lint", "--no-script", "--no-error-on-unmatched-pattern", ...args);
  const webSteps = [
    ...(web.length ? [lint(...web, { cwd: "apps/web" })] : []),
    ...(webSvelte.length
      ? [lint("--config", "eslint.config.js", ...webSvelte, { cwd: "apps/web" })]
      : []),
    ...(sites.length ? [lint("--config", "apps/web/.oxlintrc.json", ...sites)] : []),
  ];
  // golangci-lint takes one lock per machine, so another checkout's lint would fail this one.
  const goLint = (...args) =>
    commandStep("golangci-lint", "run", "--allow-parallel-runners", ...args);
  const goSteps = [
    ...(server.length
      ? [goLint("--build-tags", "dev", ...server, { cwd: "apps/server", prepareEmbed: true })]
      : []),
    ...(cli.length ? [goLint(...cli, { cwd: "apps/cli" })] : []),
  ];
  return [
    ...(webSteps.length ? [stage("changed web lint", webSteps)] : []),
    ...(goSteps.length ? [stage("changed Go lint", goSteps)] : []),
  ];
}

function relativeTo(directory, files) {
  return files
    .map((file) => path.posix.relative(directory, file))
    .map((file) => (file.startsWith("../") ? file : `./${file}`));
}

/** The checks and tests closest to the change, meant to run after every edit. */
function fastPlan(selection) {
  const { extraChecks, files, focus, scopes } = selection;
  const { go: goFocus, packages, sites, web, webChecks } = focus;
  const prepare = [];
  // Vite and Chromium cost far more than the rest, so they wait until it passes.
  const component = [];
  // Side by side, so one run reports every kind of mistake.
  const main = [
    ...affectedPathPhases(selection).flat(),
    ...changedLintStages(selection.lintFiles),
    ...extraChecks.map((name) => checks[name]).filter(Boolean),
  ];

  if (web || sites.length || packages.length) {
    prepare.push(
      stage("web preparation", [
        ensureFreshTranslations,
        bunX("turbo", "run", "build", "--filter", "@openpost/ui"),
        // The video command check syncs while `bun check` reads the generated types. After
        // this one it only rewrites the notes `svelte-kit sync` keeps for itself.
        ...(webChecks.includes("check:mcp-video-commands") ||
        !existsSync(path.join(root, "apps/web/node_modules/$app/tsconfig.json"))
          ? [bunRun("--filter", "@openpost/web", "sync")]
          : []),
      ]),
    );
  }
  if (goFocus) {
    const { needsDatabase, reverseDependents } = goFocus;
    // Vet type-checks code and tests without linking a test binary per package.
    main.push(
      stage("backend types", [
        go("vet", "-tags", "dev", ...goFocus.packages, ...reverseDependents, {
          cwd: "apps/server",
        }),
      ]),
    );
    const tests = go("test", "-tags", "dev", ...goFocus.packages, { cwd: "apps/server" });
    main.push(
      needsDatabase ? postgresTestStage("backend tests", tests) : stage("backend tests", [tests]),
    );
  }
  if (web?.typecheckFiles?.length) {
    main.push(
      stage("frontend types", [
        bun(
          "check",
          "--no-script",
          "--no-follow-imports",
          "--no-pretty",
          ...relativeTo("apps/web", web.typecheckFiles),
          { cwd: "apps/web" },
        ),
      ]),
    );
  }
  // One Turbo process builds shared output before anything reads it.
  const typeTasks = [
    ...(web && !web.typecheckFiles ? ["@openpost/web#check:typecheck"] : []),
    ...webChecks.map((name) => `@openpost/web#${name}`),
    ...sites.map((site) =>
      site === "marketing" ? "@openpost/site#check" : "@openpost/ui-site#check",
    ),
  ];
  if (typeTasks.length) {
    // Both of these run `svelte-kit sync`, which reads and rewrites `route_meta_data.json`
    // every time and fails when another sync has only half written it.
    const bothSync = ["check:typecheck", "check:mcp-video-commands"].every((name) =>
      typeTasks.includes(`@openpost/web#${name}`),
    );
    main.push(
      stage("web checks", [
        bunX("turbo", "run", ...typeTasks, "--concurrency", bothSync ? "1" : "2", {
          env: { OPENPOST_CHECK_PREPARED: "1" },
        }),
      ]),
    );
  }
  if (packages.length) {
    main.push(
      stage("changed packages", [
        bunX(
          "turbo",
          "run",
          "check",
          "test",
          "--concurrency",
          "2",
          ...packages.flatMap((name) => ["--filter", `./packages/${name}`]),
        ),
      ]),
    );
  }
  if (web) {
    const cwd = "apps/web";
    const { browser, serverBunEligible, serverVitest } = web;
    if (serverBunEligible.length) {
      main.push(
        stage("related web tests", [
          commandStep("bun", "test", "--timeout=30000", ...relativeTo(cwd, serverBunEligible), {
            cwd,
          }),
        ]),
      );
    }
    const heavier = [
      ...(serverVitest.length
        ? [bunX("vitest", "run", "--project", "server", ...relativeTo(cwd, serverVitest), { cwd })]
        : []),
      ...(browser.length
        ? [
            commandStep(
              "node",
              "scripts/component-browser-tests.mjs",
              ...browser.map((file) => file.slice(`${cwd}/`.length)),
              // One batch at a time also shares one warm dependency cache.
              { cwd, env: { OPENPOST_COMPONENT_BATCH_CONCURRENCY: "1" } },
            ),
          ]
        : []),
    ];
    if (heavier.length) component.push(stage("related component tests", heavier));
  }
  if (scopes.includes("marketing")) {
    main.push(
      stage("marketing tests", [
        commandStep("bun", "run", "test:server", { cwd: "apps/marketing" }),
      ]),
    );
  }
  for (const scope of ["cli", "docs", "mobile", "ui-site"]) {
    if (!scopes.includes(scope)) continue;
    if (scope === "mobile") {
      main.push(stage("mobile source checks", [...mobileInstallSteps(), mobileCheck]));
      continue;
    }
    if (scope !== "ui-site") main.push(...checkPlan(scope, { skipContracts: true }).phases.flat());
    main.push(...testPlan(scope).phases.flat());
  }
  for (const [label, tests] of [
    ["affected script tests", selection.scriptTests],
    ["affected build tests", selection.buildTests],
  ]) {
    if (tests.length) main.push(stage(label, [bunTest("--timeout=30000", ...tests)]));
  }
  if (selection.needsFallow) main.push(...fallowPlan().phases.flat());

  return {
    ...plan(
      "check:fast",
      undefined,
      files.length ? [prepare, main, component].filter((phase) => phase.length > 0) : [],
    ),
    affected: selection,
    keepGoing: true,
  };
}

export function affectedPlan(selection) {
  if (selection.fast && !selection.fallback) return fastPlan(selection);
  const phases = affectedPathPhases(selection);
  if (selection.fallback) {
    const full = resolvePlan("preflight");
    return {
      ...full,
      command: "check:affected",
      affected: selection,
      phases: [...phases, ...full.phases],
    };
  }
  const used = new Set();
  const commands = new Set();
  const append = (selected) => {
    for (const items of selected.phases) {
      const fresh = items.flatMap((item) => {
        if (used.has(item.label)) return [];
        used.add(item.label);
        const steps = item.steps.filter((step) => {
          const key = JSON.stringify(step);
          if (commands.has(key)) return false;
          commands.add(key);
          return true;
        });
        return steps.length ? [{ ...item, steps }] : [];
      });
      if (fresh.length) phases.push(fresh);
    }
  };
  if (selection.files.length) {
    phases.at(-1).push(...changedLintStages(selection.lintFiles));
    // Run targeted extra checks (contracts, changelog, workflows, npm/n8n, etc.)
    const extraStages = (selection.extraChecks ?? []).map((name) => checks[name]).filter(Boolean);
    if (extraStages.length) {
      append(plan("check", "affected-checks", [extraStages]));
    }
    if (selection.needsFallow) {
      append(fallowPlan());
    }

    // Run targeted scope typechecks without redundantly invoking `contracts`
    // unless contract inputs actually changed (already queued above).
    // Independent scope typechecks (backend, cli, docs) run in parallel with
    // frontend/marketing/ui-site typechecks once translations are prepared.
    const webTargets = [
      ["frontend", "@openpost/web"],
      ["marketing", "@openpost/site"],
      ["ui-site", "@openpost/ui-site"],
    ].filter(([name]) => selection.scopes.includes(name));
    const parallelScopeChecks = [];
    if (webTargets.length > 0) {
      if (webTargets.length === 1) {
        const webCheck = checkPlan(webTargets[0][0], { skipContracts: true });
        if (webCheck.phases.length > 1) {
          append(plan("check", "affected-translations", [webCheck.phases[0]]));
          parallelScopeChecks.push(...webCheck.phases[1]);
        } else {
          parallelScopeChecks.push(...webCheck.phases[0]);
        }
      } else {
        append(
          plan("check", "affected-translations", [
            [stage("frontend translations", [ensureFreshTranslations])],
          ]),
        );
        parallelScopeChecks.push(
          stage(`${webTargets.map(([name]) => name).join(" and ")} types`, [
            bunX("turbo", "run", "check", ...webTargets.flatMap(([, pkg]) => ["--filter", pkg]), {
              env: { OPENPOST_CHECK_PREPARED: "1" },
            }),
          ]),
        );
      }
    }
    for (const owner of selection.scopes) {
      if (
        owner === "frontend" ||
        owner === "marketing" ||
        owner === "ui-site" ||
        owner === "mobile"
      )
        continue;
      for (const items of checkPlan(owner, { skipContracts: true }).phases) {
        parallelScopeChecks.push(...items);
      }
    }
    if (parallelScopeChecks.length) {
      append(plan("check", "affected-scopes", [parallelScopeChecks]));
    }

    // Run targeted tests in parallel where independent.
    const testPhase = [];
    if (selection.scriptTests?.length) {
      testPhase.push(
        stage("affected script tests", [bunTest("--timeout=30000", ...selection.scriptTests)]),
      );
    }
    if (selection.buildTests?.length) {
      testPhase.push(
        stage("affected build tests", [bunTest("--timeout=30000", ...selection.buildTests)]),
      );
    }
    if (selection.packages?.length) {
      testPhase.push(
        stage("affected package tests", [
          bunX(
            "turbo",
            "run",
            "test",
            "--concurrency",
            "4",
            ...selection.packages.flatMap((name) => ["--filter", name]),
          ),
        ]),
      );
    }
    for (const owner of selection.scopes) {
      if (owner === "mobile") {
        testPhase.push(stage("mobile source checks", [...mobileInstallSteps(), mobileCheck]));
      } else {
        for (const items of testPlan(owner).phases) {
          testPhase.push(...items);
        }
      }
    }
    if (testPhase.length) append(plan("test", "affected", [testPhase]));
  }
  return { ...plan("check:affected", undefined, phases), affected: selection };
}

function setupPlan(scope) {
  const steps = [installWorkspace];
  if (scope === "docs") {
    steps.push(prepareDocsWorkspace);
  } else {
    steps.push(generateTranslations);
    if (!scope || scope === "frontend") steps.push(bunRun("--filter", "@openpost/web", "sync"));
    if (!scope || scope === "marketing")
      steps.push(bunX("svelte-kit", "sync", { cwd: "apps/marketing" }));
    if (!scope || scope === "ui-site")
      steps.push(bunX("svelte-kit", "sync", { cwd: "apps/ui-site" }));
    if (!scope) steps.push(bunRun("browser:install"));
  }
  return plan("setup", scope, [[stage("development dependencies", steps)]]);
}

function devPlan(requestedScope) {
  const supported = [...webScopes, "backend"];
  if (requestedScope && !supported.includes(requestedScope)) {
    throw unsupported("dev", requestedScope, supported);
  }
  const { port, url, apiPort, api } = devAddresses(root);
  const server = (label, step) => stage(label, [{ ...step, timeoutMs: 0 }]);
  const stages = {
    frontend: server(
      requestedScope ? `OpenPost at ${url}` : "Preparing OpenPost",
      bunRun(
        "dev",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--strictPort",
        "--logLevel",
        "warn",
        {
          cwd: "apps/web",
          env: {
            OPENPOST_DEV_BACKEND_URL:
              (requestedScope && process.env.OPENPOST_DEV_BACKEND_URL) || api,
          },
        },
      ),
    ),
    backend: server(
      `API at ${api}`,
      go("run", "-tags", "dev", "./cmd/openpost", {
        cwd: "apps/server",
        env: {
          OPENPOST_DEV_API_ONLY: "1",
          OPENPOST_PORT: String(apiPort),
          OPENPOST_APP_URL: url,
          OPENPOST_PUBLIC_URL: url,
          ...(!requestedScope && privateServerSettings(root)),
        },
      }),
    ),
    marketing: server("marketing development server", bunRun("--filter", "@openpost/site", "dev")),
    docs: server("documentation development server", bunRun("--filter", "@openpost/docs", "dev")),
    "ui-site": server("UI site development server", bunRun("--filter", "@openpost/ui-site", "dev")),
  };
  const prepare = existsSync(path.join(root, "node_modules/.bin/turbo"))
    ? bunRun("postinstall")
    : installWorkspace;
  return plan("dev", requestedScope, [
    ...(requestedScope === "backend" ? [] : [[stage("prepare workspace", [prepare])]]),
    requestedScope ? [stages[requestedScope]] : [stages.frontend, stages.backend],
  ]);
}

function formatPlan(requestedCommand, requestedScope) {
  if (requestedScope && !surfaceScopes.includes(requestedScope)) {
    throw unsupported(requestedCommand, requestedScope, surfaceScopes);
  }
  const check = requestedCommand === "format:check";
  const bunFmt = (label, target, cwd, config) =>
    stage(label, [
      bun(
        "fmt",
        "--no-script",
        ...(config ? ["--config", config] : []),
        check ? "--check" : "--write",
        target,
        cwd ? { cwd } : {},
      ),
    ]);
  const gofmt = (label, directory) =>
    stage(label, [
      {
        type: "gofmt",
        directory,
        check,
        display: `gofmt ${check ? "--check" : "--write"} ${directory}`,
      },
    ]);
  const stages = {
    frontend: bunFmt("frontend format", ".", "apps/web"),
    backend: gofmt("backend format", "apps/server"),
    cli: gofmt("CLI format", "apps/cli"),
    marketing: bunFmt("marketing format", ".", "apps/marketing"),
    docs: bunFmt("documentation format", "apps/docs"),
    "ui-site": bunFmt("UI site format", ".", "apps/ui-site"),
  };
  if (requestedScope) return plan(requestedCommand, requestedScope, [[stages[requestedScope]]]);
  return plan(requestedCommand, undefined, [
    [bunFmt("repository format", "."), stages.backend, stages.cli],
  ]);
}

function fallowPlan() {
  // Dead-code findings gate changed sources; complexity remains a separate
  // report. Fallow's combined audit enforces health thresholds even when
  // dead-code rules are warn, so it cannot implement the advisory health policy.
  const base = process.env.OPENPOST_FALLOW_BASE;
  const historyArgs = process.env.OPENPOST_FALLOW_CI === "1" ? [] : ["--hotspots", "--targets"];
  const auditArgs = [
    "audit",
    ...(base && !/^0+$/.test(base) ? ["--base", base] : []),
    "--max-crap",
    "400",
  ];
  return plan("fallow", undefined, [
    [
      stage("changed-code audit", [bun("scripts/fallow-dead-code-gate.mjs", ...auditArgs)]),
      stage("complexity and hotspots", [
        bunX(
          "fallow",
          "health",
          "--report-only",
          "--complexity",
          ...historyArgs,
          "--file-scores",
          "--score",
        ),
      ]),
      stage("mobile audit and health", [
        ...mobileInstallSteps(),
        bun("scripts/fallow-dead-code-gate.mjs", "--root", "apps/mobile", ...auditArgs),
        bunX(
          "fallow",
          "--root",
          "apps/mobile",
          "health",
          "--report-only",
          "--complexity",
          ...historyArgs,
          "--file-scores",
          "--score",
        ),
      ]),
    ],
  ]);
}

function lintPlan(requestedScope) {
  if (requestedScope && !surfaceScopes.includes(requestedScope)) {
    throw unsupported("lint", requestedScope, surfaceScopes);
  }
  const frontend = stage("frontend lint", [
    bunX("turbo", "run", "lint:bun", "lint:svelte", "--filter", "@openpost/web"),
  ]);
  const backend = stage("backend lint", [
    commandStep("golangci-lint", "run", "--build-tags", "dev", "./...", {
      cwd: "apps/server",
      prepareEmbed: true,
    }),
  ]);
  const cli = stage("CLI lint", [
    commandStep("golangci-lint", "run", "./...", { cwd: "apps/cli" }),
  ]);
  const marketing = stage("marketing lint", [
    bun("lint", "--no-script", "--config", "apps/web/.oxlintrc.json", "apps/marketing"),
  ]);
  const uiSite = stage("UI site lint", [
    bun("lint", "--no-script", "--config", "apps/web/.oxlintrc.json", "apps/ui-site"),
  ]);
  const docs = checks.docs;
  const byScope = { frontend, backend, cli, marketing, docs, "ui-site": uiSite };
  if (requestedScope) return plan("lint", requestedScope, [[byScope[requestedScope]]]);
  return plan("lint", undefined, [[frontend, backend, marketing, uiSite], [cli]]);
}

function checkPlan(requestedScope, { skipContracts = false } = {}) {
  if (requestedScope && checks[requestedScope] && requestedScope !== "docs") {
    return plan("check", requestedScope, [[checks[requestedScope]]]);
  }
  const supported = [...surfaceScopes, "frontend-marketing", "policy", ...Object.keys(checks)];
  if (requestedScope && !supported.includes(requestedScope)) {
    throw unsupported("check", requestedScope, supported);
  }

  const contracts = checks.contracts;
  const translations = stage("frontend translations", [ensureFreshTranslations]);
  const frontend = stage("frontend types", [
    bunX("turbo", "run", "check", "--filter", "@openpost/web", {
      env: { OPENPOST_CHECK_PREPARED: "1" },
    }),
  ]);
  const marketing = stage("marketing types", [
    bunX("turbo", "run", "check", "--filter", "@openpost/site", {
      env: { OPENPOST_CHECK_PREPARED: "1" },
    }),
  ]);
  const uiSite = stage("UI site types", [
    bunX("turbo", "run", "check", "--filter", "@openpost/ui-site", {
      env: { OPENPOST_CHECK_PREPARED: "1" },
    }),
  ]);
  // One dependency graph builds shared UI output before any consumer reads it.
  // Separate Turbo processes can rebuild dist while another checker is running.
  const frontendAndMarketing = stage("frontend and marketing types", [
    bunX("turbo", "run", "check", "--filter", "@openpost/web", "--filter", "@openpost/site", {
      env: { OPENPOST_CHECK_PREPARED: "1" },
    }),
  ]);
  const frontendMarketingAndUiSite = stage("frontend, marketing, and UI site types", [
    bunX(
      "turbo",
      "run",
      "check",
      "--filter",
      "@openpost/web",
      "--filter",
      "@openpost/site",
      "--filter",
      "@openpost/ui-site",
      {
        env: { OPENPOST_CHECK_PREPARED: "1" },
      },
    ),
  ]);
  const backend = stage("backend types", [
    go("test", "-tags", "dev", "-run", "^$", "./...", { cwd: "apps/server" }),
  ]);
  const cli = stage("CLI types", [go("test", "-run", "^$", "./...", { cwd: "apps/cli" })]);

  if (requestedScope === "frontend") {
    return plan("check", requestedScope, [
      skipContracts ? [translations] : [contracts, translations],
      [frontend],
    ]);
  }
  if (requestedScope === "frontend-marketing") {
    return plan("check", requestedScope, [
      skipContracts ? [translations] : [contracts, translations],
      [frontendAndMarketing],
    ]);
  }
  if (requestedScope === "backend")
    return plan("check", requestedScope, [...(skipContracts ? [] : [[contracts]]), [backend]]);
  if (requestedScope === "cli")
    return plan("check", requestedScope, [...(skipContracts ? [] : [[contracts]]), [cli]]);
  if (requestedScope === "marketing")
    return plan("check", requestedScope, [[translations], [marketing]]);
  if (requestedScope === "ui-site")
    return plan("check", requestedScope, [[translations], [uiSite]]);
  if (requestedScope === "docs") return plan("check", requestedScope, [[checks.docs]]);

  const phaseZero = policyParallelWithDocs.map((name) => checks[name]);
  const phaseOne = policyAfterDocsAndTranslations.map((name) => checks[name]);
  if (requestedScope === "policy") {
    return plan("check", requestedScope, [
      [checks.docs, translations, contracts, ...phaseZero],
      phaseOne,
    ]);
  }
  return plan("check", undefined, [
    [contracts, translations],
    [frontendMarketingAndUiSite, backend, cli],
    [checks.docs, ...phaseZero, checks["go-reachability"]],
    phaseOne,
    // The production-artifact proof rebuilds both public sites, so it runs
    // after policy work instead of inside the policy aggregate.
    ...(process.env.CI || process.env.OPENPOST_CHECK_PUBLIC_ROUTES === "1"
      ? [[checks["public-routes"]]]
      : []),
  ]);
}

function postgresTestStage(label, command) {
  return stage(label, [
    { type: "postgres-check", display: "ensure test PostgreSQL at OPENPOST_TEST_POSTGRES_URL" },
    { ...command, useTestPostgresEnv: true },
  ]);
}

function testPlan(requestedScope, args = []) {
  const supported = [...surfaceScopes, ...browserScopes];
  if (requestedScope && !supported.includes(requestedScope)) {
    throw unsupported("test", requestedScope, supported);
  }
  const backendArguments = ["test", "-tags", "dev"];
  if (process.env.OPENPOST_GO_TEST_RACE === "1") {
    backendArguments.push("-race", "-timeout=30m");
  }
  if (process.env.OPENPOST_GO_COVERAGE_FILE) {
    backendArguments.push(`-coverprofile=${process.env.OPENPOST_GO_COVERAGE_FILE}`);
  }
  if (process.env.OPENPOST_GO_TEST_SHARD) {
    backendArguments.push(
      "-run",
      shardRunPattern("apps/server", process.env.OPENPOST_GO_TEST_SHARD, root),
    );
  }
  backendArguments.push(...(requestedScope === "backend" && args.length ? args : ["./..."]));
  const backend = postgresTestStage(
    "backend tests",
    go(...backendArguments, { cwd: "apps/server" }),
  );
  // The CLI's JSON round trips read apps/web/openapi.json outside Go's module cache boundary.
  const cli = stage("CLI tests", [go("test", "-count=1", "./...", { cwd: "apps/cli" })]);
  // Split web tests into separately cached Turbo tasks so a single browser
  // failure never discards the cached server test run, while serializing the
  // three heavy web suites (server uses 4 threads; browser uses 2 Chromium
  // instances) so they don't over-commit memory on a 16 GB workstation.
  const frontend = stage("frontend tests", [
    bunX(
      "turbo",
      "run",
      "test:server",
      "test:browser",
      "test:production",
      "--filter",
      "@openpost/web",
      "--concurrency",
      "1",
    ),
    bunX(
      "turbo",
      "run",
      "test",
      "--concurrency",
      "4",
      "--filter",
      "@openpost/query-catalog",
      "--filter",
      "@openpost/telemetry",
      "--filter",
      "@openpost/social-preview",
      "--filter",
      "@openpost/platform-text",
      "--filter",
      "@openpost/video-project",
      "--filter",
      "@openpost/dither",
    ),
  ]);
  const workspace = stage("workspace tests", [
    bunX("turbo", "run", "test", "--concurrency", "4", "--filter", "!@openpost/web"),
    bunX(
      "turbo",
      "run",
      "test:server",
      "test:browser",
      "test:production",
      "--filter",
      "@openpost/web",
      "--concurrency",
      "1",
    ),
  ]);
  // These tests spawn subprocesses and share the CPU with the Go suite.
  const repository = stage("repository tests", [bunTest("--timeout=30000", "./scripts")]);
  const marketing = stage("marketing tests", [
    commandStep("bun", "run", "test", { cwd: "apps/marketing" }),
    bunTest(
      "scripts/check-marketing-route-manifest.test.mjs",
      "scripts/marketing-agent-readiness.test.mjs",
      "scripts/legal-policy-manifest.test.mjs",
    ),
  ]);
  const docs = stage("documentation tests", [
    bunTest(
      "scripts/check-doc-links.test.mjs",
      "scripts/check-doc-redirects.test.mjs",
      "scripts/check-doc-telemetry.test.mjs",
      "scripts/docs-automation-examples.test.mjs",
      "scripts/sync-docs-external.test.mjs",
    ),
  ]);
  const uiSite = stage("UI site tests", [
    commandStep("bun", "run", "test", { cwd: "apps/ui-site" }),
  ]);
  const browser = {
    e2e: stage("browser tests", [
      bunX("playwright", "test", "--config", "tests/marketing/playwright.config.ts", ...args),
    ]),
    "e2e-app": postgresTestStage(
      "application browser tests",
      bunX("playwright", "test", "--config", "tests/app/playwright.config.ts", ...args),
    ),
  };

  if (browserScopes.includes(requestedScope))
    return plan("test", requestedScope, [[browser[requestedScope]]]);
  if (requestedScope) {
    const byScope = { frontend, backend, cli, marketing, docs, "ui-site": uiSite };
    return plan("test", requestedScope, [[byScope[requestedScope]]]);
  }
  return plan("test", undefined, [[backend, cli, repository], [workspace]]);
}

function buildPlan(requestedScope) {
  const buildScopes = [...surfaceScopes, "public-site"];
  if (requestedScope && !buildScopes.includes(requestedScope)) {
    throw unsupported("build", requestedScope, buildScopes);
  }
  const prepareDocs = stage("documentation inputs", [
    bun("scripts/sync-docs-external.mjs"),
    bun("scripts/sync-docs-openapi.mjs"),
    bun("scripts/social-images/catalog.mjs", "--check"),
  ]);
  const frontend = stage("frontend build", [
    bunX("turbo", "run", "build", "--filter", "@openpost/web"),
    bunRun("--filter", "@openpost/web", "package"),
  ]);
  const backend = stage("backend build", [{ type: "backend-build", display: "go build backend" }]);
  const cli = stage("CLI build", [go("build", "./...", { cwd: "apps/cli" })]);
  const marketing = stage("marketing build", [
    bunX("turbo", "run", "build", "--filter", "@openpost/site"),
  ]);
  const docs = stage("documentation build", [
    bunX("turbo", "run", "build", "--filter", "@openpost/docs"),
  ]);
  const uiSite = stage("UI site build", [
    bunX("turbo", "run", "build", "--filter", "@openpost/ui-site"),
  ]);
  const composePublicSite = stage("public site composition", [
    bun("scripts/compose-public-site.mjs"),
  ]);
  const byScope = { frontend, backend, cli, marketing, docs, "ui-site": uiSite };
  if (requestedScope === "docs") return plan("build", requestedScope, [[prepareDocs], [docs]]);
  if (requestedScope === "public-site") {
    return plan("build", requestedScope, [
      [prepareDocs],
      [
        stage("public builds", [
          bunX("turbo", "run", "build", "--filter", "@openpost/site", "--filter", "@openpost/docs"),
        ]),
      ],
      [composePublicSite],
    ]);
  }
  if (requestedScope) return plan("build", requestedScope, [[byScope[requestedScope]]]);
  return plan("build", undefined, [
    [prepareDocs],
    [stage("workspace builds", [bunX("turbo", "run", "build", "--filter", "!@openpost/ui-site")])],
    // UI site build runs after the web app build so neither rewrites
    // apps/web/src/lib/paraglide while the other is reading it.
    [uiSite, stage("embedded frontend", [bunRun("--filter", "@openpost/web", "package")])],
    [backend, cli],
  ]);
}

async function execute(taskPlan) {
  for (const phase of taskPlan.phases) {
    const controller = new AbortController();
    const running = phase.map((item) => runStage(item, controller, taskPlan.keepGoing));
    if (taskPlan.command === "dev" && !taskPlan.scope && phase.length > 1) {
      running.push(
        announceDevServer(root, controller.signal)
          .then(() => 0)
          .catch((error) => {
            controller.abort();
            console.error(error.message);
            return 1;
          }),
      );
    }
    const results = await Promise.all(running);
    if (results.some((result) => result !== 0))
      throw new Error(`${taskPlan.command}${taskPlan.scope ? ` ${taskPlan.scope}` : ""} failed`);
  }
}

// Turbo keeps its cache in .turbo/cache per checkout. Drop entries nobody has
// read or written for two weeks so long-lived checkouts stay bounded.
async function pruneTurboCache() {
  const directory = path.join(root, ".turbo", "cache");
  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const entries = await readdir(directory).catch(() => []);
  await Promise.all(
    entries.map(async (name) => {
      const file = path.join(directory, name);
      const info = await stat(file).catch(() => undefined);
      if (info?.isFile() && info.mtimeMs < cutoff) await rm(file, { force: true });
    }),
  );
}

async function runStage(taskStage, controller, keepGoing = false) {
  const started = performance.now();
  const seconds = () => ((performance.now() - started) / 1_000).toFixed(2);
  if (!agentOutput) console.log(`\n▶ ${taskStage.label}`);
  for (const step of taskStage.steps) {
    if (controller.signal.aborted) return 1;
    const output = agentOutput ? [] : undefined;
    const status = await runStep(step, controller.signal, output);
    if (step.timeoutMs === 0) controller.abort();
    if (status !== 0) {
      const interrupted = controller.signal.aborted;
      if (!keepGoing) controller.abort();
      if (!agentOutput) {
        console.error(`✗ ${taskStage.label}`);
      } else if (!interrupted) {
        // One write per stage, so parallel stages never mix their lines.
        const lines = compactDiagnostics(
          step.argv && agentCommand(step.argv),
          output.join("").replaceAll(`${root}/`, ""),
        );
        const nested = lines.some((line) => line.startsWith("Repro: "));
        console.error(
          [
            `✗ ${taskStage.label} (${seconds()}s)`,
            ...lines,
            ...(nested ? [] : [`Repro: ${reproduceCommand(step, root)}`]),
          ].join("\n"),
        );
      }
      return status;
    }
  }
  console.log(`✓ ${taskStage.label} (${seconds()}s)`);
  return 0;
}

async function runStep(step, signal, output) {
  if (step.type === "task") {
    return spawn(
      ["bun", "scripts/tasks.mjs", step.task, ...(step.scope ? [step.scope] : [])],
      { output },
      signal,
    );
  }
  if (step.type === "postgres-check") return checkTestPostgres((line) => report(line, output));
  if (step.type === "gofmt") return runGofmt(step, signal, output);
  if (step.type === "actionlint") return runActionlint(step, signal, output);
  if (step.type === "backend-build") return runBackendBuild(signal, output);
  if (step.prepareEmbed) {
    const directory = path.join(root, "apps/server/cmd/openpost/public");
    await mkdir(directory, { recursive: true });
    await Bun.write(path.join(directory, ".gitkeep"), "");
  }
  return spawn(agentOutput ? agentCommand(step.argv) : step.argv, { ...step, output }, signal);
}

function report(line, output) {
  if (output) output.push(`${line}\n`);
  else console.error(line);
}

// Go clones a template per test and Playwright recreates a suite database.
// Both use the checkout cluster locally. CI must supply its own server.
async function checkTestPostgres(fail) {
  if (!process.env.CI) {
    try {
      const pg = ensureTestPostgres({ root });
      resolvedTestPostgresEnv = pg.env;
      return 0;
    } catch (error) {
      fail(`Failed to ensure local test PostgreSQL: ${error.message}`);
      return 1;
    }
  }
  const raw = process.env.OPENPOST_TEST_POSTGRES_URL;
  if (!raw) {
    fail(
      "CI requires OPENPOST_TEST_POSTGRES_URL pointing to PostgreSQL 17 with a role that can create databases.",
    );
    return 1;
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail("OPENPOST_TEST_POSTGRES_URL is not a valid PostgreSQL URL.");
    return 1;
  }
  try {
    const socket = await Bun.connect({
      hostname: url.hostname,
      port: Number(url.port || 5432),
      socket: { data() {}, open() {}, error() {} },
    });
    socket.end();
    resolvedTestPostgresEnv = sanitizedTestPostgresEnv(raw, { root });
    return 0;
  } catch {
    fail(
      `PostgreSQL is not accepting connections at ${url.hostname}:${url.port || 5432}. Check the CI PostgreSQL service and OPENPOST_TEST_POSTGRES_URL.`,
    );
    return 1;
  }
}

async function runGofmt(step, signal, output) {
  const files = await gitFiles(step.directory, ".go");
  if (files.length === 0) return 0;
  if (!step.check) return spawn(["gofmt", "-w", ...files], { output }, signal);
  const result = await capture(["gofmt", "-l", ...files]);
  if (result.stdout.trim()) {
    report(result.stdout.trimEnd(), output);
    return 1;
  }
  return result.status;
}

async function runActionlint(step, signal, output) {
  const local = Bun.which("actionlint", { PATH: process.env.PATH });
  if (local) {
    const version = await capture([local, "-version"]);
    if (version.status === 0 && version.stdout.split("\n")[0]?.trim() === step.version) {
      return spawn([local], { output }, signal);
    }
  }
  return spawn(
    ["go", "run", `github.com/rhysd/actionlint/cmd/actionlint@v${step.version}`],
    { output },
    signal,
  );
}

async function runBackendBuild(signal, output) {
  const revision = (await capture(["git", "rev-parse", "HEAD"])).stdout.trim();
  const dirty =
    (await capture(["git", "diff", "--quiet"])).status !== 0 ||
    (await capture(["git", "diff", "--cached", "--quiet"])).status !== 0;
  return spawn(
    [
      "go",
      "build",
      "-buildvcs=false",
      `-ldflags=-X main.commit=${revision}${dirty ? "-dirty" : ""}`,
      "-o",
      "openpost",
      "./cmd/openpost",
    ],
    { cwd: "apps/server", output },
    signal,
  );
}

async function gitFiles(directory, suffix) {
  const result = await capture(["git", "ls-files", "-co", "--exclude-standard", "--", directory]);
  if (result.status !== 0) return [];
  return result.stdout
    .split("\n")
    .filter((file) => file.endsWith(suffix) && existsSync(path.join(root, file)));
}

// Never attach stdin unless a step explicitly supplies input, so a missing
// binary cannot sit on an install prompt.
async function spawn(argv, step = {}, signal) {
  const baseEnv =
    step.useTestPostgresEnv && resolvedTestPostgresEnv ? resolvedTestPostgresEnv : process.env;
  return spawnTaskProcess(
    argv,
    {
      cwd: step.cwd ? path.join(root, step.cwd) : root,
      env: { ...baseEnv, ...step.env },
      input: step.input,
      onOutput: step.output && ((text) => step.output.push(text)),
      timeoutMs: step.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS,
    },
    signal,
  );
}

async function capture(argv) {
  const child = Bun.spawn(argv, { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { status, stdout, stderr };
}

function plan(requestedCommand, requestedScope, phases) {
  return { command: requestedCommand, scope: requestedScope, phases };
}

export function publicPlan(taskPlan) {
  const result = {
    command: taskPlan.command,
    scope: taskPlan.scope ?? null,
    stages: taskPlan.phases.flatMap((items, phase) =>
      items.map((item) => {
        const entry = {
          phase,
          label: item.label,
          commands: item.steps.map((step) => step.display ?? step.argv?.join(" ") ?? step.type),
        };
        if (taskPlan.affected) entry.steps = item.steps.map(publicAffectedStep);
        return entry;
      }),
    ),
  };
  if (taskPlan.affected) result.affected = taskPlan.affected;
  return result;
}

function publicAffectedStep(step) {
  const result = {
    type: step.type,
    cwd: step.cwd ? path.join(root, step.cwd) : root,
    argv: step.argv ?? null,
    env: { ...step.env },
  };
  if (step.type === "task") {
    result.task = step.task;
    result.scope = step.scope ?? null;
    result.argv = ["bun", "scripts/tasks.mjs", step.task, ...(step.scope ? [step.scope] : [])];
    result.cwd = root;
    result.env = {};
  }
  return result;
}

function stage(label, steps) {
  return { label, steps };
}

function taskStage(label, task, scope) {
  return stage(label, [
    { type: "task", task, scope, display: `bun run ${task}${scope ? ` -- ${scope}` : ""}` },
  ]);
}

function commandStep(...values) {
  let options = {};
  if (typeof values.at(-1) === "object") options = values.pop();
  return { type: "command", argv: values, display: values.join(" "), ...options };
}

function bun(...args) {
  return commandStep("bun", ...args);
}

function bunRun(...args) {
  return commandStep("bun", "run", ...args);
}

function bunX(...args) {
  return commandStep("bun", "x", ...args);
}

function bunTest(...args) {
  const exactPaths = args.map((arg) =>
    arg.startsWith(".") || arg.startsWith("-") || path.isAbsolute(arg) ? arg : `./${arg}`,
  );
  return commandStep("bun", "test", ...exactPaths);
}

function go(...values) {
  return commandStep("go", ...values);
}

function unsupported(requestedCommand, requestedScope, supported) {
  return new Error(
    `unsupported ${requestedCommand} scope ${JSON.stringify(requestedScope)}; supported ${requestedCommand} scopes: ${supported.join(", ") || "none"}`,
  );
}

function localHelp() {
  return [
    "bun run <setup|dev|doctor> [scope] [--plan]",
    "Run the full app with bun dev or the API alone with bun dev backend.",
    "Prepare browser tests with bun run setup. Check tools with bun run doctor.",
    `For web work, choose a scope (${webScopes.join(", ")}). Use Git, Bun and Node.js 24.`,
    "For example, run bun run setup docs, bun run doctor docs or bun dev docs.",
    "Use --plan to print the commands without running them.",
  ].join("\n");
}

function help() {
  return [
    "Usage: bun scripts/tasks.mjs <command> [scope] [--plan]",
    "Commands: setup, doctor, dev, format, format:check, lint, fallow, check, test, build, preflight, verify, check:affected",
    "Local setup and web-only scopes: bun run setup --help",
    "Focused tests: bun run test -- backend <Go packages and flags> or e2e-app <Playwright files and flags>",
    "Affected: bun run check:affected [--base REV] [--plan]",
    "After each edit: bun run check:fast [--base REV] [--plan] [--full]",
    `Surface scopes: ${surfaceScopes.join(", ")}`,
    `Browser test scopes: ${browserScopes.join(", ")}`,
    `Policy selectors: ${Object.keys(checks).join(", ")}`,
  ].join("\n");
}
