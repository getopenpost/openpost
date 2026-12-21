#!/usr/bin/env bun

// Runs supported npm CLI tools ahead-of-time using Bun 1.5's `bun compile
// --no-compile-runtime` and `bun --aot-program-file`. Each compiled program
// shares the installed Bun runtime and is keyed by Bun version, package
// version, OS and architecture so upgrades rebuild cleanly.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_WARM_TOOLS = ["openapi-typescript"];

export function cacheDir(env = process.env) {
  return env.OPENPOST_AOT_CACHE_DIR || path.join(root, ".turbo", "aot");
}

export function packageVersion(pkgName, repoRoot = root) {
  const manifestPath = path.join(repoRoot, "node_modules", ...pkgName.split("/"), "package.json");
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8")).version ?? null;
  } catch {
    return null;
  }
}

export function artifactPath(pkgName, options = {}) {
  const repoRoot = options.root ?? root;
  const dir = options.cacheDir ?? cacheDir(options.env);
  const version = options.pkgVersion ?? packageVersion(pkgName, repoRoot) ?? "unknown";
  const bunVersion = options.bunVersion ?? Bun.version;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const safeName = pkgName.replace(/[^A-Za-z0-9._-]+/gu, "_");
  return path.join(dir, `${safeName}-bun${bunVersion}-v${version}-${platform}-${arch}.aot`);
}

export function compileTool(pkgName, options = {}) {
  const repoRoot = options.root ?? root;
  const out = artifactPath(pkgName, options);
  if (existsSync(out) && !options.force) return out;
  mkdirSync(path.dirname(out), { recursive: true });
  const temp = `${out}.${process.pid}.${Date.now()}.tmp.aot`;
  try {
    const result = spawnSync(
      process.execPath,
      ["compile", "--no-compile-runtime", pkgName, "--outfile", temp],
      {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: options.verbose ? "inherit" : ["ignore", "pipe", "pipe"],
      },
    );
    if (result.status !== 0) {
      rmSync(temp, { force: true });
      const detail = (result.stderr || result.stdout || "").trim();
      throw new Error(`bun compile failed for ${pkgName}${detail ? `: ${detail}` : ""}`);
    }
    renameSync(temp, out);
    return out;
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function runJit(pkgName, args) {
  const result = spawnSync(process.execPath, ["x", pkgName, ...args], {
    cwd: process.cwd(),
    stdio: "inherit",
    env: process.env,
  });
  return result.status ?? 1;
}

function shouldUseAot(out, env = process.env) {
  if (env.OPENPOST_NO_AOT === "1") return false;
  if (existsSync(out)) return true;
  // On ephemeral CI runners without a pre-warmed AOT cache, avoid spending
  // compile time for a single invocation unless OPENPOST_AOT=1 opts in.
  if (env.CI && env.OPENPOST_AOT !== "1") return false;
  return true;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv[0] === "--warm") {
    const force = argv.includes("--force");
    const tools = argv.slice(1).filter((arg) => arg !== "--force");
    const targets = tools.length > 0 ? tools : DEFAULT_WARM_TOOLS;
    for (const pkgName of targets) {
      const out = compileTool(pkgName, { force, verbose: true });
      console.log(`AOT ready: ${pkgName} -> ${path.relative(root, out)}`);
    }
    process.exit(0);
  }

  const [pkgName, ...toolArgs] = argv;
  if (!pkgName) {
    console.error("Usage: bun scripts/aot-tool.mjs [--warm [pkg...]] | <pkg> [args...]");
    process.exit(2);
  }

  const out = artifactPath(pkgName);
  if (!shouldUseAot(out)) {
    process.exit(runJit(pkgName, toolArgs));
  }

  let programFile = out;
  if (!existsSync(programFile)) {
    try {
      programFile = compileTool(pkgName);
    } catch {
      process.exit(runJit(pkgName, toolArgs));
    }
  }

  const run = spawnSync(process.execPath, ["--aot-program-file", programFile, ...toolArgs], {
    cwd: process.cwd(),
    stdio: "inherit",
    env: process.env,
  });
  process.exit(run.status ?? 1);
}
