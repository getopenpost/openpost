#!/usr/bin/env bun

import {
  copyFile,
  cp,
  link,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const maximumPagesHeaderRules = 100;
const treeCopyConcurrency = 64;

function docsPath(value) {
  if (value === "/docs" || value.startsWith("/docs/")) return value;
  return value === "/" ? "/docs" : `/docs${value}`;
}

function scopeDocsRedirects(source) {
  return source
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return line;
      const [from, to, ...rest] = trimmed.split(/\s+/u);
      if (!from?.startsWith("/") || !to) {
        throw new Error(`invalid documentation redirect: ${line}`);
      }
      const scopedTarget = to.startsWith("/") ? docsPath(to) : to;
      return [docsPath(from), scopedTarget, ...rest].join(" ");
    })
    .join("\n");
}

function prioritizeStaticRedirects(source) {
  const rules = source.split("\n").filter((line) => line.trim());
  const dynamic = (line) => /[*:]/u.test(line.trim().split(/\s+/u)[0]);
  // Cloudflare counts every rule after the first wildcard toward its 100-rule dynamic limit.
  return [...rules.filter((line) => !dynamic(line)), ...rules.filter(dynamic)].join("\n") + "\n";
}

function scopeDocsHeaders(source) {
  return source
    .split("\n")
    .map((line) => {
      if (!line.startsWith("/") || line.startsWith("//")) return line;
      return docsPath(line.trim());
    })
    .join("\n");
}

function expandHeaderRule(source, rulePath, replacementPaths) {
  const lines = source.split("\n");
  const ruleIndex = lines.indexOf(rulePath);
  if (ruleIndex < 0) return source;
  let nextRuleIndex = ruleIndex + 1;
  while (nextRuleIndex < lines.length && !lines[nextRuleIndex].startsWith("/")) {
    nextRuleIndex++;
  }
  const body = lines.slice(ruleIndex + 1, nextRuleIndex);
  lines.splice(
    ruleIndex,
    nextRuleIndex - ruleIndex,
    ...replacementPaths.flatMap((replacementPath) => [replacementPath, ...body]),
  );
  return lines.join("\n");
}

function markdownHeaderPaths(files) {
  const paths = new Set();
  for (const file of files.filter((entry) => entry.endsWith(".md"))) {
    const normalized = file.split(path.sep).join("/");
    const slashIndex = normalized.indexOf("/");
    // Pages placeholders stop at '/', keeping root Markdown headers off /docs.
    paths.add(slashIndex < 0 ? "/:name.md" : `/${normalized.slice(0, slashIndex)}/*.md`);
  }
  return [...paths].sort();
}

function headerPatternSubsumes(broad, narrow) {
  if (broad === narrow || !broad.includes("*")) return false;
  const [broadPrefix, broadSuffix] = broad.split("*");
  if (!narrow.includes("*")) {
    return narrow.startsWith(broadPrefix) && narrow.endsWith(broadSuffix);
  }
  const [narrowPrefix, narrowSuffix = ""] = narrow.split("*");
  return narrowPrefix.startsWith(broadPrefix) && narrowSuffix.endsWith(broadSuffix);
}

function deduplicateInheritedHeaders(source) {
  const lines = source.split("\n");
  const rules = [];
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].startsWith("/")) continue;
    const headers = [];
    let hasDirective = false;
    for (let bodyIndex = index + 1; bodyIndex < lines.length; bodyIndex++) {
      if (lines[bodyIndex].startsWith("/")) break;
      const match = lines[bodyIndex].match(/^\s+([^:]+):\s*(.+)$/u);
      if (match) headers.push({ index: bodyIndex, value: `${match[1].toLowerCase()}:${match[2]}` });
      else if (lines[bodyIndex].trimStart().startsWith("!")) hasDirective = true;
    }
    rules.push({ index, path: lines[index], headers, hasDirective });
  }

  const duplicateLines = new Set();
  for (const rule of rules) {
    for (const header of rule.headers) {
      if (
        rules.some(
          (candidate) =>
            headerPatternSubsumes(candidate.path, rule.path) &&
            candidate.headers.some((candidateHeader) => candidateHeader.value === header.value),
        )
      ) {
        duplicateLines.add(header.index);
      }
    }
    // Pages rejects rules left empty after all their headers were inherited.
    if (!rule.hasDirective && rule.headers.every((header) => duplicateLines.has(header.index))) {
      duplicateLines.add(rule.index);
    }
  }
  return lines.filter((_, index) => !duplicateLines.has(index)).join("\n");
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function linkOrCopyTree(sourceDirectory, targetDirectory, skipRootFiles = new Set()) {
  const entries = await readdir(sourceDirectory, { recursive: true, withFileTypes: true });
  const directories = [];
  const files = [];
  const symlinks = [];
  const relativePaths = [];

  for (const entry of entries) {
    const absoluteSource = path.join(entry.parentPath, entry.name);
    const relative = path.relative(sourceDirectory, absoluteSource);
    relativePaths.push(relative);
    if (entry.isDirectory()) {
      directories.push(relative);
    } else if (entry.isSymbolicLink()) {
      if (!skipRootFiles.has(relative)) symlinks.push(relative);
    } else if (entry.isFile()) {
      if (!skipRootFiles.has(relative)) files.push(relative);
    }
  }

  await mkdir(targetDirectory, { recursive: true });
  if (directories.length > 0) {
    let dirIndex = 0;
    await Promise.all(
      Array.from({ length: Math.min(treeCopyConcurrency, directories.length) }, async () => {
        while (dirIndex < directories.length) {
          await mkdir(path.join(targetDirectory, directories[dirIndex++]), { recursive: true });
        }
      }),
    );
  }

  let canHardlink = true;
  if (files.length > 0) {
    let fileIndex = 0;
    await Promise.all(
      Array.from({ length: Math.min(treeCopyConcurrency, files.length) }, async () => {
        while (fileIndex < files.length) {
          const relative = files[fileIndex++];
          const source = path.join(sourceDirectory, relative);
          const target = path.join(targetDirectory, relative);
          if (canHardlink) {
            try {
              await link(source, target);
              continue;
            } catch (error) {
              if (
                error?.code === "EXDEV" ||
                error?.code === "EPERM" ||
                error?.code === "EACCES" ||
                error?.code === "ENOTSUP"
              ) {
                canHardlink = false;
              } else {
                throw error;
              }
            }
          }
          await copyFile(source, target);
        }
      }),
    );
  }

  if (symlinks.length > 0) {
    await Promise.all(
      symlinks.map(async (relative) => {
        const target = await readlink(path.join(sourceDirectory, relative));
        await symlink(target, path.join(targetDirectory, relative));
      }),
    );
  }

  return relativePaths;
}

