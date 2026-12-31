import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  assignTestEntryShards,
  discoverGoTestEntries,
  discoverGoTests,
  parseShard,
  runPattern,
  shardRunPattern,
  shardTestEntries,
  shardTests,
  testNamesInSource,
} from "./go-test-shards.mjs";

test("every backend test runs in exactly one shard", () => {
  const names = discoverGoTests("apps/server");
  const entries = discoverGoTestEntries("apps/server");
  assert.deepEqual(
    entries.map((entry) => entry.name),
    names,
    "entry discovery and name discovery must return the exact same set",
  );

  for (const count of [1, 2, 3, 4, 7]) {
    const byName = Array.from({ length: count }, (_, index) =>
      shardTests(names, { index: index + 1, count }),
    );
    assert.deepEqual(
      byName.flat().sort(),
      names,
      `${count} name shards must cover every test once`,
    );
    for (const shard of byName) assert.ok(shard.length > 0, "no name shard may run empty");

    const byEntry = Array.from({ length: count }, (_, index) =>
      shardTestEntries(entries, { index: index + 1, count }),
    );
    assert.deepEqual(
      byEntry.flat().sort(),
      names,
      `${count} entry shards must cover every test once with zero drops or duplicates`,
    );
    for (const shard of byEntry) assert.ok(shard.length > 0, "no entry shard may run empty");

    const patterns = byEntry.map((shard) => new RegExp(runPattern(shard)));
    for (const name of names) {
      const matched = patterns.filter((pattern) => pattern.test(name)).length;
      assert.equal(matched, 1, `test ${name} matched ${matched} shards in ${count}-way split`);
    }
    if (count === 2) {
      assert.equal(shardRunPattern("apps/server", "1/2"), runPattern(byEntry[0]));
      assert.equal(shardRunPattern("apps/server", "2/2"), runPattern(byEntry[1]));
    }
  }
});

test("stratified sharding splits heavy packages evenly across 2 and 4 shards", () => {
  const entries = discoverGoTestEntries("apps/server");
  const backupEntries = entries.filter((entry) =>
    entry.pkg.endsWith("internal/services/instancebackup"),
  );
  assert.ok(backupEntries.length >= 4, "expected instancebackup tests");

  for (const count of [2, 4]) {
    const shards = assignTestEntryShards(entries, count).map((list) => new Set(list));
    const backupCounts = shards.map(
      (shard) => backupEntries.filter((entry) => shard.has(entry.name)).length,
    );
    assert.ok(
      Math.max(...backupCounts) - Math.min(...backupCounts) <= 1,
      `instancebackup tests must split evenly across ${count} shards, got ${backupCounts.join(", ")}`,
    );
    assert.ok(
      backupCounts.every((n) => n > 0),
      `every shard should share instancebackup work in ${count}-way split`,
    );

    const handlerEntries = entries.filter((entry) => entry.pkg.endsWith("internal/api/handlers"));
    const handlerWeights = shards.map((shard) =>
      handlerEntries
        .filter((entry) => shard.has(entry.name))
        .reduce((sum, entry) => sum + entry.weight, 0),
    );
    assert.ok(
      Math.max(...handlerWeights) / Math.min(...handlerWeights) < 1.15,
      `handlers weights must stay balanced across ${count} shards, got ${handlerWeights.map((w) => w.toFixed(1)).join(", ")}`,
    );
  }
});

