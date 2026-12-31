import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  fastTypecheck,
  goReverseDependents,
  reachedWebFiles,
  relatedWebTests,
  scanImports,
} from "./affected-graph.mjs";

const lib = "apps/web/src/lib";

// Each file lists only what the graph should learn from it.
const workspace = {
  "packages/text/package.json": JSON.stringify({
    name: "@openpost/text",
    exports: { ".": "./src/index.ts" },
  }),
  "packages/text/src/index.ts": 'export * from "./count.ts";\n',
  "packages/text/src/count.ts": "export const count = 1;\n",
  "packages/ui/package.json": JSON.stringify({
    name: "@openpost/ui",
    exports: { "./components/*": { svelte: "./dist/components/*/index.js" } },
  }),
  "packages/ui/src/lib/components/button/index.ts": 'export * from "./button.svelte";\n',
  "packages/ui/src/lib/components/button/button.svelte": "<button></button>\n",
  "packages/ui/tests/button.test.ts":
    'import "../src/lib/components/button/index.ts";\nimport { test } from "vitest";\n',

  [`${lib}/limits.ts`]: 'import { count } from "@openpost/text";\nexport const limit = count;\n',
  [`${lib}/limits.test.ts`]: 'import { limit } from "./limits";\nimport { it } from "vitest";\n',
  [`${lib}/navigate.ts`]:
    'import { goto } from "$app/navigation";\nimport { limit } from "#lib/limits.ts";\n',
  [`${lib}/navigate.test.ts`]: 'import "./navigate";\n',
  [`${lib}/shape.ts`]: 'import type { limit } from "./limits.ts";\nexport type Shape = 1;\n',
  [`${lib}/shape.test.ts`]: 'import "./shape.ts";\n',
  [`${lib}/meter.svelte`]:
    '<script lang="ts">\n  import { limit } from "#lib/limits.ts";\n  import { Button } from "@openpost/ui/components/button";\n</script>\n',
  [`${lib}/meter.svelte.test.ts`]: 'import Meter from "./meter.svelte";\n',
  [`${lib}/unused.ts`]: "export const unused = 1;\n",
  "apps/web/src/app.d.ts": "declare const ambient: 1;\n",

  "apps/marketing/src/page.ts": 'import { limit } from "#lib/limits.ts";\n',
  "apps/ui-site/src/frame.ts": 'import Meter from "@openpost/web/lib/meter.svelte";\n',
};

function fixture(t, changes = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "openpost-affected-graph-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, contents] of Object.entries({ ...workspace, ...changes })) {
    if (contents === null) continue;
    mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(root, file), contents);
  }
  return root;
}

test("a site reaches only the web files it imports, through packages and components", (t) => {
  const reached = reachedWebFiles(fixture(t));

  assert.deepEqual([...reached.marketing].sort(), ["apps/web/src/app.d.ts", `${lib}/limits.ts`]);
  assert.deepEqual([...reached["ui-site"]].sort(), [
    "apps/web/src/app.d.ts",
    `${lib}/limits.ts`,
    `${lib}/meter.svelte`,
  ]);
});

