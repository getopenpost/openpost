// Trusted publishing and post-publish verification shared by the n8n package
// and the plain npm packages: stable versions only, publish once per version,
// and reconcile by tarball integrity instead of retrying when the registry
// state is unclear. Package-specific payload and runtime checks stay in each
// release and verification script.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseNpmPackResult, parseNpmViewResult } from "./npm-registry.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** npm may accept a publication several minutes before its read replicas serve it. */
export const registryPropagation = Object.freeze({ timeoutSeconds: 6 * 60, intervalSeconds: 5 });

const stableVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;

export function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function parseVersion(version) {
  const match = versionPattern.exec(version ?? "");
  if (!match) throw new Error(`Invalid semantic version ${JSON.stringify(version)}.`);
  return { parts: match.slice(1, 4).map(Number), prerelease: match[4] ?? null };
}

function compareVersions(left, right) {
  const leftVersion = parseVersion(left);
  const rightVersion = parseVersion(right);
  for (let index = 0; index < leftVersion.parts.length; index += 1) {
    if (leftVersion.parts[index] > rightVersion.parts[index]) return 1;
    if (leftVersion.parts[index] < rightVersion.parts[index]) return -1;
  }
  if (leftVersion.prerelease === null && rightVersion.prerelease !== null) return 1;
  if (leftVersion.prerelease !== null && rightVersion.prerelease === null) return -1;
  if (leftVersion.prerelease !== rightVersion.prerelease) {
    return leftVersion.prerelease.localeCompare(rightVersion.prerelease);
  }
  return 0;
}

export function parseStableVersion(version, label) {
  if (!stableVersionPattern.test(version ?? "")) {
    throw new Error(
      `${label} version ${JSON.stringify(version)} must be a stable semantic version.`,
    );
  }
}

/**
 * Whether a change needs a package version increase. `isPublishable` decides
 * which changed files reach the package; `label` names the package in errors.
 */
export function assessVersionChange({
  label,
  directory,
  isPublishable,
  changedFiles,
  currentVersion,
  previousVersion,
}) {
  parseStableVersion(currentVersion, label);
  const changed = changedFiles.some(isPublishable);
  if (previousVersion === null) {
    return { changed, initial: true, version: currentVersion };
  }
  parseVersion(previousVersion);
  if (changed && currentVersion === previousVersion) {
    throw new Error(
      `Publishable ${label} files changed, so ${directory}/package.json must increase the package version.`,
    );
  }
  if (compareVersions(currentVersion, previousVersion) < 0) {
    throw new Error(`${label} version ${currentVersion} must be higher than ${previousVersion}.`);
  }
  return { changed, initial: false, version: currentVersion };
}

export function assessRegistryVersion({ localIntegrity, metadata }) {
  if (!metadata) return { state: "absent" };
  if (metadata.integrity === localIntegrity) return { state: "matching" };
  return { state: "conflict", publishedIntegrity: metadata.integrity ?? null };
}

function git(args, options = {}) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", ...options }).trim();
}

export function readManifest(directory) {
  return JSON.parse(readFileSync(path.join(root, directory, "package.json"), "utf8"));
}

