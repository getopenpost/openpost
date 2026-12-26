import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assetSurfaceManifest } from "./asset-surfaces.ts";
import { browserExtensions } from "../packages/social-images/src/extensions.js";
import { marketingGuides } from "../packages/social-images/src/guides.js";
import { reportProblems } from "./report-problems.mjs";

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const assetSourceDirectory = path.join(repositoryRoot, "assets");

export const assetTargetDirectories = Object.freeze({
  frontend: path.join(repositoryRoot, "apps/web", "static", "assets"),
  docs: path.join(repositoryRoot, "apps/docs", "public", "assets"),
  marketing: path.join(repositoryRoot, "apps/marketing", "static", "assets"),
  ui: path.join(repositoryRoot, "apps/ui-site", "static", "assets"),
});

const surfaceSourceDirectories = Object.freeze({
  frontend: [path.join(repositoryRoot, "apps/web", "src")],
  docs: [path.join(repositoryRoot, "apps/docs")],
  marketing: [
    path.join(repositoryRoot, "apps/marketing", "src"),
    path.join(repositoryRoot, "apps/marketing", "scripts"),
    path.join(repositoryRoot, "apps/marketing", "functions"),
  ],
  ui: [path.join(repositoryRoot, "apps/ui-site", "src")],
});

const sourceExtensions = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".md",
  ".mdx",
  ".mjs",
  ".svelte",
  ".ts",
  ".tsx",
]);

const excludedSourceDirectories = new Set([
  ".svelte-kit",
  ".next",
  ".source",
  "out",
  ".wrangler",
  "build",
  "dist",
  "node_modules",
  "paraglide",
  "public",
  "static",
]);