export async function composePublicSite({ marketingDirectory, docsDirectory, outputDirectory }) {
  const [hasMarketing, hasDocs, marketingOwnsDocs] = await Promise.all([
    exists(marketingDirectory),
    exists(docsDirectory),
    exists(path.join(marketingDirectory, "docs")),
  ]);
  if (!hasMarketing) throw new Error(`missing marketing build output: ${marketingDirectory}`);
  if (!hasDocs) throw new Error(`missing documentation build output: ${docsDirectory}`);
  if (marketingOwnsDocs) {
    throw new Error("marketing output already owns /docs");
  }

  const [marketingHeaders, marketingRedirects, docsHeaders, docsRedirects] = await Promise.all([
    readFile(path.join(marketingDirectory, "_headers"), "utf8"),
    readFile(path.join(marketingDirectory, "_redirects"), "utf8"),
    readFile(path.join(docsDirectory, "_headers"), "utf8"),
    readFile(path.join(docsDirectory, "_redirects"), "utf8"),
  ]);

  await rm(outputDirectory, { recursive: true, force: true });

  const mountedDocsDirectory = path.join(outputDirectory, "docs");
  let marketingFiles;
  if (process.platform === "linux") {
    // Hardlink immutable assets on Linux (ext4) to avoid copying >1.6 GB of build output.
    // Control files (_headers/_redirects) are skipped so freshly composed root files never mutate inputs.
    const skipControl = new Set(["_headers", "_redirects"]);
    await mkdir(outputDirectory, { recursive: true });
    [marketingFiles] = await Promise.all([
      linkOrCopyTree(marketingDirectory, outputDirectory, skipControl),
      linkOrCopyTree(docsDirectory, mountedDocsDirectory, skipControl),
    ]);
  } else {
    // Leave outputDirectory absent before cp so macOS APFS uses whole-directory clonefile() CoW.
    await mkdir(path.dirname(outputDirectory), { recursive: true });
    await cp(marketingDirectory, outputDirectory, { recursive: true });
    [marketingFiles] = await Promise.all([
      readdir(marketingDirectory, { recursive: true }),
      cp(docsDirectory, mountedDocsDirectory, { recursive: true }),
    ]);
    await Promise.all([
      rm(path.join(mountedDocsDirectory, "_headers"), { force: true }),
      rm(path.join(mountedDocsDirectory, "_redirects"), { force: true }),
    ]);
  }

  const composedHeaders = deduplicateInheritedHeaders(
    `${expandHeaderRule(marketingHeaders, "/*.md", markdownHeaderPaths(marketingFiles)).trimEnd()}\n${scopeDocsHeaders(docsHeaders).trimEnd()}\n`,
  );
  const headerRuleCount = composedHeaders.split("\n").filter((line) => line.startsWith("/")).length;
  if (headerRuleCount > maximumPagesHeaderRules) {
    throw new Error(
      `composed Cloudflare Pages headers use ${headerRuleCount} rules; limit is ${maximumPagesHeaderRules}`,
    );
  }

  await Promise.all([
    writeFile(path.join(outputDirectory, "_headers"), composedHeaders, "utf8"),
    writeFile(
      path.join(outputDirectory, "_redirects"),
      prioritizeStaticRedirects(`${marketingRedirects}\n${scopeDocsRedirects(docsRedirects)}`),
      "utf8",
    ),
  ]);

  return outputDirectory;
}

async function main() {
  const outputDirectory = path.join(repositoryRoot, "dist/public-site");
  await composePublicSite({
    marketingDirectory: path.join(repositoryRoot, "apps/marketing/dist"),
    docsDirectory: path.join(repositoryRoot, "apps/docs/out"),
    outputDirectory,
  });
  console.log(`Composed public site at ${path.relative(repositoryRoot, outputDirectory)}.`);
}

if (import.meta.main) await main();
