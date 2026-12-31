#!/usr/bin/env bun

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { commitsInRange, releaseCommitsMissingFragments } from "./changelog-coverage.mjs";
import { changelogFragmentEntries } from "./changelog-fragments.mjs";
import {
  applyReleaseIdentities,
  planReleaseIdentities,
  repositoryInputs,
  requireReleaseIdentities,
} from "./release-identities.mjs";
import { checkMCPRegistryOwnership } from "./check-mcp-registry.mjs";
import { includePendingCommitMessage, resolveNextTag } from "./next-release-version.mjs";
import { selectPublishedStableRelease } from "./published-release-tag.mjs";
import { releaseWatchSettlement } from "./release-watch.mjs";
import { ensureTestPostgres } from "./test-postgres.mjs";
import {
  changedReleasePaths,
  maintainedReleasePaths,
  readReleaseSurfaceManifest,
  readReleaseSurfaceManifestAtRevision,
  releaseSurfacePlan,
  validateReleaseSurfaceManifest,
} from "./release-surfaces.mjs";

const root = path.resolve(import.meta.dir, "..");
const repository = "getopenpost/openpost";
// The release job only needs to see production and the published release; the
// live npm install probe reports CDN propagation after ship returns.
const optionalReleaseJobs = new Set(["Verify live CLI install from the published release"]);
const releaseCompletionJobs = ["Publish complete deployed release", "Record release in CHANGELOG"];
// Independent package publications keep their own identity and recovery. Ship
// fails if one has already failed, but does not wait for one still running.
const backgroundReleaseJobs = new Set([
  "Publish and verify n8n package",
  "Publish and verify npm SDK package",
  "Publish and verify npm CLI package",
]);
const command = process.argv[2] ?? "plan";
const args = process.argv.slice(3);

if (import.meta.main) {
  try {
    switch (command) {
      case "plan":
        await plan();
        break;
      case "status":
        await status();
        break;
      case "ship":
      case "prod":
        if (args.length > 0) {
          throw new Error(
            "ship releases committed HEAD; commit your work, then run it without arguments",
          );
        }
        await ship();
        break;
      case "preflight":
        await preflight();
        break;
      case "watch":
        if (args.length === 0) throw new Error("pass one or more workflow run ids");
        await watchRuns(args.map((id) => ({ id, label: `run ${id}` })));
        break;
      case "failures":
        if (!args[0]) throw new Error("pass a workflow run id");
        await printFailures(args[0]);
        break;
      default:
        throw new Error(`unknown release command ${JSON.stringify(command)}`);
    }
  } catch (error) {
    console.error(`release ${command}: ${error.message}`);
    process.exitCode = 1;
  }
}

async function plan() {
  const mcpRegistryVersion = checkMCPRegistryOwnership(root);
  const latestTag = git(["tag", "--list", "v*", "--sort=-v:refname"]).split("\n").find(Boolean);
  if (!latestTag) throw new Error("no v* release tags found");

  const releaseSurfaceManifest = readReleaseSurfaceManifest(root);
  const previousReleaseSurfaceManifest = readReleaseSurfaceManifestAtRevision(latestTag, root);
  const changed = changedReleasePaths(latestTag, root);
  const ownershipProblems = validateReleaseSurfaceManifest(
    releaseSurfaceManifest,
    maintainedReleasePaths(root),
    root,
  );
  if (ownershipProblems.length > 0) {
    throw new Error(`release surface ownership failed: ${ownershipProblems.join("; ")}`);
  }
  const pendingMessage = process.env.COMMIT_MESSAGE?.trim() ?? "";
  const commitCount = Number(git(["rev-list", "--count", `${latestTag}..HEAD`]));
  const nextTag =
    commitCount === 0 && changed.length > 0 && !pendingMessage
      ? "set COMMIT_MESSAGE to infer"
      : computeNextTag(latestTag, pendingMessage);
  const surfacePlan = releaseSurfacePlan(
    changed,
    releaseSurfaceManifest,
    previousReleaseSurfaceManifest,
  );
  const unclassified = surfacePlan.filter(
    (entry) => entry.surfaces.length === 0 && !entry.exemption,
  );
  if (unclassified.length > 0) {
    throw new Error(
      `changed release paths have no current or previous owner: ${unclassified
        .map((entry) => entry.file)
        .join(", ")}`,
    );
  }
  const touchedSurfaces = new Set(surfacePlan.flatMap((entry) => entry.surfaces));

  console.log(`Latest release: ${latestTag}`);
  console.log(`Planned release: ${nextTag}`);
  console.log(`MCP registry listing: ${mcpRegistryVersion}`);
  console.log(`Changed paths since ${latestTag}: ${changed.length}`);
  for (const surface of Object.keys(releaseSurfaceManifest.surfaces)) {
    console.log(`  ${touchedSurfaces.has(surface) ? "CHECK" : "skip "} ${surface}`);
  }
  if (surfacePlan.length > 0) {
    console.log(
      surfacePlan
        .map((entry) => {
          const owners = entry.surfaces.length
            ? entry.surfaces.join(",")
            : `exempt:${entry.exemption.reason}`;
          return `  [${owners}] ${entry.file}`;
        })
        .join("\n"),
    );
  }
}

