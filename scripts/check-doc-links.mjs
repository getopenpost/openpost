import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const excludedPrefixes = [
  ".agents/",
  ".hermes/",
  "docs/research/",
  "apps/web/static/image-editor-models/",
];

function fumadocsPageRoute(page) {
  if (page === "index") return "/";
  if (page.endsWith("/index")) return `/${page.slice(0, -6)}`;
  return `/${page}`;
}

function fumadocsMetaTarget(entry, relativeDirectory) {
  if (
    entry === "..." ||
    entry === "z...a" ||
    entry.startsWith("---") ||
    entry.startsWith("...") ||
    entry.startsWith("!")
  ) {
    return undefined;
  }

  const link = entry.match(/^(?:external:)?(?:\[[^\]]+\])?\[[^\]]+\]\(([^)]+)\)$/u);
  if (link) return link[1];

  const page = path.posix.join(relativeDirectory, entry.replace(/\.mdx?$/u, ""));
  return fumadocsPageRoute(page);
}

export function fumadocsNavigationTargets(root) {
  const docsRoot = path.join(root, "apps/docs/content/docs");
  if (!existsSync(docsRoot)) return [];
  const targets = [];
  const visit = (directory, relativeDirectory = "") => {
    const metaPath = path.join(directory, "meta.json");
    if (existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, "utf8"));
      for (const entry of Array.isArray(meta) ? meta : (meta.pages ?? [])) {
        if (typeof entry !== "string") continue;
        const target = fumadocsMetaTarget(entry, relativeDirectory);
        if (target) targets.push(target);
      }
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        visit(path.join(directory, entry.name), path.posix.join(relativeDirectory, entry.name));
      }
    }
  };
  visit(docsRoot);
  return [...new Set(targets)].sort();
}

