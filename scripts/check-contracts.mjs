import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { docsInputKey, docsOutputs, hashSourceFiles } from "./docs-input-cache.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cacheFile = path.join(root, ".turbo", "contracts-check-cache.json");
// Inherit Go's configured or per-user default GOCACHE (~/Library/Caches/go-build
// on macOS, $XDG_CACHE_HOME/go-build on Linux, or CI's exported GOCACHE) instead
// of creating a duplicate multi-GB build cache under .devenv/state/go-build.
const env = { ...process.env };
const generatedPaths = [
  "apps/web/openapi.json",
  "apps/docs/content/docs/guides/media-limits.mdx",
  "apps/docs/content/docs/self-hosting/settings-reference.mdx",
  "apps/docs/content/docs/mcp/mcp-guide/tool-reference.mdx",
  "packages/api-contract/src/schema.d.ts",
  "apps/docs/content/docs/automate/cli/reference.mdx",
  "packages/n8n-nodes-openpost/generated/selectedContract.ts",
  "packages/n8n-nodes-openpost/nodes/OpenPost/v1/actions/generated/requestMappers.ts",
  "packages/n8n-nodes-openpost/nodes/OpenPost/v1/descriptions/generated/descriptions.ts",
  "packages/n8n-nodes-openpost/docs/selected-contract-report.md",
];
// Generators write these paths inside the temporary snapshot. Never hardlink
// them so generator writes can never mutate the real checkout.
const writablePaths = new Set([...generatedPaths, ...docsOutputs]);
const hardlinkFallbackCodes = new Set([
  "EACCES",
  "EISDIR",
  "EMLINK",
  "ENOSYS",
  "ENOTSUP",
  "EPERM",
  "EXDEV",
]);

// All files that can affect any generated contract (used for the local fast
// cache key).
export const contractCachePathspecs = [
  "apps/server",
  "apps/cli",
  "scripts",
  "config",
  "packages/api-contract",
  "packages/n8n-nodes-openpost",
  "packages/plan-catalog",
  "apps/web/openapi.json",
  "apps/web/package.json",
  "apps/web/.oxfmtrc.json",
  "apps/docs/content/docs/guides/media-limits.mdx",
  "apps/docs/content/docs/self-hosting/settings-reference.mdx",
  "apps/docs/content/docs/mcp/mcp-guide/tool-reference.mdx",
  "apps/docs/content/docs/automate/cli/reference.mdx",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  ".oxfmtrc.json",
  "go.work",
  "go.work.sum",
];

// Only files read by snapshot-executed TypeScript/n8n generators need to be
// materialized in the temporary snapshot. Go docs generation runs read-only
// directly in `root` with `--output-root <snapshot>`, avoiding hardlinking or
// copying ~1,800 server/CLI files (108 MiB meme catalog) and preserving 100%
// GOCACHE path hits against the real checkout.
export const snapshotCopyPathspecs = [
  "scripts/aot-tool.mjs",
  "scripts/generate-selected-automation-contract.mjs",
  "packages/api-contract",
  "packages/n8n-nodes-openpost",
  "packages/plan-catalog",
  "apps/web/package.json",
  "apps/web/.oxfmtrc.json",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  ".oxfmtrc.json",
];

export function selectSnapshotCopyFiles(allFiles) {
  return allFiles.filter(
    (file) =>
      !writablePaths.has(file) &&
      snapshotCopyPathspecs.some((spec) => file === spec || file.startsWith(`${spec}/`)),
  );
}

// Explicitly strip any inherited OPENPOST_DOCS_INPUT_KEY when docsInputKey()
// could not establish a valid key (e.g. GOFLAGS/GOWORK/local replace), so the
// child generator always fails closed instead of hitting a stale ambient key.
export function buildContractChildEnv(baseEnv, repoRoot, docsKey) {
  const childEnv = {
    ...baseEnv,
    OPENPOST_AOT_CACHE_DIR: path.join(repoRoot, ".turbo", "aot"),
    OPENPOST_DOCS_INPUT_CACHE_DIR: path.join(repoRoot, ".turbo", "docs-inputs"),
  };
  if (docsKey) {
    childEnv.OPENPOST_DOCS_INPUT_KEY = docsKey;
  } else {
    delete childEnv.OPENPOST_DOCS_INPUT_KEY;
  }
  return childEnv;
}