function computeNextTag(latestTag, pendingMessage = "") {
  const output = runCapture(["git", "log", "--format=%B%x1e", `${latestTag}..HEAD`]);
  const messages = includePendingCommitMessage(
    output
      .split("\x1e")
      .map((message) => message.trim())
      .filter(Boolean),
    pendingMessage,
  );
  return resolveNextTag(latestTag, messages, {
    exactVersion: process.env.RELEASE_VERSION,
    bump: process.env.RELEASE_BUMP,
  });
}

export async function publishedStableReleaseTagAsync(
  { excludeTag } = {},
  { runGh = runOptionalAsync } = {},
) {
  // Fast path: GitHub lists releases newest-first, so page 1 almost always
  // contains the latest published stable release without paginating hundreds
  // of historical releases. Fall back to full pagination if needed.
  const recent = await runGh(["gh", "api", "repos/{owner}/{repo}/releases?per_page=30"]);
  if (!recent.ok) {
    throw new Error(`could not list GitHub releases: ${recent.stderr.trim()}`);
  }
  const recentTag = selectPublishedStableRelease([JSON.parse(recent.stdout)], excludeTag);
  if (recentTag) return recentTag;

  const result = await runGh([
    "gh",
    "api",
    "--paginate",
    "--slurp",
    "repos/{owner}/{repo}/releases?per_page=100",
  ]);
  if (!result.ok) {
    throw new Error(`could not list GitHub releases: ${result.stderr.trim()}`);
  }
  const tag = selectPublishedStableRelease(JSON.parse(result.stdout), excludeTag);
  if (!tag) throw new Error("no published stable GitHub release found");
  return tag;
}

// Release notes come only from docs/changes/ fragments. Before anything is pushed,
// stop on feat and fix commits since the last published release that no
// fragment covers, so their user-visible changes reach the notes.
function checkFragmentCoverage(publishedTag) {
  const missing = releaseCommitsMissingFragments(
    commitsInRange(publishedTag, "HEAD", { cwd: root }),
    changelogFragmentEntries(path.join(root, "docs", "changes")),
  );
  if (missing.length === 0) return;
  const list = missing.map((commit) => `  ${commit.hash.slice(0, 12)} ${commit.subject}`);
  if (process.env.OPENPOST_RELEASE_ALLOW_UNDOCUMENTED === "1") {
    console.log(`Releasing without fragments for:\n${list.join("\n")}`);
    return;
  }
  throw new Error(
    [
      `${missing.length} feat or fix commit(s) since ${publishedTag} have no docs/changes/ fragment:`,
      ...list,
      "Commit fragments for the user-visible ones (see docs/changes/README.md), then rerun.",
      "If the rest do not affect users, rerun with OPENPOST_RELEASE_ALLOW_UNDOCUMENTED=1.",
    ].join("\n"),
  );
}

