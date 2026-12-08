#!/usr/bin/env node

import { fileURLToPath } from "node:url";

import {
  assessVersionChange,
  checkVersionFromArguments,
  publishPackage,
  readManifest,
} from "./npm-package-publication.mjs";

export { assessRegistryVersion } from "./npm-package-publication.mjs";

const packageDirectory = "packages/n8n-nodes-openpost";
const label = "n8n package";

// The package compiler excludes test/, so test-only edits do not require a new
// package version. A test that an import or stale output emits is still rejected
// by the built-payload check.
function isPublishableChange(file) {
  if (!file.startsWith(`${packageDirectory}/`)) return false;
  return !file.slice(packageDirectory.length + 1).startsWith("test/");
}

export function assessPackageVersionChange({ changedFiles, currentVersion, previousVersion }) {
  return assessVersionChange({
    label,
    directory: packageDirectory,
    isPublishable: isPublishableChange,
    changedFiles,
    currentVersion,
    previousVersion,
  });
}

function main() {
  const command = process.argv[2];
  if (command === "check-version") {
    checkVersionFromArguments({
      label,
      directory: packageDirectory,
      isPublishable: isPublishableChange,
    });
  } else if (command === "publish") {
    publishPackage({
      directory: packageDirectory,
      manifest: readManifest(packageDirectory),
      label,
    });
  } else {
    throw new Error("usage: n8n-package-release.mjs <check-version|publish>");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`n8n-package-release: ${error.message}`);
    process.exitCode = 1;
  }
}
