#!/usr/bin/env node

// Release helper for the plain npm packages (@getopenpost/sdk,
// @getopenpost/cli). Publication policy lives in npm-package-publication.mjs.

import { fileURLToPath } from "node:url";

import {
  assessVersionChange,
  checkVersionFromArguments,
  option,
  publishPackage,
  readManifest,
} from "./npm-package-publication.mjs";

export { assessRegistryVersion } from "./npm-package-publication.mjs";

const publishablePackages = {
  "packages/sdk": "@getopenpost/sdk",
  "packages/cli": "@getopenpost/cli",
};

// `tsconfig.build.json` excludes src/**/*.test.ts, so test-only edits do not
// require a new package version. A test that an import or stale output emits is
// still rejected by the built-payload check.
function publishableIn(packageDirectory) {
  return (file) => {
    if (!file.startsWith(`${packageDirectory}/`)) return false;
    const relativePath = file.slice(packageDirectory.length + 1);
    return !(relativePath.startsWith("src/") && relativePath.endsWith(".test.ts"));
  };
}

export function assessPackageVersionChange({
  packageDirectory,
  changedFiles,
  currentVersion,
  previousVersion,
}) {
  return assessVersionChange({
    label: packageDirectory,
    directory: packageDirectory,
    isPublishable: publishableIn(packageDirectory),
    changedFiles,
    currentVersion,
    previousVersion,
  });
}

function packageDirectory() {
  const value = option("--package");
  if (!value || !Object.hasOwn(publishablePackages, value)) {
    throw new Error(
      `usage: npm-package-release.mjs <check-version|publish> --package ${Object.keys(publishablePackages).join("|")}`,
    );
  }
  return value;
}

function publish() {
  const directory = packageDirectory();
  const manifest = readManifest(directory);
  if (manifest.name !== publishablePackages[directory]) {
    throw new Error(
      `${directory}/package.json names ${manifest.name}; refusing to publish it as ${publishablePackages[directory]}.`,
    );
  }
  publishPackage({ directory, manifest, label: directory });
}

function main() {
  const command = process.argv[2];
  if (command === "check-version") {
    const directory = packageDirectory();
    checkVersionFromArguments({
      label: directory,
      directory,
      isPublishable: publishableIn(directory),
    });
  } else if (command === "publish") {
    publish();
  } else {
    throw new Error("usage: npm-package-release.mjs <check-version|publish> --package <dir>");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`npm-package-release: ${error.message}`);
    process.exitCode = 1;
  }
}
