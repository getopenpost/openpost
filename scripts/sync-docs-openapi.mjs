import { cachedDocsInputs, docsInputKey, docsGeneratorEnvironment } from "./docs-input-cache.mjs";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");

export function parseSyncDocsArgs(argv, root = defaultRoot) {
  let outputRoot = root;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--output-root") {
      const next = argv[index + 1];
      if (!next) throw new Error("Missing path after --output-root");
      outputRoot = path.resolve(next);
      index += 1;
      continue;
    }
    if (arg.startsWith("--output-root=")) {
      const value = arg.slice("--output-root=".length);
      if (!value) throw new Error("Missing path after --output-root=");
      outputRoot = path.resolve(value);
      continue;
    }
    throw new Error(
      `Unsupported argument: ${arg}\nUsage: bun scripts/sync-docs-openapi.mjs [--output-root <dir>]`,
    );
  }
  return { root, outputRoot };
}

async function runAsync(argv, cwd, env) {
  const child = Bun.spawn(argv, {
    cwd,
    env,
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

export async function formatDocsOutputs({
  root = defaultRoot,
  outputRoot = root,
  mdxFiles = [
    "apps/docs/content/docs/guides/media-limits.mdx",
    "apps/docs/content/docs/self-hosting/settings-reference.mdx",
    "apps/docs/content/docs/mcp/mcp-guide/tool-reference.mdx",
    "apps/docs/content/docs/automate/cli/reference.mdx",
  ],
  env = docsGeneratorEnvironment(),
} = {}) {
  // Format OpenAPI with the web formatter config and all 4 generated MDX files in
  // one batched root bun fmt invocation in parallel. Pass --no-editorconfig so
  // unhashed ancestor .editorconfig files (e.g. end_of_line = crlf) cannot alter
  // generated outputs.
  await Promise.all([
    runAsync(
      [
        "bun",
        "fmt",
        "--no-script",
        "--no-editorconfig",
        "--config",
        path.join(root, "apps/web/.oxfmtrc.json"),
        "--write",
        "apps/web/openapi.json",
      ],
      outputRoot,
      env,
    ),
    runAsync(
      [
        "bun",
        "fmt",
        "--no-script",
        "--no-editorconfig",
        "--config",
        path.join(root, ".oxfmtrc.json"),
        "--write",
        ...mdxFiles,
      ],
      outputRoot,
      env,
    ),
  ]);
}

export async function syncDocsOpenApi({
  root = defaultRoot,
  outputRoot = root,
  env = process.env,
} = {}) {
  const generatorEnvironment = docsGeneratorEnvironment(env);
  const source = path.join(outputRoot, "apps/web", "openapi.json");
  return cachedDocsInputs({
    root,
    outputRoot,
    key: () => docsInputKey(root, env),
    generate: async () => {
      const serverDir = path.join(root, "apps/server");
      const cliDir = path.join(root, "apps/cli");
      const cliDocs = path.join(outputRoot, "apps/docs/content/docs/automate/cli/reference.mdx");

      // Compile all four server generators in one multi-package `go build`
      // without `-trimpath` (concurrently with the CLI generator) so shared
      // packages are never compiled twice on a cold GOCACHE, CI's warm
      // non-trimpath GOCACHE is reused, and openpost-media-limits retains
      // runtime.Caller(0) paths. Multi-package `go build` without `-o` discards
      // binaries (writing zero files to the checkout), then parallel `go run`
      // with `-ldflags=-s -w` reuses 100% of compiled package archives and runs
      // cached stripped binaries directly from GOCACHE without copying ~440 MiB
      // of temporary executables to disk.
      const cliDocsPromise = runAsync(
        ["go", "run", "-buildvcs=false", "-ldflags=-s -w", "./cmd/openpost-docs", cliDocs],
        cliDir,
        generatorEnvironment,
      );
      // Prevent unhandled rejection if cliDocsPromise rejects before Promise.all awaits it.
      cliDocsPromise.catch(() => {});
      try {
        await runAsync(
          [
            "go",
            "build",
            "-buildvcs=false",
            "-ldflags=-s -w",
            "./cmd/openpost-openapi",
            "./cmd/openpost-media-limits",
            "./cmd/openpost-settings-reference",
            "./cmd/openpost-mcp-tools",
          ],
          serverDir,
          generatorEnvironment,
        );
      } catch (error) {
        await cliDocsPromise.catch(() => {});
        throw error;
      }

      const [openapiStdout, mediaLimitsStdout, settingsStdout, mcpToolsStdout] = await Promise.all([
        runAsync(
          ["go", "run", "-buildvcs=false", "-ldflags=-s -w", "./cmd/openpost-openapi"],
          serverDir,
          generatorEnvironment,
        ),
        runAsync(
          ["go", "run", "-buildvcs=false", "-ldflags=-s -w", "./cmd/openpost-media-limits"],
          serverDir,
          generatorEnvironment,
        ),
        runAsync(
          ["go", "run", "-buildvcs=false", "-ldflags=-s -w", "./cmd/openpost-settings-reference"],
          serverDir,
          generatorEnvironment,
        ),
        runAsync(
          ["go", "run", "-buildvcs=false", "-ldflags=-s -w", "./cmd/openpost-mcp-tools"],
          serverDir,
          generatorEnvironment,
        ),
        cliDocsPromise,
      ]);

      const mdxTargets = [
        ["apps/docs/content/docs/guides/media-limits.mdx", mediaLimitsStdout],
        ["apps/docs/content/docs/self-hosting/settings-reference.mdx", settingsStdout],
        ["apps/docs/content/docs/mcp/mcp-guide/tool-reference.mdx", mcpToolsStdout],
      ];

      await Promise.all([
        mkdir(path.dirname(source), { recursive: true }),
        ...mdxTargets.map(([target]) =>
          mkdir(path.dirname(path.join(outputRoot, target)), { recursive: true }),
        ),
      ]);
      await Promise.all([
        writeFile(source, formatJSON(JSON.parse(openapiStdout)) + "\n"),
        ...mdxTargets.map(([target, content]) => writeFile(path.join(outputRoot, target), content)),
      ]);

      await formatDocsOutputs({
        root,
        outputRoot,
        mdxFiles: [
          ...mdxTargets.map(([target]) => target),
          "apps/docs/content/docs/automate/cli/reference.mdx",
        ],
        env: generatorEnvironment,
      });

      const targets = [
        path.join(outputRoot, "apps/docs", ".generated", "openapi.json"),
        path.join(outputRoot, "apps/docs", "public", "openapi.json"),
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
}

if (import.meta.main) {
  const { root, outputRoot } = parseSyncDocsArgs(process.argv.slice(2));
  await syncDocsOpenApi({ root, outputRoot });
}

export function formatJSON(value, depth = 0) {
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
