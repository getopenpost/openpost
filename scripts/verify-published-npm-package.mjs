#!/usr/bin/env node

// Post-publish checks for the plain npm packages. The CLI wrapper also proves
// the default release download when its pinned release is public; a pinned
// release that is still a draft (the first checksummed release) skips the live
// download with a notice, and the next release proves the live path.

import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { option, verifyPublishedPackage } from "./npm-package-publication.mjs";

const packageSpec = option("--package-spec");
const expectedIntegrity = option("--integrity");
const kind = option("--kind");
if (!packageSpec || !expectedIntegrity || !kind || !["sdk", "cli"].includes(kind)) {
  throw new Error(
    "usage: verify-published-npm-package.mjs --package-spec NAME@VERSION --integrity SHA512 --kind sdk|cli",
  );
}

await verifyPublishedPackage({
  packageSpec,
  expectedIntegrity,
  smoke: kind === "sdk" ? sdkSmoke : cliSmoke,
});
process.stdout.write(`Clean-installed and verified ${packageSpec}.\n`);

async function sdkSmoke({ packageDirectory, manifest }) {
  const entry = await import(pathToFileURL(path.join(packageDirectory, manifest.main)).href);
  if (typeof entry.OpenPost !== "function" || typeof entry.OpenPostError !== "function") {
    throw new Error("The registry-installed SDK did not export OpenPost and OpenPostError.");
  }
  const client = new entry.OpenPost({
    baseUrl: "https://example.invalid",
    token: "smoke",
    timeoutMs: 15_000,
  });
  if (typeof client.posts?.create !== "function" || typeof client.media?.upload !== "function") {
    throw new Error("The registry-installed SDK is missing expected resources.");
  }
  const workspaces = await client.workspaces.list().catch((error) => error);
  if (!(workspaces instanceof entry.OpenPostError) || workspaces.code !== "network") {
    throw new Error("The registry-installed SDK did not surface typed network errors.");
  }
}

function cliSmoke({ packageDirectory, manifest }) {
  const bins = manifest.bin ?? {};
  if (typeof bins.openpost !== "string" || typeof bins["openpost-mcp"] !== "string") {
    throw new Error("The registry-installed CLI wrapper is missing the openpost bins.");
  }
  const pin = manifest?.openpost?.releaseTag;
  if (typeof pin !== "string" || !/^v\d+\.\d+\.\d+$/.test(pin)) {
    throw new Error("The registry-installed CLI wrapper has no pinned release tag.");
  }
  liveSmoke(packageDirectory, pin);
}

function liveSmoke(packageDirectory, pin) {
  if (releaseIsDraft(pin)) {
    process.stdout.write(
      `::notice::Pinned CLI release ${pin} is still a draft; skipping the live binary download. ` +
        `The next release proves the live path once ${pin} is public.\n`,
    );
    return;
  }
  const wrapperBin = path.join(packageDirectory, "bin", "openpost.js");
  const result = spawnSync(process.execPath, [wrapperBin, "version"], { encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (result.status !== 0 || !output.includes(pin.replace(/^v/, ""))) {
    throw new Error(
      `The registry-installed CLI did not report the pinned release ${pin} (got ${JSON.stringify(output)}).`,
    );
  }
  process.stdout.write(`Live-installed the CLI from ${pin}: ${output.split("\n")[0]}.\n`);
}

function releaseIsDraft(tag) {
  let state;
  try {
    state = execFileSync("gh", ["release", "view", tag, "--json", "isDraft", "--jq", ".isDraft"], {
      encoding: "utf8",
    }).trim();
  } catch (error) {
    if (error?.code === "ENOENT") {
      // No gh binary (local runs): the tarball checks above already passed,
      // so report and continue honestly.
      process.stdout.write(`::notice::gh is not installed; skipping the live binary download.\n`);
      return true;
    }
    throw new Error(
      `Could not inspect release ${tag} for the live download proof: ${error.message}`,
    );
  }
  return state === "true";
}
