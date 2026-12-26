import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// GHSA-mrhx-c7xc-m3w5: Zod 4 is patched. The remaining Zod 3 copies
// serve IMG.LY's bounded local configuration and n8n's development toolchain.
// Pin the entire reviewed dependency graph, including workspace dependency
// scopes and parent versions. Any dependency edit requires re-review until
// those legacy consumers adopt patched versions and this admission is removed.
// Pin the editor configuration boundary too, and reject n8n imports outside
// its own package. The published n8n node has no runtime dependencies.
// GHSA-pfhg-q3qv-9q6r and GHSA-27mw-82g8-phjj: the static SvelteKit
// consumers do not use enhanced form actions or prerender setHeaders. Inspect
// all first-party app/package modules, including imported module extensions.
// GHSA-gcqx-w48m-w2h4 has no patched deepmerge release. Its current parents
// are Svelte/Vite/Workbox configuration and n8n development tooling. The locked
// graph pins those consumers; reject first-party imports so it cannot become
// a runtime helper without re-review. The Go image carries no Node packages.
// Zod 3 may only enter through these reviewed parents. Any other parent, or a
// first-party import of the legacy copy, requires re-review.
const reviewedLegacyZodParents = /^(?:@imgly\/background-removal|@n8n\/[^/]+)\/zod$/;
// GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4: affected minimatch copies (7.0.0
// to 11.0.7) may only sit under these reviewed lint, codegen and n8n development
// tools. A new parent, or a first-party import, requires re-review.
const reviewedMinimatchKeys = new Set([
  "@oclif/core/minimatch",
  "@ts-morph/common/minimatch",
  "@typescript-eslint/typescript-estree/minimatch",
  "eslint-plugin-import-x/minimatch",
  "glob/minimatch",
  "@n8n/node-cli/@n8n/eslint-plugin-community-nodes/@typescript-eslint/typescript-estree/minimatch",
  "eslint-plugin-n8n-nodes-base/@typescript-eslint/utils/@typescript-eslint/typescript-estree/minimatch",
]);
// GHSA-rfgr-cjwv-66j6: semver 7.0.0 to 7.8.5 copies pinned exactly by native
// prebuild installers and n8n development lint tools. Every other consumer
// resolves the patched 7.8.6. A new parent, or a first-party import, requires
// re-review.
const reviewedSemverKeys = new Set([
  "node-abi/semver",
  "kokoro-js/@huggingface/transformers/onnxruntime-node/global-agent/semver",
  "@n8n/node-cli/@n8n/eslint-plugin-community-nodes/@typescript-eslint/typescript-estree/semver",
  "eslint-plugin-n8n-nodes-base/@typescript-eslint/utils/@typescript-eslint/typescript-estree/semver",
]);
function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
const reviewedArtifacts = {
  "apps/web/src/lib/image-editor/background-removal.worker.ts":
    "3762a2eaa578df0c48a901dbe4cd1850eaa6ad79639c109a1202dcc73d86fc8f",
};
const generatedDirectories = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  ".git",
  ".turbo",
  ".svelte-kit",
  ".expo",
]);

function inspectSources(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const sourcePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!generatedDirectories.has(entry.name)) inspectSources(sourcePath);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!/\.(?:[cm]?[jt]s|svelte)$/.test(entry.name)) continue;
    const source = readFileSync(sourcePath, "utf8");
    if (/\$app\/forms|\bsetHeaders\b|use:enhance\b/.test(source)) {
      throw new Error(`Re-review SvelteKit advisory admissions: ${sourcePath}`);
    }
    if (/(?:from\s*|import\s*\(|require\s*\()\s*["']deepmerge(?:["'/])/.test(source)) {
      throw new Error(`Re-review deepmerge development-only admission: ${sourcePath}`);
    }
    if (/(?:from\s*|import\s*\(|require\s*\()\s*["']semver(?:["'/])/.test(source)) {
      throw new Error(`Re-review semver development-only admission: ${sourcePath}`);
    }
    if (/(?:from\s*|import\s*\(|require\s*\()\s*["']minimatch(?:["'/])/.test(source)) {
      throw new Error(`Re-review minimatch development-only admission: ${sourcePath}`);
    }
    if (
      !sourcePath.startsWith(`packages${path.sep}n8n-nodes-openpost${path.sep}`) &&
      /(?:from\s*|import\s*\(|require\s*\()\s*["'](?:@n8n\/|n8n-workflow(?:["'/]))/.test(source)
    ) {
      throw new Error(`Re-review n8n development-only admission: ${sourcePath}`);
    }
  }
}

try {
  const lock = readFileSync("bun.lock", "utf8");
  for (const [, key] of lock.matchAll(/^ {4}"([^"]+)": \["zod@3\./gm)) {
    if (!reviewedLegacyZodParents.test(key))
      throw new Error(`Re-review legacy Zod admission: ${key}`);
  }
  for (const [, key, version] of lock.matchAll(/^ {4}"([^"]+)": \["minimatch@(\d+\.\d+\.\d+)"/gm)) {
    const parts = version.split(".").map(Number);
    const affected =
      compareVersions(parts, [7, 0, 0]) >= 0 && compareVersions(parts, [11, 0, 7]) <= 0;
    if (affected && !reviewedMinimatchKeys.has(key))
      throw new Error(`Re-review minimatch development-only admission: ${key}`);
  }
  for (const [, key, version] of lock.matchAll(/^ {4}"([^"]+)": \["semver@(\d+\.\d+\.\d+)"/gm)) {
    const parts = version.split(".").map(Number);
    const affected =
      compareVersions(parts, [7, 0, 0]) >= 0 && compareVersions(parts, [7, 8, 5]) <= 0;
    if (affected && !reviewedSemverKeys.has(key))
      throw new Error(`Re-review semver development-only admission: ${key}`);
  }
  for (const [file, expected] of Object.entries(reviewedArtifacts)) {
    const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
    if (actual !== expected) throw new Error(`Re-review legacy Zod admission: ${file}`);
  }
  for (const directory of ["apps/web", "apps/marketing", "packages"]) inspectSources(directory);
  console.log("Verified reviewed dependency graph, editor boundary and unused SvelteKit APIs");
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