test("an import that cannot be followed stops the selection", (t) => {
  const missing = fixture(t, { [`${lib}/limits.ts`]: 'import "#lib/gone.ts";\n' });
  assert.throws(() => reachedWebFiles(missing), /limits\.ts imports #lib\/gone\.ts/u);
  // The type check reports a typo in the file being edited, so it stays in the fast loop.
  const editing = scanImports(missing, [`${lib}/limits.ts`]);
  assert.ok(reachedWebFiles(missing, editing).marketing.has(`${lib}/limits.ts`));

  const computed = fixture(t, { [`${lib}/unused.ts`]: "export const load = (x) => import(x);\n" });
  assert.throws(() => relatedWebTests([`${lib}/limits.ts`], computed), /computed import/u);
});

test("related tests are sorted by what has to run them", (t) => {
  const related = relatedWebTests(["packages/text/src/count.ts"], fixture(t));

  assert.deepEqual(related, {
    serverBunEligible: [`${lib}/limits.test.ts`],
    // It imports `$app`, which only SvelteKit's Vite plugin provides.
    serverVitest: [`${lib}/navigate.test.ts`],
    browser: [`${lib}/meter.svelte.test.ts`],
    browserOmittedCount: 0,
    hasSvelteChanges: false,
  });
});

test("a shared component selects its own tests and the web components that use it", (t) => {
  const related = relatedWebTests(
    ["packages/ui/src/lib/components/button/button.svelte"],
    fixture(t),
  );

  assert.deepEqual(related.serverVitest, ["packages/ui/tests/button.test.ts"]);
  assert.deepEqual(related.browser, [`${lib}/meter.svelte.test.ts`]);
  assert.equal(related.hasSvelteChanges, true);
});

test("a test with Vitest's own helpers stays with Vitest", (t) => {
  const root = fixture(t, {
    [`${lib}/limits.test.ts`]: 'import { vi } from "vitest";\nimport "./limits";\nvi.fn();\n',
  });

  assert.deepEqual(relatedWebTests([`${lib}/limits.ts`], root).serverBunEligible, []);
});

test("a test stays with Vitest when a file it loads needs Vitest or a style sheet", (t) => {
  const runner = (helper) => {
    const root = fixture(t, {
      [`${lib}/setup.ts`]: helper,
      [`${lib}/limits.test.ts`]:
        'import { it } from "vitest";\nimport "./limits";\nimport "./setup";\n',
      [`${lib}/limits.css`]: ":root {}\n",
    });
    const { serverBunEligible, serverVitest } = relatedWebTests([`${lib}/limits.ts`], root);
    assert.equal(
      serverBunEligible.length + serverVitest.filter((file) => /limits/u.test(file)).length,
      1,
    );
    return serverBunEligible.length ? "bun" : "vitest";
  };

  assert.equal(
    runner('import { expect } from "vitest";\nexport const check = expect;\n'),
    "vitest",
  );
  assert.equal(runner("export const wait = (expect) => expect.poll(() => 1);\n"), "vitest");
  assert.equal(runner('import "./limits.css";\n'), "vitest");
  // A variable called `vi` in application code is not Vitest's.
  assert.equal(runner("export const energy = (vr, vi) => vr * vr + vi * vi;\n"), "bun");
});

test("a deleted file still selects the tests that import it", (t) => {
  const root = fixture(t, { [`${lib}/limits.ts`]: null });

  const related = relatedWebTests([`${lib}/limits.ts`], root);

  assert.deepEqual(related.serverBunEligible, [`${lib}/limits.test.ts`]);
});

test("many browser tests are cut to the nearest and the rest are counted", (t) => {
  const pages = Object.fromEntries(
    Array.from({ length: 14 }, (_, index) => [
      [`${lib}/page-${index}.svelte`, '<script>\n  import "./meter.svelte";\n</script>\n'],
      [`${lib}/page-${index}.svelte.test.ts`, `import "./page-${index}.svelte";\n`],
    ]).flat(),
  );
  const root = fixture(t, pages);

  const related = relatedWebTests([`${lib}/meter.svelte`], root);

  assert.deepEqual(related.browser, [`${lib}/meter.svelte.test.ts`]);
  assert.equal(related.browserOmittedCount, 14);
});

test("the quick type check covers plain importers and counts the Svelte ones", (t) => {
  const root = fixture(t);

  assert.deepEqual(fastTypecheck([`${lib}/limits.ts`], root), {
    files: [`${lib}/limits.test.ts`, `${lib}/limits.ts`, `${lib}/navigate.ts`, `${lib}/shape.ts`],
    uncheckedImporters: 1,
  });
  assert.equal(fastTypecheck([`${lib}/meter.svelte`], root), null);
  // `bun check` would report a component import in the changed file as an error.
  assert.equal(fastTypecheck([`${lib}/meter.svelte.test.ts`], root), null);
});

test("the quick type check declines a change it would cover only partly or not at all", (t) => {
  const root = fixture(t, {
    [`${lib}/globals.ts`]:
      "declare global {\n  interface Window { marker: number }\n}\nexport {};\n",
    [`${lib}/augment.ts`]: 'declare module "virtual:example" {\n  export const value: number;\n}\n',
    [`${lib}/ambient-dep.ts`]: "export interface Marker { value: number }\n",
    [`${lib}/barrel-dep.ts`]: "export interface BarrelMarker { value: number }\n",
    [`${lib}/barrel.ts`]: 'export type { BarrelMarker } from "./barrel-dep.ts";\n',
    [`${lib}/barrel-globals.ts`]:
      'import type { BarrelMarker } from "./barrel.ts";\ndeclare global {\n  interface Window { barrelMarker: BarrelMarker }\n}\nexport {};\n',
    [`${lib}/plain-dep.ts`]: "export const value = 1;\n",
    [`${lib}/plain-barrel.ts`]: 'export * from "./plain-dep.ts";\n',
    [`${lib}/plain-consumer.ts`]:
      'import { value } from "./plain-barrel.ts";\nexport const doubled = value * 2;\n',
    "apps/web/src/app.d.ts":
      'import type { Marker } from "./lib/ambient-dep.ts";\ndeclare global {\n  interface Window { marker: Marker }\n}\nexport {};\n',
  });

  for (const files of [
    [],
    ["apps/web/src/app.d.ts"],
    [`${lib}/globals.ts`],
    [`${lib}/augment.ts`],
    [`${lib}/ambient-dep.ts`],
    [`${lib}/barrel-dep.ts`],
    ["packages/ui/src/lib/components/button/button.svelte"],
    // Its importers are plain TypeScript, but the package itself is not in the web app's check.
    ["packages/text/src/count.ts"],
    ["packages/text/src/count.ts", `${lib}/limits.ts`],
  ]) {
    assert.equal(fastTypecheck(files, root), null, files.join(", "));
  }

  assert.deepEqual(fastTypecheck([`${lib}/plain-dep.ts`], root), {
    files: [`${lib}/plain-barrel.ts`, `${lib}/plain-consumer.ts`, `${lib}/plain-dep.ts`],
    uncheckedImporters: 0,
  });
});

// `go list` prints the module, the package, its imports, and its test imports.
const goPackages = (rows) =>
  Object.entries(rows)
    .map(([name, [imports, tests]]) => {
      const full = (list) => list.map((item) => `example.com/server/${item}`).join(",");
      return `example.com/server\texample.com/server/${name}\t${full(imports)}\t${full(tests)},`;
    })
    .join("\n");

const goModule = goPackages({
  "internal/text": [[], []],
  "internal/publisher": [["internal/text"], ["internal/testdb"]],
  "internal/worker": [["internal/publisher"], []],
  "internal/schema": [[], ["internal/helpers"]],
  "internal/helpers": [["internal/testdb"], []],
  "internal/testdb": [[], []],
});

test("a Go change selects its package and the packages that import it", () => {
  assert.deepEqual(
    goReverseDependents(["./internal/text"], "", () => goModule),
    {
      packages: ["./internal/text"],
      reverseDependents: ["./internal/publisher"],
      needsDatabase: false,
    },
  );
});

test("Go tests that can reach the test database are given one", () => {
  const needsDatabase = (name) => goReverseDependents([name], "", () => goModule).needsDatabase;

  assert.equal(needsDatabase("./internal/publisher"), true);
  assert.equal(needsDatabase("./internal/schema"), true);
  assert.equal(needsDatabase("./internal/worker"), false);
});

test("a file outside a Go package belongs to the nearest one, and a deleted package to its importers", () => {
  const migration = goReverseDependents(["./internal/schema/sql"], "", () => goModule);
  assert.deepEqual(migration.packages, ["./internal/schema"]);

  // `go list` no longer prints a deleted package, but its importers still name it.
  const deleted = goPackages({
    "internal/schema": [[], []],
    "internal/publisher": [["internal/schema/text"], []],
  });
  assert.deepEqual(
    goReverseDependents(["./internal/schema/text"], "", () => deleted).reverseDependents,
    ["./internal/publisher"],
  );
  assert.throws(() => goReverseDependents(["./other"], "", () => goModule), /no Go package owns/u);
});

test("every import of the real sites can be followed", () => {
  const reached = reachedWebFiles(path.resolve(import.meta.dirname, ".."));

  assert.ok(reached.marketing.size > 0);
  assert.ok(reached["ui-site"].size > reached.marketing.size);
});