// Prepares the CLI wrapper pin and Android identity the release needs and
// commits them, so tag CI never stops on a missing bump after the tag exists.
function prepareReleaseIdentities(publishedTag, tag) {
  const { files, notes } = applyReleaseIdentities(publishedTag, tag);
  if (files.length > 0) {
    console.log(`Preparing release identities: ${notes.join("; ")}`);
    run(["git", "add", "--", ...files]);
    run([
      "git",
      "commit",
      "--quiet",
      "-m",
      `chore(release): prepare identities for ${tag}`,
      "-m",
      notes.join("\n"),
    ]);
  }
  requireReleaseIdentities(repositoryInputs(publishedTag, tag));
  return files.length > 0;
}
// Maps changed files since baseTag to the app Playwright specs worth running
// locally before pushing. Returns:
// - `[]` when no web/server/E2E-relevant application files changed (e.g., mobile/CLI/scripts only)
// - `null` when shared shell/auth/layout/core-server files changed (run full core suite)
// - `[spec, ...]` for focused feature changes (CI still runs all 6 core shards)
function selectLocalPlaywrightSpecs(changedFiles) {
  if (process.env.OPENPOST_RELEASE_FULL_E2E === "1") return null;
  const relevant = changedFiles.filter(
    (file) =>
      file.startsWith("apps/web/") ||
      file.startsWith("apps/server/") ||
      file.startsWith("tests/app/") ||
      file.startsWith("packages/ui/") ||
      file.startsWith("packages/social-preview/") ||
      file.startsWith("packages/editor-shared/") ||
      file.startsWith("packages/video-project/") ||
      file.startsWith("packages/query-catalog/") ||
      file.startsWith("packages/api-contract/") ||
      file.startsWith("packages/platform-text/") ||
      file.startsWith("packages/plan-catalog/"),
  );
  if (relevant.length === 0) return [];

  const specs = new Set();
  for (const file of relevant) {
    if (file.startsWith("tests/app/") && file.endsWith(".spec.ts")) {
      if (path.basename(file) !== "tool-draft-handoff.spec.ts") {
        specs.add(file);
      }
      continue;
    }
    if (
      /social-preview|compose|publication|link-preview|posttext|platform-text|poll|mention/i.test(
        file,
      )
    ) {
      specs.add("tests/app/composer-authoring.spec.ts");
      specs.add("tests/app/composer-destinations.spec.ts");
      specs.add("tests/app/composer-media.spec.ts");
      specs.add("tests/app/posts.spec.ts");
      continue;
    }
    if (/video-editor|quick-trim|quick-cut|video-project/i.test(file)) {
      specs.add("tests/app/video-editor.spec.ts");
      specs.add("tests/app/quick-trim.spec.ts");
      continue;
    }
    if (/image-editor/i.test(file)) {
      specs.add("tests/app/image-editor.spec.ts");
      continue;
    }
    if (/workflow/i.test(file)) {
      specs.add("tests/app/workflows.spec.ts");
      specs.add("tests/app/workflow-runs.spec.ts");
      continue;
    }
    if (/billing|paddle|plan-catalog/i.test(file)) {
      specs.add("tests/app/billing.spec.ts");
      continue;
    }
    if (/analytics/i.test(file)) {
      specs.add("tests/app/analytics.spec.ts");
      continue;
    }
    if (/inbox|comment|conversation|engagement/i.test(file)) {
      specs.add("tests/app/inbox.spec.ts");
      continue;
    }
    if (/media/i.test(file)) {
      specs.add("tests/app/media.spec.ts");
      continue;
    }
    if (/idea/i.test(file)) {
      specs.add("tests/app/ideas.spec.ts");
      continue;
    }
    if (/template|meme|textcard/i.test(file)) {
      specs.add("tests/app/templates.spec.ts");
      continue;
    }
    if (/theme/i.test(file)) {
      specs.add("tests/app/theme.spec.ts");
      specs.add("tests/app/startup-theme.spec.ts");
      continue;
    }
    if (/i18n|messages\/|locale/i.test(file)) {
      specs.add("tests/app/locale.spec.ts");
      continue;
    }
    if (/mcp/i.test(file)) {
      specs.add("tests/app/mcp-widget.spec.ts");
      specs.add("tests/app/editor-agent-mcp.spec.ts");
      continue;
    }
    if (file.endsWith("_test.go") || file.endsWith(".test.ts") || file.endsWith(".test.js")) {
      continue;
    }
    // Unmapped shared shell, auth, UI primitive, or server core file: run full core.
    return null;
  }
  return [...specs].sort();
}

async function buildPrebuiltE2EArtifacts(env) {
  const e2eDir = path.join(root, ".devenv", "state", "e2e");
  mkdirSync(e2eDir, { recursive: true });
  const binary = path.join(e2eDir, "openpost-e2e");
  // `-tags dev` reads public/ at runtime and never embeds it, so the frontend
  // bundle and e2e server binary build safely in parallel.
  const tasks = [
    {
      argv: ["bun", "run", "build", "--", "frontend"],
      cwd: root,
      env,
      label: "bun run build -- frontend",
    },
    {
      argv: ["go", "build", "-tags", "dev", "-buildvcs=false", "-o", binary, "./cmd/openpost"],
      cwd: path.join(root, "apps/server"),
      env,
      label: `go build -tags dev -buildvcs=false -o ${binary} ./cmd/openpost`,
    },
  ];
  for (const task of tasks) {
    console.log(`\n==> ${task.label}`);
  }
  const results = await Promise.all(
    tasks.map((task) =>
      runBufferedAsync(task.argv, { cwd: task.cwd, env: task.env, label: task.label }),
    ),
  );
  flushBufferedResults(results);
  const failed = results.filter((result) => result.exitCode !== 0);
  if (failed.length > 0) {
    const summary = failed.map((result) => `${result.label} (exit ${result.exitCode})`).join("; ");
    throw new Error(`prebuilt E2E artifact build failed: ${summary}`);
  }
  return binary;
}

