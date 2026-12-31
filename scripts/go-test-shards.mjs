#!/usr/bin/env bun

// Splits a Go module's top-level tests across CI shards.
// Whole-package sharding cannot balance the suite because a few packages
// (handlers, instancebackup, database) dominate runtime. Naive name-hash
// sharding can also collide an entire small slow package (such as all 4
// instancebackup tests) onto a single shard. Stratified per-package LPT
// sharding keeps every package split evenly across shards, balances heavy
// and sequential DB tests deterministically with zero external state, and
// guarantees every unique top-level test name runs in exactly one shard.
// A name shared by two packages runs in both packages on the same shard, so
// nothing is skipped or duplicated.

import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");

// Measured standalone/profiled weights (seconds) for the heaviest top-level
// Go tests. Unlisted tests receive structural weights based on whether they
// run sequentially and/or allocate a PostgreSQL test database, so newly added
// tests balance automatically without maintaining a full timing database.
export const HEAVY_GO_TEST_WEIGHTS = Object.freeze({
  TestBackupRestoresTablesMediaAndKeepsARestorePoint: 45,
  TestEmptyBackupClearsCurrentMedia: 30,
  TestV7BackupRestoresThroughTheImporter: 23,
  TestEditorReferenceIsPagedAndSearchable: 18,
  TestMCPSearchFindsEveryEmbeddedEditorCommandAndRanksOpenEditorFirst: 16,
  TestMediaUploadRequiresDecodedImagePixels: 10,
  TestTOTPRecoveryCodeLifecycle: 9,
  TestConcurrentMigrationsSerializeOnTheAdvisoryLock: 9,
  TestPublicationListSearchIsWorkspaceScopedAndCursorPaged: 8,
  TestEngagementCollectionPreservesProviderTimestamps: 6,
  TestStageRefusesOtherKeysNewerSchemasAndTamperedTables: 3,
});

const DB_INDICATOR_RE =
  /\b(?:testdb\.|workflowHandlerDB\(|rotationTestDB\(|newFixture\(|newAccountMetadataTestServer\(|newInstanceBackupTestServer\(|newVideoProjectLifecycleTestDB\(|database\.Open(?:Pool)?\()/u;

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

function structuralWeight(parallel, usesDB) {
  if (!parallel && usesDB) return 4;
  if (parallel && usesDB) return 2;
  if (!parallel) return 1;
  return 0.25;
}

export function testEntriesInSource(source, pkg = "") {
  const matches = [];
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
        if (name !== "TestMain") {
          matches.push({ name, start: position });
        }
      }
    }
    position = source.indexOf(needle, position + 9);
  }

  return matches.map((match, idx) => {
    const end = idx + 1 < matches.length ? matches[idx + 1].start : source.length;
    const body = source.slice(match.start, end);
    const parallel = body.slice(0, 400).includes("t.Parallel()");
    const usesDB = DB_INDICATOR_RE.test(body);
    const explicit = HEAVY_GO_TEST_WEIGHTS[match.name];
    const weight =
      Number.isFinite(explicit) && explicit > 0 ? explicit : structuralWeight(parallel, usesDB);
    return { name: match.name, pkg, parallel, usesDB, weight };
  });
}

export function testNamesInSource(source) {
  return testEntriesInSource(source).map((entry) => entry.name);
}

function compareASCII(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function discoverGoTestEntries(moduleDirectory, repositoryRoot = root) {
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
  const files = listing.stdout.toString().split("\0").filter(Boolean).sort();
  const byName = new Map();
  for (const file of files) {
    let source;
    try {
      source = readFileSync(path.join(repositoryRoot, file), "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    const pkg = path.dirname(file).split(path.sep).join("/");
    for (const entry of testEntriesInSource(source, pkg)) {
      const existing = byName.get(entry.name);
      if (!existing) {
        byName.set(entry.name, entry);
      } else {
        // Keep the first sorted package as the canonical owner while summing
        // weight when two packages share an identical top-level test name.
        byName.set(entry.name, {
          ...existing,
          parallel: existing.parallel && entry.parallel,
          usesDB: existing.usesDB || entry.usesDB,
          weight: existing.weight + entry.weight,
        });
      }
    }
  }
  if (byName.size === 0) throw new Error(`no Go tests found under ${moduleDirectory}`);
  return [...byName.values()].sort((a, b) => compareASCII(a.name, b.name));
}

export function discoverGoTests(moduleDirectory, repositoryRoot = root) {
  return discoverGoTestEntries(moduleDirectory, repositoryRoot).map((entry) => entry.name);
}

/**
 * Assigns Go test entries across `count` shards using stratified per-package
 * LPT packing. Returns an array of `count` sorted test-name arrays.
 */
export function assignTestEntryShards(entries, count) {
  const shards = Array.from({ length: count }, (_, idx) => ({
    idx,
    load: 0,
    count: 0,
    names: [],
  }));

  const byPkg = new Map();
  for (const entry of entries) {
    const pkg = entry.pkg ?? "";
    let list = byPkg.get(pkg);
    if (!list) {
      list = [];
      byPkg.set(pkg, list);
    }
    list.push(entry);
  }

  const packages = [...byPkg.entries()]
    .map(([pkg, list]) => ({
      pkg,
      list,
      totalWeight: list.reduce((sum, item) => sum + (item.weight ?? 1), 0),
    }))
    .sort((a, b) => b.totalWeight - a.totalWeight || compareASCII(a.pkg, b.pkg));

  for (const { list } of packages) {
    const pkgLoad = Array(count).fill(0);
    const pkgCount = Array(count).fill(0);
    const ordered = [...list].sort(
      (a, b) => (b.weight ?? 1) - (a.weight ?? 1) || compareASCII(a.name, b.name),
    );
    for (const item of ordered) {
      const weight = item.weight ?? 1;
      let best = 0;
      for (let i = 1; i < count; i += 1) {
        if (
          pkgLoad[i] < pkgLoad[best] ||
          (pkgLoad[i] === pkgLoad[best] && pkgCount[i] < pkgCount[best]) ||
          (pkgLoad[i] === pkgLoad[best] &&
            pkgCount[i] === pkgCount[best] &&
            shards[i].load < shards[best].load) ||
          (pkgLoad[i] === pkgLoad[best] &&
            pkgCount[i] === pkgCount[best] &&
            shards[i].load === shards[best].load &&
            shards[i].count < shards[best].count)
        ) {
          best = i;
        }
      }
      shards[best].names.push(item.name);
      shards[best].load += weight;
      shards[best].count += 1;
      pkgLoad[best] += weight;
      pkgCount[best] += 1;
    }
  }

  return shards.map((shard) => shard.names.sort());
}

export function shardTestEntries(entries, { index, count }) {
  return assignTestEntryShards(entries, count)[index - 1];
}

export function shardTests(names, { index, count }) {
  const entries = names.map((name) => ({
    name,
    pkg: "",
    weight: HEAVY_GO_TEST_WEIGHTS[name] ?? 1,
  }));
  return shardTestEntries(entries, { index, count });
}

export function runPattern(names) {
  if (names.length === 0) throw new Error("a Go test shard must select at least one test");
  return `^(?:${names.join("|")})$`;
}

export function shardRunPattern(moduleDirectory, shard, repositoryRoot = root) {
  return runPattern(
    shardTestEntries(discoverGoTestEntries(moduleDirectory, repositoryRoot), parseShard(shard)),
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
