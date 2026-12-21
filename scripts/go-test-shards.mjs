#!/usr/bin/env bun

// Splits a Go module's top-level tests across CI shards by test name.
// Whole-package sharding cannot help here: the slowest packages each run
// for longer than every other package combined. A name-based hash keeps
// assignment stable and needs no timing database, and every top-level test
// lands in exactly one shard. A name shared by two packages runs in both
// packages on the same shard, so nothing is skipped or duplicated.

import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const encoder = new TextEncoder();

export function parseShard(value) {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/u.exec(String(value ?? ""));
  if (!match)
    throw new Error(`Go test shard must look like 2/4, received ${JSON.stringify(value)}`);
  const index = Number(match[1]);
  const count = Number(match[2]);
  if (index > count) throw new Error(`Go test shard ${value} is outside its total`);
  return { index, count };
}

function isIdentChar(code) {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

export function testNamesInSource(source) {
  const results = [];
  const needle = "func Test";
  let position = source.indexOf(needle);
  while (position !== -1) {
    if (position === 0 || source.charCodeAt(position - 1) === 10) {
      const nameStart = position + 5; // "Test..."
      let cursor = nameStart + 4;
      while (cursor < source.length && isIdentChar(source.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor < source.length && source.charCodeAt(cursor) === 40) {
        const name = source.slice(nameStart, cursor);
        if (name !== "TestMain") results.push(name);
      }
    }
    position = source.indexOf(needle, position + 9);
  }
  return results;
}

export function discoverGoTests(moduleDirectory, repositoryRoot = root) {
  const listing = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      `${moduleDirectory}/*_test.go`,
    ],
    {
      cwd: repositoryRoot,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (listing.exitCode !== 0) {
    throw new Error(`could not list Go tests: ${listing.stderr.toString().trim()}`);
  }
  const files = listing.stdout.toString().split("\0");
  const names = new Set();
  for (const file of files) {
    if (!file) continue;
    let source;
    try {
      source = readFileSync(path.join(repositoryRoot, file), "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    for (const name of testNamesInSource(source)) names.add(name);
  }
  if (names.size === 0) throw new Error(`no Go tests found under ${moduleDirectory}`);
  return [...names].sort();
}

// FNV-1a keeps the assignment identical across machines and runtimes.
function fnv1a(value) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x80) {
      hash = 0x811c9dc5;
      for (const byte of encoder.encode(value)) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
      return hash;
    }
    hash ^= code;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export function shardTests(names, { index, count }) {
  return names.filter((name) => (fnv1a(name) % count) + 1 === index);
}

export function runPattern(names) {
  if (names.length === 0) throw new Error("a Go test shard must select at least one test");
  return `^(?:${names.join("|")})$`;
}

export function shardRunPattern(moduleDirectory, shard, repositoryRoot = root) {
  return runPattern(
    shardTests(discoverGoTests(moduleDirectory, repositoryRoot), parseShard(shard)),
  );
}

if (import.meta.main) {
  try {
    const [command, moduleDirectory, shard] = process.argv.slice(2);
    if (command !== "pattern" || !moduleDirectory || !shard) {
      throw new Error("usage: go-test-shards.mjs pattern <module-directory> <index/count>");
    }
    console.log(shardRunPattern(moduleDirectory, shard));
  } catch (error) {
    console.error(`go-test-shards: ${error.message}`);
    process.exitCode = 1;
  }
}