function manifestAt(directory, revision) {
  try {
    return JSON.parse(
      git(["show", `${revision}:${directory}/package.json`], {
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return null;
  }
}

/** Runs `check-version --base REV [--head REV]` for one package directory. */
export function checkVersionFromArguments({ label, directory, isPublishable }) {
  const base = option("--base");
  const head = option("--head") ?? "HEAD";
  if (!base) throw new Error("check-version requires --base REV [--head REV]");
  const changedFiles = git(["diff", "--name-only", "--no-renames", `${base}...${head}`])
    .split("\n")
    .filter(Boolean);
  const manifest = readManifest(directory);
  const result = assessVersionChange({
    label,
    directory,
    isPublishable,
    changedFiles,
    currentVersion: manifest.version,
    previousVersion: manifestAt(directory, base)?.version ?? null,
  });
  process.stdout.write(
    `${manifest.name} ${result.changed ? "changed" : "unchanged"} at ${result.version}.\n`,
  );
}

function npm(args, options = {}) {
  return spawnSync("npm", args, { cwd: root, encoding: "utf8", env: process.env, ...options });
}

function registryMetadata(name, version) {
  const result = npm(["view", `${name}@${version}`, "name", "version", "dist.integrity", "--json"]);
  if (result.status === 0) {
    const value = parseNpmViewResult(result.stdout, name);
    if (typeof value !== "object") {
      throw new Error(`npm view did not return metadata for ${name}.`);
    }
    if (value.name !== name || value.version !== version) {
      throw new Error(`npm returned ${value.name}@${value.version} for ${name}@${version}.`);
    }
    return { name: value.name, version: value.version, integrity: value["dist.integrity"] };
  }
  if (/E404|404 Not Found|is not in this registry/u.test(result.stderr)) return null;
  throw new Error(`npm registry lookup failed:\n${result.stderr || result.stdout}`);
}

/**
 * Polls until the registry serves `name@version` with `integrity`. Returns
 * false when it stays absent for the whole wait; different content throws.
 */
function waitForMatchingRegistryVersion({ name, version, integrity, propagation }) {
  const attempts = Math.floor(propagation.timeoutSeconds / propagation.intervalSeconds) + 1;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const assessment = assessRegistryVersion({
      localIntegrity: integrity,
      metadata: registryMetadata(name, version),
    });
    if (assessment.state === "matching") return true;
    if (assessment.state === "conflict") {
      throw new Error(
        `${name}@${version} already exists with integrity ${assessment.publishedIntegrity}; local integrity is ${integrity}. Increase the package version.`,
      );
    }
    if (attempt < attempts) execFileSync("sleep", [String(propagation.intervalSeconds)]);
  }
  return false;
}

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
  else process.stdout.write(`${name}=${value}\n`);
}

/**
 * Packs `directory` and publishes an absent version once through trusted
 * publishing, or reconciles an existing one by tarball integrity, then waits
 * until npm serves it and writes the package outputs.
 */
export function publishPackage({ directory, manifest, label, propagation = registryPropagation }) {
  parseStableVersion(manifest.version, label);
  const { name, version } = manifest;
  const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), "openpost-npm-package-"));
  try {
    const packed = npm(
      ["pack", "--json", "--ignore-scripts", "--pack-destination", temporaryDirectory],
      { cwd: path.join(root, directory) },
    );
    if (packed.status !== 0) throw new Error(`npm pack failed:\n${packed.stderr || packed.stdout}`);
    const pack = parseNpmPackResult(packed.stdout, name);
    if (!pack?.filename || !pack?.integrity) {
      throw new Error("npm pack did not return a tarball integrity.");
    }
    const existing = assessRegistryVersion({
      localIntegrity: pack.integrity,
      metadata: registryMetadata(name, version),
    });
    if (existing.state === "conflict") {
      throw new Error(
        `${name}@${version} already exists with different content. Increase the package version.`,
      );
    }
    const registered = { name, version, integrity: pack.integrity, propagation };
    let published = false;
    if (existing.state === "absent") {
      const tarball = path.join(temporaryDirectory, pack.filename);
      const result = npm(["publish", tarball, "--access", "public", "--provenance"], {
        stdio: "inherit",
      });
      if (result.status === 0) {
        published = true;
      } else if (!waitForMatchingRegistryVersion(registered)) {
        throw new Error(
          `npm publish failed with status ${result.status}, and ${name}@${version} did not appear after reconciliation. Do not retry without checking npm.`,
        );
      }
    }
    if (!waitForMatchingRegistryVersion(registered)) {
      throw new Error(`${name}@${version} did not become readable from npm.`);
    }
    output("package_name", name);
    output("package_version", version);
    output("package_spec", `${name}@${version}`);
    output("integrity", pack.integrity);
    output("published", published);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export function splitPackageSpec(packageSpec) {
  const separator = packageSpec.startsWith("@")
    ? packageSpec.indexOf("@", 1)
    : packageSpec.lastIndexOf("@");
  return { name: packageSpec.slice(0, separator), version: packageSpec.slice(separator + 1) };
}

/**
 * Clean-installs `packageSpec` (with any `peers`) from the registry, checks
 * npm signatures and the installed version, runs the package's own `smoke`
 * check, and confirms the registry integrity did not change since publication.
 */
export async function verifyPublishedPackage({
  packageSpec,
  expectedIntegrity,
  peers = [],
  smoke,
  propagation = registryPropagation,
}) {
  const { name, version } = splitPackageSpec(packageSpec);
  const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), "openpost-npm-install-"));
  try {
    writeFileSync(
      path.join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ name: "openpost-npm-registry-smoke", private: true, type: "module" }, null, 2)}\n`,
    );
    const run = (args) =>
      execFileSync("npm", args, { cwd: temporaryDirectory, encoding: "utf8", stdio: "inherit" });
    run(["install", "--ignore-scripts", "--no-audit", "--no-fund", ...peers, packageSpec]);
    // npm serves a new version's signatures a little after the version itself.
    for (
      let left = Math.floor(propagation.timeoutSeconds / propagation.intervalSeconds);
      ;
      left -= 1
    ) {
      try {
        run(["audit", "signatures"]);
        break;
      } catch (error) {
        if (left <= 0) throw error;
        execFileSync("sleep", [String(propagation.intervalSeconds)]);
      }
    }

    const packageDirectory = path.join(temporaryDirectory, "node_modules", name);
    const manifest = JSON.parse(readFileSync(path.join(packageDirectory, "package.json"), "utf8"));
    if (manifest.version !== version) {
      throw new Error(`Installed ${manifest.version} instead of ${version}.`);
    }
    await smoke({ installDirectory: temporaryDirectory, packageDirectory, manifest });

    const registryIntegrity = execFileSync(
      "npm",
      ["view", packageSpec, "dist.integrity", "--json"],
      { encoding: "utf8" },
    ).trim();
    if (parseNpmViewResult(registryIntegrity, `${packageSpec} integrity`) !== expectedIntegrity) {
      throw new Error("The registry integrity changed between publication and clean install.");
    }
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