// Runs locally what main CI would otherwise report ten minutes after the
// push: the affected static checks and tests, plus targeted (or core)
// application browser specs using cached prebuilt artifacts and persistent
// local PostgreSQL so Go test caching hits. Main CI stays the release
// qualification; this catches common failures in seconds to a couple minutes.
async function runLocalReleaseChecks(baseTag) {
  if (process.env.OPENPOST_RELEASE_SKIP_LOCAL_CHECKS === "1") {
    console.log("Skipping local release checks (OPENPOST_RELEASE_SKIP_LOCAL_CHECKS=1).");
    return;
  }
  const changed = changedReleasePaths(baseTag, root);
  const playwrightSpecs = selectLocalPlaywrightSpecs(changed);
  const pg = ensureTestPostgres({ root });
  run(["bun", "run", "check:affected", "--base", baseTag], pg.env);
  if (playwrightSpecs === null || playwrightSpecs.length > 0) {
    const serverBinary = await buildPrebuiltE2EArtifacts(pg.env);
    run(
      [
        "bunx",
        "playwright",
        "test",
        "--config",
        "tests/app/playwright.config.ts",
        ...(playwrightSpecs ?? []),
      ],
      {
        ...pg.env,
        OPENPOST_E2E_PREBUILT: "1",
        OPENPOST_APP_E2E_SERVER_BINARY: serverBinary,
        OPENPOST_APP_E2E_SUITE: "core",
      },
    );
  }
}

// The release contracts and fragment coverage, plus the tags they are judged
// against: the last published release and the next version.
async function checkReleaseInputs() {
  const latestTag = git(["tag", "--list", "v*", "--sort=-v:refname"]).split("\n").find(Boolean);
  if (!latestTag) throw new Error("no v* release tags found");

  const contractCommands = [
    ["bun", "run", "check", "--", "release-version"],
    ["bun", "run", "check", "--", "changelog"],
    ["bun", "run", "check", "--", "provider-certification"],
  ];
  for (const argv of contractCommands) {
    console.log(`\n==> ${argv.join(" ")}`);
  }
  const contractPromises = contractCommands.map((argv) => runBufferedAsync(argv));
  const publishedTagPromise = publishedStableReleaseTagAsync();

  let publishedTag;
  let publishedTagError;
  try {
    publishedTag = await publishedTagPromise;
  } catch (error) {
    publishedTagError = error;
  }

  let packageResults = [];
  let fragmentError;
  if (!publishedTagError) {
    // CLI and Android identities are prepared below. The independent packages
    // need an explicit version before we start the build or push the candidate.
    const base = ["--base", publishedTag];
    const packageCommands = [
      [
        "bun",
        "scripts/npm-package-release.mjs",
        "check-version",
        "--package",
        "packages/sdk",
        ...base,
      ],
      ["bun", "scripts/n8n-package-release.mjs", "check-version", ...base],
    ];
    for (const argv of packageCommands) {
      console.log(`\n==> ${argv.join(" ")}`);
    }
    const packagePromises = packageCommands.map((argv) => runBufferedAsync(argv));
    try {
      checkFragmentCoverage(publishedTag);
    } catch (error) {
      fragmentError = error;
    }
    packageResults = await Promise.all(packagePromises);
  }

  const contractResults = await Promise.all(contractPromises);
  const allResults = [...contractResults, ...packageResults];
  flushBufferedResults(allResults);

  const failed = allResults.filter((result) => result.exitCode !== 0);
  if (failed.length > 0) {
    const summary = failed.map((result) => `${result.label} (exit ${result.exitCode})`).join("; ");
    throw new Error(`release input checks failed: ${summary}`);
  }
  if (publishedTagError) throw publishedTagError;
  if (fragmentError) throw fragmentError;
  const nextTag = computeNextTag(latestTag);
  return { publishedTag, nextTag };
}

// Everything ship checks before it pushes, without committing or pushing:
// release inputs, the identities ship would commit, and the local checks.
async function preflight() {
  const { publishedTag, nextTag: tag } = await checkReleaseInputs();
  const { notes } = planReleaseIdentities(repositoryInputs(publishedTag, tag));
  console.log(
    notes.length
      ? `ship will commit release identities for ${tag}: ${notes.join("; ")}`
      : `Release identities already match ${tag}`,
  );
  await runLocalReleaseChecks(publishedTag);
  console.log(`\nrelease preflight: ${tag} is ready to ship`);
}