function fumadocsNavigationTargetExists(root, target) {
  if (target === "/") return existsSync(path.join(root, "apps/docs/content/docs/index.mdx"));
  const relative = target.replace(/^\//u, "");
  const directory = path.join(root, "apps/docs/content/docs", relative);
  return (
    existsSync(directory) || localDocumentationTargetExists(root, "apps/docs/meta.json", target)
  );
}

export function localDocumentationCandidates(root, sourceFile, rawTarget) {
  const target = rawTarget.replace(/^<|>$/g, "");
  if (/^(?:https?:|mailto:|tel:|data:|#)/i.test(target)) return [];

  let localTarget;
  try {
    localTarget = decodeURIComponent(target.split("#")[0].split("?")[0]);
  } catch {
    return [path.join(root, "__invalid_encoded_documentation_target__")];
  }
  if (!localTarget) return [];

  const sourcePath = path.join(root, sourceFile);
  const docsMountedTarget =
    sourceFile.startsWith("apps/docs/") && localTarget.startsWith("/docs")
      ? localTarget.slice("/docs".length) || "/"
      : localTarget;
  const bases =
    docsMountedTarget.startsWith("/") && sourceFile.startsWith("apps/docs/")
      ? [
          path.join(root, "apps/docs", docsMountedTarget),
          path.join(root, "apps/docs/content/docs", docsMountedTarget),
          path.join(root, "apps/docs/public", docsMountedTarget),
          ...(docsMountedTarget === "/openapi.json"
            ? [path.join(root, "apps/web/openapi.json")]
            : []),
        ]
      : [path.resolve(path.dirname(sourcePath), docsMountedTarget)];
  return bases.flatMap((base) => [
    base,
    `${base}.md`,
    `${base}.mdx`,
    path.join(base, "README.md"),
    path.join(base, "index.md"),
    path.join(base, "index.mdx"),
  ]);
}

function pathKind(candidate, cache) {
  if (cache?.has(candidate)) return cache.get(candidate);
  let kind = "missing";
  try {
    kind = statSync(candidate).isFile() ? "file" : "other";
  } catch {
    kind = "missing";
  }
  cache?.set(candidate, kind);
  return kind;
}

export function localDocumentationTargetExists(root, sourceFile, target, kindCache) {
  const candidates = localDocumentationCandidates(root, sourceFile, target);
  const pageLink = sourceFile.startsWith("apps/docs/content/docs/");
  return (
    candidates.length === 0 ||
    candidates.some((candidate) => {
      const kind = pathKind(candidate, kindCache);
      return kind !== "missing" && (!pageLink || kind === "file");
    })
  );
}

export function markdownTargets(contents) {
  return [
    ...[...contents.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]),
    ...[...contents.matchAll(/<(?:a|img)\b[^>]*(?:href|src)=["']([^"']+)["']/gi)].map(
      (match) => match[1],
    ),
    ...[...contents.matchAll(/^\[[^\]]+\]:\s*(\S+)/gm)].map((match) => match[1]),
    // Documentation components such as <Card href> and <Screenshot src darkSrc>.
    ...[...contents.matchAll(/<[A-Z][\w.]*\b[^>]*>/gu)].flatMap((tag) =>
      [
        ...tag[0].matchAll(
          /\b(?:href|src|darkSrc|image|darkImage|mark|poster|captions)=["']([^"']+)["']/gu,
        ),
      ].map((match) => match[1]),
    ),
  ];
}

export function unreachableDocumentationPages(
  root,
  pageFiles,
  navigationTargets,
  readPage = (file) => readFileSync(path.join(root, file), "utf8"),
  targetsForPage = (file) => markdownTargets(readPage(file)),
) {
  const pages = new Set(pageFiles);
  const resolvePage = (sourceFile, target) => {
    for (const candidate of localDocumentationCandidates(root, sourceFile, target)) {
      const relativeCandidate = path.relative(root, candidate).split(path.sep).join("/");
      if (pages.has(relativeCandidate)) return relativeCandidate;
    }
    return undefined;
  };

  const pending = [];
  const seenPending = new Set();
  const queue = (file) => {
    if (file && !seenPending.has(file)) {
      seenPending.add(file);
      pending.push(file);
    }
  };

  queue(
    pages.has("apps/docs/content/docs/index.mdx") ? "apps/docs/content/docs/index.mdx" : undefined,
  );
  for (const target of navigationTargets) {
    queue(resolvePage("apps/docs/content/docs/index.mdx", target));
  }

  const reachable = new Set();
  while (pending.length > 0) {
    const file = pending.shift();
    if (!file || reachable.has(file)) continue;
    reachable.add(file);

    for (const target of targetsForPage(file)) {
      queue(resolvePage(file, target));
    }
  }

  return [...pages].filter((file) => !reachable.has(file)).sort();
}

async function main() {
  const files = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.md", "*.mdx"],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
    },
  )
    .trim()
    .split("\n")
    .filter(Boolean)
    .filter((file) => existsSync(path.join(repositoryRoot, file)))
    .filter((file) => !excludedPrefixes.some((prefix) => file.startsWith(prefix)));

  const contentsByFile = new Map();
  const batchSize = 64;
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize);
    const contentsList = await Promise.all(
      batch.map((file) => readFile(path.join(repositoryRoot, file), "utf8")),
    );
    for (let j = 0; j < batch.length; j += 1) {
      contentsByFile.set(batch[j], contentsList[j]);
    }
  }

  const kindCache = new Map();
  const targetExistsCache = new Map();
  const targetsByFile = new Map();
  const failures = [];
  for (const file of files) {
    const targets = markdownTargets(contentsByFile.get(file));
    targetsByFile.set(file, targets);
    const scopeKey = file.startsWith("apps/docs/content/docs/")
      ? `docs-page:${path.dirname(file)}`
      : file.startsWith("apps/docs/")
        ? `docs:${path.dirname(file)}`
        : path.dirname(file);
    for (const target of targets) {
      const cacheKey = `${scopeKey}\0${target}`;
      let exists = targetExistsCache.get(cacheKey);
      if (exists === undefined) {
        exists = localDocumentationTargetExists(repositoryRoot, file, target, kindCache);
        targetExistsCache.set(cacheKey, exists);
      }
      if (!exists) {
        failures.push(`${file} -> ${target}`);
      }
    }
  }

  const navigationTargets = fumadocsNavigationTargets(repositoryRoot);
  for (const target of navigationTargets) {
    if (!fumadocsNavigationTargetExists(repositoryRoot, target)) {
      failures.push(`apps/docs/content/docs/meta.json -> ${target}`);
    }
  }

  const documentationPages = files.filter(
    (file) =>
      file.startsWith("apps/docs/content/docs/") &&
      !/^apps\/docs\/content\/docs\/api-reference\/[^/]+\/[^/]+\.mdx$/u.test(file),
  );
  const unreachablePages = unreachableDocumentationPages(
    repositoryRoot,
    documentationPages,
    navigationTargets,
    (file) => contentsByFile.get(file) ?? "",
    (file) => targetsByFile.get(file) ?? [],
  );
  failures.push(
    ...unreachablePages.map(
      (file) => `${file} is not reachable from the docs home or configured navigation`,
    ),
  );

  if (failures.length > 0) {
    console.error(`Broken local documentation links:\n${failures.join("\n")}`);
    process.exit(1);
  }

  console.log(
    `Checked local links in ${files.length} maintained Markdown files, ${navigationTargets.length} configured navigation targets, and reachability for ${documentationPages.length} documentation pages.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
