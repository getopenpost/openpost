import { beforeAll, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { BunPlugin, PluginBuilder } from "bun";
import type * as PageTree from "fumadocs-core/page-tree";
import { createMdxPlugin } from "fumadocs-mdx/bun";
import { openapiPlugin } from "fumadocs-openapi/server";
import { icons } from "lucide-react";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { pageTree } from "../.generated/page-tree";
import { ditherCss } from "../scripts/generate-dither-css";
import { generatePageTree } from "../scripts/generate-page-tree";
import { documentationIcon } from "./icons";
import { navigationTree, type OperationData } from "./page-tree";

const docsRoot = path.resolve(import.meta.dir, "..");
const markup = (node: ReactNode) => renderToStaticMarkup(createElement("i", null, node));

let source: (typeof import("./source"))["source"];

// The site's own `source`, compiled by Fumadocs. Page bodies are left out: only
// frontmatter and meta files shape the navigation.
beforeAll(async () => {
  const mdx: BunPlugin = createMdxPlugin();
  const directory = process.cwd();
  process.chdir(docsRoot);
  try {
    await Bun.plugin({
      name: "docs-frontmatter",
      setup: (build) =>
        mdx.setup({
          onLoad: (options, load) =>
            build.onLoad(options, (args) =>
              load(
                /\.mdx?\?/u.test(args.path)
                  ? { ...args, path: `${args.path}&only=frontmatter` }
                  : args,
              ),
            ),
        } as PluginBuilder),
    });
    ({ source } = await import("./source"));
  } finally {
    process.chdir(directory);
  }
});

/** Everything a reader or Fumadocs can observe about a node. */
function observed(node: PageTree.Node): unknown {
  const shared = { type: node.type, name: markup(node.name), icon: markup(node.icon) };
  if (node.type === "separator") return shared;
  if (node.type === "page")
    return {
      ...shared,
      url: node.url,
      external: node.external,
      description: node.description,
    };
  return {
    ...shared,
    $id: node.root ? node.$id : undefined,
    root: node.root,
    defaultOpen: node.defaultOpen,
    collapsible: node.collapsible,
    description: node.description,
    index: node.index && observed(node.index),
    children: node.children.map(observed),
  };
}

test("the generated navigation matches the site's page tree", async () => {
  const files = await readdir(path.join(docsRoot, "content/docs"), { recursive: true });
  expect(source.getPages()).toHaveLength(files.filter((file) => file.endsWith(".mdx")).length);

  const root = source.getPageTree();
  const [home, ...sections] = root.children;
  expect(home).toMatchObject({ type: "page", url: "/" });
  const expected = sections.map((section) => {
    if (section.type !== "folder" || !section.root) throw new Error("Expected only sections");
    const index = section.children.findIndex(
      (child) => child.type === "page" && child.url === `/${section.$id}`,
    );
    expect(index, section.$id).not.toBe(-1);
    const overview = { ...(section.children[index] as PageTree.Item), name: "Overview" };
    return observed({ ...section, children: section.children.with(index, overview) });
  });

  const actual = navigationTree(pageTree);
  expect(actual.$id).toBe(root.$id!);
  expect(actual.name).toBe(root.name);
  expect(actual.children.map(observed)).toEqual(expected);
});

test("every icon the content names is available to the browser", () => {
  const names = new Set(source.getPages().map(({ data }) => data.icon));
  const visit = (node: PageTree.Node) => {
    if (node.type !== "folder") return;
    names.add(source.getNodeMeta(node)?.data.icon);
    node.children.forEach(visit);
  };
  source.getPageTree().children.forEach(visit);
  names.delete(undefined);
  expect(names.size).toBeGreaterThan(50);

  for (const name of names) {
    const icon = markup(documentationIcon(name));
    if (name! in icons)
      expect(icon, name).toBe(markup(createElement(icons[name as keyof typeof icons])));
    else expect(icon, name).toContain("<img");
  }
});

test("API badges render the same markup as the Fumadocs plugin", () => {
  const operations: OperationData[] = ["get", "PUT", "patch", "POST", "delete", "HEAD"].flatMap(
    (method) => [{ method }, { method, deprecated: true }, { method, webhook: true }],
  );
  operations.push({}, { deprecated: true }, { webhook: true, deprecated: true });

  for (const openapi of operations) {
    const transform = openapiPlugin().transformPageTree!.file!;
    const expected = transform.call(
      { storage: { read: () => ({ format: "page", data: { _openapi: openapi } }) } } as never,
      { type: "page", name: "List posts", url: "/list" },
      "list.mdx",
    );
    const [actual] = navigationTree({
      $id: "root",
      name: "Docs",
      children: [{ type: "page", name: "List posts", url: "/list", openapi }],
    }).children;
    expect(markup(actual!.name), JSON.stringify(openapi)).toBe(markup(expected.name));
  }
});

test("repeated generation writes the same files", async () => {
  const first = await generatePageTree();
  expect(await generatePageTree()).toEqual(first);
  for (const [file, content] of Object.entries({ ...first, "dither-textures.css": ditherCss() }))
    expect(await readFile(path.join(docsRoot, ".generated", file), "utf8"), file).toBe(content);
});

test("the texture stylesheet defines every texture the docs draw with", async () => {
  const styles = await Promise.all(
    [
      "app/global.css",
      "app/components.css",
      Bun.fileURLToPath(import.meta.resolve("@openpost/ui/recovery.css")),
    ].map((file) => readFile(path.resolve(docsRoot, file), "utf8")),
  );
  const used = new Set(styles.join("\n").match(/(?<=var\()--(?:docs|static)-dither-[\w-]+/gu));
  expect(used.size).toBe(9);

  const css = ditherCss();
  for (const name of used) expect(css).toContain(`\n  ${name}: url("data:image/svg+xml,`);
  expect(css).toContain("--dither-mask-size: 8px 44px;");
  // Setting the mask itself here would pin one state over hover and press.
  expect(css).not.toMatch(/--dither-mask:/u);
});
