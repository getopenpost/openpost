import assert from "node:assert/strict";
import { describe, test } from "bun:test";
import path from "node:path";

import {
  buildContractChildEnv,
  contractCachePathspecs,
  selectSnapshotCopyFiles,
  snapshotCopyPathspecs,
} from "./check-contracts.mjs";

describe("check-contracts snapshot selection", () => {
  test("retains server and CLI sources in the local fast-cache pathspecs", () => {
    assert.ok(contractCachePathspecs.includes("apps/server"));
    assert.ok(contractCachePathspecs.includes("apps/cli"));
    assert.ok(contractCachePathspecs.includes("scripts"));
    assert.ok(contractCachePathspecs.includes("packages/api-contract"));
    assert.ok(contractCachePathspecs.includes("packages/n8n-nodes-openpost"));
  });

  test("excludes server/CLI trees and writable generated outputs from temporary snapshot copies", () => {
    assert.equal(snapshotCopyPathspecs.includes("apps/server"), false);
    assert.equal(snapshotCopyPathspecs.includes("apps/cli"), false);

    const selected = selectSnapshotCopyFiles([
      "apps/server/internal/memes/catalog/templates/doge/default.jpg",
      "apps/server/cmd/openpost-openapi/main.go",
      "apps/cli/cmd/openpost-docs/main.go",
      "config/public-brand.json",
      "scripts/release.mjs",
      "scripts/aot-tool.mjs",
      "scripts/generate-selected-automation-contract.mjs",
      "apps/web/package.json",
      "apps/web/.oxfmtrc.json",
      "apps/web/openapi.json",
      "packages/api-contract/package.json",
      "packages/api-contract/src/schema.d.ts",
      "packages/n8n-nodes-openpost/package.json",
      "packages/n8n-nodes-openpost/generated/selectedContract.ts",
      "packages/n8n-nodes-openpost/docs/selected-contract-report.md",
      "package.json",
      "bun.lock",
      "bunfig.toml",
      ".oxfmtrc.json",
    ]);

    assert.deepEqual(selected, [
      "scripts/aot-tool.mjs",
      "scripts/generate-selected-automation-contract.mjs",
      "apps/web/package.json",
      "apps/web/.oxfmtrc.json",
      "packages/api-contract/package.json",
      "packages/n8n-nodes-openpost/package.json",
      "package.json",
      "bun.lock",
      "bunfig.toml",
      ".oxfmtrc.json",
    ]);
  });
});

describe("buildContractChildEnv", () => {
  test("strips ambient OPENPOST_DOCS_INPUT_KEY when docsInputKey fails closed", () => {
    const repoRoot = "/repo/openpost";
    const childEnv = buildContractChildEnv(
      {
        PATH: "/usr/bin",
        GOFLAGS: "-tags=dev",
        OPENPOST_DOCS_INPUT_KEY: "stale-ambient-key",
      },
      repoRoot,
      null,
    );

    assert.equal("OPENPOST_DOCS_INPUT_KEY" in childEnv, false);
    assert.equal(childEnv.OPENPOST_AOT_CACHE_DIR, path.join(repoRoot, ".turbo", "aot"));
    assert.equal(
      childEnv.OPENPOST_DOCS_INPUT_CACHE_DIR,
      path.join(repoRoot, ".turbo", "docs-inputs"),
    );
    assert.equal(childEnv.GOFLAGS, "-tags=dev");
  });

  test("replaces any ambient OPENPOST_DOCS_INPUT_KEY with the freshly computed key", () => {
    const repoRoot = "/repo/openpost";
    const childEnv = buildContractChildEnv(
      {
        PATH: "/usr/bin",
        OPENPOST_DOCS_INPUT_KEY: "stale-ambient-key",
      },
      repoRoot,
      "fresh-computed-key",
    );

    assert.equal(childEnv.OPENPOST_DOCS_INPUT_KEY, "fresh-computed-key");
  });
});
