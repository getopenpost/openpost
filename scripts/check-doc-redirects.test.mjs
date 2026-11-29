import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { headingIds, redirectProblems } from "./check-doc-redirects.mjs";

async function docsTree() {
  const root = await mkdtemp(path.join(os.tmpdir(), "openpost-doc-redirects-"));
  const docs = path.join(root, "apps/docs/content/docs");
  await mkdir(path.join(docs, "guides"), { recursive: true });
  await writeFile(path.join(docs, "index.mdx"), "# Home");
  await writeFile(
    path.join(docs, "guides", "index.mdx"),
    "---\ntitle: Guides\n---\n\n## Start here\n",
  );
  await writeFile(
    path.join(docs, "guides", "publishing.mdx"),
    "## Schedule and calendar\n\n## Use `Ideas` [#ideas]\n",
  );
  return root;
}

test("accepts redirects to existing pages, Markdown copies and headings", async () => {
  const root = await docsTree();
  const rules = [
    "/old-home / 301",
    "/usage/scheduling /guides/publishing#schedule-and-calendar 301",
    "/usage/ideas.md /guides/publishing.md#ideas 301",
    "/guide /guides 301",
    "/guide.md /guides/index.md 301",
    "/providers/* /self-hosting/integrations/:splat 301",
    "/development https://github.com/example 301",
  ].join("\n");
  assert.deepEqual(redirectProblems(root, rules), []);
});

test("rejects missing pages, missing headings, folder .md copies and shadowed pages", async () => {
  const root = await docsTree();
  const rules = [
    "/a /guides/missing 301",
    "/b /guides/publishing#publish-now 301",
    "/c.md /guides.md 301",
    "/guides/publishing /guides 301",
    "/a /guides 301",
  ].join("\n");
  assert.deepEqual(redirectProblems(root, rules), [
    "apps/docs/public/_redirects:1 points /a at /guides/missing, which has no page",
    "apps/docs/public/_redirects:2 points /b at #publish-now, which /guides/publishing does not have",
    "apps/docs/public/_redirects:3 points /c.md at /guides.md, which has no page",
    "apps/docs/public/_redirects:4 redirects /guides/publishing, which is now a page; delete the rule",
    "apps/docs/public/_redirects:5 repeats the source /a",
  ]);
});

test("heading ids follow GitHub slugs and explicit ids", () => {
  assert.deepEqual(
    [
      ...headingIds(
        "## Choose where it is saved\n## Choose where it is saved\n```\n## not a heading\n```\n### Ask AI [#ask]",
      ),
    ],
    ["choose-where-it-is-saved", "choose-where-it-is-saved-1", "ask"],
  );
});
