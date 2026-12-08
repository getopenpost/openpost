#!/usr/bin/env node

import { createRequire } from "node:module";
import path from "node:path";

import { option, verifyPublishedPackage } from "./npm-package-publication.mjs";

const packageSpec = option("--package-spec");
const expectedIntegrity = option("--integrity");
const n8nVersion = option("--n8n-version");
if (!packageSpec || !expectedIntegrity || !n8nVersion) {
  throw new Error(
    "usage: verify-published-n8n-package.mjs --package-spec NAME@VERSION --integrity SHA512 --n8n-version VERSION",
  );
}

await verifyPublishedPackage({
  packageSpec,
  expectedIntegrity,
  peers: [`n8n@${n8nVersion}`],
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
process.stdout.write(`Clean-installed and loaded ${packageSpec} with n8n ${n8nVersion}.\n`);
