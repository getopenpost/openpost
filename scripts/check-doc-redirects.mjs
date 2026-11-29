import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import GithubSlugger from "github-slugger";

// Every documentation redirect must land on a page (and heading) that exists,
// and must not shadow a page that now exists at its source.
export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const redirectsFile = "apps/docs/public/_redirects";

export function redirectRules(contents) {
  return contents
    .split("\n")
    .map((line, index) => ({ line: index + 1, text: line.trim() }))
    .filter(({ text }) => text && !text.startsWith("#"))
    .map(({ line, text }) => {
      const [from, to, status] = text.split(/\s+/u);
      return { line, from, to, status };
    });
}

function stripInlineMarkdown(value) {
  return value
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/gu, "$1")
    .replace(/<[^>]+>/gu, "")
    .trim();
}

/** Heading ids as Fumadocs assigns them: `[#custom]` suffixes, else GitHub slugs. */
export function headingIds(mdx) {
  const slugger = new GithubSlugger();
  const ids = new Set();
  let fenced = false;
  for (const line of mdx.replace(/^---\n[\s\S]*?\n---\n/u, "").split("\n")) {
    if (/^\s*(?:```|~~~)/u.test(line)) fenced = !fenced;
    if (fenced) continue;
    const heading = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/u);
    if (heading) {
      const custom = heading[1].match(/\s*\[#([^\]]+?)\]\s*$/u);
      ids.add(custom ? custom[1] : slugger.slug(stripInlineMarkdown(heading[1])));
    }
    for (const match of line.matchAll(/\bid=["']([^"']+)["']/gu)) ids.add(match[1]);
  }
  return ids;
}

/**
 * The authored page behind a docs route, or undefined. A Markdown copy keeps
 * its source path, so a folder index is `/x/index.md`, never `/x.md`.
 */
export function documentationPage(root, route) {
  const docs = path.join(root, "apps/docs/content/docs");
  const candidates = route.endsWith(".md")
    ? [path.join(docs, `${route.slice(0, -3)}.mdx`)]
    : [path.join(docs, `${route.replace(/\/$/u, "")}.mdx`), path.join(docs, route, "index.mdx")];
  return candidates.find((candidate) => existsSync(candidate));
}

export function redirectProblems(root, contents) {
  const problems = [];
  const sources = new Set();
  for (const { line, from, to, status } of redirectRules(contents)) {
    const where = `${redirectsFile}:${line}`;
    if (!from || !to || !status) {
      problems.push(`${where} needs a source, a target and a status`);
      continue;
    }
    if (sources.has(from)) problems.push(`${where} repeats the source ${from}`);
    sources.add(from);
    if (!from.includes("*") && documentationPage(root, from)) {
      problems.push(`${where} redirects ${from}, which is now a page; delete the rule`);
    }
    // External, wildcard and generated targets are outside the authored tree.
    if (/^https?:/u.test(to) || to.includes(":splat") || to.startsWith("/og/")) continue;
    const [route, anchor] = to.split("#", 2);
    const page = documentationPage(root, route);
    if (!page) {
      problems.push(`${where} points ${from} at ${route}, which has no page`);
      continue;
    }
    if (anchor && !headingIds(readFileSync(page, "utf8")).has(anchor)) {
      problems.push(`${where} points ${from} at #${anchor}, which ${route} does not have`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const contents = readFileSync(path.join(repositoryRoot, redirectsFile), "utf8");
  const problems = redirectProblems(repositoryRoot, contents);
  if (problems.length > 0) {
    console.error(`Documentation redirect problems:\n${problems.join("\n")}`);
    process.exit(1);
  }
  console.log(`Checked ${redirectRules(contents).length} documentation redirects.`);
}
