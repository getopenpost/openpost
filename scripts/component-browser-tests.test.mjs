import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  HEAVY_FILE_WEIGHTS,
  assignShards,
  batches,
  collectTests,
  fileWeight,
  parseShard,
  planRuns,
  selectShard,
} from "../apps/web/scripts/component-browser-tests.mjs";

const webSrc = path.resolve(import.meta.dir, "../apps/web/src");

test("every browser test file runs in exactly one shard with zero drops or duplicates", () => {
  const allFiles = collectTests(webSrc);
  assert.ok(allFiles.length > 100, "expected real apps/web browser test files");

  for (const count of [1, 2, 3, 4, 6, 8]) {
    const shards = assignShards(allFiles, count);
    assert.equal(shards.length, count);

    const seen = new Set();
    const plannedAll = [];
    for (let index = 1; index <= count; index += 1) {
      const shardSpec = `${index}/${count}`;
      const selected = selectShard(allFiles, shardSpec);
      assert.deepEqual(selected, shards[index - 1].files);

      const runs = planRuns(allFiles, { shard: shardSpec, batchSize: 60 });
      const plannedForShard = runs.flatMap((run) => run.files).sort();
      assert.deepEqual(
        plannedForShard,
        selected,
        `planned batches for ${shardSpec} must match selected shard files`,
      );

      for (const run of runs) {
        if (run.suite === "routes") {
          for (const file of run.files) {
            assert.ok(file.startsWith("src/routes/"), `non-route ${file} in routes batch`);
          }
        } else {
          assert.equal(run.suite, "components");
          assert.ok(
            run.files.length <= 60,
            `component batch exceeded size cap: ${run.files.length}`,
          );
          for (const file of run.files) {
            assert.ok(!file.startsWith("src/routes/"), `route ${file} in components batch`);
          }
        }
      }

      for (const file of plannedForShard) {
        assert.ok(!seen.has(file), `duplicate file ${file} across ${count} shards`);
        seen.add(file);
        plannedAll.push(file);
      }
    }

    assert.deepEqual(
      plannedAll.sort(),
      allFiles,
      `${count} shards must cover 100% of browser test files`,
    );
  }
});

test("4-way shard weights stay balanced across real apps/web browser tests", () => {
  const allFiles = collectTests(webSrc);
  const shards = assignShards(allFiles, 4);
  const weights = shards.map((shard) =>
    shard.files.reduce((sum, file) => sum + fileWeight(file), 0),
  );
  const minWeight = Math.min(...weights);
  const maxWeight = Math.max(...weights);
  assert.ok(
    maxWeight / minWeight < 1.2,
    `expected balanced 4-way shard weights, got ${weights.map((w) => w.toFixed(1)).join(", ")}`,
  );

  // Heaviest known outliers must not all land on one shard.
  const topFour = Object.entries(HEAVY_FILE_WEIGHTS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([file]) => file)
    .filter((file) => allFiles.includes(file));
  const owners = new Set(
    topFour.map((file) => shards.findIndex((shard) => shard.files.includes(file))),
  );
  assert.equal(owners.size, topFour.length, "top 4 heaviest files should land on distinct shards");
});

test("batches respect size bounds and cover every file once", () => {
  const allFiles = collectTests(webSrc).filter((file) => !file.startsWith("src/routes/"));
  const grouped = batches(allFiles, 50);
  for (const group of grouped) {
    assert.ok(group.length > 0 && group.length <= 50);
  }
  assert.deepEqual(grouped.flat().sort(), allFiles);
  assert.deepEqual(batches([], 50), []);
});

test("planRuns schedules heaviest batches first and handles unsharded runs", () => {
  const allFiles = collectTests(webSrc);
  const runs = planRuns(allFiles, { batchSize: 50 });
  assert.deepEqual(runs.flatMap((run) => run.files).sort(), allFiles);
  for (let i = 1; i < runs.length; i += 1) {
    assert.ok(runs[i - 1].estimatedWeight >= runs[i].estimatedWeight);
  }
});

test("parseShard rejects invalid shard expressions", () => {
  assert.deepEqual(parseShard("2/4"), { index: 2, count: 4 });
  for (const bad of ["0/4", "5/4", "1", "a/b", "", undefined]) {
    assert.throws(() => parseShard(bad));
  }
});
