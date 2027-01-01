import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  checkBrowserStorageInventory,
  extractBrowserStorageIdentifiers,
  findUndocumentedIdentifiers,
} from "./check-browser-storage-inventory.mjs";

test("the CLI checks the current source layout without an obsolete Pages functions directory", () => {
  const root = mkdtempSync(path.join(tmpdir(), "openpost-storage-layout-"));
  try {
    symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "dir");
    for (const directory of [
      "scripts",
      "apps/web/src/lib",
      "packages/editor-shared/src",
      "apps/marketing/src",
      "apps/docs/app",
      "apps/docs/components",
      "apps/docs/lib",
      "apps/server/internal",
      "packages/legal-policy/src",
    ]) {
      mkdirSync(path.join(root, directory), { recursive: true });
    }
    copyFileSync(
      "scripts/check-browser-storage-inventory.mjs",
      path.join(root, "scripts/check-browser-storage-inventory.mjs"),
    );
    writeFileSync(
      path.join(root, "packages/legal-policy/src/privacy-inventory.json"),
      JSON.stringify({ browser_storage: [] }),
    );
    for (const app of ["web", "marketing"])
      writeFileSync(path.join(root, `apps/${app}/vite.config.ts`), "");
    const run = () =>
      spawnSync("bun", ["scripts/check-browser-storage-inventory.mjs"], {
        cwd: root,
        encoding: "utf8",
      });
    for (const file of [
      "scripts/generate-sign-out-storage.mjs",
      "scripts/bun-fmt.mjs",
      "apps/web/.oxfmtrc.json",
    ]) {
      copyFileSync(file, path.join(root, file));
    }
    const generate = () =>
      spawnSync("bun", ["scripts/generate-sign-out-storage.mjs"], {
        cwd: root,
        encoding: "utf8",
      });
    assert.equal(generate().status, 0);
    const clean = run();
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    writeFileSync(
      path.join(root, "apps/marketing/src/storage.ts"),
      'localStorage.setItem("unlisted-key", "value");',
    );
    const dirty = run();
    assert.equal(dirty.status, 1, "undocumented storage must still fail the check");
    assert.match(
      dirty.stderr,
      /apps\/marketing\/src\/storage\.ts:1 localStorage exact "unlisted-key"/u,
    );
    writeFileSync(
      path.join(root, "packages/legal-policy/src/privacy-inventory.json"),
      JSON.stringify({
        browser_storage: [
          { technology: "localStorage", identifier_kind: "exact", identifier: "unlisted-key" },
        ],
      }),
    );
    const undecided = run();
    assert.equal(undecided.status, 1, "listed keys without a sign-out decision must fail");
    assert.match(undecided.stderr, /sign_out/u);
    writeFileSync(
      path.join(root, "packages/legal-policy/src/privacy-inventory.json"),
      JSON.stringify({
        browser_storage: [
          {
            technology: "localStorage",
            identifier_kind: "exact",
            identifier: "unlisted-key",
            sign_out: "remove",
          },
        ],
      }),
    );
    assert.match(run().stderr, /stale/u);
    assert.equal(generate().status, 0);
    assert.equal(run().status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extracts exact and prefix identifiers from supported browser APIs", () => {
  const source = `
    const LOCAL_KEY = "openpost:exact";
    const PREFIX = "openpost:handoff:";
    const DB_NAME = "openpost-db";
    const ROOT = "openpost-root";
    const CACHE = "openpost-cache";
    function handoffKey() { return \`\${PREFIX}\${crypto.randomUUID()}\`; }
    localStorage.setItem(LOCAL_KEY, "1");
    sessionStorage.getItem(handoffKey());
    indexedDB.open(DB_NAME, 1);
    database.createObjectStore("records");
    caches.open(CACHE);
    root.getDirectoryHandle(ROOT, { create: true });
    document.cookie = \`sidebar:state=\${open}; path=/\`;
  `;
  const discoveries = extractBrowserStorageIdentifiers(source);
  assert.deepEqual(
    discoveries
      .map(({ technology, identifier_kind, identifier }) =>
        [technology, identifier_kind, identifier].join(":"),
      )
      .sort(),
    [
      "Cache Storage:exact:openpost-cache",
      "IndexedDB:exact:openpost-db",
      "IndexedDB:exact:records",
      "OPFS:exact:openpost-root",
      "cookie:exact:sidebar:state",
      "localStorage:exact:openpost:exact",
      "sessionStorage:prefix:openpost:handoff:",
    ],
  );
});

test("extracts a Go cookie name from a grouped constant", () => {
  const source = `
    const (
      bindingCookieName = "openpost_binding"
    )
    func bindingCookie() *http.Cookie {
      return &http.Cookie{Name: bindingCookieName, HttpOnly: true}
    }
  `;
  assert.deepEqual(
    extractBrowserStorageIdentifiers(source).map(
      ({ technology, identifier_kind, identifier }) =>
        `${technology}:${identifier_kind}:${identifier}`,
    ),
    ["cookie:exact:openpost_binding"],
  );
});

test("resolves a unique imported constant but not an ambiguous shared name", () => {
  const sources = [
    { file: "a.ts", source: `export const DB_NAME = "openpost-db";` },
    {
      file: "b.ts",
      source: `import { DB_NAME as DATABASE } from "./a"; import { STORAGE_KEY } from "./c"; indexedDB.open(DATABASE, 1); localStorage.getItem(STORAGE_KEY);`,
    },
    { file: "c.ts", source: `export const STORAGE_KEY = "one";` },
    { file: "d.ts", source: `export const STORAGE_KEY = "two";` },
  ];
  assert.deepEqual(
    checkBrowserStorageInventory(sources, []).discoveries.map(
      ({ technology, identifier }) => `${technology}:${identifier}`,
    ),
    ["IndexedDB:openpost-db"],
  );
});

test("does not treat an unrelated exported literal as a local function binding", () => {
  const sources = [
    { file: "unrelated.ts", source: `export const token = "wrong";` },
    {
      file: "handoff.ts",
      source: `
        const PREFIX = "openpost:handoff:";
        function key() { return \`\${PREFIX}\${token}\`; }
        sessionStorage.setItem(key(), "1");
      `,
    },
  ];
  const { discoveries } = checkBrowserStorageInventory(sources, []);
  assert.deepEqual(
    discoveries.map(({ identifier_kind, identifier }) => `${identifier_kind}:${identifier}`),
    ["prefix:openpost:handoff:"],
  );
});

test("an exact or matching prefix inventory row covers only its technology", () => {
  const discoveries = [
    {
      file: "a.ts",
      line: 1,
      technology: "localStorage",
      identifier_kind: "exact",
      identifier: "openpost:known",
    },
    {
      file: "a.ts",
      line: 2,
      technology: "sessionStorage",
      identifier_kind: "prefix",
      identifier: "openpost:handoff:",
    },
    {
      file: "a.ts",
      line: 3,
      technology: "localStorage",
      identifier_kind: "exact",
      identifier: "openpost:unknown",
    },
  ];
  discoveries.push(
    {
      file: "a.ts",
      line: 4,
      technology: "sessionStorage",
      identifier_kind: "exact",
      identifier: "openpost:known",
    },
    {
      file: "a.ts",
      line: 5,
      technology: "localStorage",
      identifier_kind: "exact",
      identifier: "openpost:handoff:token",
    },
  );
  const undocumented = findUndocumentedIdentifiers(discoveries, [
    {
      technology: "localStorage",
      identifier_kind: "exact",
      identifier: "openpost:known",
    },
    {
      technology: "sessionStorage",
      identifier_kind: "prefix",
      identifier: "openpost:handoff:",
    },
  ]);
  assert.deepEqual(
    undocumented.map(({ technology, identifier }) => [technology, identifier]),
    [
      ["localStorage", "openpost:unknown"],
      ["sessionStorage", "openpost:known"],
      ["localStorage", "openpost:handoff:token"],
    ],
  );
});

test("covers browser storage helpers as well as native calls", () => {
  const keys = extractBrowserStorageIdentifiers(`
    import { createStore } from 'idb-keyval';
    createStore('openpost-imports', 'drafts');
    writeLocalStorage("workspace", id);
    writeSessionStorage(\`reply:\${id}\`, text);
  `);
  assert.deepEqual(keys.map(({ identifier }) => identifier).sort(), [
    "drafts",
    "openpost-imports",
    "reply:",
    "workspace",
  ]);
});

test("follows storage writes through members, helpers and library imports", () => {
  const source = `
    import {openDB as open} from "idb";
    import {set as save} from "idb-keyval";
    const keyFor = (id: string) => \`post:\${id}\`;
    writeLocalStorage(keyFor(id), value);
    class KeptMap {
      #key = '';
      constructor(id) { const key = \`kept:\${id}\`; this.#key = key; }
      save() { writeSessionStorage(this.#key, value); }
    }
    const KEYS = { a: "choice" } as const;
    sessionStorage.setItem(KEYS.a, "a");
    localStorage.selected = "yes";
    open("project-db", 1);
    save("payload", "value");
    const root = await navigator.storage.getDirectory();
    await root.getFileHandle("export.bin", {create:true});
  `;
  const found = extractBrowserStorageIdentifiers(source);
  assert.deepEqual(
    found.map(({ identifier }) => identifier).sort(),
    [
      "post:",
      "kept:",
      "choice",
      "selected",
      "project-db",
      "keyval-store",
      "keyval",
      "export.bin",
    ].sort(),
  );
});

test("unknown storage writes cannot silently pass", () => {
  for (const source of [
    "writeLocalStorage(key(id), value)",
    "localStorage.setItem(key, text)",
    "sessionStorage[id] = data",
    "indexedDB.open(name)",
    "caches.open(cache)",
    "const root = await navigator.storage.getDirectory(); root.getFileHandle(name,{create:true})",
    "import {set} from 'idb-keyval'; set(k, v, unknownStore)",
    "new KeptMap(workspace, 'drafts', schema)",
  ]) {
    const { undocumented } = checkBrowserStorageInventory([{ file: "unknown.ts", source }], []);
    assert.ok(undocumented.length, source);
  }
});

test("a local name or a namespace import cannot mask a storage write", () => {
  const sources = [
    {
      file: "scopes.ts",
      source: `
    import * as kv from "idb-keyval";
    function one(){ const key = "one"; localStorage.setItem(key, "a"); }
    function two(){ const key = "two"; localStorage.setItem(key, "b"); }
    function three(key){ localStorage.setItem(key, "c"); }
    kv.set("example", "value");
    document.cookie = buildCookie();
  `,
    },
  ];
  const { undocumented } = checkBrowserStorageInventory(sources, []);
  assert.deepEqual(
    undocumented
      .filter((item) => item.identifier_kind === "exact")
      .map((item) => item.identifier)
      .sort(),
    ["keyval", "keyval-store", "one", "two"],
  );
  assert.deepEqual(
    undocumented
      .filter((item) => item.identifier_kind === "unresolved")
      .map((item) => item.technology),
    ["localStorage", "cookie"],
  );
});
