#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { option, verifyPublishedPackage } from "./npm-package-publication.mjs";
import { parseNpmViewResult } from "./npm-registry.mjs";

// `@getopenpost/n8n-nodes-openpost` declares only `n8n-workflow` as its runtime
// peer. Resolving the exact `n8n-workflow` version bundled by `n8n@VERSION`
// verifies compatibility with that n8n release without installing and auditing
// the ~2,400 unrelated packages in the full n8n server tree.
export function resolveN8nWorkflowPeer(n8nVersion, { runView } = {}) {
  const view =
    runView ??
    ((spec, field) =>
      execFileSync("npm", ["view", spec, field, "--json"], { encoding: "utf8" }).trim());
  const output = view(`n8n@${n8nVersion}`, "dependencies.n8n-workflow");
  const workflowVersion = parseNpmViewResult(output, `n8n@${n8nVersion} n8n-workflow`);
  if (typeof workflowVersion !== "string" || !workflowVersion.trim()) {
    throw new Error(`n8n@${n8nVersion} did not declare a dependencies.n8n-workflow version.`);
  }
  return `n8n-workflow@${workflowVersion.trim()}`;
}

async function main() {
  const packageSpec = option("--package-spec");
  const expectedIntegrity = option("--integrity");
  const n8nVersion = option("--n8n-version");
  if (!packageSpec || !expectedIntegrity || !n8nVersion) {
    throw new Error(
      "usage: verify-published-n8n-package.mjs --package-spec NAME@VERSION --integrity SHA512 --n8n-version VERSION",
    );
  }

  const peerSpec = resolveN8nWorkflowPeer(n8nVersion);
  await verifyPublishedPackage({
    packageSpec,
    expectedIntegrity,
    peers: [peerSpec],
    smoke: ({ installDirectory, packageDirectory, manifest }) => {
      const require = createRequire(path.join(installDirectory, "package.json"));
      const loaded = require(path.join(packageDirectory, manifest.main));
      const node = new loaded.OpenPost();
      if (node.description.name !== "openPost" || node.description.defaultVersion !== 1) {
        throw new Error(
          "The registry-installed OpenPost node did not expose the expected node contract.",
        );
      }
    },
  });
  process.stdout.write(
    `Clean-installed and loaded ${packageSpec} with n8n ${n8nVersion} (${peerSpec}).\n`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
