import { readdir, rm } from "node:fs/promises";
import { generateFiles } from "fumadocs-openapi";
import { openapi } from "../lib/openapi";

// Subfolders contain only generated operations. Remove retired endpoints on regeneration.
await Promise.all(
  (await readdir("./content/docs/api-reference", { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => rm(`./content/docs/api-reference/${entry.name}`, { recursive: true })),
);

await generateFiles({
  input: openapi,
  output: "./content/docs/api-reference",
  per: "operation",
  groupBy: "tag",
  name(entry) {
    if (entry.type !== "operation") return entry.info.title;
    return this.fromExtractedOperation(entry.item)?.operation.operationId ?? entry.info.title;
  },
  meta: true,
  beforeWrite(files) {
    const rootMeta = files.findIndex((file) => file.path === "meta.json");
    if (rootMeta !== -1) files.splice(rootMeta, 1);
    for (const file of files) {
      if (!file.path.endsWith("meta.json")) continue;
      const meta = JSON.parse(file.content);
      const title = {
        "mcp/meta.json": "MCP",
        "openpost-image-editor/meta.json": "Image editor",
      }[file.path];
      // Sentence case, like every other docs label; acronyms stay upper case.
      const sentenceCase = (value: string) =>
        value
          .split(" ")
          .map((word, index) =>
            index === 0 || /^[A-Z0-9]+$/u.test(word) ? word : word.toLowerCase(),
          )
          .join(" ");
      if (typeof meta.title !== "string" && !title) continue;
      file.content = JSON.stringify({ ...meta, title: title ?? sentenceCase(meta.title) }, null, 2);
    }
  },
  frontmatter: (title, description) => ({ title, description, full: true }),
});