// A green main CI run is the release qualification for its exact SHA: it runs
// every core gate and builds the versioned candidate image. Ship validates the
// release inputs, prepares the CLI and Android identities, runs the affected
// checks and browser suite locally, pushes, waits for that run, then tags. An
// existing immutable tag resumes independently of newer main commits.
async function ship() {
  const started = Date.now();
  const phase = (message) => console.log(`\n[${formatDuration(Date.now() - started)}] ${message}`);
  requireCommand("gh");
  const branch = git(["branch", "--show-current"]);
  if (
    branch !== "main" &&
    !(
      branch === "" && git(["rev-parse", "HEAD"]) === git(["rev-parse", "refs/remotes/origin/main"])
    )
  )
    throw new Error(`refusing to release from ${JSON.stringify(branch)}`);
  if (isDirty())
    throw new Error(
      "ship requires a clean worktree; commit the candidate before running local release checks",
    );

  runQuiet(["git", "fetch", "--quiet", "origin", "main", "--tags"]);
  let revision = git(["rev-parse", "HEAD"]);
  let tag = git(["tag", "--points-at", "HEAD", "--list", "v*", "--sort=-v:refname"])
    .split("\n")
    .find(Boolean);
  const remoteTag = tag ? git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]) : "";
  if (remoteTag && remoteTag.split(/\s+/u)[0] !== revision) {
    throw new Error(`remote ${tag} points at another revision; ship a new commit instead`);
  }

  if (!remoteTag) {
    const [aheadOfMain, behind] = git(["rev-list", "--left-right", "--count", "HEAD...origin/main"])
      .split(/\s+/u)
      .map(Number);
    let ahead = aheadOfMain;
    if (behind > 0) {
      throw new Error(
        `main is ${behind} commit(s) behind origin/main; integrate origin/main before selecting a new candidate`,
      );
    }
    phase("Checking release inputs");
    const { publishedTag, nextTag } = await checkReleaseInputs();
    tag ??= nextTag;
    if (prepareReleaseIdentities(publishedTag, tag)) {
      revision = git(["rev-parse", "HEAD"]);
      ahead += 1;
    }
    phase(`Running local release checks since ${publishedTag}`);
    // Release notes only read CHANGELOG.md, docs/changes/, and GitHub releases,
    // so validate them concurrently with local checks before pushing. Redirect
    // stderr to a temp file (no open pipes) so synchronous local checks never
    // risk pipe-buffer deadlock, and preserve warnings even on exit 0.
    const releaseNotesStderrPath = path.join(
      os.tmpdir(),
      `openpost-release-notes-${process.pid}-${Date.now()}.stderr`,
    );
    const releaseNotesChild = Bun.spawn(["bun", "scripts/release-notes.mjs", tag], {
      cwd: root,
      env: { ...process.env, GH_REPO: repository },
      stdin: "ignore",
      stdout: "ignore",
      stderr: Bun.file(releaseNotesStderrPath),
    });
    try {
      await runLocalReleaseChecks(publishedTag);
      const releaseNotesExitCode = await releaseNotesChild.exited;
      const releaseNotesStderr = readFileSync(releaseNotesStderrPath, "utf8");
      if (releaseNotesStderr.length > 0) process.stderr.write(releaseNotesStderr);
      if (releaseNotesExitCode !== 0) {
        throw new Error(`release-notes exited with ${releaseNotesExitCode}`);
      }
    } catch (error) {
      if (releaseNotesChild.exitCode === null) {
        try {
          releaseNotesChild.kill();
          await releaseNotesChild.exited;
        } catch {
          // Process may have exited between checking exitCode and kill().
        }
      }
      throw error;
    } finally {
      rmSync(releaseNotesStderrPath, { force: true });
    }

    if (ahead > 0) {
      phase(`Pushing ${ahead} commit(s) to main`);
      run(["git", "push", "origin", `${revision}:refs/heads/main`]);
    }
    phase(`Waiting for main CI on ${revision.slice(0, 12)}`);
    const ci = await waitForMainRun(revision);
    await watchRuns([{ id: ci, label: "main CI" }]);
    requireCandidateVersion(ci, tag, revision);
    phase(`Tagging ${tag} at ${revision.slice(0, 12)}`);
    if (!runOptional(["git", "rev-parse", "--verify", `refs/tags/${tag}`]).ok) {
      run(["git", "tag", tag, revision]);
    }
    if (git(["rev-list", "-n", "1", tag]) !== revision)
      throw new Error(`${tag} does not point at the verified revision`);
    run(["git", "push", "origin", tag], { OPENPOST_SKIP_PUSH_CHECK: "1" });
  } else {
    phase(`Resuming immutable ${tag} at ${revision.slice(0, 12)}`);
  }

  const remoteStarted = Date.now();
  const preparation = formatDuration(remoteStarted - started);
  phase(`Qualified (${preparation}); publication and deployment start`);
  await watchRuns(
    [{ id: await waitForTagRun("Build and Release", tag, revision), label: `${tag} release` }],
    {
      optional: optionalReleaseJobs,
      background: backgroundReleaseJobs,
      completion: releaseCompletionJobs,
    },
  );
  phase("Verifying production");
  const [, releaseURLOutput] = await Promise.all([
    verifyProduction(tag, revision),
    runCaptureAsync(["gh", "release", "view", tag, "--json", "url", "--jq", ".url"]),
  ]);
  const releaseURL = releaseURLOutput.trim();
  console.log(
    `\nrelease ship: ${tag} is live at ${revision}\nQualification: ${preparation}. Publication and deployment: ${formatDuration(Date.now() - remoteStarted)}.\n${releaseURL}`,
  );
}

