#!/usr/bin/env bun

// Compiles the web app's Paraglide translations only when the development and
// test layout is missing or older than what it is compiled from. An explicit
// `generate:i18n` always compiles.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const webPath = (root, ...parts) => path.join(root, "apps/web", ...parts);
// Outside Paraglide's output and git-ignored. Only a successful compile renames
// the pre-compile pending marker onto it, keeping its filesystem-clock mtime.
const stampPath = (root) => path.join(root, "node_modules/.cache/openpost-i18n-stamp");
const pendingPath = (root) =>
  `${stampPath(root)}.${process.pid}.${Math.random().toString(36).slice(2)}.pending`;

function newestSource(root) {
  const messages = webPath(root, "messages");
  const compiler = path.join(root, "node_modules/@inlang/paraglide-js/package.json");
  const sources = [
    // The directory itself changes when a catalogue is added or removed.
    messages,
    ...readdirSync(messages)
      .filter((file) => file.endsWith(".json"))
      .map((file) => path.join(messages, file)),
    webPath(root, "project.inlang/settings.json"),
    webPath(root, "project.inlang/paraglide.config.js"),
    ...(existsSync(compiler) ? [compiler] : []),
  ];
  const manifests = [
    webPath(root, "package.json"),
    path.join(root, "package.json"),
    path.join(root, "bun.lock"),
  ].filter((file) => existsSync(file));
  const dated = [
    // A moved or restored file keeps its old modification time, not its change time.
    ...sources.map((file) => ({
      file,
      time: Math.max(statSync(file).ctimeMs, statSync(file).mtimeMs),
    })),
    // Installs and copies move a manifest's change time without editing it.
    ...manifests.map((file) => ({ file, time: statSync(file).mtimeMs })),
  ];
  return dated.reduce((newest, item) => (item.time > newest.time ? item : newest));
}

/** Why the compiled translations cannot be reused, or null when they can. */
export function staleTranslations(root = repositoryRoot) {
  try {
    const { locales } = JSON.parse(
      readFileSync(webPath(root, "project.inlang/settings.json"), "utf8"),
    );
    const directory = webPath(root, "src/lib/paraglide");
    for (const file of ["messages.js", "runtime.js", "runtime.d.ts"]) {
      if (!existsSync(path.join(directory, file))) return `${file} is missing`;
    }
    const compiled = new Set(readdirSync(path.join(directory, "messages")));
    const expected = ["_index", ...locales].flatMap((name) => [`${name}.js`, `${name}.d.ts`]);
    const missing = expected.find((file) => !compiled.has(file));
    if (missing) return `messages/${missing} is missing`;
    // Production builds write one module per message in the same place.
    if (compiled.size !== expected.length) return "the layout is not one module per language";
    const stamp = stampPath(root);
    if (!existsSync(stamp)) return "compile stamp is missing";
    const newest = newestSource(root);
    if (newest.time >= statSync(stamp).mtimeMs) {
      return `${path.relative(root, newest.file)} is newer`;
    }
    return null;
  } catch (error) {
    return error.message;
  }
}

function compileTranslations(root) {
  const result = spawnSync("bun", ["run", "generate:i18n"], {
    cwd: webPath(root),
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() || result.error?.message;
    throw new Error(`generate:i18n failed${detail ? `:\n${detail}` : ""}`);
  }
}

const lockPath = (root) => `${stampPath(root)}.lock`;
const lockStaleMs = 60_000;
const lockWaitBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms) {
  Atomics.wait(lockWaitBuffer, 0, 0, ms);
}

function lockOwnerAlive(lockDir) {
  try {
    const pid = Number.parseInt(readFileSync(path.join(lockDir, "pid"), "utf8").trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function withCompileLock(root, action) {
  const lockDir = lockPath(root);
  mkdirSync(path.dirname(lockDir), { recursive: true });
  const deadline = Date.now() + lockStaleMs;
  while (true) {
    try {
      mkdirSync(lockDir);
      writeFileSync(path.join(lockDir, "pid"), `${process.pid}\n`);
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const ageMs = Date.now() - statSync(lockDir).mtimeMs;
        if (ageMs > lockStaleMs || (ageMs > 250 && !lockOwnerAlive(lockDir))) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for i18n compile lock (${lockDir})`);
      }
      sleepMs(25);
    }
  }
  try {
    return action();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

/** Returns the reason it compiled, or null when the translations were already current. */
export function ensureTranslations(root = repositoryRoot, compile = compileTranslations) {
  if (staleTranslations(root) === null) return null;
  return withCompileLock(root, () => {
    const reason = staleTranslations(root);
    if (reason === null) return null;
    // The rename keeps this file's pre-compile filesystem mtime, so an edit made
    // while compiling still counts as newer and a failed compile leaves any
    // previous stamp untouched.
    const stamp = stampPath(root);
    const pending = pendingPath(root);
    mkdirSync(path.dirname(stamp), { recursive: true });
    writeFileSync(pending, "");
    try {
      compile(root);
      renameSync(pending, stamp);
    } catch (error) {
      rmSync(pending, { force: true });
      throw error;
    }
    return reason;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const reason = ensureTranslations();
    console.log(
      reason === null ? "Translations are current." : `Compiled translations (${reason}).`,
    );
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
