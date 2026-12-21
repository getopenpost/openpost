import { cachedDocsInputs, docsInputKey, docsGeneratorEnvironment } from "./docs-input-cache.mjs";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, "..");
const generatorEnvironment = docsGeneratorEnvironment();
const source = path.join(root, "apps/web", "openapi.json");

async function runAsync(argv, cwd) {
  const child = Bun.spawn(argv, {
    cwd,
    env: generatorEnvironment,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (status !== 0) {
    if (stderr) process.stderr.write(stderr);
    throw new Error(`${argv.join(" ")} failed with exit code ${status}`);
  }
  return stdout;
}

await cachedDocsInputs({
  root,
  key: () => docsInputKey(root),
  generate: async () => {
    const serverDir = path.join(root, "apps/server");
    const cliDir = path.join(root, "apps/cli");
    const cliDocs = path.join(root, "apps/docs/content/docs/automate/cli/reference.mdx");

    // All five Go generators are read-only over source and write distinct files,
    // so run them concurrently instead of paying five sequential Go startups.
    // Pass -trimpath on the four generators that don't depend on runtime.Caller
    // paths so temporary snapshot directories (openpost-contracts-*) reuse
    // GOCACHE entries instead of writing a fresh ~107 MiB internal/memes archive
    // on every snapshot run.
    const [openapiStdout, mediaLimitsStdout, settingsStdout, mcpToolsStdout] = await Promise.all([
      runAsync(["go", "run", "-trimpath", "./cmd/openpost-openapi"], serverDir),
      runAsync(["go", "run", "./cmd/openpost-media-limits"], serverDir),
      runAsync(["go", "run", "-trimpath", "./cmd/openpost-settings-reference"], serverDir),
      runAsync(["go", "run", "-trimpath", "./cmd/openpost-mcp-tools"], serverDir),
      runAsync(["go", "run", "-trimpath", "./cmd/openpost-docs", cliDocs], cliDir),
    ]);

    const mdxTargets = [
      ["apps/docs/content/docs/guides/media-limits.mdx", mediaLimitsStdout],
      ["apps/docs/content/docs/self-hosting/settings-reference.mdx", settingsStdout],
      ["apps/docs/content/docs/mcp/mcp-guide/tool-reference.mdx", mcpToolsStdout],
    ];

    await mkdir(path.dirname(source), { recursive: true });
    await Promise.all([
      writeFile(source, formatJSON(JSON.parse(openapiStdout)) + "\n"),
      ...mdxTargets.map(([target, content]) => writeFile(path.join(root, target), content)),
    ]);

    // Format OpenAPI with the web formatter config and all 4 generated MDX files in
    // one batched root bun fmt invocation in parallel.
    await Promise.all([
      runAsync(
        [
          "bun",
          "fmt",
          "--no-script",
          "--config",
          "apps/web/.oxfmtrc.json",
          "--write",
          "apps/web/openapi.json",
        ],
        root,
      ),
      runAsync(
        [
          "bun",
          "fmt",
          "--no-script",
          "--write",
          ...mdxTargets.map(([target]) => target),
          "apps/docs/content/docs/automate/cli/reference.mdx",
        ],
        root,
      ),
    ]);

    const targets = [
      path.join(root, "apps/docs", ".generated", "openapi.json"),
      path.join(root, "apps/docs", "public", "openapi.json"),
    ];
    await Promise.all(
      targets.map(async (target) => {
        await mkdir(path.dirname(target), { recursive: true });
        await cp(source, target);
      }),
    );
    console.log("Generated OpenAPI spec, docs references, and CLI reference.");
  },
});

function formatJSON(value, depth = 0) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    if (value.every((item) => item === null || typeof item !== "object")) {
      const inline = `[${value.map((item) => JSON.stringify(item)).join(", ")}]`;
      if (inline.length <= 60) {
        return inline;
      }
    }
    const nextIndent = "\t".repeat(depth + 1);
    const indent = "\t".repeat(depth);
    return `[\n${nextIndent}${value.map((item) => formatJSON(item, depth + 1)).join(`,\n${nextIndent}`)}\n${indent}]`;
  }

  const entries = Object.entries(value);
  if (entries.length === 0) {
    return "{}";
  }
  const indent = "\t".repeat(depth);
  const nextIndent = "\t".repeat(depth + 1);
  return `{\n${entries
    .map(
      ([key, entryValue]) =>
        `${nextIndent}${JSON.stringify(key)}: ${formatJSON(entryValue, depth + 1)}`,
    )
    .join(",\n")}\n${indent}}`;
}
