import assert from "node:assert/strict";
import { describe, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { formatDocsOutputs, formatJSON, parseSyncDocsArgs } from "./sync-docs-openapi.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const scriptPath = path.join(import.meta.dirname, "sync-docs-openapi.mjs");

describe("parseSyncDocsArgs", () => {
  test("defaults outputRoot to repo root when no flags are passed", () => {
    const root = "/repo/openpost";
    assert.deepEqual(parseSyncDocsArgs([], root), { root, outputRoot: root });
  });

  test("parses --output-root in both split and equals forms", () => {
    const root = "/repo/openpost";
    assert.deepEqual(parseSyncDocsArgs(["--output-root", "/tmp/snap-a"], root), {
      root,
      outputRoot: path.resolve("/tmp/snap-a"),
    });
    assert.deepEqual(parseSyncDocsArgs(["--output-root=/tmp/snap-b"], root), {
      root,
      outputRoot: path.resolve("/tmp/snap-b"),
    });
  });

  test("rejects missing values and unsupported flags", () => {
    assert.throws(() => parseSyncDocsArgs(["--output-root"], "/repo"), /Missing path/u);
    assert.throws(() => parseSyncDocsArgs(["--output-root="], "/repo"), /Missing path/u);
    assert.throws(() => parseSyncDocsArgs(["--unknown"], "/repo"), /Unsupported argument/u);
  });
});

describe("formatJSON", () => {
  test("formats inline primitive arrays and tab-indented objects deterministically", () => {
    assert.equal(formatJSON([]), "[]");
    assert.equal(formatJSON({}), "{}");
    assert.equal(formatJSON(["a", "b"]), '["a", "b"]');
    assert.equal(
      formatJSON({ tags: ["a", "b"], nested: { ok: true } }),
      '{\n\t"tags": ["a", "b"],\n\t"nested": {\n\t\t"ok": true\n\t}\n}',
    );
  });
});

describe("formatDocsOutputs", () => {
  test("ignores unhashed ancestor .editorconfig files (e.g. CRLF rules) via --no-editorconfig", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "sync-docs-editorconfig-"));
    const outputRoot = path.join(parent, "snapshot");
    try {
      await writeFile(
        path.join(parent, ".editorconfig"),
        "root = true\n\n[*]\nend_of_line = crlf\n",
      );
      const openApiPath = path.join(outputRoot, "apps/web/openapi.json");
      const mdxRelPath = "apps/docs/content/docs/guides/media-limits.mdx";
      const mdxPath = path.join(outputRoot, mdxRelPath);
      await mkdir(path.dirname(openApiPath), { recursive: true });
      await mkdir(path.dirname(mdxPath), { recursive: true });
      await writeFile(
        openApiPath,
        '{\n\t"openapi": "3.1.0",\n\t"info": {"title": "OpenPost"}\n}\n',
      );
      await writeFile(mdxPath, "# Media limits\n\nDefault limits.\n");

      await formatDocsOutputs({
        root: repoRoot,
        outputRoot,
        mdxFiles: [mdxRelPath],
      });

      const formattedOpenApi = await readFile(openApiPath);
      const formattedMdx = await readFile(mdxPath);
      assert.equal(formattedOpenApi.includes(Buffer.from("\r\n")), false);
      assert.equal(formattedMdx.includes(Buffer.from("\r\n")), false);
      assert.ok(formattedOpenApi.includes(Buffer.from("\n")));
      assert.ok(formattedMdx.includes(Buffer.from("\n")));
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});

describe("sync-docs-openapi build strategy", () => {
  test("pre-compiles all four server generators in one non-trimpath stripped go build and formats with --no-editorconfig", async () => {
    const source = await readFile(scriptPath, "utf8");
    assert.doesNotMatch(source, /"-trimpath"/u);
    assert.match(source, /"go",\s*"build",\s*"-buildvcs=false",\s*"-ldflags=-s -w"/u);
    assert.match(source, /\.\/cmd\/openpost-openapi/u);
    assert.match(source, /\.\/cmd\/openpost-media-limits/u);
    assert.match(source, /\.\/cmd\/openpost-settings-reference/u);
    assert.match(source, /\.\/cmd\/openpost-mcp-tools/u);
    assert.match(source, /\.\/cmd\/openpost-docs/u);
    assert.equal((source.match(/"--no-editorconfig"/gu) ?? []).length, 2);
  });
});
