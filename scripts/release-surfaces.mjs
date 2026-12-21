import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readGitOutput(args, root) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} exited with status ${result.exitCode}`);
  }
  return result.stdout.toString();
}

function readGitPaths(args, root) {
  return readGitOutput([...args, "-z"], root)
    .split("\0")
    .filter(Boolean);
}

export function readReleaseSurfaceManifest(root = repositoryRoot) {
  return JSON.parse(readFileSync(path.join(root, "config/release-surfaces.json"), "utf8"));
}

export function readReleaseSurfaceManifestAtRevision(revision, root = repositoryRoot) {
  // Release comparisons still need the manifest stored by older tags.
  const currentPath = "config/release-surfaces.json";
  const paths = readGitPaths(["ls-tree", "--name-only", revision, currentPath], root);
  const manifestPath = paths.includes(currentPath) ? currentPath : "release-surfaces.json";
  return JSON.parse(readGitOutput(["show", `${revision}:${manifestPath}`], root));
}

function compileManifestIndex(manifest) {
  const exactSurfaces = new Map();
  const prefixSurfaces = [];
  for (const [name, owner] of Object.entries(manifest.surfaces ?? {})) {
    for (const file of owner.paths ?? []) {
      let list = exactSurfaces.get(file);
      if (!list) {
        list = [];
        exactSurfaces.set(file, list);
      }
      list.push(name);
    }
    if ((owner.prefixes?.length ?? 0) > 0) {
      prefixSurfaces.push({ name, prefixes: owner.prefixes });
    }
  }
  const exemptions = manifest.exemptions ?? [];
  const exactExemptions = new Map();
  const prefixExemptions = [];
  for (let index = 0; index < exemptions.length; index++) {
    const item = exemptions[index];
    if (item.path !== undefined && !exactExemptions.has(item.path)) {
      exactExemptions.set(item.path, { index, item });
    }
    if (typeof item.prefix === "string") {
      prefixExemptions.push({ index, item });
    }
  }
  return { exactSurfaces, prefixSurfaces, exactExemptions, prefixExemptions };
}

function classifyWithIndex(file, index) {
  let surfaces;
  const exact = index.exactSurfaces.get(file);
  if (exact) {
    surfaces = [...exact];
  }
  for (const entry of index.prefixSurfaces) {
    if (entry.prefixes.some((prefix) => file.startsWith(prefix))) {
      if (!surfaces) surfaces = [entry.name];
      else if (!surfaces.includes(entry.name)) surfaces.push(entry.name);
    }
  }
  if (!surfaces) surfaces = [];
  else if (surfaces.length > 1) surfaces.sort();

  // Preserve Array.prototype.find priority: earliest exemption in manifest.exemptions wins.
  const exactExemption = index.exactExemptions.get(file);
  let bestIndex = exactExemption ? exactExemption.index : Infinity;
  let exemption = exactExemption ? exactExemption.item : undefined;
  for (const candidate of index.prefixExemptions) {
    if (candidate.index >= bestIndex) break;
    if (file.startsWith(candidate.item.prefix)) {
      bestIndex = candidate.index;
      exemption = candidate.item;
      break;
    }
  }
  return { surfaces, exemption };
}

export function classifyReleasePath(file, manifest) {
  const surfaces = [];
  for (const [name, owner] of Object.entries(manifest.surfaces ?? {})) {
    if (
      (owner.paths ?? []).includes(file) ||
      (owner.prefixes ?? []).some((prefix) => file.startsWith(prefix))
    ) {
      surfaces.push(name);
    }
  }
  const exemption = (manifest.exemptions ?? []).find(
    (item) =>
      item.path === file || (typeof item.prefix === "string" && file.startsWith(item.prefix)),
  );
  return { surfaces: surfaces.sort(), exemption };
}

export function validateReleaseSurfaceManifest(manifest, trackedFiles, root = repositoryRoot) {
  const problems = [];
  if (manifest.schema_version !== 1) problems.push("schema_version must be 1");
  if (!manifest.surfaces || Object.keys(manifest.surfaces).length === 0) {
    problems.push("at least one release surface is required");
  }

  const trackedSet = new Set(trackedFiles);
  const sortedTracked = [...trackedFiles].sort();
  const hasTrackedPrefix = (prefix) => {
    let low = 0;
    let high = sortedTracked.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (sortedTracked[mid] < prefix) low = mid + 1;
      else high = mid;
    }
    return low < sortedTracked.length && sortedTracked[low].startsWith(prefix);
  };

  for (const [name, owner] of Object.entries(manifest.surfaces ?? {})) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) {
      problems.push(`invalid surface name ${JSON.stringify(name)}`);
    }
    if (!String(owner.description ?? "").trim()) {
      problems.push(`${name} is missing a description`);
    }
    if ((owner.paths?.length ?? 0) === 0 && (owner.prefixes?.length ?? 0) === 0) {
      problems.push(`${name} does not own any path or prefix`);
    }
    for (const prefix of owner.prefixes ?? []) {
      if (!prefix.endsWith("/")) {
        problems.push(`${name} prefix ${prefix} must end in /`);
      } else if (!hasTrackedPrefix(prefix)) {
        problems.push(`${name} prefix ${prefix} does not own a tracked file`);
      }
    }
    for (const file of owner.paths ?? []) {
      if (!trackedSet.has(file) && !existsSync(path.join(root, file))) {
        problems.push(`${name} path ${file} does not exist`);
      }
    }
  }

  for (const item of manifest.exemptions ?? []) {
    if (!String(item.reason ?? "").trim()) {
      problems.push(`exemption ${item.path ?? item.prefix ?? "unknown"} needs a reason`);
    }
    if (item.prefix && !item.prefix.endsWith("/")) {
      problems.push(`exemption prefix ${item.prefix} must end in /`);
    }
    if (
      item.prefix &&
      !hasTrackedPrefix(item.prefix) &&
      !existsSync(path.join(root, item.prefix))
    ) {
      problems.push(`exemption prefix ${item.prefix} does not exist`);
    }
    if (item.path && !trackedSet.has(item.path) && !existsSync(path.join(root, item.path))) {
      problems.push(`exemption path ${item.path} does not exist`);
    }
  }

  const manifestIndex = compileManifestIndex(manifest);
  for (const file of trackedFiles) {
    const classification = classifyWithIndex(file, manifestIndex);
    if (classification.surfaces.length === 0 && !classification.exemption) {
      problems.push(`unowned tracked path: ${file}`);
    }
    if (classification.surfaces.length > 0 && classification.exemption) {
      problems.push(`path is both owned and exempt: ${file}`);
    }
  }
  return problems;
}

export function trackedReleasePaths(root = repositoryRoot) {
  return readGitPaths(["ls-files", "--cached"], root).sort();
}

export function maintainedReleasePaths(root = repositoryRoot) {
  const deleted = new Set(readGitPaths(["ls-files", "--deleted"], root));
  return [
    ...new Set(
      readGitPaths(["ls-files", "--cached", "--others", "--exclude-standard"], root).filter(
        (file) => !deleted.has(file),
      ),
    ),
  ].sort();
}

export function changedReleasePaths(base, root = repositoryRoot) {
  const paths = new Set();
  const add = (lines) => lines.forEach((line) => paths.add(line));
  // Treat a move as one removed path and one added path. Git's rename
  // detection can otherwise report only the destination and hide the release
  // surface that lost the source file.
  add(readGitPaths(["diff", "--name-only", "--no-renames", `${base}...HEAD`], root));
  add(readGitPaths(["diff", "--name-only", "--no-renames"], root));
  add(readGitPaths(["diff", "--cached", "--name-only", "--no-renames"], root));
  add(readGitPaths(["ls-files", "--others", "--exclude-standard"], root));
  return [...paths].sort();
}

export function releaseSurfacePlan(files, manifest, previousManifest) {
  const currentIndex = compileManifestIndex(manifest);
  const previousIndex = previousManifest ? compileManifestIndex(previousManifest) : null;
  return files.map((file) => {
    const current = classifyWithIndex(file, currentIndex);
    const classification =
      current.surfaces.length > 0 || current.exemption || !previousIndex
        ? current
        : classifyWithIndex(file, previousIndex);
    return { file, ...classification };
  });
}

function main() {
  const manifest = readReleaseSurfaceManifest();
  const problems = validateReleaseSurfaceManifest(manifest, maintainedReleasePaths());
  if (problems.length > 0) {
    console.error(
      `Release surface ownership check failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
    process.exit(1);
  }
  console.log(
    `Every maintained path has a release owner or explicit exemption across ${Object.keys(manifest.surfaces).length} surfaces.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