// GitHub's branch and SHA filters on the runs list can lag new runs by hours,
// so lookups list the workflow's recent runs and filter them locally.
async function pollWorkflowRunId(args, missingMessage) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const result = await runOptionalAsync(args);
    const id = result.ok ? result.stdout.trim() : "";
    if (/^[1-9][0-9]*$/u.test(id)) return id;
    await Bun.sleep(attempt < 6 ? 1_500 : 3_000);
  }
  throw new Error(missingMessage);
}

// Main pushes and manual dispatches on main both run every core gate. A
// changelog-only commit skips push CI, so dispatch CI for it instead.
async function waitForMainRun(revision) {
  return pollWorkflowRunId(
    [
      "gh",
      "run",
      "list",
      "--workflow",
      "CI",
      "--limit",
      "30",
      "--json",
      "databaseId,headBranch,headSha,event",
      "--jq",
      `[.[] | select(.headBranch == "main" and .headSha == "${revision}" and (.event == "push" or .event == "workflow_dispatch")) | .databaseId] | max // empty`,
    ],
    `CI did not start on main for ${revision}. If the commit only changed CHANGELOG.md or docs/changes/, run gh workflow run CI --ref main and resume ship.`,
  );
}

// Main CI labels its candidate image with the tag ship computes from the same
// history. A tag pushed after CI started changes that prediction.
function requireCandidateVersion(runId, tag, revision) {
  const artifact = runCapture([
    "bun",
    "scripts/ci-artifacts.mjs",
    "resolve",
    "--repository",
    repository,
    "--run-id",
    runId,
    "--prefix",
    `image-digest-${revision}-`,
  ]).trim();
  const directory = path.join(root, ".devenv", "state", `release-candidate-${process.pid}`);
  try {
    run(["gh", "run", "download", runId, "--name", artifact, "--dir", directory]);
    const version = readFileSync(path.join(directory, "image-version.txt"), "utf8").trim();
    if (version !== tag) {
      throw new Error(
        `main CI built the candidate as ${version}, but this release is ${tag}. Rerun CI with gh run rerun ${runId} so it predicts ${tag}, then resume ship.`,
      );
    }
  } finally {
    runQuiet(["rm", "-rf", directory]);
  }
}

async function waitForTagRun(workflow, tag, revision) {
  return pollWorkflowRunId(
    [
      "gh",
      "run",
      "list",
      "--workflow",
      workflow,
      "--limit",
      "30",
      "--json",
      "databaseId,headBranch,headSha",
      "--jq",
      `[.[] | select(.headBranch == "${tag}" and .headSha == "${revision}") | .databaseId] | max // empty`,
    ],
    `${workflow} did not start for ${tag}`,
  );
}

