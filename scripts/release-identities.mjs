#!/usr/bin/env bun
// Release identities that must change with the source: the npm CLI wrapper
// pins the GitHub release it downloads, and the Android build must advance when
// a mobile input changed. Both follow from `git diff` alone, so `release ship`
// prepares them before it pushes and tag CI only re-checks them. Checking them
// first on tag CI used to burn the tag and cost a new patch release.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readMobileIdentity, requireReleaseMobileIdentity } from "./mobile-release.mjs";
import { distributionPlan, mobileChanged } from "./release-distribution-plan.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const files = {
  cliPackage: "packages/cli/package.json",
  cliVersion: "packages/cli/src/version.ts",
  mobileConfig: "apps/mobile/app.json",
  mobilePackage: "apps/mobile/package.json",
};

function bumpPatch(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (!match)
    throw new Error(`expected a stable x.y.z version, received ${JSON.stringify(version)}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function replaceOnce(text, pattern, replacement, file) {
  if (!pattern.test(text)) throw new Error(`${file} has no ${pattern}`);
  return text.replace(pattern, replacement);
}

/**
 * Plans the identity edits a release of `tag` needs. `read(file)` returns the
 * current text; `readPrevious(file)` returns the text at the previous release.
 * Returns the new text per file, empty when nothing has to change.
 */
export function planReleaseIdentities({ paths, tag, read, readPrevious }) {
  const edits = {};
  const notes = [];
  if (distributionPlan(paths).cli) {
    const text = read(files.cliPackage);
    const manifest = JSON.parse(text);
    if (manifest.openpost?.releaseTag !== tag) {
      const previous = JSON.parse(readPrevious(files.cliPackage) ?? text);
      const version =
        manifest.version === previous.version ? bumpPatch(manifest.version) : manifest.version;
      let next = replaceOnce(
        text,
        /"version": "[^"]+"/u,
        `"version": "${version}"`,
        files.cliPackage,
      );
      next = replaceOnce(
        next,
        /"releaseTag": "[^"]+"/u,
        `"releaseTag": "${tag}"`,
        files.cliPackage,
      );
      edits[files.cliPackage] = next;
      edits[files.cliVersion] = replaceOnce(
        read(files.cliVersion),
        /CLI_WRAPPER_VERSION = "[^"]+"/u,
        `CLI_WRAPPER_VERSION = "${version}"`,
        files.cliVersion,
      );
      notes.push(`CLI wrapper ${version} pins ${tag}`);
    }
  }
  if (mobileChanged(paths)) {
    const configText = read(files.mobileConfig);
    const packageText = read(files.mobilePackage);
    const current = readMobileIdentity(JSON.parse(configText), JSON.parse(packageText));
    const previous = readMobileIdentity(JSON.parse(readPrevious(files.mobileConfig)));
    if (current.version_code <= previous.version_code) {
      const version = bumpPatch(previous.version_name);
      const code = previous.version_code + 1;
      let config = replaceOnce(
        configText,
        /"version": "[^"]+"/u,
        `"version": "${version}"`,
        files.mobileConfig,
      );
      config = replaceOnce(
        config,
        /"versionCode": \d+/u,
        `"versionCode": ${code}`,
        files.mobileConfig,
      );
      edits[files.mobileConfig] = config;
      edits[files.mobilePackage] = replaceOnce(
        packageText,
        /"version": "[^"]+"/u,
        `"version": "${version}"`,
        files.mobilePackage,
      );
      notes.push(`Android ${version} (${code})`);
    }
  }
  return { edits, notes };
}

/** Throws when the identities in the tree do not match what releasing `tag` needs. */
export function requireReleaseIdentities({ paths, tag, read, readPrevious }) {
  const { edits, notes } = planReleaseIdentities({ paths, tag, read, readPrevious });
  if (Object.keys(edits).length > 0) {
    throw new Error(
      `${tag} needs release identities that are not committed: ${notes.join("; ")}. Run \`bun run release -- ship\`, which prepares them before tagging.`,
    );
  }
  if (mobileChanged(paths) && readPrevious(files.mobileConfig)) {
    requireReleaseMobileIdentity(
      readMobileIdentity(
        JSON.parse(read(files.mobileConfig)),
        JSON.parse(read(files.mobilePackage)),
      ),
      readMobileIdentity(JSON.parse(readPrevious(files.mobileConfig))),
      true,
    );
  }
}

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
}

function gitShow(revision, file) {
  try {
    return execFileSync("git", ["show", `${revision}:${file}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

/** Repository-backed inputs for comparing `head` against the previous release. */
export function repositoryInputs(previousTag, tag, head = "HEAD") {
  const paths = git(["diff", "--name-only", "-z", "--no-renames", previousTag, head, "--"])
    .split("\0")
    .filter(Boolean);
  return {
    paths,
    tag,
    read: (file) =>
      head === "HEAD" ? readFileSync(path.join(root, file), "utf8") : gitShow(head, file),
    readPrevious: (file) => gitShow(previousTag, file),
  };
}

/** Writes the planned identity edits into the working tree; returns the edited files. */
export function applyReleaseIdentities(previousTag, tag) {
  const { edits, notes } = planReleaseIdentities(repositoryInputs(previousTag, tag));
  for (const [file, text] of Object.entries(edits)) writeFileSync(path.join(root, file), text);
  return { files: Object.keys(edits), notes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, previousTag, tag, head = "HEAD"] = process.argv.slice(2);
  if (command !== "check" || !previousTag || !tag) {
    throw new Error("usage: release-identities.mjs check <previous-tag> <tag> [head]");
  }
  requireReleaseIdentities(repositoryInputs(previousTag, tag, head));
  console.log(`release identities match ${tag}`);
}