const directAssetPatterns = [
  /(?:^|[^A-Za-z0-9_./-])\/(?:docs\/)?assets\/([A-Za-z0-9_.@/-]+\.[A-Za-z0-9]+)(?=[?#"'`\s),}:]|$)/gmu,
  /\$\{[^}]+\}assets\/([A-Za-z0-9_.@/-]+\.[A-Za-z0-9]+)(?=[?#"'`\s),}:]|$)/gmu,
];

async function listFiles(directory, { sourceTree = false } = {}) {
  if (!existsSync(directory)) return [];
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  const subdirectories = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (sourceTree && excludedSourceDirectories.has(entry.name)) continue;
      subdirectories.push(entryPath);
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  if (subdirectories.length > 0) {
    const nested = await Promise.all(
      subdirectories.map((subdirectory) => listFiles(subdirectory, { sourceTree })),
    );
    for (const group of nested) files.push(...group);
  }
  return files;
}

export function directAssetReferences(contents) {
  if (!contents.includes("assets/")) return [];
  const references = new Set();
  for (const pattern of directAssetPatterns) {
    for (const match of contents.matchAll(pattern)) references.add(match[1]);
  }
  return [...references].sort();
}

async function sourceReferences(surface, root = repositoryRoot) {
  const configuredRoots = surfaceSourceDirectories[surface].map((directory) =>
    path.join(root, path.relative(repositoryRoot, directory)),
  );
  const fileLists = await Promise.all(
    configuredRoots.map((directory) => listFiles(directory, { sourceTree: true })),
  );
  const files = fileLists.flat().filter((file) => sourceExtensions.has(path.extname(file)));
  const references = new Set();
  const batchSize = 64;
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize);
    const contentsList = await Promise.all(batch.map((file) => readFile(file, "utf8")));
    for (const contents of contentsList) {
      if (!contents.includes("assets/")) continue;
      for (const pattern of directAssetPatterns) {
        for (const match of contents.matchAll(pattern)) references.add(match[1]);
      }
    }
  }
  return references;
}

function valuesMatching(source, pattern) {
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

async function dynamicMarketingReferences(root = repositoryRoot) {
  const postizSource = await readFile(
    path.join(root, "apps/marketing/src/routes/_components/postiz-social-logos.ts"),
    "utf8",
  );
  const references = new Set(
    valuesMatching(postizSource, /:\s*["']([^"']+\.svg)["']/gu).map(
      (file) => `postiz-socials/${file}`,
    ),
  );
  for (const extension of browserExtensions) {
    references.add(extension.screenshot.replace(/^\/assets\//u, ""));
    for (const screenshot of extension.screenshots) {
      references.add(screenshot.src.replace(/^\/assets\//u, ""));
    }
  }
  for (const guide of marketingGuides) {
    if (guide.comparison) references.add(guide.comparison.logo.replace(/^\/assets\//u, ""));
  }
  return references;
}

export async function expectedSurfaceAssets(surface, root = repositoryRoot) {
  const references = await sourceReferences(surface, root);
  if (surface === "marketing") {
    for (const reference of await dynamicMarketingReferences(root)) {
      references.add(reference);
    }
  }
  return [...references].sort();
}

export async function validateAssetSurfaceManifest(
  manifest = assetSurfaceManifest,
  root = repositoryRoot,
  surfaces = Object.keys(assetTargetDirectories),
) {
  const sourceDirectory = path.join(root, "assets");
  const surfaceProblems = await Promise.all(
    surfaces.map(async (surface) => {
      const problems = [];
      if (!(surface in assetTargetDirectories)) {
        problems.push(`unknown asset surface: ${surface}`);
        return problems;
      }
      const entries = manifest[surface];
      if (!Array.isArray(entries) || entries.length === 0) {
        problems.push(`${surface} must declare at least one asset`);
        return problems;
      }
      const seen = new Set();
      const validEntries = [];
      for (const entry of entries) {
        if (
          typeof entry !== "string" ||
          entry.startsWith("/") ||
          entry.includes("..") ||
          entry.includes("\\")
        ) {
          problems.push(`${surface} has an unsafe asset path: ${String(entry)}`);
          continue;
        }
        if (seen.has(entry)) problems.push(`${surface} repeats ${entry}`);
        seen.add(entry);
        validEntries.push(entry);
      }

      const [missingFlags, expected] = await Promise.all([
        Promise.all(
          validEntries.map(async (entry) => {
            const sourcePath = path.join(sourceDirectory, entry);
            try {
              return !(await stat(sourcePath)).isFile();
            } catch {
              return true;
            }
          }),
        ),
        expectedSurfaceAssets(surface, root),
      ]);
      for (let i = 0; i < validEntries.length; i += 1) {
        if (missingFlags[i]) {
          problems.push(`${surface} source asset is missing: ${validEntries[i]}`);
        }
      }

      const expectedSet = new Set(expected);
      for (const reference of expected) {
        if (!seen.has(reference)) {
          problems.push(`${surface} references undeclared asset: ${reference}`);
        }
      }
      for (const entry of seen) {
        if (!expectedSet.has(entry)) {
          problems.push(`${surface} declares unreferenced asset: ${entry}`);
        }
      }
      return problems;
    }),
  );
  return surfaceProblems.flat();
}

export async function validateAssetTarget(
  surface,
  targetDirectory = assetTargetDirectories[surface],
  manifest = assetSurfaceManifest,
  { verifyContents = true, sourceDirectory = assetSourceDirectory } = {},
) {
  const expected = [...manifest[surface]].sort();
  const actual = (await listFiles(targetDirectory))
    .map((file) => path.relative(targetDirectory, file).split(path.sep).join("/"))
    .sort();
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const problems = [
    ...expected
      .filter((file) => !actualSet.has(file))
      .map((file) => `${surface} target is missing ${file}`),
    ...actual
      .filter((file) => !expectedSet.has(file))
      .map((file) => `${surface} target has undeclared file ${file}`),
  ];
  if (verifyContents) {
    for (const file of expected.filter((entry) => actualSet.has(entry))) {
      const [sourceHash, targetHash] = await Promise.all([
        sha256File(path.join(sourceDirectory, file)),
        sha256File(path.join(targetDirectory, file)),
      ]);
      if (sourceHash !== targetHash) {
        problems.push(`${surface} target content differs for ${file}`);
      }
    }
  }
  return problems;
}

async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function assetSizeReport(manifest = assetSurfaceManifest, root = repositoryRoot) {
  const sourceDirectory = path.join(root, "assets");
  const sourceFiles = await listFiles(sourceDirectory);
  const sizeByRelative = new Map(
    await Promise.all(
      sourceFiles.map(async (file) => [
        path.relative(sourceDirectory, file).split(path.sep).join("/"),
        (await stat(file)).size,
      ]),
    ),
  );
  let sourceBytes = 0;
  for (const size of sizeByRelative.values()) sourceBytes += size;
  const surfaceBytes = {};
  for (const [surface, entries] of Object.entries(manifest)) {
    let total = 0;
    for (const file of entries) {
      total += sizeByRelative.get(file) ?? (await stat(path.join(sourceDirectory, file))).size;
    }
    surfaceBytes[surface] = total;
  }
  return {
    sourceBytes,
    previousCopiedBytes: sourceBytes * Object.keys(manifest).length,
    copiedBytes: Object.values(surfaceBytes).reduce((total, size) => total + size, 0),
    surfaceBytes,
  };
}

async function main() {
  const problems = await validateAssetSurfaceManifest();
  reportProblems("Asset surface manifest check failed", problems);
  const report = await assetSizeReport();
  if (report.copiedBytes >= report.previousCopiedBytes) {
    console.error("Per-surface asset copies do not reduce shipped bytes.");
    process.exit(1);
  }
  const reduction = 1 - report.copiedBytes / report.previousCopiedBytes;
  console.log(
    `Asset manifests declare ${Object.values(assetSurfaceManifest).reduce((total, entries) => total + entries.length, 0)} copies and reduce copied bytes by ${(reduction * 100).toFixed(1)}%.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