if (import.meta.main) {
  const files = snapshotFiles(contractCachePathspecs);
  const currentHashes = await generatedHashes(root);
  const fastKey = await computeFastContractsKey(files, currentHashes).catch(() => null);

  if (fastKey && process.env.OPENPOST_CONTRACTS_FORCE !== "1" && (await hasCacheHit(fastKey))) {
    console.log(
      "Generated API, shared TypeScript, docs, CLI, and selected automation contracts are current (cached).",
    );
    process.exit(0);
  }

  // Run generators without ever mutating the real checkout: docs generation
  // reads `root` read-only and writes to `snapshot`; openapi-typescript and n8n
  // automation generation read `snapshot/apps/web/openapi.json` and write into
  // `snapshot`.
  const snapshot = await mkdtemp(path.join(os.tmpdir(), "openpost-contracts-"));
  let changed;
  try {
    const copyFiles = selectSnapshotCopyFiles(files);
    const [docsKey] = await Promise.all([
      docsInputKey(root).catch(() => null),
      copySourceSnapshot(snapshot, copyFiles),
    ]);
    const childEnv = buildContractChildEnv(env, root, docsKey);
    await runAsync(
      ["bun", "scripts/sync-docs-openapi.mjs", "--output-root", snapshot],
      root,
      childEnv,
    );
    // openapi-typescript and n8n automation generation both read apps/web/openapi.json
    // and write disjoint files, so run them in parallel.
    await Promise.all([
      runAsync(["bun", "run", "generate:types"], path.join(snapshot, "apps/web"), childEnv),
      runAsync(["bun", "scripts/generate-selected-automation-contract.mjs"], snapshot, childEnv),
    ]);
    const expected = await generatedHashes(snapshot);
    changed = generatedPaths.filter((file) => currentHashes.get(file) !== expected.get(file));
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
  if (changed.length > 0) {
    console.error(`Generated contracts are stale: ${changed.join(", ")}`);
    console.error("Run the owning generate command, review the diff, and commit the result.");
    process.exit(1);
  }
  if (fastKey) await writeCacheHit(fastKey);
  console.log(
    "Generated API, shared TypeScript, docs, CLI, and selected automation contracts are current.",
  );
}

function snapshotFiles(pathspecs) {
  const listed = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...pathspecs],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (listed.status !== 0) throw new Error("Failed to list source files for contract check");
  return [...new Set(listed.stdout.split("\0").filter(Boolean))].filter(
    (file) => !file.endsWith("_test.go"),
  );
}

async function computeFastContractsKey(files, outputs) {
  const hash = createHash("sha256");
  hash.update("contracts-check-v2\0");
  await hashSourceFiles(hash, root, files);
  for (const file of generatedPaths) {
    hash.update(`${file}=${outputs.get(file) ?? "null"}\0`);
  }
  return hash.digest("hex");
}

async function hasCacheHit(key) {
  try {
    const stored = JSON.parse(await readFile(cacheFile, "utf8"));
    return stored?.version === 1 && stored?.key === key;
  } catch {
    return false;
  }
}

async function writeCacheHit(key) {
  try {
    await mkdir(path.dirname(cacheFile), { recursive: true });
    const temp = `${cacheFile}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify({ version: 1, key }));
    await rename(temp, cacheFile);
  } catch {
    // Cache write is best-effort.
  }
}

async function copySourceSnapshot(destination, files) {
  const dirs = new Set([
    ...files.map((file) => path.dirname(path.join(destination, file))),
    ...[...writablePaths].map((file) => path.dirname(path.join(destination, file))),
  ]);
  await Promise.all([...dirs].map((dir) => mkdir(dir, { recursive: true })));

  const concurrency = 64;
  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (file) => {
        const source = path.join(root, file);
        const target = path.join(destination, file);
        try {
          if (writablePaths.has(file)) {
            await cp(source, target, { dereference: true });
            return;
          }
          const info = await lstat(source);
          if (!info.isFile()) {
            await cp(source, target, { dereference: true });
            return;
          }
          try {
            await link(source, target);
          } catch (error) {
            if (hardlinkFallbackCodes.has(error?.code)) {
              await cp(source, target, { dereference: true });
            } else {
              throw error;
            }
          }
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
        }
      }),
    );
  }

  const packageRoots = new Set([
    "",
    ...files
      .filter((file) => path.basename(file) === "package.json")
      .map((file) => path.dirname(file)),
  ]);
  await Promise.all(
    [...packageRoots].map(async (directory) => {
      const modules = path.join(root, directory, "node_modules");
      try {
        await symlink(modules, path.join(destination, directory, "node_modules"), "dir");
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
    }),
  );
}

async function generatedHashes(directory) {
  return new Map(
    await Promise.all(
      generatedPaths.map(async (file) => {
        try {
          return [
            file,
            createHash("sha256")
              .update(await readFile(path.join(directory, file)))
              .digest("hex"),
          ];
        } catch (error) {
          if (error?.code === "ENOENT") return [file, null];
          throw error;
        }
      }),
    ),
  );
}

async function runAsync(argv, cwd, childEnv) {
  const child = Bun.spawn(argv, { cwd, env: childEnv, stdout: "inherit", stderr: "inherit" });
  const status = await child.exited;
  if (status !== 0) throw new Error(`Contract generator failed with exit code ${status}`);
}