// Reports each finished job once and stops at the first failure with the
// failing tests and their local reproduction commands. Remaining jobs keep
// running in GitHub, so a rerun of ship resumes without losing their work.
// Optional jobs only report. With completion jobs, watching ends once they
// succeed and every other job except optional and background ones finished.
async function watchRuns(
  runs,
  { pollMs = 3_000, optional = new Set(), background = new Set(), completion = [] } = {},
) {
  const reported = new Set();
  let heartbeat = Date.now();
  for (;;) {
    const states = await Promise.all(
      runs.map(async (entry) => ({ ...entry, ...(await runStateAsync(entry.id)) })),
    );
    for (const state of states) {
      for (const job of state.jobs) {
        if (job.status !== "completed" || reported.has(job.databaseId)) continue;
        reported.add(job.databaseId);
        if (job.conclusion === "skipped") continue;
        const took =
          job.startedAt && job.completedAt
            ? Date.parse(job.completedAt) - Date.parse(job.startedAt)
            : 0;
        const mark = job.conclusion === "success" ? "✓" : "✗";
        console.log(`${mark} ${state.label}: ${job.name} (${formatDuration(took)})`);
        if (job.conclusion === "success" || job.name === "Release Candidate") {
          continue;
        }
        if (optional.has(job.name)) {
          console.log(`  ${job.name} is reporting only: ${job.url}`);
          continue;
        }
        printJobFailure(state.id, job);
        throw new Error(
          `${job.name} ${job.conclusion} in ${state.label}. Inspect the reported step and log. ` +
            `For setup failure, timeout, or cancellation, recover the same candidate with gh run rerun ${state.id} --failed, then resume ship. ` +
            "For a code failure, reproduce locally, fix and commit, then ship a new tag.",
        );
      }
    }
    const settlements = states.map((state) =>
      releaseWatchSettlement(state.jobs, { completion, background, optional }),
    );
    if (settlements.every((settlement) => settlement.settled)) {
      for (const job of settlements.flatMap((settlement) => settlement.inFlight)) {
        console.log(`… ${job.name} continues independently: ${job.url}`);
      }
      return;
    }
    if (states.every((state) => state.status === "completed")) {
      const unfinished = states.find(
        (state) =>
          state.conclusion !== "success" &&
          state.jobs.some(
            (job) =>
              !optional.has(job.name) && !["success", "skipped"].includes(job.conclusion ?? ""),
          ),
      );
      if (unfinished?.conclusion === "cancelled") {
        throw new Error(
          `${unfinished.label} was canceled: ${unfinished.url}. The run result alone does not identify the cause. Inspect its annotations, then rerun failed jobs for the same candidate.`,
        );
      }
      if (unfinished) {
        throw new Error(`${unfinished.label} finished ${unfinished.conclusion}: ${unfinished.url}`);
      }
      return;
    }
    if (Date.now() - heartbeat >= 5 * 60_000) {
      heartbeat = Date.now();
      const running = states.flatMap((state) =>
        state.jobs.filter((job) => job.status !== "completed").map((job) => job.name),
      );
      console.log(`… ${running.length} job(s) running: ${running.slice(0, 6).join(", ")}`);
    }
    await Bun.sleep(pollMs);
  }
}

async function runStateAsync(id) {
  const result = await runOptionalAsync([
    "gh",
    "run",
    "view",
    String(id),
    "--json",
    "status,conclusion,url,jobs",
  ]);
  if (!result.ok)
    throw new Error(
      `could not read workflow run ${id}: ${result.stderr.trim()}. Resume watch or ship when GitHub is reachable; the remote run has not been canceled.`,
    );
  return JSON.parse(result.stdout);
}

function printJobFailure(runId, job) {
  const interrupted = ["cancelled", "timed_out"].includes(job.conclusion);
  const step = job.steps?.find((item) =>
    ["failure", "cancelled", "timed_out"].includes(item.conclusion),
  );
  if (step) console.log(`Step: ${step.name} (${step.conclusion})`);
  if (interrupted) {
    const metadata = runOptional([
      "gh",
      "api",
      `repos/${repository}/actions/jobs/${job.databaseId}`,
      "--jq",
      ".check_run_url",
    ]);
    if (metadata.ok && metadata.stdout.trim()) {
      const annotations = runOptional([
        "gh",
        "api",
        `${metadata.stdout.trim()}/annotations`,
        "--jq",
        '.[] | select(.annotation_level == "failure") | .message',
      ]);
      if (annotations.ok && annotations.stdout.trim())
        console.log(`GitHub annotations:\n${annotations.stdout.trim()}`);
    }
    for (const item of job.steps ?? []) {
      const elapsed = Date.parse(item.completedAt) - Date.parse(item.startedAt);
      if (elapsed >= 60_000)
        console.log(`  ${item.name}: ${formatDuration(elapsed)} (${item.conclusion})`);
    }
  }
  const log = runOptional([
    "gh",
    "run",
    "view",
    String(runId),
    "--job",
    String(job.databaseId),
    interrupted ? "--log" : "--log-failed",
  ]);
  if (!log.ok) console.log(`Job log unavailable: ${log.stderr.trim()}`);
  const tail = log.stdout.trimEnd().split("\n").slice(-80).join("\n");
  console.log(`\n${job.name}: ${job.url}\n${tail}\n`);
}

async function printFailures(runId) {
  const state = await runStateAsync(runId);
  const failed = state.jobs.filter(
    (job) =>
      ["failure", "cancelled", "timed_out"].includes(job.conclusion) &&
      job.name !== "Release Candidate",
  );
  if (failed.length === 0) {
    console.log(`run ${runId} has no failed jobs (${state.status} ${state.conclusion ?? ""})`);
    return;
  }
  for (const job of failed) printJobFailure(runId, job);
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1_000));
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