test("duplicate test names across packages stay in one shard without drops or duplicates", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "openpost-go-dups-"));
  try {
    const pkgA = path.join(directory, "apps/server/pkg_a");
    const pkgB = path.join(directory, "apps/server/pkg_b");
    mkdirSync(pkgA, { recursive: true });
    mkdirSync(pkgB, { recursive: true });
    writeFileSync(
      path.join(pkgA, "a_test.go"),
      "func TestShared(t *testing.T) {}\nfunc TestOnlyA(t *testing.T) {}\n",
    );
    writeFileSync(
      path.join(pkgB, "b_test.go"),
      "func TestShared(t *testing.T) {}\nfunc TestOnlyB(t *testing.T) {}\n",
    );
    const gitEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    };
    execFileSync("git", ["init", "--quiet", directory], { env: gitEnv });
    execFileSync("git", ["add", "."], { cwd: directory, env: gitEnv });

    const entries = discoverGoTestEntries("apps/server", directory);
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ["TestOnlyA", "TestOnlyB", "TestShared"],
    );
    const shards = assignTestEntryShards(entries, 2);
    assert.deepEqual(shards.flat().sort(), ["TestOnlyA", "TestOnlyB", "TestShared"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("shard patterns select whole top-level test names only", () => {
  const pattern = new RegExp(runPattern(["TestSaves", "TestSavesDraft"]));
  assert.ok(pattern.test("TestSaves"));
  assert.ok(pattern.test("TestSavesDraft"));
  assert.ok(!pattern.test("TestSavesDraftTwice"));
  assert.ok(!pattern.test("XTestSaves"));
});

test("test discovery uses current nonignored files and ignores harnesses and helpers", () => {
  const source = [
    "func TestMain(m *testing.M) {}",
    "func TestCreates(t *testing.T) {}",
    "func Testhelper(t *testing.T) {}",
    "func FuzzParser(f *testing.F) {}",
    "func Fuzz(f *testing.F) {}",
    "func Fuzzhelper(f *testing.F) {}",
    "func (s *suite) TestMethod() {}",
    "func (s *suite) FuzzMethod() {}",
    "func helperTest(t *testing.T) {}",
    "  func TestIndented(t *testing.T) {}",
    "  func FuzzIndented(f *testing.F) {}",
  ].join("\n");
  assert.deepEqual(testNamesInSource(source), ["TestCreates", "FuzzParser", "Fuzz"]);
  const directory = mkdtempSync(path.join(tmpdir(), "openpost-go-discovery-"));
  try {
    const module = path.join(directory, "apps/server");
    mkdirSync(module, { recursive: true });
    writeFileSync(path.join(directory, ".gitignore"), "ignored_test.go\n");
    writeFileSync(path.join(module, "kept_test.go"), source);
    writeFileSync(path.join(module, "deleted_test.go"), "func TestDeleted(t *testing.T) {}\n");
    const gitEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    };
    execFileSync("git", ["init", "--quiet", directory], { env: gitEnv });
    execFileSync("git", ["add", "."], { cwd: directory, env: gitEnv });
    rmSync(path.join(module, "deleted_test.go"));
    writeFileSync(path.join(module, "new_test.go"), "func TestNew(t *testing.T) {}\n");
    writeFileSync(path.join(module, "new_fuzz_test.go"), "func FuzzNew(f *testing.F) {}\n");
    writeFileSync(path.join(module, "ignored_test.go"), "func TestIgnored(t *testing.T) {}\n");
    const discovered = discoverGoTests("apps/server", directory);
    assert.deepEqual(discovered, ["Fuzz", "FuzzNew", "FuzzParser", "TestCreates", "TestNew"]);
    for (const count of [2, 4]) {
      const shards = Array.from({ length: count }, (_, index) =>
        shardTests(discovered, { index: index + 1, count }),
      );
      const fuzzCovered = shards
        .flat()
        .filter((name) => name.startsWith("Fuzz"))
        .sort();
      assert.deepEqual(
        fuzzCovered,
        ["Fuzz", "FuzzNew", "FuzzParser"],
        `${count} shards must execute every Fuzz target exactly once`,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("shard selectors reject malformed or out-of-range values", () => {
  assert.deepEqual(parseShard("2/4"), { index: 2, count: 4 });
  for (const value of ["0/4", "5/4", "2", "a/b", undefined]) {
    assert.throws(() => parseShard(value));
  }
});
