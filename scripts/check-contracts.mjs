import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { docsInputKey } from "./docs-input-cache.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cacheFile = path.join(root, ".turbo", "contracts-check-cache.json");
const env = {
  ...process.env,
  GOCACHE: process.env.GOCACHE || path.join(root, ".devenv", "state", "go-build"),
};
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

// Only files that contract generators actually read need to enter the snapshot.
// Copying the entire 6,500-file repo (330+ MiB with ML models & screenshots)
// wasted ~15s and broke docs-input caching on every run.
const snapshotPathspecs = [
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

const currentHashes = await generatedHashes(root);
const fastKey = await computeFastContractsKey(currentHashes).catch(() => null);

if (fastKey && process.env.OPENPOST_CONTRACTS_FORCE !== "1" && (await hasCacheHit(fastKey))) {
  console.log(
    "Generated API, shared TypeScript, docs, CLI, and selected automation contracts are current (cached).",
  );
  process.exit(0);
}

const docsKey = await docsInputKey(root).catch(() => null);

// Run generators against a minimal snapshot of current source, including
// uncommitted files. Checks never write or restore files in a shared checkout.
const snapshot = await mkdtemp(path.join(os.tmpdir(), "openpost-contracts-"));
let changed;
try {
  await copySourceSnapshot(snapshot);
  const childEnv = {
    ...env,
    OPENPOST_DOCS_INPUT_CACHE_DIR: path.join(root, ".turbo", "docs-inputs"),
    ...(docsKey ? { OPENPOST_DOCS_INPUT_KEY: docsKey } : {}),
  };
  run("bun", ["scripts/sync-docs-openapi.mjs"], snapshot, childEnv);
  // openapi-typescript and n8n automation generation both read apps/web/openapi.json
  // and write disjoint files, so run them in parallel.
  await Promise.all([
    runAsync(["bun", "run", "--filter", "@openpost/web", "generate:types"], snapshot, childEnv),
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

async function computeFastContractsKey(outputs) {
  const listed = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...snapshotPathspecs],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (listed.status !== 0) return null;
  const files = [...new Set(listed.stdout.split("\0").filter(Boolean))]
    .filter((file) => !file.endsWith("_test.go") && !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file))
    .sort();
  const hash = createHash("sha256");
  hash.update("contracts-check-v2\0");
  const contents = await Promise.all(
    files.map(async (file) => {
      try {
        return [file, await readFile(path.join(root, file))];
      } catch (error) {
        if (error?.code === "ENOENT") return [file, Buffer.from("<deleted>")];
        throw error;
      }
    }),
  );
  for (const [file, data] of contents) {
    hash.update(file + "\0");
    hash.update(data);
    hash.update("\0");
  }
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

async function copySourceSnapshot(destination) {
  const listed = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...snapshotPathspecs],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (listed.status !== 0) throw new Error("Failed to list source files for contract check");
  const files = [...new Set(listed.stdout.split("\0").filter(Boolean))].filter(
    (file) => !file.endsWith("_test.go"),
  );
  const dirs = new Set(files.map((file) => path.dirname(path.join(destination, file))));
  await Promise.all([...dirs].map((dir) => mkdir(dir, { recursive: true })));

  const concurrency = 64;
  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (file) => {
        try {
          await cp(path.join(root, file), path.join(destination, file), { dereference: true });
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

function run(command, args, cwd, childEnv) {
  const result = spawnSync(command, args, { cwd, env: childEnv, stdio: "inherit" });
  if (result.status !== 0)
    throw new Error(`Contract generator failed with exit code ${result.status ?? 1}`);
}

async function runAsync(argv, cwd, childEnv) {
  const child = Bun.spawn(argv, { cwd, env: childEnv, stdout: "inherit", stderr: "inherit" });
  const status = await child.exited;
  if (status !== 0) throw new Error(`Contract generator failed with exit code ${status}`);
}