async function status() {
  const branch = git(["branch", "--show-current"]);
  const revision = git(["rev-parse", "HEAD"]);
  const localTag =
    git(["tag", "--points-at", "HEAD", "--list", "v*", "--sort=-v:refname"])
      .split("\n")
      .find(Boolean) || "untagged";
  console.log(`Local:      ${branch} ${revision} (${localTag})${isDirty() ? " dirty" : ""}`);

  const [ci, liveResult] = await Promise.all([
    runOptionalAsync([
      "gh",
      "run",
      "list",
      "--workflow",
      "CI",
      "--limit",
      "30",
      "--json",
      "headSha,status,conclusion,url",
      "--jq",
      `[.[] | select(.headSha == "${revision}")][0] // {} | del(.headSha)`,
    ]),
    fetch("https://app.openpo.st/api/v1/version", {
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return { ok: true, live: await response.json() };
      })
      .catch((error) => ({ ok: false, error })),
  ]);
  console.log(`Candidate:  ${ci.ok && ci.stdout.trim() !== "{}" ? ci.stdout.trim() : "not found"}`);
  if (liveResult.ok) {
    const { live } = liveResult;
    const comparison = live.revision === revision ? "matches local" : "differs from local";
    console.log(`Production: ${live.version} ${live.revision} (${live.edition}; ${comparison})`);
  } else {
    const ready = await fetch("https://app.openpo.st/api/v1/ready", {
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    if (ready?.ok) {
      console.log(
        `Production: ready; revision unavailable until this release ships (${liveResult.error.message})`,
      );
    } else {
      console.log(`Production: unavailable (${liveResult.error.message})`);
    }
  }
}

async function verifyProduction(version, revision) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const [versionResponse, readyResponse] = await Promise.all([
        fetch("https://app.openpo.st/api/v1/version", {
          signal: AbortSignal.timeout(10_000),
        }),
        fetch("https://app.openpo.st/api/v1/ready", {
          signal: AbortSignal.timeout(10_000),
        }),
      ]);
      const [info, ready] = await Promise.all([
        versionResponse.ok ? versionResponse.json() : {},
        readyResponse.ok ? readyResponse.json() : {},
      ]);
      if (
        info.version === version &&
        info.revision === revision &&
        ready.status === "ready" &&
        ready.database === "ok"
      ) {
        return;
      }
    } catch {
      // Deployment readiness may briefly fail while the service restarts.
    }
    await Bun.sleep(attempt < 5 ? 1_000 : attempt < 20 ? 2_000 : 3_000);
  }
  throw new Error(`production did not report ${version} at revision ${revision}`);
}

function isDirty() {
  return git(["status", "--porcelain"]) !== "";
}

function git(args) {
  return runCapture(["git", ...args]).trim();
}

function run(argv, extraEnv = {}) {
  console.log(`\n==> ${argv.join(" ")}`);
  const result = Bun.spawnSync(argv, {
    cwd: root,
    env: { ...process.env, ...extraEnv, GH_REPO: repository },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) throw new Error(`${argv[0]} exited with ${result.exitCode}`);
}

function runCapture(argv, extraEnv = {}) {
  const result = Bun.spawnSync(argv, {
    cwd: root,
    env: { ...process.env, ...extraEnv, GH_REPO: repository },
    stdout: "pipe",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) throw new Error(`${argv[0]} exited with ${result.exitCode}`);
  return result.stdout.toString();
}

function runQuiet(argv) {
  const result = runOptional(argv);
  if (!result.ok) throw new Error(`${argv.join(" ")} failed: ${result.stderr.trim()}`);
}

function runOptional(argv) {
  const result = Bun.spawnSync(argv, {
    cwd: root,
    env: { ...process.env, GH_REPO: repository },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

async function runBufferedAsync(argv, { cwd = root, env = {}, label = argv.join(" ") } = {}) {
  const child = Bun.spawn(argv, {
    cwd,
    env: { ...process.env, ...env, GH_REPO: repository },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { argv, label, exitCode, stdout, stderr };
}

function flushBufferedResults(results) {
  for (const result of results) {
    const hasOutput = result.stdout.length > 0 || result.stderr.length > 0;
    if (!hasOutput && result.exitCode === 0) continue;
    const status = result.exitCode === 0 ? "✓" : `✗ (exit ${result.exitCode})`;
    process.stdout.write(`\n${status} ${result.label}\n`);
    if (result.stdout.length > 0) {
      process.stdout.write(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`);
    }
    if (result.stderr.length > 0) {
      process.stderr.write(result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}\n`);
    }
  }
}

async function runCaptureAsync(argv, extraEnv = {}) {
  const result = await runBufferedAsync(argv, { env: extraEnv });
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  if (result.exitCode !== 0) throw new Error(`${argv[0]} exited with ${result.exitCode}`);
  return result.stdout;
}

async function runOptionalAsync(argv, extraEnv = {}) {
  const result = await runBufferedAsync(argv, { env: extraEnv });
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function requireCommand(name) {
  const result = Bun.spawnSync(["bash", "-lc", `command -v ${name}`], {
    stdout: "ignore",
    stderr: "ignore",
  });
  if (result.exitCode !== 0) throw new Error(`missing required command: ${name}`);
}
